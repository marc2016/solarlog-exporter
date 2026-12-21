import { DateTime } from "luxon";
import type { InfluxConfig } from "../config/schema.ts";
import { MEASUREMENT_DAY, MEASUREMENT_MIN } from "../model.ts";
import { InfluxConnection } from "./client.ts";
import { fluxString } from "./lastRecord.ts";

export interface InverterKey {
  inverter: string;
  group: string;
}
export interface LiveInverter extends InverterKey {
  time: string;
  pac: number;
  eday: number;
  temperature: number;
}
export interface LiveValues {
  dataTime: string | null;
  totalPac: number;
  totalEday: number;
  inverters: LiveInverter[];
}
export interface Series<T> extends InverterKey {
  points: [string, T][];
}
export interface PowerCurve {
  date: string;
  series: Series<number>[];
}
export interface DailyYield {
  days: number;
  total: [string, number][];
  series: Series<number>[];
}

type Row = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0)) || 0;
const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const byKey = (a: InverterKey, b: InverterKey) =>
  a.group.localeCompare(b.group) || a.inverter.localeCompare(b.inverter);
const keyOf = (r: Row) => `${str(r.group)}\u0000${str(r.inverter)}`;

/** Read-only queries for the web UI (specs/live-data), cached for 60 s. */
export class LiveData {
  private readonly cache = new Map<string, { expires: number; value: Promise<unknown>; system: string }>();

  constructor(
    private readonly zone: string,
    private readonly cacheMs = 60_000,
    private readonly now: () => DateTime = () => DateTime.now(),
  ) {}

  /** Drops cached answers for one installation, e.g. after an import wrote new data. */
  invalidate(system: string): void {
    for (const [k, v] of this.cache) if (v.system === system) this.cache.delete(k);
  }

  private cached<T>(key: string, system: string, load: () => Promise<T>): Promise<T> {
    const t = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.expires > t) return hit.value as Promise<T>;
    const value = load();
    this.cache.set(key, { expires: t + this.cacheMs, value, system });
    value.catch(() => this.cache.delete(key)); // do not cache failures
    if (this.cache.size > 500) for (const [k, v] of this.cache) if (v.expires <= t) this.cache.delete(k);
    return value;
  }

  private rows(influx: InfluxConfig, query: string): Promise<Row[]> {
    return new InfluxConnection(influx, 15_000).queryApi().collectRows<Row>(query);
  }

  private base(influx: InfluxConfig) {
    return `${influx.url}|${influx.org}|${influx.bucket}`;
  }

  live(influx: InfluxConfig, system: string): Promise<LiveValues> {
    return this.cached(`${this.base(influx)}|live|${system}`, system, async () => {
      const rows = await this.rows(
        influx,
        `from(bucket: ${fluxString(influx.bucket)})
  |> range(start: -24h)
  |> filter(fn: (r) => r._measurement == ${fluxString(MEASUREMENT_MIN)} and r.system == ${fluxString(system)})
  |> filter(fn: (r) => r._field == "Pac" or r._field == "Eday" or r._field == "temperature")
  |> last()
  |> keep(columns: ["_time", "_field", "_value", "inverter", "group"])`,
      );
      const map = new Map<string, LiveInverter>();
      for (const r of rows) {
        const k = keyOf(r);
        const entry = map.get(k) ?? {
          inverter: str(r.inverter),
          group: str(r.group),
          time: "",
          pac: 0,
          eday: 0,
          temperature: 0,
        };
        const time = str(r._time);
        if (time > entry.time) entry.time = time;
        if (r._field === "Pac") entry.pac = num(r._value);
        else if (r._field === "Eday") entry.eday = num(r._value);
        else if (r._field === "temperature") entry.temperature = num(r._value);
        map.set(k, entry);
      }
      const inverters = [...map.values()]
        .map((i) => ({ ...i, time: DateTime.fromISO(i.time, { zone: "utc" }).toISO()! }))
        .sort(byKey);
      const dataTime = inverters.reduce<string | null>(
        (max, i) => (max === null || i.time > max ? i.time : max),
        null,
      );
      return {
        dataTime,
        totalPac: inverters.reduce((s, i) => s + i.pac, 0),
        totalEday: inverters.reduce((s, i) => s + i.eday, 0),
        inverters,
      };
    });
  }

  /** Local day bounds; `date` is yyyy-MM-dd or undefined for today. Returns null for an invalid date. */
  dayBounds(date: string | undefined): { date: string; start: DateTime; stop: DateTime } | null {
    const day =
      date === undefined
        ? this.now().setZone(this.zone).startOf("day")
        : DateTime.fromFormat(date, "yyyy-MM-dd", { zone: this.zone });
    if (!day.isValid) return null;
    const start = day.startOf("day");
    return { date: start.toISODate()!, start, stop: start.plus({ days: 1 }).startOf("day") };
  }

  power(influx: InfluxConfig, system: string, date: string | undefined): Promise<PowerCurve> | null {
    const bounds = this.dayBounds(date);
    if (!bounds) return null;
    return this.cached(`${this.base(influx)}|power|${system}|${bounds.date}`, system, async () => {
      const rows = await this.rows(
        influx,
        `from(bucket: ${fluxString(influx.bucket)})
  |> range(start: ${bounds.start.toUTC().toISO()}, stop: ${bounds.stop.toUTC().toISO()})
  |> filter(fn: (r) => r._measurement == ${fluxString(MEASUREMENT_MIN)} and r.system == ${fluxString(system)} and r._field == "Pac")
  |> aggregateWindow(every: 10m, fn: mean, createEmpty: false, timeSrc: "_start")
  |> keep(columns: ["_time", "_value", "inverter", "group"])`,
      );
      return {
        date: bounds.date,
        series: groupSeries(rows, (r) => [
          DateTime.fromISO(str(r._time), { zone: "utc" }).toISO()!,
          num(r._value),
        ]),
      };
    });
  }

  yield(influx: InfluxConfig, system: string, days: number): Promise<DailyYield> {
    const today = this.now().setZone(this.zone).startOf("day");
    const start = today.minus({ days: days - 1 });
    return this.cached(
      `${this.base(influx)}|yield|${system}|${days}|${today.toISODate()}`,
      system,
      async () => {
        const rows = await this.rows(
          influx,
          `from(bucket: ${fluxString(influx.bucket)})
  |> range(start: ${start.toUTC().toISO()})
  |> filter(fn: (r) => r._measurement == ${fluxString(MEASUREMENT_DAY)} and r.system == ${fluxString(system)} and r._field == "Eday")
  |> keep(columns: ["_time", "_value", "inverter", "group"])`,
        );
        const localDate = (r: Row) =>
          DateTime.fromISO(str(r._time), { zone: "utc" }).setZone(this.zone).toISODate()!;
        const series = groupSeries(rows, (r) => [localDate(r), num(r._value)]);
        const totals = new Map<string, number>();
        for (const s of series) for (const [d, v] of s.points) totals.set(d, (totals.get(d) ?? 0) + v);
        const total = [...totals.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
        return { days, total, series };
      },
    );
  }
}

function groupSeries(rows: Row[], point: (r: Row) => [string, number]): Series<number>[] {
  const map = new Map<string, Series<number>>();
  for (const r of rows) {
    const k = keyOf(r);
    const s = map.get(k) ?? { inverter: str(r.inverter), group: str(r.group), points: [] };
    s.points.push(point(r));
    map.set(k, s);
  }
  for (const s of map.values()) s.points.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return [...map.values()].sort(byKey);
}
