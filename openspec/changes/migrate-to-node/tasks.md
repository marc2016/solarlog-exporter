# Tasks

## 1. Golden reference from the Python implementation

- [x] 1.1 Add `scripts/python-golden.py`, which runs the current Python `ConfigParser`/`DataParser` over `tests/assets` (`base_vars.js` + `minTEST.js`, `min160429.js`, `min220102.js`, `days.js`, `days_hist.js`, `min_day.js`) and `tests/pdc_test` (`base_vars.js` + `min230721.js`, `days_hist.js`), with last record 2021-03-01 Europe/Berlin and system `PV-Anlage`. Verify: running it writes sorted `tests/golden/*.json` that is stable across two runs.
- [x] 1.2 Commit `tests/golden/*.json` and note in `tests/golden/README.md` how they were produced. Verify: the files exist and the README names the generating command and commit.

## 2. Node project scaffolding

- [x] 2.1 Add `package.json` (Node ≥22, ESM, scripts `build`, `build:web`, `dev`, `test`, `lint`, `start`), `tsconfig.json` and `.nvmrc`. Add the dependencies `fastify`, `@fastify/cookie`, `@fastify/static`, `basic-ftp`, `@influxdata/influxdb-client`, `acorn`, `luxon` and `pino`. Add the dev dependencies `typescript`, `vitest`, `@types/*`, `vite`, `react`, `react-dom`, `react-router-dom`, `uplot` and `@vitejs/plugin-react`. Verify: `npm ci && npm run build` succeeds on an empty `src/main.ts`.
- [x] 2.2 Configure Vitest (`tests/**/*.test.ts`) and ESLint/Prettier, and update `.gitignore` for `node_modules`, `dist`, `web/dist` and `data/`. Verify: `npm test` runs a placeholder test green and `npm run lint` passes.
- [x] 2.3 Implement `src/env.ts` (DATA_DIR, HTTP_PORT, TIMEZONE, ADMIN_PASSWORD, VERBOSE, `.env` via `process.loadEnvFile`) with validation. Verify: unit tests cover the defaults, an invalid `TIMEZONE` and an invalid `HTTP_PORT` (specs: import-scheduling "Process settings from environment").

## 3. Parsing

- [x] 3.1 Implement `src/parse/time.ts` (record timestamps and dates in `TIMEZONE` via Luxon). Verify: tests for normal times, the spring-forward gap and the autumn overlap (`29.10.23 02:30:00` → +01:00) pass.
- [x] 3.2 Implement `src/parse/baseVars.ts`: acorn-based extraction of `var`, `X[i]`, `X[i][j]` and `X[i][j][k]` assignments, without executing code, with a per-line fallback. Verify: tests on both fixture `base_vars.js` files check the inverter count, names (`WR 01`), types, power, groups (`Süd`, `nogroup`) and default `String 1`. A synthetic test covers `WRInfo[0][6]=new Array("Ost","West")`.
- [x] 3.3 Implement `src/model.ts` (inverters with per-timestamp maps, keep-last de-duplication, the last-record-day filter) and `src/parse/records.ts` (minute and day lines, value layout per string count, empty→0, skip rules). Verify: unit tests for every scenario in specs/solarlog-parsing pass.
- [x] 3.4 Add golden tests that parse the same fixture sets as task 1.1 and compare points (measurement, tags, ISO UTC time, fields and their int/float type) with `tests/golden/*.json`. Verify: `npm test` passes, with zero differences.

## 4. Sources and file selection

- [x] 4.1 Define the source interface (`list`, `read`, `close`) and implement `src/source/local.ts` (latin1 read). Verify: a test reads `tests/assets` and decodes `ü` correctly.
- [x] 4.2 Implement `src/source/ftp.ts` with `basic-ftp`: one connection, in-memory download, latin1, 30 s timeout, per-file errors reported but not thrown. Verify: an integration test against an in-process FTP server (`ftp-srv` as a dev dependency) serving `tests/assets` lists files, downloads them, and reports a missing file as a per-file error.
- [x] 4.3 Implement `src/source/select.ts` (`minYYMMDD.js` from the last-record day onward, ascending, including today; all `days*.js` and `min_day.js` after the minute files). Verify: tests cover every scenario in specs/solarlog-data-source "Minute file selection" and "Day file selection".

## 5. InfluxDB export

- [x] 5.1 Implement `src/influx/points.ts`, mapping datapoints to `Point`s with explicit float/int fields. Verify: tests check line protocol for one minute, string and day point, including the DST day timestamp from the spec.
- [x] 5.2 Implement `src/influx/lastRecord.ts` (Flux query filtered by `system`, default 2000-01-01, 3 tries 60 s apart with an injectable delay) and `src/influx/client.ts` (client from the current settings, batch writer with `batchSize` 10000, `maxRetries` 0 and explicit flush). Verify: tests with a stubbed HTTP server cover the found, empty, other-system and all-retries-fail cases.

## 6. Configuration store

- [x] 6.1 Implement `src/config/schema.ts` (installation and InfluxDB validation per specs/installation-config, case-insensitive unique names, per-field errors). Verify: tests cover the defaults, a duplicate name, interval bounds, an FTP installation without a host, and a URL without a scheme.
- [x] 6.2 Implement `src/config/store.ts`: load and validate `config.json`, atomic writes (temp + fsync + rename, mode 0600), a serialised write queue and change events. Verify: tests check that data survives a reload, that an invalid file aborts without being overwritten, that the file mode is 0600 and that concurrent updates are not lost.
- [x] 6.3 Implement `src/config/migrateFromEnv.ts` (first-start import of the installation and InfluxDB settings, and the "ignored" notice afterwards). Verify: tests cover every scenario of the three "environment" requirements in specs/installation-config.
- [x] 6.4 Implement secret handling helpers (redact for output, keep on omit, clear on `""`). Verify: tests cover the "Secrets are write-only" scenarios.

## 7. Import pipeline and scheduler

- [x] 7.1 Implement `src/import/runImport.ts` (last record → source → `base_vars.js` → select → parse → flush every 50 minute files and at the end → counts, with a clear error when InfluxDB is not configured or `base_vars.js` is missing). Verify: tests with the local source and a stub writer check the counts, the flush cadence over 120 generated minute files, and that nothing is written when `base_vars.js` is missing.
- [x] 7.2 Implement `src/import/scheduler.ts` (one job per installation, no self-overlap, run on start/add/enable, reschedule on update, stop on disable/delete, manual trigger with 409, status object). Verify: fake-timer tests cover every scenario in specs/import-scheduling about polling, configuration changes, failures, status and manual trigger.
- [x] 7.3 Implement `src/main.ts`: wire env, store, migration, scheduler and HTTP, with pino logging (installation prefix, verbose level, redaction) and graceful shutdown (wait up to 30 s). Verify: a test starts the app on a temp `DATA_DIR`, sends SIGTERM while idle and while a stub import runs, and checks exit code 0 and the waiting behaviour.

## 8. HTTP server and authentication

- [x] 8.1 Implement `src/http/app.ts` (Fastify, `GET /health`, static `web/dist` with SPA fallback, 404 for unknown `/api` routes). Verify: `inject` tests cover `/health` without a session, a deep link returning `index.html`, and `/api/unknown` returning 404.
- [x] 8.2 Implement `src/http/auth.ts` (login with a constant-time compare, in-memory sessions, cookie flags, logout, `GET /api/session`, 5-per-15-minute throttle, Origin/Referer check, 503 mode without `ADMIN_PASSWORD`). Verify: `inject` tests cover every scenario in specs/admin-auth.

## 9. Configuration and status API

- [x] 9.1 Implement the routes `/api/installations` (CRUD), `/api/influx` (GET/PUT) and the rename warning in responses, all wired to the store and scheduler. Verify: `inject` tests cover the "Configuration API", "Secrets are write-only" and "Renaming warns about the system tag" scenarios, including that a delete stops scheduling.
- [x] 9.2 Implement the connection-test routes `POST /api/installations/test` and `POST /api/influx/test`, with stored-secret fallback and a 15 s timeout, settling the open question on the InfluxDB write check against a real InfluxDB 2 container. Verify: tests against the in-process FTP server and stub InfluxDB cover the ok, wrong-password, timeout and no-write-permission cases, and the chosen check is recorded in design.md.
- [x] 9.3 Implement `GET /api/status`, `GET /api/installations/:id/status` and `POST /api/installations/:id/import`. Verify: `inject` tests cover 202, 409, 404 and the status shape.

## 10. Live data API

- [x] 10.1 Implement `src/influx/live.ts` (Flux for current values, the 10-minute mean power curve for a local day, and daily yield over N days) with a 60 s cache per installation and query. Verify: tests against stubbed query responses check totals, `dataTime`, local-day bounds across DST and the empty results.
- [x] 10.2 Implement the routes `/api/installations/:id/live`, `/power` and `/yield` (validation, 400/404/502). Verify: `inject` tests cover every scenario in specs/live-data.

## 11. Web UI

- [x] 11.1 Set up `web/` (Vite + React + React Router, API client with a 401 redirect, base CSS with a responsive layout, de-DE formatting helpers). The server serves the build. Verify: `npm run build:web` produces `web/dist`, and `npm start` serves it at `/`.
- [x] 11.2 Build the login page and the logout action. Verify: a Playwright test logs in with the right password, shows the error for a wrong one, and logs out.
- [x] 11.3 Build the overview with first-run guidance, the installation list with live totals, data age and import status, and a 30 s refresh that pauses while the tab is hidden. Verify: Playwright tests against a stubbed API cover the empty configuration, a failed import highlighted, and the refresh.
- [x] 11.4 Build the installation form (create/edit/enable/delete, per-field errors, secret handling, rename confirmation, "Test connection"). Verify: Playwright tests cover the add, validation error, rename warning, delete confirmation and connection test scenarios from specs/web-ui.
- [x] 11.5 Build the InfluxDB settings page (edit, secret handling, test button). Verify: a Playwright test changes the bucket and runs the test button.
- [x] 11.6 Build the installation detail page (status with "Import now", current values per inverter, uPlot power chart with date picker, yield bar chart for 30 days, "No data yet" state). Verify: Playwright tests cover import now, picking an earlier day and no data. A 390 px viewport screenshot shows no horizontal scrolling.

## 12. Docker, Compose and CI

- [x] 12.1 Replace the `Dockerfile` with a multi-stage node:22-alpine build (server + UI + tests in the build stage, prod dependencies only at runtime, user `node`, `VOLUME /data`, `EXPOSE 8080`, `HEALTHCHECK`). Verify: `docker build .` succeeds, and the container reports healthy with an empty `/data`.
- [x] 12.2 Update `docker-compose.yml`/`docker-compose.dev.yml` (InfluxDB 2 with `DOCKER_INFLUXDB_INIT_*`, a data volume, port 8080, `ADMIN_PASSWORD`). Verify: `docker compose up` starts both services, the UI is reachable, and an installation pointing at a local fixture directory imports data visible in InfluxDB.
- [ ] 12.3 Update `pr-ci.yml` (setup-node, `npm ci`, `npm run lint`, `npm test`, `npm run build:web`, docker build) and keep `pipeline.yml`/`release.yml` building amd64/arm64/arm/v7. Verify: CI on the PR is green, including the arm/v7 build.
- [x] 12.4 Rewrite `integration-test.sh`/`docker-compose.test.yml` for InfluxDB 2: start with `DIRECTORY=/data` pointing at the fixtures, wait until `/api/status` reports success (with `ADMIN_PASSWORD` set), and assert the point count with a Flux query. Verify: the script exits 0 locally.

## 13. Remove Python and update docs

- [x] 13.1 Delete `solarlog_exporter/`, `__main__.py`, `setup.py`, `requirements.txt`, `bin/entrypoint`, `tests/*.py` and `tests/__init__.py`. Keep the fixtures, `tests/golden` and `scripts/python-golden.py` (documented as needing a checkout of the last Python commit). Decide whether the stray root `base_vars.js` is a fixture (move it to `tests/assets`) or should be removed. Verify: `git grep -n "python\\|pytz\\|pyjsparser"` shows only intended mentions, and `npm test` passes.
- [x] 13.2 Rewrite `README.md` to cover features, quick start with compose, `ADMIN_PASSWORD`/`DATA_DIR`/`HTTP_PORT`/`TIMEZONE`, the upgrade path from the Python version (automatic env import), multiple installations, the UI, the security notes (plain-text secrets in the volume, reverse proxy with TLS) and development commands. Verify: following the quick start on a clean machine reaches the logged-in overview.

## 14. End-to-end verification

- [x] 14.1 Run the old Python image and the new image side by side against the same Solar-Log fixtures, writing into two scratch buckets, then compare the point sets with a Flux diff. Verify: no differences in measurement, tags, time or field values and types.
- [x] 14.2 Run the new image with two installations (FTP via the in-process server, and local), restart the container, and check that both installations, their schedules and the import of new data survive. Verify: the UI shows both with a successful status after the restart.

## Workflow follow-up

- Archive the change with `/openspec-archive-change migrate-to-node` once it is merged and running.
- After archiving, check that `openspec/specs/` contains the eight capabilities.
