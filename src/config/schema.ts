/**
 * Stored configuration: installations and the shared InfluxDB connection,
 * with validation that reports errors per field (messages in German for the UI).
 */
export interface FtpSourceConfig {
  type: "ftp";
  host: string;
  port: number;
  username: string;
  password: string;
  directory: string;
}
export interface LocalSourceConfig {
  type: "local";
  directory: string;
}
export type SourceConfig = FtpSourceConfig | LocalSourceConfig;

export interface Installation {
  id: string;
  name: string;
  enabled: boolean;
  intervalSeconds: number;
  source: SourceConfig;
}

export interface InfluxConfig {
  url: string;
  org: string;
  bucket: string;
  token: string;
}

export interface StoredConfig {
  version: 1;
  influx: InfluxConfig;
  installations: Installation[];
}

export const DEFAULT_INTERVAL = 600;
export const MIN_INTERVAL = 60;
export const MAX_INTERVAL = 86_400;
export const MAX_NAME_LENGTH = 64;

export const emptyInflux = (): InfluxConfig => ({ url: "", org: "", bucket: "", token: "" });

export type FieldErrors = Record<string, string>;

export class ValidationError extends Error {
  override name = "ValidationError";
  constructor(readonly fields: FieldErrors) {
    super(
      `Invalid input: ${Object.entries(fields)
        .map(([k, v]) => `${k}: ${v}`)
        .join("; ")}`,
    );
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** Input for creating/updating an installation. Secrets: undefined = keep, "" = clear. */
export interface InstallationInput {
  name?: unknown;
  enabled?: unknown;
  intervalSeconds?: unknown;
  source?: unknown;
}

/**
 * Validates `input` and merges it over `existing` (for updates). `others` are the
 * other installations, for the unique-name check.
 */
export function buildInstallation(
  input: unknown,
  existing: Installation | undefined,
  others: Installation[],
  id: string,
): Installation {
  const errors: FieldErrors = {};
  const data = isObject(input) ? input : {};
  if (!isObject(input)) errors._ = "Ungültige Daten";

  // name
  const nameRaw = data.name === undefined ? existing?.name : str(data.name);
  const name = (nameRaw ?? "").trim();
  if (!name) errors.name = "Name ist erforderlich";
  else if (name.length > MAX_NAME_LENGTH)
    errors.name = `Name darf höchstens ${MAX_NAME_LENGTH} Zeichen haben`;
  else if (others.some((o) => o.name.toLowerCase() === name.toLowerCase()))
    errors.name = "Name wird bereits verwendet";

  // enabled
  let enabled = existing?.enabled ?? true;
  if (data.enabled !== undefined) {
    if (typeof data.enabled !== "boolean") errors.enabled = "Muss ja oder nein sein";
    else enabled = data.enabled;
  }

  // interval
  let intervalSeconds = existing?.intervalSeconds ?? DEFAULT_INTERVAL;
  if (data.intervalSeconds !== undefined && data.intervalSeconds !== null && data.intervalSeconds !== "") {
    const n = typeof data.intervalSeconds === "string" ? Number(data.intervalSeconds) : data.intervalSeconds;
    if (typeof n !== "number" || !Number.isInteger(n) || n < MIN_INTERVAL || n > MAX_INTERVAL) {
      errors.intervalSeconds = `Intervall muss eine ganze Zahl zwischen ${MIN_INTERVAL} und ${MAX_INTERVAL} Sekunden sein`;
    } else intervalSeconds = n;
  }

  const source = buildSource(data.source, existing?.source, errors);

  if (Object.keys(errors).length > 0) throw new ValidationError(errors);
  return { id, name, enabled, intervalSeconds, source: source! };
}

function buildSource(
  input: unknown,
  existing: SourceConfig | undefined,
  errors: FieldErrors,
): SourceConfig | undefined {
  if (input === undefined && existing) return existing;
  if (!isObject(input)) {
    errors["source.type"] = "Quelle ist erforderlich";
    return undefined;
  }
  const type = input.type ?? existing?.type;
  const prevFtp = existing?.type === "ftp" ? existing : undefined;
  const pick = (key: string, prev: string | undefined): string => {
    const v = input[key];
    if (v === undefined) return prev ?? "";
    if (typeof v !== "string") {
      errors[`source.${key}`] = "Muss Text sein";
      return "";
    }
    return v;
  };

  if (type === "local") {
    const directory = pick("directory", existing?.directory).trim();
    if (!directory) errors["source.directory"] = "Verzeichnis ist erforderlich";
    return { type: "local", directory };
  }
  if (type === "ftp") {
    const host = pick("host", prevFtp?.host).trim();
    if (!host) errors["source.host"] = "Host ist erforderlich";
    else if (/[\s/]/.test(host))
      errors["source.host"] = "Host ohne Protokoll und Pfad angeben, z. B. 192.168.1.10";
    let port = prevFtp?.port ?? 21;
    if (input.port !== undefined && input.port !== null && input.port !== "") {
      const n = typeof input.port === "string" ? Number(input.port) : input.port;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 65535)
        errors["source.port"] = "Port muss zwischen 1 und 65535 liegen";
      else port = n;
    }
    const username = pick("username", prevFtp?.username).trim();
    // Secret: undefined keeps the stored value, "" clears it.
    const password = pick("password", prevFtp?.password);
    const directory = pick("directory", prevFtp?.directory ?? "/").trim() || "/";
    return { type: "ftp", host, port, username, password, directory };
  }
  errors["source.type"] = "Quelle muss ftp oder local sein";
  return undefined;
}

/** Validates InfluxDB settings; the token is kept when omitted. */
export function buildInflux(input: unknown, existing: InfluxConfig): InfluxConfig {
  const errors: FieldErrors = {};
  const data = isObject(input) ? input : {};
  if (!isObject(input)) errors._ = "Ungültige Daten";
  const field = (key: keyof InfluxConfig): string => {
    const v = data[key];
    if (v === undefined) return existing[key];
    if (typeof v !== "string") {
      errors[key] = "Muss Text sein";
      return "";
    }
    return key === "token" ? v : v.trim();
  };
  const url = field("url").replace(/\/+$/, "");
  const org = field("org");
  const bucket = field("bucket");
  const token = field("token");
  if (!url) errors.url = "URL ist erforderlich";
  else if (!isHttpUrl(url))
    errors.url = "URL muss mit http:// oder https:// beginnen, z. B. http://influxdb:8086";
  if (!org) errors.org = "Organisation ist erforderlich";
  if (!bucket) errors.bucket = "Bucket ist erforderlich";
  if (Object.keys(errors).length > 0) throw new ValidationError(errors);
  return { url, org, bucket, token };
}

export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname);
  } catch {
    return false;
  }
}

/** Strict check of a loaded config file. Throws with a description of the first problem. */
export function parseStoredConfig(raw: unknown): StoredConfig {
  if (!isObject(raw)) throw new Error("config must be a JSON object");
  if (raw.version !== 1) throw new Error(`unsupported config version ${JSON.stringify(raw.version)}`);
  const influxRaw = isObject(raw.influx) ? raw.influx : null;
  if (!influxRaw) throw new Error("influx section missing");
  const influx = emptyInflux();
  for (const k of Object.keys(influx) as (keyof InfluxConfig)[]) {
    const v = influxRaw[k];
    if (v !== undefined && typeof v !== "string") throw new Error(`influx.${k} must be a string`);
    influx[k] = v ?? "";
  }
  if (!Array.isArray(raw.installations)) throw new Error("installations must be an array");
  const installations: Installation[] = [];
  raw.installations.forEach((entry, i) => {
    if (!isObject(entry) || typeof entry.id !== "string" || !entry.id)
      throw new Error(`installations[${i}].id missing`);
    try {
      installations.push(buildInstallation(entry, undefined, installations, entry.id));
    } catch (err) {
      const detail = err instanceof ValidationError ? JSON.stringify(err.fields) : String(err);
      throw new Error(`installations[${i}] is invalid: ${detail}`, { cause: err });
    }
  });
  return { version: 1, influx, installations };
}
