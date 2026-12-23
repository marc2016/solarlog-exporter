# influxdb-export Specification

## Purpose

Defines how the exporter finds where an installation's previous import stopped and writes parsed datapoints to InfluxDB 2.x, using a schema the existing Grafana dashboard depends on.

## Requirements

### Requirement: Connection settings
The service SHALL write all installations to one InfluxDB 2.x instance. It SHALL use the URL, organisation, bucket and token from the stored InfluxDB settings, and SHALL apply changed settings from the next import on, without a restart.

#### Scenario: InfluxDB not configured
- **WHEN** an import is due and the stored InfluxDB settings lack the URL, organisation or bucket
- **THEN** the import fails with the error "InfluxDB is not configured" and no source is contacted

#### Scenario: Settings changed at runtime
- **WHEN** the bucket is changed from `solar` to `solar2` while the service runs
- **THEN** the next import of every installation writes to `solar2`

### Requirement: Last stored record per installation
Before each import of an installation, the service SHALL take as the last stored record the newest point in measurement `solarlog_min` whose tag `system` equals the installation's name. When there is none, it SHALL use 2000-01-01 00:00 in `TIMEZONE`.

#### Scenario: Previous data present
- **GIVEN** the newest `solarlog_min` point for system `PV-Anlage` is at 2021-03-01T13:00:00Z
- **WHEN** an import of installation `PV-Anlage` starts
- **THEN** 2021-03-01T13:00:00Z is used as the last stored record

#### Scenario: Empty bucket
- **WHEN** the bucket holds no `solarlog_min` points for the installation
- **THEN** 2000-01-01 is used and all available files are imported

#### Scenario: Other installations ignored
- **GIVEN** the bucket also holds newer points for system `Scheune`
- **WHEN** an import of installation `Dach` starts
- **THEN** only `Dach` points are considered

### Requirement: Minute measurement
Each minute datapoint SHALL be written to measurement `solarlog_min` with tags `inverter`, `system` (the installation's name) and `group`, float fields `Pac` and `Eday`, and integer field `temperature`.

#### Scenario: Minute point
- **WHEN** inverter `WR 01` in group `Süd` has a minute datapoint at 2021-03-01 23:55 Europe/Berlin with Pac 10, Eday 50214 and temperature 21
- **THEN** the point `solarlog_min,group=Süd,inverter=WR 01,system=<name> Pac=10,Eday=50214,temperature=21i` is written with time 2021-03-01T22:55:00Z

### Requirement: String measurement
Each string datapoint SHALL be written to measurement `solarlog_min_strings` with tags `inverter`, `system`, `group` and `string`, and float fields `Pdc` and `Udc`.

#### Scenario: String point
- **WHEN** inverter `WR 01` has a `String 1` datapoint with Pdc 20 and Udc 30
- **THEN** a `solarlog_min_strings` point is written with `string=String 1`, `Pdc=20` and `Udc=30`

### Requirement: Day measurement
Each day datapoint SHALL be written to measurement `solarlog_day` with tags `inverter`, `system` and `group`, float fields `Eday` and `PacMax`, and a time of local midnight in `TIMEZONE`.

#### Scenario: Day point across DST
- **WHEN** inverter `WR 01` has a day datapoint for 2023-07-21 with Eday 32203
- **THEN** a `solarlog_day` point is written with time 2023-07-20T22:00:00Z and `Eday=32203`

### Requirement: Writes are idempotent
Writing the same datapoints again SHALL NOT create duplicate series points, because the measurement, tags and timestamp are identical. Re-importing the last stored day on every cycle is therefore safe.

#### Scenario: Two cycles over the same file
- **WHEN** two consecutive imports both read today's minute file
- **THEN** InfluxDB holds one point per inverter and timestamp

### Requirement: Batched writes
Datapoints SHALL be written in batches of at most 10 000 points. Minute files SHALL be flushed to InfluxDB at least every 50 files, so that a first full import does not hold the entire history in memory.

#### Scenario: Large backfill
- **WHEN** an import reads 400 minute files
- **THEN** data is flushed at least 8 times during the run and no single write request holds more than 10 000 points

### Requirement: Retry when InfluxDB is unreachable
The query for the last stored record SHALL be tried up to 3 times, 60 s apart. If all attempts fail, the import SHALL fail. A failed write SHALL fail the import. In both cases the service SHALL keep running.

#### Scenario: InfluxDB down at startup
- **WHEN** InfluxDB is unreachable for all 3 attempts
- **THEN** the import of that installation is recorded as failed with the connection error, and its next scheduled import tries again
