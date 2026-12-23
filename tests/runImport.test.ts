import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Installation } from "../src/config/schema.ts";
import { runImport } from "../src/import/runImport.ts";
import { createLogger } from "../src/log.ts";
import { LocalSource } from "../src/source/local.ts";
import { SourceFileError, type Source } from "../src/source/types.ts";
import { ROOT_DIR } from "./helpers.ts";
import { startInfluxStub, type InfluxStub } from "./influxStub.ts";

const logger = createLogger(false, { write: () => true } as never);
const Z = "Europe/Berlin";

function installation(directory: string, name = "PV-Anlage"): Installation {
  return { id: "i1", name, enabled: true, intervalSeconds: 600, source: { type: "local", directory } };
}

const writtenLines = (stub: InfluxStub) => stub.writes.flatMap((w) => w.body.split("\n").filter(Boolean));

describe("runImport", () => {
  let stub: InfluxStub;
  let influx: { url: string; org: string; bucket: string; token: string };
  beforeEach(async () => {
    stub = await startInfluxStub();
    influx = { url: stub.url, org: "home", bucket: "solar", token: "t" };
  });
  afterEach(async () => stub.close());

  test("imports fixture files and reports counts", async () => {
    stub.queryRows = [{ _time: "2021-03-01T13:00:00Z" }];
    const result = await runImport(installation(join(ROOT_DIR, "tests/assets")), influx, { zone: Z, logger });
    // selected: min220102.js (minute) + days.js, days_hist.js, min_day.js; minTEST.js is not a minYYMMDD file
    expect(result.filesRead).toBe(4);
    expect(result.pointsWritten).toBe(writtenLines(stub).length);
    expect(result.pointsWritten).toBeGreaterThan(0);
    expect(result.lastRecord.toUTC().toISO()).toBe("2021-03-01T13:00:00.000Z");
    expect(writtenLines(stub).every((l) => l.includes("system=PV-Anlage"))).toBe(true);
  });

  test("flushes at least every 50 files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sl-import-"));
    copyFileSync(join(ROOT_DIR, "tests/assets/base_vars.js"), join(dir, "base_vars.js"));
    const start = DateTime.fromISO("2021-01-01", { zone: Z });
    for (let d = 0; d < 120; d++) {
      const day = start.plus({ days: d });
      const lines = Array.from({ length: 3 }, (_, i) => {
        const t = day.set({ hour: 12, minute: i * 5 }).toFormat("dd.MM.yy HH:mm:ss");
        return `m[mi++]="${t}|1;2;3;4;5|6;7;8;9;10"`;
      });
      writeFileSync(join(dir, `min${day.toFormat("yyMMdd")}.js`), lines.join("\r\n"));
    }
    stub.queryRows = [];
    const result = await runImport(installation(dir), influx, { zone: Z, logger });
    expect(result.filesRead).toBe(120);
    expect(stub.writes.length).toBe(3); // after 50, 100 and at the end
    expect(result.pointsWritten).toBe(120 * 3 * 2 * 2); // files x lines x inverters x (minute + string)
    // newest minute record: 2021-04-30 12:10 Berlin (CEST)
    expect(result.newestRecord.toUTC().toISO()).toBe("2021-04-30T10:10:00.000Z");
    expect(result.lastRecord.year).toBe(2000);
  });

  test("nothing is written when base_vars.js is missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sl-import-"));
    copyFileSync(join(ROOT_DIR, "tests/assets/days.js"), join(dir, "days.js"));
    await expect(runImport(installation(dir), influx, { zone: Z, logger })).rejects.toThrow(/base_vars\.js/);
    expect(stub.writes).toHaveLength(0);
  });

  test("InfluxDB not configured: no source is contacted", async () => {
    let opened = false;
    await expect(
      runImport(
        installation("/nope"),
        { url: "", org: "", bucket: "", token: "" },
        {
          zone: Z,
          logger,
          openSource: async () => {
            opened = true;
            return new LocalSource("/nope");
          },
        },
      ),
    ).rejects.toThrow("InfluxDB is not configured");
    expect(opened).toBe(false);
    expect(stub.requests).toHaveLength(0);
  });

  test("one unreadable file is skipped, the rest is imported", async () => {
    const real = new LocalSource(join(ROOT_DIR, "tests/assets"));
    const flaky: Source = {
      list: async () => ["base_vars.js", "min210301.js", "days.js"],
      read: async (name) => {
        if (name === "min210301.js") throw new SourceFileError(name, new Error("550 Permission denied"));
        return real.read(name);
      },
      close: async () => {},
    };
    const errors: string[] = [];
    const log = createLogger(false, { write: (s: string) => (errors.push(s), true) } as never);
    stub.queryRows = [];
    const result = await runImport(installation("/x"), influx, {
      zone: Z,
      logger: log,
      openSource: async () => flaky,
    });
    expect(result.filesRead).toBe(1);
    expect(result.pointsWritten).toBeGreaterThan(0);
    expect(errors.join("")).toContain("min210301.js");
  });
});

describe("abortable retry wait", () => {
  test("shutdown cuts the retry wait short", async () => {
    const stub = await startInfluxStub();
    try {
      stub.handlers.set("/api/v2/query", (_r, res) => {
        res.writeHead(500);
        res.end("{}");
      });
      const ac = new AbortController();
      const started = Date.now();
      const run = runImport(
        installation("/x"),
        { url: stub.url, org: "o", bucket: "b", token: "" },
        { zone: Z, logger, signal: ac.signal },
      );
      setTimeout(() => ac.abort(), 200);
      await expect(run).rejects.toThrow(/shutting down/);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await stub.close();
    }
  });
});
