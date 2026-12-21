import type { Page, Route } from "@playwright/test";

/** In-browser stub of the exporter API, so UI tests control every response. */
export interface FakeInstallation {
  id: string;
  name: string;
  enabled: boolean;
  intervalSeconds: number;
  source: Record<string, unknown>;
}

type Handler = (route: Route, body: unknown) => unknown | Promise<unknown>;

export class FakeApi {
  installations: FakeInstallation[] = [];
  influx = { url: "http://influxdb:8086", org: "home", bucket: "solar", tokenSet: true };
  status: Record<string, unknown> = {};
  live: Record<string, unknown> = {};
  power: Record<string, unknown> = {};
  yieldData: Record<string, unknown> = {};
  calls: { method: string; path: string; body: unknown }[] = [];
  private overrides = new Map<string, Handler>();

  /** Replace the answer for "METHOD /path" (path without query). */
  on(key: string, handler: Handler): void {
    this.overrides.set(key, handler);
  }

  addInstallation(i: Partial<FakeInstallation> & { name: string }): FakeInstallation {
    const inst: FakeInstallation = {
      id: i.id ?? `id-${this.installations.length + 1}`,
      enabled: true,
      intervalSeconds: 600,
      source: {
        type: "ftp",
        host: "192.168.1.10",
        port: 21,
        username: "solar",
        directory: "/",
        passwordSet: true,
      },
      ...i,
    };
    this.installations.push(inst);
    this.status[inst.id] = {
      id: inst.id,
      name: inst.name,
      enabled: inst.enabled,
      running: false,
      lastRun: null,
      lastSuccessAt: null,
      nextRunAt: new Date(Date.now() + 300_000).toISOString(),
    };
    this.live[inst.id] = { dataTime: null, totalPac: 0, totalEday: 0, inverters: [] };
    return inst;
  }

  count(method: string, path: string): number {
    return this.calls.filter((c) => c.method === method && c.path === path).length;
  }

  async install(page: Page): Promise<void> {
    await page.route("**/api/**", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const method = req.method();
      const path = url.pathname;
      let body: unknown = undefined;
      try {
        body = req.postDataJSON();
      } catch {
        body = undefined;
      }
      this.calls.push({ method, path, body });
      const override = this.overrides.get(`${method} ${path}`);
      if (override) {
        const result = await override(route, body);
        if (result !== undefined) await route.fulfill({ json: result });
        return;
      }
      const result = this.handle(method, path, url, body);
      if (result === undefined) await route.fulfill({ status: 404, json: { error: "Nicht gefunden" } });
      else if (result === null) await route.fulfill({ status: 204 });
      else await route.fulfill({ json: result });
    });
  }

  private handle(method: string, path: string, url: URL, body: unknown): unknown {
    if (path === "/api/session") return { authenticated: true, timezone: "Europe/Berlin" };
    if (path === "/api/logout") return null;
    if (path === "/api/status") return this.status;
    if (path === "/api/influx") {
      if (method === "PUT") {
        const b = body as Record<string, string | undefined>;
        this.influx = {
          url: b.url ?? "",
          org: b.org ?? "",
          bucket: b.bucket ?? "",
          tokenSet: b.token === undefined ? this.influx.tokenSet : b.token !== "",
        };
      }
      return this.influx;
    }
    if (path === "/api/installations") {
      if (method === "POST") {
        const b = body as FakeInstallation;
        return this.addInstallation({ name: b.name, enabled: b.enabled, source: b.source });
      }
      return this.installations;
    }
    const m = /^\/api\/installations\/([^/]+)(?:\/(\w+))?$/.exec(path);
    if (!m) return undefined;
    const [, id, sub] = m as unknown as [string, string, string | undefined];
    const inst = this.installations.find((i) => i.id === id);
    if (!inst) return undefined;
    switch (sub) {
      case undefined:
        if (method === "DELETE") {
          this.installations = this.installations.filter((i) => i.id !== id);
          return null;
        }
        if (method === "PUT") Object.assign(inst, { name: (body as { name: string }).name });
        return inst;
      case "status":
        return this.status[id];
      case "live":
        return this.live[id];
      case "power":
        return (
          this.power[`${id}|${url.searchParams.get("date")}`] ?? {
            date: url.searchParams.get("date"),
            series: [],
          }
        );
      case "yield":
        return this.yieldData[id] ?? { days: 30, total: [], series: [] };
      default:
        return undefined;
    }
  }
}

/** Today's date (yyyy-MM-dd) in Europe/Berlin. */
export const todayBerlin = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
