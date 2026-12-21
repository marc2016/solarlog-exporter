import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { InfluxConnection, WRITE_BATCH_SIZE, isInfluxConfigured } from "../src/influx/client.ts";
import { findLastRecord, fluxString, lastRecordQuery } from "../src/influx/lastRecord.ts";
import { toInfluxPoint } from "../src/influx/points.ts";
import type { PointData } from "../src/model.ts";
import { respondError, startInfluxStub, type InfluxStub } from "./influxStub.ts";

const minute: PointData = {
  measurement: "solarlog_min",
  tags: { group: "Süd", inverter: "WR 01", system: "PV-Anlage" },
  time: "2021-03-01T22:55:00Z",
  fields: {
    Eday: { type: "float", value: 50214 },
    Pac: { type: "float", value: 10 },
    temperature: { type: "int", value: 21 },
  },
};

describe("point mapping", () => {
  test("minute point line protocol", () => {
    expect(
      toInfluxPoint(minute).toLineProtocol({
        getDefaultTags: () => ({}),
        convertTime: (d: unknown) => String((d as Date).getTime() / 1000),
      } as never),
    ).toBe(
      "solarlog_min,group=Süd,inverter=WR\\ 01,system=PV-Anlage Eday=50214,Pac=10,temperature=21i 1614639300",
    );
  });

  test("string point", () => {
    const p = toInfluxPoint({
      measurement: "solarlog_min_strings",
      tags: { group: "nogroup", inverter: "WR 01", system: "S", string: "String 1" },
      time: "2021-03-01T22:55:00Z",
      fields: { Pdc: { type: "float", value: 20 }, Udc: { type: "float", value: 30 } },
    });
    expect(p.toLineProtocol()).toMatch(
      /^solarlog_min_strings,group=nogroup,inverter=WR\\ 01,string=String\\ 1,system=S Pdc=20,Udc=30 /,
    );
  });

  test("day point across DST uses local midnight", () => {
    const p = toInfluxPoint({
      measurement: "solarlog_day",
      tags: { group: "nogroup", inverter: "WR 01", system: "S" },
      time: "2023-07-20T22:00:00Z",
      fields: { Eday: { type: "float", value: 32203 }, PacMax: { type: "float", value: 0 } },
    });
    const ns = BigInt(Date.parse("2023-07-20T22:00:00Z")) * 1_000_000n;
    expect(p.toLineProtocol()).toBe(
      `solarlog_day,group=nogroup,inverter=WR\\ 01,system=S Eday=32203,PacMax=0 ${ns}`,
    );
  });
});

describe("InfluxDB access", () => {
  let stub: InfluxStub;
  let conn: InfluxConnection;
  beforeEach(async () => {
    stub = await startInfluxStub();
    conn = new InfluxConnection({ url: stub.url, org: "home", bucket: "solar", token: "tok" }, 5000);
  });
  afterEach(async () => stub.close());

  const noWait = { sleep: async () => {} };

  test("last record found", async () => {
    stub.queryRows = [{ _time: "2021-03-01T13:00:00Z" }];
    const t = await findLastRecord(conn.queryApi(), "solar", "PV-Anlage", "Europe/Berlin", noWait);
    expect(t.toUTC().toISO()).toBe("2021-03-01T13:00:00.000Z");
    const q = JSON.parse(stub.requests[0]!.body).query as string;
    expect(q).toContain('r.system == "PV-Anlage"');
    expect(q).toContain('from(bucket: "solar")');
    expect(stub.requests[0]!.auth).toBe("Token tok");
  });

  test("empty bucket gives 2000-01-01 local", async () => {
    stub.queryRows = [];
    const t = await findLastRecord(conn.queryApi(), "solar", "PV-Anlage", "Europe/Berlin", noWait);
    expect(t.toISO()).toBe("2000-01-01T00:00:00.000+01:00");
  });

  test("query is filtered by system so other installations are ignored", () => {
    expect(lastRecordQuery("solar", "Dach")).toContain('r.system == "Dach"');
    expect(lastRecordQuery("solar", 'x"y')).toContain('r.system == "x\\"y"');
    expect(fluxString("a${b}")).toBe('"a\\${b}"');
  });

  test("retries 3 times, then fails", async () => {
    stub.handlers.set("/api/v2/query", (_r, res) => respondError(res, 500, "boom"));
    const waits: number[] = [];
    const retries: number[] = [];
    await expect(
      findLastRecord(conn.queryApi(), "solar", "S", "Europe/Berlin", {
        sleep: async (ms) => void waits.push(ms),
        onRetry: (a) => retries.push(a),
      }),
    ).rejects.toThrow();
    expect(stub.requests.filter((r) => r.path === "/api/v2/query")).toHaveLength(3);
    expect(waits).toEqual([60_000, 60_000]);
    expect(retries).toEqual([1, 2]);
  });

  test("succeeds on a later try", async () => {
    let calls = 0;
    stub.handlers.set("/api/v2/query", (_r, res) => {
      calls++;
      if (calls < 2) return respondError(res, 503, "starting");
      res.writeHead(200, { "content-type": "text/csv" });
      res.end(",result,table,_time\r\n,_result,0,2022-01-01T00:00:00Z\r\n\r\n");
    });
    const t = await findLastRecord(conn.queryApi(), "solar", "S", "UTC", noWait);
    expect(t.toISO()).toBe("2022-01-01T00:00:00.000Z");
  });

  test("writes in batches of at most 10 000 points", async () => {
    const points = Array.from({ length: 25_000 }, (_, i) => ({
      ...minute,
      time: new Date(Date.UTC(2021, 0, 1) + i * 60_000).toISOString().replace(".000", ""),
    }));
    const writer = conn.writer();
    await writer.write(points);
    await writer.close();
    expect(writer.written).toBe(25_000);
    const lines = stub.writes.map((w) => w.body.split("\n").filter(Boolean).length);
    expect(lines.reduce((a, b) => a + b, 0)).toBe(25_000);
    expect(Math.max(...lines)).toBeLessThanOrEqual(WRITE_BATCH_SIZE);
    expect(stub.writes[0]!.query.get("bucket")).toBe("solar");
    expect(stub.writes[0]!.query.get("precision")).toBe("s");
    expect(stub.writes[0]!.body.split("\n")[0]).toBe(
      "solarlog_min,group=Süd,inverter=WR\\ 01,system=PV-Anlage Eday=50214,Pac=10,temperature=21i 1609459200",
    );
  });

  test("a failed write rejects", async () => {
    stub.handlers.set("/api/v2/write", (_r, res) => respondError(res, 500, "disk full"));
    const writer = conn.writer();
    await expect(writer.write([minute])).rejects.toThrow();
    await writer.close();
    expect(stub.writes).toHaveLength(0);
    expect(stub.requests.filter((r) => r.path === "/api/v2/write")).toHaveLength(1); // no retries
  });

  test("isInfluxConfigured", () => {
    expect(isInfluxConfigured({ url: "http://x", org: "o", bucket: "b", token: "" })).toBe(true);
    expect(isInfluxConfigured({ url: "http://x", org: "", bucket: "b", token: "t" })).toBe(false);
    expect(isInfluxConfigured(undefined)).toBe(false);
  });
});
