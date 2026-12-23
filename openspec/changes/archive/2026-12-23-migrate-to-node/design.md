# Design

## Context

See proposal.md for the motivation and specs/ for the required behaviour. Current state that shapes the approach:

- The Python code (`solarlog_exporter/`) handles one Solar-Log configured by env variables and runs `start_ftp_import` in a 600 s loop. Local-directory import exists (`start_import`) but its call is commented out.
- 7 of the 32 Python unit tests already fail (they expect old fields such as `pdc` and `efficiency`), so **the current code, not the tests, is the reference** for "same output". Fixtures in `tests/assets/` and `tests/pdc_test/` are still useful.
- InfluxDB access already uses the v2 API (token/org/bucket, Flux), while README and compose files still describe InfluxDB 1.8.
- The image is built for amd64, arm64 and arm/v7, since it is likely deployed on a Raspberry Pi-class device. Memory and CPU are modest.
- Everything stays in this repository. The Node project replaces the Python one at the repo root.

## Goals / Non-Goals

**Goals:**
- Same InfluxDB points as the Python version for the same input files, proven by golden tests.
- One process that schedules all installations, serves the API and serves the UI.
- Small dependency footprint and an image that runs on arm/v7.

**Non-Goals:**
- No new measurements or fields, and no Grafana changes.
- No multiple users or roles. There is one admin password.
- No persistence of import status or sessions across restarts. Both live in memory.
- No encryption of secrets at rest. See Risks.
- No TLS termination in the service. A reverse proxy handles that if needed.
- No Prometheus `/metrics` for now. The Fastify setup leaves room to add it.
- No reading of `months.js`/`years.js` (not imported today either).

## Decisions

### Language & runtime: TypeScript on Node.js 22 LTS, single package
- Server code lives in `src/` and is compiled with `tsc` to `dist/`.
- The UI lives in `web/` and is built with Vite to `web/dist/`, which the server serves.
- There is one root `package.json`; the UI's build tooling sits in its devDependencies. Two package roots would complicate Docker and CI for no real gain.

*Alternatives:* plain JS (less safety around fiddly array layouts); a monorepo with workspaces (overhead for a small project).

### HTTP server: Fastify
With roughly 20 routes, JSON validation, cookies and static file serving with an SPA fallback, a framework pays off. Fastify brings:
- JSON-schema validation, which produces the per-field `400` errors the spec asks for
- `@fastify/cookie`
- `@fastify/static`
- easy testing via `app.inject()`, without opening ports

*Alternatives:* `node:http` (too much hand-rolled routing and validation now); Express (slower and has no built-in schema validation).

### Configuration storage: one JSON file, written atomically
`$DATA_DIR/config.json` holds `{ version, influx: {...}, installations: [...] }`. Writes go to a temp file in the same directory, then `fsync`, then `rename`, with mode `0600`. All writes go through one in-process queue, so concurrent API calls cannot interleave. The file carries a `version` field for future migrations. It is validated on load, and an invalid file stops start-up without being overwritten.

*Alternatives:* SQLite (`node:sqlite` is still experimental in Node 22, and `better-sqlite3` needs native builds for arm/v7: overkill for a handful of records); env-only (does not allow UI editing).

The config module emits change events (`installationAdded`, `installationUpdated`, `installationRemoved`, `influxUpdated`). The scheduler and the InfluxDB client factory subscribe to them, which is how changes apply without a restart.

### First-start migration from env
On start-up, if `config.json` is missing, the service builds the initial config from the old env variables as described in `installation-config`, then writes the file. If the file exists and any of the old FTP or installation variables are set, it logs one notice that they are ignored. This keeps existing `.env`-based deployments working after an image upgrade without manual steps.

### Secrets: write-only in the API
- API responses replace `password`/`token` with `passwordSet`/`tokenSet`.
- On `PUT`, a missing field means "keep" and `""` means "clear".
- Test endpoints accept an optional `installationId`, so a stored secret can be used when the form leaves the field untouched.
- Logging goes through pino's `redact` option for `password`, `token` and `cookie` paths.

### Authentication
- `ADMIN_PASSWORD` is compared with `crypto.timingSafeEqual` over SHA-256 digests, so the lengths always match.
- A session is a random 32-byte id kept in an in-memory `Map` with an expiry. It is stored in the cookie `sid`, which is `HttpOnly`, `SameSite=Strict`, has `Path=/` and a max age of 7 days, and is `Secure` when the request came in over HTTPS (honouring `X-Forwarded-Proto` behind a trusted proxy).
- Changing `ADMIN_PASSWORD` needs a restart, and a restart clears all sessions, which meets the spec.
- Failed logins are counted per IP in a fixed 15-minute window, held in memory.
- CSRF protection checks `Origin`/`Referer` on state-changing methods, on top of `SameSite=Strict`.
- `GET /api/session` tells the UI whether it is logged in.

*Alternatives:* signed stateless cookies (logout cannot invalidate them); Basic Auth (browsers cache credentials and there is no logout).

### Scheduler: one loop per installation
A `Scheduler` holds a `Map<id, Job>`. Each `Job` has:
- `timer`: the next `setTimeout`
- `running`: a promise or null
- `status`: the status object from the spec

After each run it sets `setTimeout(run, interval)` again, so a single installation cannot overlap with itself. Installations run concurrently, and each import uses its own FTP connection.

On config events:
- **update:** reschedule, or run straight away if the new due time has passed
- **disable or delete:** clear the timer; a running import finishes
- **add or enable:** run straight away

A manual trigger clears the timer and runs.

### Import pipeline (per installation)
`runImport(installation, influx)` works in this order:
1. Query the last stored record for `system = installation.name` (3 tries, 60 s apart).
2. Open the source (FTP/local) through a common interface: `list()`, `read(name)`, `close()`.
3. Parse `base_vars.js` into inverters.
4. Select files (minute files ascending, then day files).
5. Parse each file, accumulating datapoints in per-inverter `Map`s keyed by timestamp, which gives the de-duplication. Every 50 minute files, flush to InfluxDB and reset the maps.
6. Flush the rest.
7. Return the counts.

It throws on fatal errors, and the scheduler records them in the status. The InfluxDB client is created from the current settings at the start of each import, so settings changes apply to the next run.

### `base_vars.js` parsing: `acorn` AST + tiny evaluator, never executing the file
The parser walks top-level statements and handles only the forms the Python parser handles:
- `var X = <literal | new Array(...)>`
- `X[i] = ...`, `X[i][j] = ...` and `X[i][j][k] = ...`

The result is a plain object of variables, so `WRInfo`, `AnlagenGrp` and `WRInfo[i][6]` are then ordinary indexing. If acorn rejects the whole file, parsing falls back to statement-per-line, as Python does.

*Alternatives:* `node:vm` (runs code fetched over FTP, and `vm` is not a security boundary: rejected); regexes (fragile).

### Minute and day files: line-based string parsing
The record lines are fixed-format, so `startsWith` and `split('|')`/`split(';')` are enough. The index layout follows Python.

### Time zones: Luxon
Timestamps are parsed with `DateTime.fromFormat(s, 'dd.MM.yy HH:mm:ss', { zone: TIMEZONE })`, and calendar-day comparisons run in `TIMEZONE`. A quick check showed that Luxon resolves the autumn DST overlap the same way as `pytz.localize`: `29.10.23 02:30:00` becomes +01:00 in both. Unit tests pin both DST transitions so this cannot drift.

*Alternatives:* `date-fns-tz`; hand-rolled `Intl` math.

### FTP: `basic-ftp`, one connection per import, downloads into memory
Files are a few hundred KB at most. Each is downloaded into a buffer and decoded with `buffer.toString('latin1')`. Errors on one file are caught per file. There is a 30 s socket timeout per operation, so a hanging server fails that installation's import instead of blocking it forever. The connection test reuses the same source code path.

Encoding note, found in the side-by-side run (task 14.1): the Python FTP path read files with `ftplib`'s default encoding, which is UTF-8 since Python 3.9, while its local path used ISO-8859-1. A `base_vars.js` with an umlaut encoded as ISO-8859-1 therefore crashed the old FTP import with a `UnicodeDecodeError`. The port reads ISO-8859-1 on both paths. For files without such bytes both versions write identical points: the run over `tests/assets` and `tests/pdc_test` matched in measurement, tags, time, field value and type (1,462 and 15,752 field values).

### InfluxDB: `@influxdata/influxdb-client` (official v2 client)
- The last-record Flux query is the same as in Python.
- Points are built explicitly: `floatField` for Pac/Eday/Pdc/Udc/PacMax and `intField` for temperature, so field types match what Python wrote and Influx does not reject them as type conflicts.
- The write API runs with `batchSize: 10000`, explicit `flush()` calls and `maxRetries: 0`, so failures surface as failed imports.
- The connection test writes no data. It runs three requests:
  1. `GET /health`
  2. A tiny Flux query on the bucket for read access. 200 means ok, 401 means a bad token, and 404 means the bucket is missing or not readable.
  3. A **write request with an empty body** for write access. 204 means writable, and 403 means no write permission.

  This was verified against InfluxDB v2.10.3 with an all-access token, a read-only token, a write-only token (it fails step 2, which is correct, since imports must read the last record), an invalid token and a missing bucket.

### Live data: Flux queries behind small endpoints
| Route | Flux | Notes |
|---|---|---|
| `/live` | `range(start: -24h) |> filter(system) |> last()` on `solarlog_min` | grouped by inverter |
| `/power` | `aggregateWindow(every: 10m, fn: mean)` on `Pac` | local-day bounds computed with Luxon in `TIMEZONE` |
| `/yield` | `solarlog_day` `Eday` over N days | pivoted, summed in TS |

Results are cached per installation and query for 60 s, which keeps a Pi responsive while several tabs refresh every 30 s.

### Web UI: React + Vite + uPlot, German only
- It is a small SPA with these routes: Login, Overview, Installation detail, Installation form, InfluxDB settings.
- It uses React (well known, easy for others to change) and React Router.
- Charts use **uPlot** (~45 KB, fast on low-end devices); the daily yield uses its bars mode.
- Styling is a hand-written CSS file with CSS variables plus a light layout. There is no component library, to keep the bundle small.
- Data is fetched with a tiny `fetch` wrapper. On `401` it redirects to Login.
- Polling uses `setInterval` every 30 s and pauses while the tab is hidden.
- `Intl` handles `de-DE` formatting.

*Alternatives:* server-rendered htmx (lighter, but charts and forms with live validation get awkward); Chart.js (heavier); Preact (smaller, but React is more familiar, and the size difference does not matter behind a LAN).

### Project layout
```
src/
  main.ts                # wiring, signals
  env.ts                 # process settings (DATA_DIR, HTTP_PORT, TIMEZONE, ADMIN_PASSWORD, VERBOSE)
  config/                # store.ts (atomic JSON, events), schema.ts, migrateFromEnv.ts
  source/                # ftp.ts, local.ts, select.ts, types.ts
  parse/                 # baseVars.ts, records.ts, time.ts
  model.ts
  influx/                # client.ts, lastRecord.ts, points.ts, live.ts, test.ts
  import/                # runImport.ts, scheduler.ts
  http/                  # app.ts, auth.ts, routes/{installations,influx,status,live,session}.ts
web/
  index.html, src/…      # React SPA
tests/                   # *.test.ts (Vitest); fixtures stay in tests/assets & tests/pdc_test
tests/golden/            # JSON output of the Python implementation
```

### Golden tests from the Python implementation
Before deleting Python, a one-off script runs the **current** Python parser over each fixture set and writes `get_inverter_datapoints_to_influx()` output as JSON, with a fixed last-record time of 2021-03-01. The Node tests run the same inputs and compare measurement, tags, ISO UTC time, and fields with types.

### Docker
The `Dockerfile` has two stages:
- **build:** `node:22-alpine`, `npm ci`, build the server and the UI, run `npm test`.
- **runtime:** `node:22-alpine`, `npm ci --omit=dev`, copy `dist/` and `web/dist/`.

At runtime the container runs as user `node`, uses `VOLUME /data` (owned by `node`), sets `EXPOSE 8080`, and has a `HEALTHCHECK` on `/health`. `docker-compose.yml` gets:
- `influxdb:2` with `DOCKER_INFLUXDB_INIT_*` variables
- a named volume for `/data`
- the port mapping `8080:8080`
- `ADMIN_PASSWORD` in `.env`

## Risks / Trade-offs

- [Subtle output difference breaks dashboard continuity] → Golden tests against Python output, and a manual side-by-side run into a scratch bucket before release.
- [Secrets stored in plain text in `config.json`] → The file has mode 0600 and sits in a volume only the container user can read, and the API never returns secrets. Encrypting with a key from the env would protect little, because the key would sit next to the data. The README documents this.
- [Single shared password, no TLS] → Throttled login, `HttpOnly`/`SameSite` cookies and an Origin check. The README recommends a reverse proxy with TLS for access outside the LAN.
- [Several installations importing at once strain a Pi] → Imports are mostly I/O. The first full backfill per installation is the heaviest part, and flushing every 50 files caps memory. If needed, a global concurrency limit can be added without spec changes.
- [Renaming an installation splits its data across two `system` tags] → An explicit warning in the API and UI. Re-tagging old data is out of scope.
- [In-memory status and sessions are lost on restart] → Acceptable. After a restart, every installation imports straight away, so the status refills within seconds.
- [UI build adds Node tooling to the image build time] → Done once in the build stage. The runtime image only gets static files.
- [arm/v7 support for Node 22 alpine images] → The pipeline already builds that platform, so a failure shows up in CI before release.

## Migration Plan

1. Merge. CI builds and publishes `latest`/`edge` and the sha tag as today.
2. Operators keep their `.env` and add `ADMIN_PASSWORD`, a volume for `/data`, and the `8080` port mapping, as shown in the new `docker-compose.yml`.
3. On first start, the service converts the env settings into `config.json`. The existing installation continues under the same `system` name from its last stored point.
4. More installations are added in the UI.
5. Rollback: pin the previous image sha tag. The InfluxDB data written by both versions is identical. The old image ignores `config.json`, so installations added in the UI would need their own old-style containers.
