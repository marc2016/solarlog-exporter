# installation-config Specification

## Purpose

Defines how installations (Solar-Logs with their FTP or local source) and the shared InfluxDB connection are stored, validated, migrated from the old env variables, and changed through the authenticated configuration API.

## Requirements

### Requirement: Installation settings
Each installation SHALL have:
- a stable id
- a unique name (1–64 characters, used as the InfluxDB `system` tag)
- an enabled flag
- a poll interval in seconds (60–86400, default 600)
- a source type, `ftp` or `local`

For `ftp`, it SHALL also have a host, a port (default 21), a username, a password and a directory. For `local`, it SHALL have a directory.

#### Scenario: Create FTP installation
- **WHEN** the user creates an installation named `Dach` with source `ftp`, host `10.0.0.5`, directory `/` and no interval
- **THEN** it is stored with a new id, enabled, with interval 600 and port 21

#### Scenario: Duplicate name rejected
- **WHEN** an installation named `Dach` exists and the user creates or renames another one to `dach`
- **THEN** the request is rejected with `400` and a message that the name is already in use (names are compared case-insensitively)

#### Scenario: Invalid values rejected
- **WHEN** the user saves an installation with interval 10, or source `ftp` without a host
- **THEN** the request is rejected with `400`, the response names each invalid field, and nothing is stored

### Requirement: InfluxDB settings
The service SHALL store one InfluxDB connection with a URL (including the scheme), an organisation, a bucket and a token.

#### Scenario: Save settings
- **WHEN** the user saves URL `http://influxdb:8086`, org `home`, bucket `solar` and a token
- **THEN** the settings are stored and used from the next import on

#### Scenario: URL without scheme
- **WHEN** the user saves URL `influxdb:8086`
- **THEN** the request is rejected with `400` naming the URL field

### Requirement: Persistent storage
The service SHALL store all installation and InfluxDB settings in one file in `DATA_DIR`. A write SHALL either fully succeed or leave the previous file unchanged, and the file SHALL be readable only by the service user. Settings SHALL survive restarts.

#### Scenario: Restart keeps configuration
- **WHEN** two installations were created and the container is restarted with the same data volume
- **THEN** both installations and the InfluxDB settings are present after start-up

#### Scenario: Unreadable config file
- **WHEN** the config file exists but is not valid
- **THEN** the service logs the error and exits with a non-zero code, without overwriting the file

### Requirement: One-time import of the installation from environment
When no config file exists at start-up and either `FTP_HOST` with `FTP_DIRECTORY`, or `DIRECTORY`, is set, the service SHALL create one enabled installation named `SOLAR_LOG_NAME` (default `PV-Anlage`). Its source SHALL be FTP from `FTP_HOST`, `FTP_USERNAME`, `FTP_PASSWORD` and `FTP_DIRECTORY`, or local from `DIRECTORY`.

#### Scenario: Upgrade from the Python version
- **GIVEN** no config file and `.env` with `SOLAR_LOG_NAME=PV-Anlage`, `FTP_HOST=10.0.0.5`, `FTP_DIRECTORY=/`
- **WHEN** the service starts
- **THEN** the config file holds one enabled FTP installation `PV-Anlage` for host `10.0.0.5` and directory `/`, and its imports continue under system `PV-Anlage`

#### Scenario: Fresh install without env
- **WHEN** no config file and none of these variables exist
- **THEN** the service starts with no installations, and the UI asks the user to add one

### Requirement: One-time import of InfluxDB settings from environment
When no config file exists at start-up, the service SHALL take the InfluxDB settings from `INFLUXDB_HOST`, `INFLUXDB_PORT` (default 8086), `INFLUXDB_ORG`, `INFLUXDB_BUCKET` and `INFLUXDB_TOKEN`, combining host and port into the URL. Unset variables SHALL leave the matching setting empty.

#### Scenario: Influx variables present
- **GIVEN** no config file and `INFLUXDB_HOST=http://influxdb`, `INFLUXDB_ORG=home`, `INFLUXDB_BUCKET=solar`, `INFLUXDB_TOKEN=t`
- **WHEN** the service starts
- **THEN** the stored InfluxDB URL is `http://influxdb:8086` with org `home`, bucket `solar` and token set

### Requirement: Environment ignored once configured
Once a config file exists, the service SHALL ignore the installation and InfluxDB env variables, and SHALL log one notice when any of them is set.

#### Scenario: Env ignored after first start
- **GIVEN** a config file exists
- **WHEN** the service starts with a different `FTP_HOST` in the environment
- **THEN** the stored installation is unchanged and a notice says the env variables are ignored

### Requirement: Secrets are write-only
The configuration API SHALL never return FTP passwords or the InfluxDB token. It SHALL instead report whether each one is set. When a save request leaves a secret out, the stored value SHALL be kept. An explicit empty value SHALL clear it.

#### Scenario: Reading an installation
- **WHEN** the UI loads installation `Dach`, whose FTP password is set
- **THEN** the response has `passwordSet: true` and no password value

#### Scenario: Saving without touching the password
- **WHEN** the user changes only the interval of `Dach`
- **THEN** the stored FTP password is unchanged

### Requirement: Configuration API
Behind authentication, the service SHALL offer:
- `GET/POST /api/installations`
- `GET/PUT/DELETE /api/installations/:id`
- `GET/PUT /api/influx`

All of them SHALL use JSON. Successful changes SHALL be persisted before the response is sent. An unknown id SHALL return `404`.

#### Scenario: Delete installation
- **WHEN** the user deletes installation `Scheune`
- **THEN** the response is `204`, it no longer appears in `GET /api/installations`, and its scheduling stops

### Requirement: Renaming warns about the system tag
Renaming an installation SHALL be allowed. The API response and the UI SHALL state that new data will be written under the new `system` tag while old data stays under the old name.

#### Scenario: Rename
- **WHEN** the user renames `PV-Anlage` to `Dach`
- **THEN** the rename is saved, later imports write `system=Dach`, and the user is shown the tag warning before confirming

### Requirement: FTP connection test
`POST /api/installations/test` (authenticated) SHALL try the given source settings without storing them. It SHALL log in, list the directory, and report whether `base_vars.js` is present and how many inverters it defines. A missing password with a given `installationId` SHALL use that installation's stored password. The test SHALL time out after 15 s.

#### Scenario: Successful FTP test
- **WHEN** the user tests host `10.0.0.5`, directory `/` with valid credentials
- **THEN** the result is `ok` with `baseVarsFound: true` and the number of inverters

#### Scenario: Wrong FTP password
- **WHEN** the user tests with a wrong password
- **THEN** the result is `error` with the server's login error message, and nothing is stored

#### Scenario: Unreachable host
- **WHEN** the host does not answer
- **THEN** the result is `error` with a timeout message after at most 15 s

### Requirement: InfluxDB connection test
`POST /api/influx/test` (authenticated) SHALL check, without storing anything or writing data points, that the given InfluxDB URL is reachable and that the bucket exists and is writable with the token. A missing token SHALL use the stored token. The test SHALL time out after 15 s.

#### Scenario: Valid settings
- **WHEN** the user tests a reachable InfluxDB with a token that can write the bucket
- **THEN** the result is `ok`

#### Scenario: InfluxDB token without write access
- **WHEN** the token can read but not write the bucket
- **THEN** the result is `error` stating that write access is missing
