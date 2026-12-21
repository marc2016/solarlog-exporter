# Solar-Log Exporter for InfluxDB

[![Main Branch CI](https://github.com/marc2016/solarlog-exporter/actions/workflows/pipeline.yml/badge.svg)](https://github.com/marc2016/solarlog-exporter/actions/workflows/pipeline.yml)
[![Nightly Test](https://github.com/marc2016/solarlog-exporter/actions/workflows/nightly.yml/badge.svg)](https://github.com/marc2016/solarlog-exporter/actions/workflows/nightly.yml)

A small Node.js server that reads the export files of one or more
[Solar-Log](https://www.solar-log.com/) monitoring systems over FTP (or from a local
directory) and writes them to InfluxDB 2. A web UI configures the installations and
shows their status and current values. Use Grafana on top for long-term dashboards (a
simple dashboard is in [`docs/grafana.json`](docs/grafana.json)).

![Overview](docs/ui-overview.png)

## Features

- **Several Solar-Logs**: each installation has its own FTP server or directory and
  its own polling interval. All of them write to one InfluxDB bucket, told apart by the
  `system` tag.
- **Web UI** (German) on port 8080:
  - add, edit, disable and delete installations, with a "Test connection" button
  - InfluxDB settings, with a connection test
  - import status per installation, with "Import now"
  - current power and yield per inverter, the day's power curve and 30 days of daily
    yield
- **Same data as before**: the measurements `solarlog_min`, `solarlog_min_strings` and
  `solarlog_day` keep their tags, fields and types, so existing Grafana dashboards keep
  working.
- **Robust**: a failed import is shown in the UI and retried at the next interval, and
  one installation never blocks another. `/health` serves Docker's health check.

![Installation details](docs/ui-detail.png)

## Quick start (Docker Compose)

The compose file starts InfluxDB 2 and the exporter.

```bash
curl -O https://raw.githubusercontent.com/marc2016/solarlog-exporter/main/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/marc2016/solarlog-exporter/main/.env.example
# edit .env: set ADMIN_PASSWORD, INFLUXDB_PASSWORD and a long random INFLUXDB_TOKEN
docker compose up -d
```

Open `http://<host>:8080` and log in with `ADMIN_PASSWORD`. The InfluxDB settings are
filled in from `.env` on the first start. Click **Anlage hinzufügen**, enter the Solar-Log's
FTP host, user, password and directory, use **Verbindung testen**, and save. The first
import starts right away.

With an InfluxDB you already run, start only the exporter:

```bash
docker run -d --name solarlog-exporter -p 8080:8080 \
  -e ADMIN_PASSWORD=change-me -v solarlog-data:/data \
  ghcr.io/marc2016/solarlog-exporter:latest
```

and enter the InfluxDB URL, organisation, bucket and token in the UI (**InfluxDB**). The
token needs read and write access to the bucket.

## Configuration

Settings for installations and InfluxDB live in `$DATA_DIR/config.json` and are edited in
the UI. Only these environment variables configure the service itself:

| Variable         | Default         | Meaning                                                                                       |
| ---------------- | --------------- | --------------------------------------------------------------------------------------------- |
| `ADMIN_PASSWORD` | –               | Password for the web UI and API. Without it the UI and API stay locked; imports keep running. |
| `DATA_DIR`       | `/data`         | Where `config.json` is stored. Mount a volume here.                                           |
| `HTTP_PORT`      | `8080`          | Port of the web UI, API and `/health`.                                                        |
| `TIMEZONE`       | `Europe/Berlin` | Time zone of the Solar-Log clock, used for parsing and for days in the UI.                    |
| `TRUST_PROXY`    | `false`         | Set to `true` behind a reverse proxy, so client IPs and HTTPS are detected.                   |
| `VERBOSE`        | `false`         | Debug logging.                                                                                |

To read files from a local directory instead of FTP, mount it into the container (for
example at `/solarlog`, read-only) and choose **Lokales Verzeichnis** as the source.

## Upgrading from the Python version

The image name stays the same. On the first start without a `config.json`, the service
takes the old variables (`SOLAR_LOG_NAME`, `FTP_HOST`, `FTP_USERNAME`, `FTP_PASSWORD`,
`FTP_DIRECTORY`, `DIRECTORY`, `INFLUXDB_HOST`, `INFLUXDB_PORT`, `INFLUXDB_ORG`,
`INFLUXDB_BUCKET`, `INFLUXDB_TOKEN`) once and creates one installation plus the InfluxDB
settings from them. After that they are ignored; change everything in the UI.

What to change in your setup:

1. Add `ADMIN_PASSWORD` and publish port `8080`.
2. Mount a volume at `/data`, so the configuration survives container updates.
3. If you mounted local Solar-Log files at `/data` (`DIRECTORY=/data`), mount them
   somewhere else, such as `/solarlog`, and set `DIRECTORY` to match.

The installation name becomes the `system` tag, exactly as `SOLAR_LOG_NAME` did, and the
import continues after the last stored record. Renaming an installation later writes new
data under the new `system` tag, and the UI asks for confirmation first.

## Security

- `config.json` holds FTP passwords and the InfluxDB token in plain text, readable only
  by the container user. Protect the volume and its backups. The API never returns
  these secrets.
- The UI uses one admin password, a session cookie and a lock-out after 5 failed logins
  in 15 minutes. It serves plain HTTP. If you reach it from outside your home network, put
  a reverse proxy with TLS in front of it and set `TRUST_PROXY=true`.

## Development

Requires Node.js 22.

```bash
npm ci
npm run dev        # server on :8080; put DATA_DIR=./data and ADMIN_PASSWORD=… in .env
npm run dev:web    # UI with hot reload on :5173, proxies /api to :8080
npm run lint       # ESLint and type checks
npm test           # unit and API tests (Vitest)
npm run test:e2e   # UI tests (Playwright; run `npx playwright install chromium` once)
./integration-test.sh  # Docker image + InfluxDB 2, imports tests/assets
```

The tests in `tests/golden.test.ts` compare the parser with points that the last Python
version produced for the fixtures; see [`tests/golden/README.md`](tests/golden/README.md).
The specification of this version is in [`openspec/`](openspec/).

## Grafana

Add InfluxDB as a data source (Flux), then import [`docs/grafana.json`](docs/grafana.json).

![grafana](docs/screenshot.png)
