import { randomUUID } from "node:crypto";
import {
  buildInstallation,
  emptyInflux,
  ValidationError,
  type InfluxConfig,
  type Installation,
} from "./schema.ts";
import { ConfigStore } from "./store.ts";

/** Old (Python era) variables that describe the installation and InfluxDB. */
export const LEGACY_ENV_VARS = [
  "SOLAR_LOG_NAME",
  "FTP_HOST",
  "FTP_USERNAME",
  "FTP_PASSWORD",
  "FTP_DIRECTORY",
  "DIRECTORY",
  "INFLUXDB_HOST",
  "INFLUXDB_PORT",
  "INFLUXDB_ORG",
  "INFLUXDB_BUCKET",
  "INFLUXDB_TOKEN",
] as const;

export interface MigrationResult {
  store: ConfigStore;
  /** Human-readable messages to log (never contain secrets). */
  notices: string[];
}

const val = (env: NodeJS.ProcessEnv, key: string) => env[key]?.trim() || "";

export function installationFromEnv(env: NodeJS.ProcessEnv): Installation | undefined {
  const name = val(env, "SOLAR_LOG_NAME") || "PV-Anlage";
  const ftpHost = val(env, "FTP_HOST");
  const ftpDirectory = val(env, "FTP_DIRECTORY");
  const directory = val(env, "DIRECTORY");
  let source: unknown;
  if (ftpHost && ftpDirectory) {
    source = {
      type: "ftp",
      host: ftpHost,
      port: 21,
      username: val(env, "FTP_USERNAME"),
      password: env.FTP_PASSWORD ?? "",
      directory: ftpDirectory,
    };
  } else if (directory) {
    source = { type: "local", directory };
  } else return undefined;
  return buildInstallation(
    { name, enabled: true, intervalSeconds: 600, source },
    undefined,
    [],
    randomUUID(),
  );
}

export function influxFromEnv(env: NodeJS.ProcessEnv): InfluxConfig {
  const influx = emptyInflux();
  let host = val(env, "INFLUXDB_HOST");
  if (host) {
    if (!/^https?:\/\//i.test(host)) host = `http://${host}`;
    influx.url = `${host.replace(/\/+$/, "")}:${val(env, "INFLUXDB_PORT") || "8086"}`;
  }
  influx.org = val(env, "INFLUXDB_ORG");
  influx.bucket = val(env, "INFLUXDB_BUCKET");
  influx.token = env.INFLUXDB_TOKEN ?? "";
  return influx;
}

/**
 * Opens the config store. Without a config file, the initial configuration is
 * built once from the legacy env variables; afterwards they are ignored.
 */
export async function openConfig(dataDir: string, env: NodeJS.ProcessEnv): Promise<MigrationResult> {
  const notices: string[] = [];
  if (await ConfigStore.exists(dataDir)) {
    const store = await ConfigStore.load(dataDir);
    const set = LEGACY_ENV_VARS.filter((k) => env[k] !== undefined && env[k] !== "");
    if (set.length > 0) {
      notices.push(
        `Ignoring environment variables ${set.join(", ")}: the configuration in ${store.path} is used. Change settings in the web UI.`,
      );
    }
    return { store, notices };
  }

  const installations: Installation[] = [];
  try {
    const installation = installationFromEnv(env);
    if (installation) {
      installations.push(installation);
      notices.push(`Created installation "${installation.name}" from environment variables.`);
    }
  } catch (err) {
    const detail = err instanceof ValidationError ? JSON.stringify(err.fields) : String(err);
    notices.push(`Could not create an installation from environment variables: ${detail}`);
  }
  const influx = influxFromEnv(env);
  if (influx.url) notices.push(`Took InfluxDB settings (${influx.url}) from environment variables.`);
  const store = await ConfigStore.create(dataDir, { influx, installations });
  notices.push(`Created ${store.path}.`);
  return { store, notices };
}
