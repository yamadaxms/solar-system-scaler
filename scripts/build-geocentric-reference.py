#!/usr/bin/env python3
"""開発専用: 保存済みHorizons太陽中心参照をDecimalで地球中心へ変換する。通信しない。"""
from decimal import Decimal, localcontext
from pathlib import Path
import hashlib
import json

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'tests/fixtures/astronomy-reference.json'
DESTINATION = ROOT / 'tests/fixtures/geocentric-reference.json'


def build():
    original = SOURCE.read_bytes()
    reference = json.loads(original, parse_float=Decimal)
    grouped = {}
    for item in reference['cases']:
        grouped.setdefault(item['utc'], {})[item['bodyId']] = item['vectorAu']
    cases = []
    with localcontext() as context:
        context.prec = 50
        for utc, vectors in sorted(grouped.items()):
            earth = vectors['earth']
            values = {'sun': dict.fromkeys('xyz', Decimal(0)), **vectors}
            for body_id, vector in values.items():
                relative = {axis: Decimal(vector[axis]) - Decimal(earth[axis]) for axis in 'xyz'}
                distance = sum(value * value for value in relative.values()).sqrt()
                projected = (relative['x'] ** 2 + relative['y'] ** 2).sqrt()
                cases.append({'bodyId': body_id, 'centerBodyId': 'earth', 'utc': utc,
                              'vectorAu': {axis: float(value) for axis, value in relative.items()},
                              'distanceAu': float(distance), 'projectedDistanceAu': float(projected),
                              'relativeZAu': float(relative['z'])})
    output = {'schemaVersion': 1, 'referenceVersion': 'horizons-geocentric-2026-12-08-1',
              'sourceReference': 'astronomy-reference.json', 'sourceReferenceVersion': reference['referenceVersion'],
              'sourceSha256': hashlib.sha256(original).hexdigest(),
              'method': 'Python Decimal precision 50: independent cached Horizons target vector minus Earth (399) vector; square-root norms. Production JavaScript is not used.',
              'frame': 'J2000 mean ecliptic, Earth body center', 'unit': 'AU',
              'timeCondition': reference['source']['timeScale'],
              'source': 'https://ssd.jpl.nasa.gov/horizons/manual.html',
              'notes': ['No network access is performed by this script or the application.',
                        'This is a translation of independent JPL vectors, not a new orbit model.',
                        'Earth self-distance is zero and direction is undefined.'],
              'cases': cases}
    DESTINATION.write_text(json.dumps(output, ensure_ascii=False, indent=2) + '\n')
    print(f'{len(cases)} geocentric references / {len(grouped)} epochs written')


if __name__ == '__main__':
    build()
