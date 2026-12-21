import type { QueryApi } from "@influxdata/influxdb-client";
import { DateTime } from "luxon";
import { MEASUREMENT_MIN } from "../model.ts";

/** Escapes a value for use inside a Flux string literal. */
export function fluxString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$\{/g, "\\${")}"`;
}

export function lastRecordQuery(bucket: string, system: string): string {
  return `from(bucket: ${fluxString(bucket)})
  |> range(start: 0)
  |> filter(fn: (r) => r._measurement == ${fluxString(MEASUREMENT_MIN)} and r.system == ${fluxString(system)} and r._field == "Pac")
  |> last()
  |> group()
  |> sort(columns: ["_time"], desc: true)
  |> limit(n: 1)
  |> keep(columns: ["_time"])`;
}

export interface RetryOptions {
  tries?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (attempt: number, error: unknown) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Newest solarlog_min point of `system`, or 2000-01-01 in `zone` when there is none.
 * Tries up to 3 times, 60 s apart.
 */
export async function findLastRecord(
  queryApi: QueryApi,
  bucket: string,
  system: string,
  zone: string,
  { tries = 3, delayMs = 60_000, sleep = defaultSleep, onRetry }: RetryOptions = {},
): Promise<DateTime> {
  const query = lastRecordQuery(bucket, system);
  for (let attempt = 1; ; attempt++) {
    try {
      const rows = await queryApi.collectRows<{ _time?: string }>(query);
      const time = rows[0]?._time;
      if (time) {
        const dt = DateTime.fromISO(time, { zone: "utc" });
        if (dt.isValid) return dt;
      }
      return DateTime.fromObject({ year: 2000, month: 1, day: 1 }, { zone });
    } catch (err) {
      if (attempt >= tries) throw err;
      onRetry?.(attempt, err);
      await sleep(delayMs);
    }
  }
}
