import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { constants } from "node:fs";
import { access, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  buildInflux,
  buildInstallation,
  emptyInflux,
  parseStoredConfig,
  type InfluxConfig,
  type Installation,
  type StoredConfig,
} from "./schema.ts";

export const CONFIG_FILE = "config.json";

export class ConfigFileError extends Error {
  override name = "ConfigFileError";
}

export interface ConfigEvents {
  installationAdded: [Installation];
  installationUpdated: [Installation, Installation]; // (new, previous)
  installationRemoved: [Installation];
  influxUpdated: [InfluxConfig];
}

/**
 * Persistent configuration in `<dataDir>/config.json`. Writes are atomic
 * (temp file + fsync + rename, mode 0600) and serialised through one queue.
 */
export class ConfigStore extends EventEmitter<ConfigEvents> {
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly path: string,
    private config: StoredConfig,
  ) {
    super();
  }

  static async exists(dataDir: string): Promise<boolean> {
    try {
      await access(join(dataDir, CONFIG_FILE), constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  /** Loads an existing config file. Invalid files are never overwritten. */
  static async load(dataDir: string): Promise<ConfigStore> {
    const path = join(dataDir, CONFIG_FILE);
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path, "utf8"));
    } catch (err) {
      throw new ConfigFileError(`Cannot read ${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      return new ConfigStore(path, parseStoredConfig(raw));
    } catch (err) {
      throw new ConfigFileError(`Invalid ${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Creates a new config file with the given initial content. */
  static async create(
    dataDir: string,
    initial?: Partial<Omit<StoredConfig, "version">>,
  ): Promise<ConfigStore> {
    await mkdir(dataDir, { recursive: true });
    const store = new ConfigStore(join(dataDir, CONFIG_FILE), {
      version: 1,
      influx: initial?.influx ?? emptyInflux(),
      installations: initial?.installations ?? [],
    });
    await store.enqueue(() => store.persist(store.config));
    return store;
  }

  get influx(): InfluxConfig {
    return { ...this.config.influx };
  }

  get installations(): Installation[] {
    return this.config.installations.map((i) => structuredClone(i));
  }

  getInstallation(id: string): Installation | undefined {
    const i = this.config.installations.find((x) => x.id === id);
    return i ? structuredClone(i) : undefined;
  }

  createInstallation(input: unknown): Promise<Installation> {
    return this.enqueue(async () => {
      const installation = buildInstallation(input, undefined, this.config.installations, randomUUID());
      await this.commit({ ...this.config, installations: [...this.config.installations, installation] });
      this.emit("installationAdded", structuredClone(installation));
      return structuredClone(installation);
    });
  }

  /** Returns undefined for an unknown id. */
  updateInstallation(
    id: string,
    input: unknown,
  ): Promise<{ installation: Installation; previous: Installation } | undefined> {
    return this.enqueue(async () => {
      const previous = this.config.installations.find((x) => x.id === id);
      if (!previous) return undefined;
      const others = this.config.installations.filter((x) => x.id !== id);
      const installation = buildInstallation(input, previous, others, id);
      await this.commit({
        ...this.config,
        installations: this.config.installations.map((x) => (x.id === id ? installation : x)),
      });
      this.emit("installationUpdated", structuredClone(installation), structuredClone(previous));
      return { installation: structuredClone(installation), previous: structuredClone(previous) };
    });
  }

  /** Returns false for an unknown id. */
  deleteInstallation(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const removed = this.config.installations.find((x) => x.id === id);
      if (!removed) return false;
      await this.commit({
        ...this.config,
        installations: this.config.installations.filter((x) => x.id !== id),
      });
      this.emit("installationRemoved", structuredClone(removed));
      return true;
    });
  }

  setInflux(input: unknown): Promise<InfluxConfig> {
    return this.enqueue(async () => {
      const influx = buildInflux(input, this.config.influx);
      await this.commit({ ...this.config, influx });
      this.emit("influxUpdated", { ...influx });
      return { ...influx };
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async commit(next: StoredConfig): Promise<void> {
    await this.persist(next);
    this.config = next;
  }

  private async persist(config: StoredConfig): Promise<void> {
    const tmp = `${this.path}.${process.pid}.${Date.now()}.tmp`;
    const handle = await open(tmp, "w", 0o600);
    try {
      await handle.writeFile(JSON.stringify(config, null, 2) + "\n", "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(tmp, this.path);
    } catch (err) {
      await unlink(tmp).catch(() => undefined);
      throw err;
    }
  }
}
