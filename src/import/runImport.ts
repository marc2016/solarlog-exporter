import { DateTime } from "luxon";
import type { InfluxConfig, Installation } from "../config/schema.ts";
import { InfluxConnection, InfluxNotConfiguredError, isInfluxConfigured } from "../influx/client.ts";
import { findLastRecord, type RetryOptions } from "../influx/lastRecord.ts";
import type { Logger } from "../log.ts";
import { MEASUREMENT_MIN } from "../model.ts";
import { DataCollection } from "../parse/collect.ts";
import { FtpSource } from "../source/ftp.ts";
import { LocalSource } from "../source/local.ts";
import { selectFiles } from "../source/select.ts";
import { SourceFileError, type Source } from "../source/types.ts";

export interface ImportResult {
  filesRead: number;
  pointsWritten: number;
  /** Newest record stored before this import. */
  lastRecord: DateTime;
  /** Newest minute record stored after this import (lastRecord when nothing new was written). */
  newestRecord: DateTime;
}

export interface ImportOptions {
  zone: string;
  logger: Logger;
  /** Flush to InfluxDB after this many data files (default 50). */
  flushEveryFiles?: number;
  retry?: RetryOptions;
  openSource?: (installation: Installation) => Promise<Source>;
  /** Aborts waits between retries (used on shutdown). */
  signal?: AbortSignal;
}

/** Sleeps `ms`, or rejects as soon as `signal` is aborted. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ImportError("Import aborted: service is shutting down"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ImportError("Import aborted: service is shutting down"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class ImportError extends Error {
  override name = "ImportError";
}

export function openSource(installation: Installation): Promise<Source> {
  const s = installation.source;
  if (s.type === "local") return Promise.resolve(new LocalSource(s.directory));
  return FtpSource.connect(s);
}

/** One import run of one installation (see specs/solarlog-data-source and influxdb-export). */
export async function runImport(
  installation: Installation,
  influx: InfluxConfig,
  opts: ImportOptions,
): Promise<ImportResult> {
  const { zone, logger } = opts;
  const flushEvery = opts.flushEveryFiles ?? 50;
  if (!isInfluxConfigured(influx)) throw new InfluxNotConfiguredError();

  const connection = new InfluxConnection(influx);
  const lastRecord = await findLastRecord(connection.queryApi(), influx.bucket, installation.name, zone, {
    sleep: (ms) => abortableSleep(ms, opts.signal),
    onRetry: (attempt, err) =>
      logger.warn(
        { err: String(err) },
        `Querying the last record failed (attempt ${attempt}), retrying in 60 s`,
      ),
    ...opts.retry,
  });
  logger.debug(`Last stored record ${lastRecord.toISO()}`);

  const source = await (opts.openSource ?? openSource)(installation);
  const writer = connection.writer();
  let filesRead = 0;
  let newestTime = "";
  try {
    let baseVars: string;
    try {
      baseVars = await source.read("base_vars.js");
    } catch (err) {
      const reason =
        err instanceof SourceFileError && err.cause instanceof Error ? err.cause.message : String(err);
      throw new ImportError(`base_vars.js could not be read: ${reason}`, { cause: err });
    }
    const collection = DataCollection.fromBaseVars(baseVars, zone, lastRecord);
    logger.debug(`${collection.inverters.length} inverters in base_vars.js`);

    const { minuteFiles, dayFiles } = selectFiles(await source.list(), lastRecord, zone);
    const files = [...minuteFiles, ...dayFiles];
    logger.debug(`${minuteFiles.length} minute files and ${dayFiles.length} day files selected`);

    let sinceFlush = 0;
    const flush = async () => {
      const points = collection.points(installation.name);
      if (points.length > 0) {
        await writer.write(points);
        for (const p of points)
          if (p.measurement === MEASUREMENT_MIN && p.time > newestTime) newestTime = p.time;
        logger.debug(`${points.length} points written`);
      }
      collection.clear();
      sinceFlush = 0;
    };

    for (const [i, file] of files.entries()) {
      let text: string;
      try {
        text = await source.read(file);
      } catch (err) {
        if (!(err instanceof SourceFileError)) throw err;
        logger.error(err.message);
        continue;
      }
      collection.addFile(text);
      filesRead++;
      sinceFlush++;
      logger.debug(`Read ${file} (${i + 1}/${files.length})`);
      if (sinceFlush >= flushEvery) await flush();
    }
    await flush();
  } finally {
    await source.close().catch(() => undefined);
    await writer.close();
  }
  const newest = newestTime ? DateTime.fromISO(newestTime, { zone: "utc" }) : lastRecord;
  return {
    filesRead,
    pointsWritten: writer.written,
    lastRecord,
    newestRecord: newest > lastRecord ? newest : lastRecord,
  };
}
