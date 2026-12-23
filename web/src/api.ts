/** Typed fetch wrapper for the exporter API. */
export type FieldErrors = Record<string, string>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fields: FieldErrors = {},
  ) {
    super(message);
  }
}

let onUnauthorized: (status: 401 | 503) => void = () => {};
export function setUnauthorizedHandler(fn: (status: 401 | 503) => void): void {
  onUnauthorized = fn;
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; fields?: FieldErrors };
    if ((res.status === 401 || res.status === 503) && path !== "/api/login") onUnauthorized(res.status);
    throw new ApiError(res.status, d.error ?? `HTTP ${res.status}`, d.fields ?? {});
  }
  return data as T;
}

// ---- API types (mirror the server responses) ----

export type PublicSource =
  | { type: "ftp"; host: string; port: number; username: string; directory: string; passwordSet: boolean }
  | { type: "local"; directory: string };

export interface Installation {
  id: string;
  name: string;
  enabled: boolean;
  intervalSeconds: number;
  source: PublicSource;
  warning?: string;
}

export interface InfluxSettings {
  url: string;
  org: string;
  bucket: string;
  tokenSet: boolean;
}

export interface LastRun {
  startedAt: string;
  finishedAt: string;
  result: "success" | "error";
  error: string | null;
  filesRead: number;
  pointsWritten: number;
  lastRecordAt: string | null;
}

export interface ImportStatus {
  id: string;
  name: string;
  enabled: boolean;
  running: boolean;
  lastRun: LastRun | null;
  lastSuccessAt: string | null;
  nextRunAt: string | null;
}

export interface LiveInverter {
  inverter: string;
  group: string;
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
export interface Series {
  inverter: string;
  group: string;
  points: [string, number][];
}
export interface PowerCurve {
  date: string;
  series: Series[];
}
export interface DailyYield {
  days: number;
  total: [string, number][];
  series: Series[];
}

export type TestResult =
  | { ok: true; message: string; baseVarsFound?: boolean; inverters?: number | null }
  | { ok: false; error: string };
