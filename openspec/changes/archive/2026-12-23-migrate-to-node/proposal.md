# Proposal

## Why

The exporter is a Python script hard-wired to a single Solar-Log through environment variables. It loops every 10 minutes and gives no feedback on whether imports succeed. Adding a second installation means running a second container, and every change means editing `.env` and restarting. Its `base_vars.js` parser also walks a JavaScript AST by hand in deeply nested branches.

Moving to a Node.js/TypeScript server lets one service manage several Solar-Logs, configured and monitored from a web interface. It also parses the Solar-Log files, which are JavaScript, with a real JS parser.

## What Changes

- **BREAKING**: Replace the Python implementation (`solarlog_exporter/`, `__main__.py`, `setup.py`, `requirements.txt`, `bin/entrypoint`, Python tests) with a Node.js/TypeScript server in this repository. The Docker image keeps its name, but its runtime and entrypoint change.
- **Multiple installations**: The service manages any number of installations. Each has a name (written as the InfluxDB `system` tag), its own FTP server, credentials and directory (or a local directory), its own poll interval, and an enabled flag. Each installation is polled independently.
- **Persistent configuration**: Installations and InfluxDB connection settings are stored in a config file in a data directory (a Docker volume) and can be changed at runtime without a restart.
- **Migration from env**: On first start without a config file, the existing env variables (`SOLAR_LOG_NAME`, `FTP_*`, `DIRECTORY`, `INFLUXDB_*`) are imported once as the first installation and the InfluxDB settings. After that, the stored configuration is the only source.
- **Web interface**, protected by an admin password (`ADMIN_PASSWORD`). It covers:
  - Managing installations, with a connection test.
  - Editing InfluxDB settings, with a connection test.
  - Per-installation import status and a "import now" action.
  - Live values and charts read from InfluxDB: current power per inverter, today's power curve, and daily yield.
- **HTTP API** behind the same login, used by the UI. `GET /health` stays unauthenticated for Docker.
- Reading data works as it does today, per installation:
  - `base_vars.js`
  - `minYYMMDD.js` from the day of the last stored record onward
  - all `days*.js`/`min_day.js`
- **InfluxDB output stays compatible**: the same measurements (`solarlog_min`, `solarlog_min_strings`, `solarlog_day`), tags and field types, so the existing Grafana dashboard keeps working.
- Fixes along the way:
  - Correct time zone offsets in the file filter.
  - A failed import no longer crashes the process.
  - Shutdown on SIGTERM/SIGINT is clean.
- **BREAKING**: Docker Compose files, README and CI move to InfluxDB 2.x and the new data volume and port. The stale `INFLUXDB_DB`/1.8 examples go away.

## Capabilities

### New Capabilities
- `installation-config`: Stored configuration of installations and the InfluxDB connection. Covers validation, one-time import from env variables, secret handling, the configuration API and connection tests.
- `solarlog-data-source`: Fetching an installation's Solar-Log export files from FTP or a local directory, and choosing which files to import.
- `solarlog-parsing`: Turning `base_vars.js`, minute and day files into inverter, minute, string and day datapoints.
- `influxdb-export`: Finding an installation's last stored record and writing its datapoints to InfluxDB 2.x with a stable schema.
- `import-scheduling`: Running the server process, which covers independent polling per installation, import status, manual imports, health, logging, error handling and shutdown.
- `admin-auth`: Password login and session handling that protects the web interface and API.
- `live-data`: Read-only API serving current values and chart series per installation from InfluxDB.
- `web-ui`: Browser interface for installations, InfluxDB settings, import status and live charts.

### Modified Capabilities
<!-- none: no existing specs in openspec/specs/ -->

## Impact

- **Code**: Python package removed. A new TypeScript server lives in `src/`, a web front end in `web/`, and tests reuse the fixtures in `tests/assets/` and `tests/pdc_test/`.
- **Dependencies**: Node.js 22 LTS. The server uses `fastify` (+ static/cookie plugins), `basic-ftp`, `@influxdata/influxdb-client`, `acorn` and `luxon`. The UI uses React, Vite and a small chart library. Dev dependencies are TypeScript and Vitest.
- **Docker**: New multi-stage `Dockerfile` (node:22-alpine) that builds the server and the UI, still for amd64/arm64/arm/v7. It exposes port 8080, has a `HEALTHCHECK`, and adds a `/data` volume for the config file.
- **Config**: New env variables `ADMIN_PASSWORD`, `DATA_DIR` (default `/data`), `HTTP_PORT` (default 8080) and `TIMEZONE`. The installation and InfluxDB env variables are only read for the first-start import. `FTP_MONITOR_FOR_CHANGES` is dropped.
- **Security**: FTP passwords and the InfluxDB token are stored in the config file in the data volume, readable only by the service user. The API never returns them.
- **CI**: Image builds as before. PR CI runs `npm ci && npm test`. The nightly integration test is updated to InfluxDB 2 and the new image.
- **Data**: There is no migration of InfluxDB data. A migrated installation keeps its `system` name and continues from its last stored record.
