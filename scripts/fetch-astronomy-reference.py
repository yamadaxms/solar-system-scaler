#!/usr/bin/env python3
"""開発専用: JPL Horizonsの独立参照値を取得・再解析する。本番から呼ばない。"""

import argparse
import csv
from datetime import datetime, timezone
import hashlib
import io
import json
import math
from pathlib import Path
import re
import urllib.parse
import urllib.request


ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / 'tests' / 'fixtures' / 'horizons'
DESTINATION = ROOT / 'tests' / 'fixtures' / 'astronomy-reference.json'
ENDPOINT = 'https://ssd.jpl.nasa.gov/api/horizons.api'
TARGETS = [('mercury', 199), ('venus', 299), ('earth', 399), ('mars', 499),
           ('jupiter', 599), ('saturn', 699), ('uranus', 799), ('neptune', 899), ('pluto', 999)]
COMMON = {'format': 'text', 'EPHEM_TYPE': "'VECTORS'", 'CENTER': "'500@10'",
          'REF_PLANE': "'ECLIPTIC'", 'REF_SYSTEM': "'ICRF'", 'OUT_UNITS': "'AU-D'",
          'VEC_CORR': "'NONE'", 'VEC_TABLE': "'2'", 'CSV_FORMAT': "'YES'",
          'VEC_DELTA_T': "'YES'", 'CAL_TYPE': "'GREGORIAN'", 'TIME_DIGITS': "'FRACSEC'"}


def epochs():
    dates = {f'{year}-01-01T00:00:00Z' for year in range(1900, 2101)}
    for year in [1900, 2026, 2100]:
        dates.update(f'{year}-{month:02}-15T12:00:00Z' for month in range(1, 13))
    dates.update(['2000-01-01T12:00:00Z', '2000-02-29T12:34:56Z',
                  '2016-12-31T23:59:59Z', '2017-01-01T00:00:00Z',
                  '2100-12-31T23:59:59Z'])
    return sorted(dates)


def jd(iso):
    return datetime.fromisoformat(iso.replace('Z', '+00:00')).timestamp() / 86400 + 2440587.5


def fetch(parameters, path):
    # JPL Fair Useに従い、必ず順次取得し既存応答を再利用する。
    if path.exists():
        return path.read_text()
    url = ENDPOINT + '?' + urllib.parse.urlencode(parameters)
    request = urllib.request.Request(url, headers={'User-Agent': 'SolarSystemScaler-development-reference/1.0'})
    result = urllib.request.urlopen(request, timeout=60).read().decode('utf-8')
    if '$$SOE' not in result:
        raise RuntimeError(f'{path.name}: vector response missing: {result[-1800:]}')
    path.write_text(result)
    return result


def parse(text):
    if 'GEOMETRIC cartesian states' not in text or 'Ecliptic of J2000.0' not in text:
        raise ValueError('Unexpected correction/frame')
    rows = []
    for values in csv.reader(io.StringIO(text.split('$$SOE')[1].split('$$EOE')[0].strip())):
        rows.append({'jd': float(values[0]), 'calendar': values[1].strip(),
                     'tdbMinusInputS': float(values[2]),
                     'vectorAu': dict(zip('xyz', map(float, values[3:6])))})
    return rows


def metadata(text, path, parameters):
    return {'rawFile': str(path.relative_to(ROOT)),
            'sha256': hashlib.sha256(text.encode()).hexdigest(),
            'request': parameters,
            'target': re.search(r'Target body name:\s*([^\n]+)', text).group(1).strip(),
            'center': re.search(r'Center body name:\s*([^\n]+)', text).group(1).strip(),
            'ephemerisRun': re.search(r'Ephemeris /[^\n]+', text).group(0).strip()}


def build(online=False):
    RAW.mkdir(parents=True, exist_ok=True)
    dates = epochs()
    cases = []
    requests = []
    for body, number in TARGETS:
        # URL長の環境差を避け、小分けにする。並列リクエストは行わない。
        for start in range(0, len(dates), 65):
            batch = dates[start:start + 65]
            path = RAW / f'{body}-ut-{start // 65 + 1}.txt'
            parameters = {**COMMON, 'COMMAND': f"'{number}'", 'TIME_TYPE': "'UT'",
                          'TLIST': "'" + ','.join(f'{jd(date):.9f}' for date in batch) + "'"}
            text = fetch(parameters, path) if online else path.read_text()
            rows = parse(text)
            if len(rows) != len(batch):
                raise ValueError(f'{body}: expected {len(batch)} dates, got {len(rows)}')
            requests.append(metadata(text, path, parameters))
            for date, row in zip(batch, rows):
                if abs(jd(date) - row['jd']) > 1e-8:
                    raise ValueError(f'{body}: epoch mismatch at {date}')
                vector = row['vectorAu']
                cases.append({'bodyId': body, 'horizonsId': number, 'utc': date,
                              'vectorAu': vector, 'distanceAu': math.hypot(*vector.values()),
                              'tdbMinusUtS': row['tdbMinusInputS'], 'rawFile': str(path.relative_to(ROOT))})
            print(f'{body}: {start + len(rows)}/{len(dates)} independent UT vectors', flush=True)
    # J2000.0 TTでEQJ→ECLの固定回転・符号を別検証する。
    path = RAW / 'earth-j2000-tt.txt'
    parameters = {**COMMON, 'COMMAND': "'399'", 'TIME_TYPE': "'TT'", 'TLIST': "'2451545.0'"}
    text = fetch(parameters, path) if online else path.read_text()
    row = parse(text)[0]
    requests.append(metadata(text, path, parameters))
    output = {'schemaVersion': 1, 'referenceVersion': 'horizons-2026-12-07-1',
              'source': {'name': 'NASA/JPL Horizons', 'api': ENDPOINT,
                         'apiDocumentation': 'https://ssd-api.jpl.nasa.gov/doc/horizons.html',
                         'manual': 'https://ssd.jpl.nasa.gov/horizons/manual.html',
                         'retrievedAt': datetime.now(timezone.utc).isoformat(),
                         'center': '500@10 (Sun body center)', 'frame': 'Ecliptic of J2000.0 / ICRF',
                         'units': 'AU', 'correction': 'NONE (geometric)',
                         'timeScale': 'UT input/output: UT1 before 1962, UTC thereafter; future UTC uses last known leap second',
                         'notes': 'Reference values come from independent JPL ephemerides. Astronomy Engine is not used to generate them. Dates before UTC existed are proleptic civil labels treated as UT1. Future UTC conversion remains uncertain.'},
              'requests': requests, 'cases': cases,
              'frameCheckCases': [{'bodyId': 'earth', 'horizonsId': 399, 'ttJulianDay': 2451545.0,
                                    'vectorAu': row['vectorAu'], 'reportedTdbMinusUtS': row['tdbMinusInputS'],
                                    'rawFile': str(path.relative_to(ROOT))}]}
    DESTINATION.write_text(json.dumps(output, ensure_ascii=False, indent=2) + '\n')
    print(f'Wrote {DESTINATION.relative_to(ROOT)}: {len(cases)} cases')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fetch', action='store_true', help='キャッシュ未収録の応答だけを公式APIから順次取得')
    build(parser.parse_args().fetch)
