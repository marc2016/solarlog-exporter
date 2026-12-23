import { Link } from "react-router-dom";
import { api, type ImportStatus, type InfluxSettings, type Installation, type LiveValues } from "../api.ts";
import { Notice } from "../components/Field.tsx";
import { AlertIcon, PlusIcon } from "../components/Icons.tsx";
import { StatusBadge } from "../components/StatusBadge.tsx";
import {
  formatDateTime,
  formatEnergy,
  formatInterval,
  formatNumber,
  formatPower,
  formatRelative,
} from "../format.ts";
import { usePolling } from "../hooks.ts";

interface OverviewData {
  installations: Installation[];
  status: Record<string, ImportStatus>;
  influx: InfluxSettings;
  live: Record<string, LiveValues | { error: string }>;
}

export const influxReady = (i: InfluxSettings) => Boolean(i.url && i.org && i.bucket);

async function loadOverview(): Promise<OverviewData> {
  const [installations, status, influx] = await Promise.all([
    api<Installation[]>("GET", "/api/installations"),
    api<Record<string, ImportStatus>>("GET", "/api/status"),
    api<InfluxSettings>("GET", "/api/influx"),
  ]);
  const live: OverviewData["live"] = {};
  if (influxReady(influx)) {
    await Promise.all(
      installations.map(async (inst) => {
        try {
          live[inst.id] = await api<LiveValues>("GET", `/api/installations/${inst.id}/live`);
        } catch (err) {
          live[inst.id] = { error: (err as Error).message };
        }
      }),
    );
  }
  return { installations, status, influx, live };
}

export function sourceLabel(inst: Installation): string {
  const s = inst.source;
  if (s.type === "local") return `Lokal: ${s.directory}`;
  return `FTP: ${s.username ? `${s.username}@` : ""}${s.host}${s.port !== 21 ? `:${s.port}` : ""}${s.directory}`;
}

export function Overview() {
  const { data, error, loading } = usePolling(loadOverview, 30_000);

  if (loading && !data) return <p className="muted">Lädt …</p>;
  if (!data) return <Notice kind="error">Übersicht konnte nicht geladen werden: {error}</Notice>;

  const influxOk = influxReady(data.influx);
  const firstRun = !influxOk || data.installations.length === 0;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Übersicht</h1>
          <div className="sub">
            {data.installations.length === 1 ? "1 Anlage" : `${data.installations.length} Anlagen`} ·
            aktualisiert sich alle 30 Sekunden
          </div>
        </div>
        <Link to="/installations/new" className="btn btn-primary">
          <PlusIcon /> Anlage hinzufügen
        </Link>
      </div>
      {error && <Notice kind="warn">Aktualisierung fehlgeschlagen: {error}</Notice>}

      {firstRun && (
        <section className="card" aria-labelledby="setup-title">
          <h2 id="setup-title">Einrichtung</h2>
          <ol className="steps">
            <li className={influxOk ? "done" : undefined}>
              <div>
                <Link to="/influx">InfluxDB-Verbindung einrichten</Link>
                <div className="muted">URL, Organisation, Bucket und Token für alle Anlagen.</div>
              </div>
            </li>
            <li className={data.installations.length > 0 ? "done" : undefined}>
              <div>
                <Link to="/installations/new">Anlage hinzufügen</Link>
                <div className="muted">FTP-Zugang des Solar-Log eintragen und die Verbindung testen.</div>
              </div>
            </li>
          </ol>
        </section>
      )}

      <div className="grid-cards">
        {data.installations.map((inst) => (
          <InstallationCard
            key={inst.id}
            inst={inst}
            status={data.status[inst.id]}
            live={data.live[inst.id]}
            influxOk={influxOk}
          />
        ))}
      </div>
    </div>
  );
}

function InstallationCard(props: {
  inst: Installation;
  status: ImportStatus | undefined;
  live: LiveValues | { error: string } | undefined;
  influxOk: boolean;
}) {
  const { inst, status, live } = props;
  const failed = status?.lastRun?.result === "error";
  const liveValues = live && !("error" in live) ? live : undefined;
  const hasData = liveValues?.dataTime != null;

  return (
    <article className={`card inst-card${failed ? " failed" : ""}`} data-testid={`inst-${inst.name}`}>
      <div className="inst-head">
        <div>
          <Link to={`/installations/${inst.id}`}>{inst.name}</Link>
          <div className="inst-source">{sourceLabel(inst)}</div>
        </div>
        <StatusBadge status={status} />
      </div>

      {hasData ? (
        <div className="stats">
          <div className="stat">
            <div className="label">Leistung</div>
            <div className="value">{formatPower(liveValues.totalPac)}</div>
          </div>
          <div className="stat">
            <div className="label">Ertrag heute</div>
            <div className="value">{formatEnergy(liveValues.totalEday)}</div>
          </div>
          <div className="stat meta" style={{ gridColumn: "1 / -1" }}>
            Stand {formatDateTime(liveValues.dataTime)} ({formatRelative(liveValues.dataTime)})
          </div>
        </div>
      ) : (
        <p className="muted" style={{ margin: 0 }}>
          {!props.influxOk
            ? "InfluxDB ist noch nicht eingerichtet."
            : live && "error" in live
              ? `Live-Werte nicht verfügbar: ${live.error}`
              : "Keine Werte aus den letzten 24 Stunden."}
        </p>
      )}

      <div className="inst-foot">
        {status?.lastRun ? (
          <div>
            Letzter Import {formatDateTime(status.lastRun.finishedAt)}
            {status.lastRun.result === "success" && ` · ${formatNumber(status.lastRun.pointsWritten)} Punkte`}
          </div>
        ) : (
          <div>Noch kein Import</div>
        )}
        {failed && (
          <div className="err" role="alert">
            <AlertIcon /> {status.lastRun!.error}
          </div>
        )}
        <div>
          {inst.enabled
            ? `Nächster Import ${status?.nextRunAt ? formatRelative(status.nextRunAt) : "–"} · alle ${formatInterval(inst.intervalSeconds)}`
            : "Deaktiviert – keine automatischen Importe"}
        </div>
      </div>
    </article>
  );
}
