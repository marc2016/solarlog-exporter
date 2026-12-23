import { InfluxDB, type QueryApi, type WriteApi } from "@influxdata/influxdb-client";
import type { PointData } from "../model.ts";
import { toInfluxPoint } from "./points.ts";

export interface InfluxSettings {
  url: string;
  org: string;
  bucket: string;
  token: string;
}

export const WRITE_BATCH_SIZE = 10_000;

export class InfluxNotConfiguredError extends Error {
  override name = "InfluxNotConfiguredError";
  constructor() {
    super("InfluxDB is not configured");
  }
}

export function isInfluxConfigured(s: Partial<InfluxSettings> | undefined): s is InfluxSettings {
  return Boolean(s?.url && s.org && s.bucket);
}

/** Thin wrapper around the official client, created per import from the current settings. */
export class InfluxConnection {
  readonly client: InfluxDB;

  constructor(
    readonly settings: InfluxSettings,
    timeoutMs = 30_000,
  ) {
    this.client = new InfluxDB({ url: settings.url, token: settings.token || undefined, timeout: timeoutMs });
  }

  queryApi(): QueryApi {
    return this.client.getQueryApi(this.settings.org);
  }

  writer(): PointWriter {
    return new PointWriter(
      this.client.getWriteApi(this.settings.org, this.settings.bucket, "s", {
        // PointWriter decides when to send: the client must never send on its own.
        batchSize: WRITE_BATCH_SIZE + 1,
        flushInterval: 0,
        maxRetries: 0,
        maxBufferLines: WRITE_BATCH_SIZE + 1,
      }),
    );
  }
}

/** Writes points in requests of at most WRITE_BATCH_SIZE points; failures reject. */
export class PointWriter {
  written = 0;

  constructor(private readonly api: WriteApi) {}

  async write(points: PointData[]): Promise<void> {
    for (let i = 0; i < points.length; i += WRITE_BATCH_SIZE) {
      const chunk = points.slice(i, i + WRITE_BATCH_SIZE);
      this.api.writePoints(chunk.map(toInfluxPoint));
      await this.api.flush();
      this.written += chunk.length;
    }
  }

  async close(): Promise<void> {
    try {
      await this.api.close();
    } catch {
      // nothing buffered that we still care about
    }
  }
}
