#!/usr/bin/env python3
"""Generate golden InfluxDB points from the (last) Python implementation.

Run from the repository root on a checkout that still contains the Python
package `solarlog_exporter/` (the last Python commit), with its requirements
installed:

    python3 scripts/python-golden.py

It parses the fixture sets below with a fixed last-record time and writes
`tests/golden/<set>.json`. The Node test suite compares its own output against
these files.
"""
import json
import os
import sys
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
os.environ.setdefault("SOLAR_LOG_NAME", "PV-Anlage")
os.environ.setdefault("TIMEZONE", "Europe/Berlin")

import pytz  # noqa: E402
from solarlog_exporter.parser import ConfigParser, DataParser  # noqa: E402

# set name -> (base_vars.js, data files in read order); paths relative to repo root
SETS = {
    "assets": ("tests/assets/base_vars.js", [f"tests/assets/{f}" for f in
               ["minTEST.js", "min160429.js", "min220102.js", "days.js", "days_hist.js", "min_day.js"]]),
    "pdc_test": ("tests/pdc_test/base_vars.js", ["tests/pdc_test/min230721.js", "tests/pdc_test/days_hist.js"]),
    "groups": ("tests/groups/base_vars.js", ["tests/pdc_test/min230721.js", "tests/pdc_test/days_hist.js"]),
}
LAST_RECORD = pytz.timezone("Europe/Berlin").localize(datetime(2021, 3, 1))


def typed(value):
    if isinstance(value, bool):
        raise TypeError("unexpected bool field")
    if isinstance(value, int):
        return {"type": "int", "value": value}
    return {"type": "float", "value": float(value)}


def main():
    out_dir = os.path.join(ROOT, "tests", "golden")
    os.makedirs(out_dir, exist_ok=True)
    for name, (base_vars, files) in SETS.items():
        config = ConfigParser()
        config.parse_file(os.path.join(ROOT, base_vars))
        inverters = config.get_inverters()
        parser = DataParser(inverters, LAST_RECORD)
        for f in files:
            parser.parse_file(os.path.join(ROOT, f))
        points = []
        for p in inverters.get_inverter_datapoints_to_influx():
            points.append({
                "measurement": p["measurement"],
                "tags": dict(sorted(p["tags"].items())),
                "time": p["time"],
                "fields": {k: typed(v) for k, v in sorted(p["fields"].items())},
            })
        points.sort(key=lambda p: (p["measurement"], json.dumps(p["tags"], sort_keys=True), p["time"]))
        meta = {"set": name, "baseVars": base_vars, "files": files,
                "lastRecord": LAST_RECORD.isoformat(), "system": os.environ["SOLAR_LOG_NAME"],
                "timezone": os.environ["TIMEZONE"]}
        with open(os.path.join(out_dir, f"{name}.json"), "w", encoding="utf-8") as fh:
            # one point per line keeps diffs readable
            fh.write('{"meta": ' + json.dumps(meta, ensure_ascii=False) + ',\n "points": [\n')
            fh.write(",\n".join(json.dumps(p, ensure_ascii=False) for p in points))
            fh.write("\n]}\n")
        print(f"{name}: {len(points)} points")


if __name__ == "__main__":
    main()
