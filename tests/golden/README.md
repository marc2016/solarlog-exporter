# Golden InfluxDB points

These files hold the InfluxDB points the **Python implementation** produced
for the fixture sets in `tests/`. The Node test suite (`tests/golden.test.ts`)
parses the same inputs and must produce exactly these points: same
measurement, tags, UTC time, field values and field types (`int`/`float`).

| File | `base_vars.js` | Data files |
|---|---|---|
| `assets.json` | `tests/assets/` | `minTEST.js`, `min160429.js`, `min220102.js`, `days.js`, `days_hist.js`, `min_day.js` |
| `pdc_test.json` | `tests/pdc_test/` | `min230721.js`, `days_hist.js` (from `tests/pdc_test/`) |
| `groups.json` | `tests/groups/` (15 inverters, groups `Süd`/`Nord`) | same as `pdc_test` |

All sets use last record `2021-03-01T00:00+01:00`, system `PV-Anlage` and
time zone `Europe/Berlin`.

## How they were produced

The parser code is the one in commit `0e4a01d` (the last change to
`solarlog_exporter/`); the fixture `base_vars.js` files were re-encoded to
Windows-1252, as written by a Solar-Log, before generating. To regenerate,
check out the last commit that still contains `solarlog_exporter/`, install
`pytz pyjsparser python-dotenv influxdb-client`, and run from the repo root:

```bash
python3 scripts/python-golden.py
```

The output is deterministic (sorted, one point per line).
