import type { InfluxConfig, Installation } from "../config/schema.ts";
import type { ConfigStore } from "../config/store.ts";
import type { Logger } from "../log.ts";
import type { ImportResult } from "./runImport.ts";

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

export type RunImport = (
  installation: Installation,
  influx: InfluxConfig,
  logger: Logger,
  signal: AbortSignal,
) => Promise<ImportResult>;

interface Job {
  installation: Installation;
  timer: NodeJS.Timeout | null;
  running: Promise<void> | null;
  lastRun: LastRun | null;
  lastSuccessAt: string | null;
  nextRunAt: number | null;
  lastFinishedAt: number | null;
}

export type TriggerResult = "started" | "busy" | "unknown";

const iso = (ms: number) => new Date(ms).toISOString();
const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** One polling loop per installation; see specs/import-scheduling. */
export class Scheduler {
  private readonly jobs = new Map<string, Job>();
  private stopped = false;
  /** Aborted on stop(): cuts retry waits short so shutdown is not delayed by them. */
  private readonly abort = new AbortController();
  private readonly unsubscribe: (() => void)[] = [];

  constructor(
    private readonly store: ConfigStore,
    private readonly runImport: RunImport,
    private readonly logger: Logger,
  ) {}

  start(): void {
    for (const installation of this.store.installations) this.add(installation);
    const on = <E extends "installationAdded" | "installationUpdated" | "installationRemoved">(
      event: E,
      fn: (...args: never[]) => void,
    ) => {
      this.store.on(event, fn as never);
      this.unsubscribe.push(() => this.store.off(event, fn as never));
    };
    on("installationAdded", (i: Installation) => this.add(i));
    on("installationUpdated", (i: Installation, prev: Installation) => this.update(i, prev));
    on("installationRemoved", (i: Installation) => this.remove(i.id));
  }

  status(id: string): ImportStatus | undefined {
    const job = this.jobs.get(id);
    return job ? this.toStatus(job) : undefined;
  }

  allStatus(): ImportStatus[] {
    return [...this.jobs.values()].map((j) => this.toStatus(j));
  }

  isRunning(id: string): boolean {
    return Boolean(this.jobs.get(id)?.running);
  }

  /** Manual import; also works for disabled installations. */
  trigger(id: string): TriggerResult {
    const job = this.jobs.get(id);
    if (!job) return "unknown";
    if (job.running) return "busy";
    void this.run(job);
    return "started";
  }

  /** Resolves when the given installation's running import (if any) has finished. */
  async idle(id: string): Promise<void> {
    await this.jobs.get(id)?.running;
  }

  /** Stops scheduling and waits up to `timeoutMs` for running imports. Returns true if all finished. */
  async stop(timeoutMs = 30_000): Promise<boolean> {
    this.stopped = true;
    this.abort.abort();
    for (const off of this.unsubscribe.splice(0)) off();
    for (const job of this.jobs.values()) this.clearTimer(job);
    const running = [...this.jobs.values()].map((j) => j.running).filter(Boolean);
    if (running.length === 0) return true;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<false>((r) => (timer = setTimeout(() => r(false), timeoutMs)));
    const result = await Promise.race([Promise.all(running).then(() => true as const), timeout]);
    clearTimeout(timer);
    return result;
  }

  private add(installation: Installation): void {
    const job: Job = {
      installation,
      timer: null,
      running: null,
      lastRun: null,
      lastSuccessAt: null,
      nextRunAt: null,
      lastFinishedAt: null,
    };
    this.jobs.set(installation.id, job);
    if (installation.enabled && !this.stopped) void this.run(job);
  }

  private update(installation: Installation, previous: Installation): void {
    const job = this.jobs.get(installation.id);
    if (!job) return this.add(installation);
    job.installation = installation;
    if (job.running || this.stopped) return; // rescheduled with the new settings when the run ends
    if (!installation.enabled) return this.clearTimer(job);
    if (!previous.enabled || job.lastFinishedAt === null) return void this.run(job);
    this.schedule(job, job.lastFinishedAt + installation.intervalSeconds * 1000);
  }

  private remove(id: string): void {
    const job = this.jobs.get(id);
    if (!job) return;
    this.clearTimer(job);
    this.jobs.delete(id); // a running import finishes but is not rescheduled
  }

  private clearTimer(job: Job): void {
    if (job.timer) clearTimeout(job.timer);
    job.timer = null;
    job.nextRunAt = null;
  }

  private schedule(job: Job, dueAt: number): void {
    this.clearTimer(job);
    if (this.stopped || !job.installation.enabled || this.jobs.get(job.installation.id) !== job) return;
    job.nextRunAt = Math.max(dueAt, Date.now());
    job.timer = setTimeout(() => void this.run(job), Math.max(0, dueAt - Date.now()));
  }

  private run(job: Job): Promise<void> {
    if (job.running) return job.running;
    this.clearTimer(job);
    const installation = job.installation;
    const log = this.logger.child({ installation: installation.name });
    const startedAt = Date.now();
    job.running = (async () => {
      let lastRun: LastRun;
      try {
        const result = await this.runImport(installation, this.store.influx, log, this.abort.signal);
        lastRun = {
          startedAt: iso(startedAt),
          finishedAt: iso(Date.now()),
          result: "success",
          error: null,
          filesRead: result.filesRead,
          pointsWritten: result.pointsWritten,
          lastRecordAt: result.newestRecord.toUTC().toISO(),
        };
        job.lastSuccessAt = lastRun.finishedAt;
        log.info(`Import finished: ${result.filesRead} files read, ${result.pointsWritten} points written`);
      } catch (err) {
        lastRun = {
          startedAt: iso(startedAt),
          finishedAt: iso(Date.now()),
          result: "error",
          error: errorMessage(err),
          filesRead: 0,
          pointsWritten: 0,
          lastRecordAt: null,
        };
        log.error(`Import failed: ${lastRun.error}`);
      }
      job.lastRun = lastRun;
      job.lastFinishedAt = Date.now();
      job.running = null;
      this.schedule(job, job.lastFinishedAt + job.installation.intervalSeconds * 1000);
    })();
    return job.running;
  }

  private toStatus(job: Job): ImportStatus {
    return {
      id: job.installation.id,
      name: job.installation.name,
      enabled: job.installation.enabled,
      running: Boolean(job.running),
      lastRun: job.lastRun ? { ...job.lastRun } : null,
      lastSuccessAt: job.lastSuccessAt,
      nextRunAt: job.nextRunAt === null ? null : iso(job.nextRunAt),
    };
  }
}
