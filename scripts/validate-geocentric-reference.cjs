// 開発専用。独立Horizons地心参照と本番の中心変換・模型換算を比較する。
// Node環境: node scripts/validate-geocentric-reference.cjs --write-summary
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(root, 'lib/astronomy-engine-2.1.19/astronomy.browser.js'), 'utf8'), context);
for (const file of ['js/placement.js', 'js/scaler.js']) {
  const source = fs.readFileSync(path.join(root, file), 'utf8')
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  vm.runInContext(source, context, { filename: file });
}
const data = JSON.parse(fs.readFileSync(path.join(root, 'data/bodies.json'), 'utf8'));
const reference = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/geocentric-reference.json'), 'utf8'));
const engine = context.Astronomy;
const names = { sun: 'Sun', mercury: 'Mercury', venus: 'Venus', earth: 'Earth', mars: 'Mars', jupiter: 'Jupiter', saturn: 'Saturn', uranus: 'Uranus', neptune: 'Neptune', pluto: 'Pluto' };
const cache = new Map();
function modelsAt(utc) {
  if (!cache.has(utc)) {
    const time = engine.MakeTime((Date.parse(utc) - Date.parse('2000-01-01T12:00:00Z')) / 86400000);
    const rotation = engine.Rotation_EQJ_ECL();
    const positions = new Map(Object.entries(names).map(([id, name]) => {
      const value = engine.RotateVector(rotation, engine.HelioVector(engine.Body[name], time));
      return [id, { x: value.x, y: value.y, z: value.z, distanceAu: Math.hypot(value.x, value.y, value.z), frame: 'ECLJ2000', unit: 'AU' }];
    }));
    cache.set(utc, new Map(context.calculateActualModel(data, 1, positions, utc, { centerBodyId: 'earth', displayMode: 'actual' }).map(model => [model.id, model])));
  }
  return cache.get(utc);
}
const statistics = {};
let failures = 0;
let nearEarthNonzeroCount = 0;
for (const item of reference.cases) {
  const actual = modelsAt(item.utc).get(item.bodyId);
  const expected = item.vectorAu;
  const a = actual.vectorAu;
  const differenceAu = Math.hypot(a.x - expected.x, a.y - expected.y, a.z - expected.z);
  const distanceDifferenceAu = Math.abs(actual.geometricDistanceAu - item.distanceAu);
  const projectedDifferenceAu = Math.abs(actual.projectedDistanceAu - item.projectedDistanceAu);
  const zDifferenceAu = Math.abs(actual.relativeZAu - item.relativeZAu);
  const cross = Math.hypot(a.y * expected.z - a.z * expected.y, a.z * expected.x - a.x * expected.z, a.x * expected.y - a.y * expected.x);
  const dot = a.x * expected.x + a.y * expected.y + a.z * expected.z;
  const values = {
    distanceRelative: item.distanceAu === 0 ? 0 : distanceDifferenceAu / item.distanceAu,
    vectorRelative: item.distanceAu === 0 ? 0 : differenceAu / item.distanceAu,
    directionArcmin: item.distanceAu === 0 ? 0 : Math.atan2(cross, dot) * 180 / Math.PI * 60,
    distanceKm: distanceDifferenceAu * data.constants.auKm,
    vectorKm: differenceAu * data.constants.auKm,
    projectedKm: projectedDifferenceAu * data.constants.auKm,
    zKm: zDifferenceAu * data.constants.auKm,
  };
  const stats = statistics[item.bodyId] ??= { count: 0, minimumDistanceAu: Infinity };
  stats.count++;
  stats.minimumDistanceAu = Math.min(stats.minimumDistanceAu, item.distanceAu);
  for (const [key, value] of Object.entries(values)) {
    if (stats[key] == null || value > stats[key]) { stats[key] = value; stats[`${key}Utc`] = item.utc; }
  }
  let pass = actual.projectedDistanceAu <= actual.geometricDistanceAu;
  if (item.distanceAu === 0) pass &&= differenceAu === 0 && distanceDifferenceAu === 0;
  else if (item.distanceAu <= 0.01) { nearEarthNonzeroCount++; pass &&= values.distanceKm <= 100; }
  else pass &&= values.distanceRelative <= 0.001;
  pass &&= values.vectorRelative <= 0.001 && values.directionArcmin <= 1;
  if (!pass) failures++;
}
const report = { referenceVersion: reference.referenceVersion, testedAt: '2026-12-08', caseCount: reference.cases.length,
  tolerance: { relativeDistance: 0.001, relativeVector: 0.001, directionArcmin: 1, nearEarthDistanceAu: 0.01, nearEarthAbsoluteDistanceKm: 100 },
  nearEarthNonzeroCount, failures, bodyStatistics: statistics,
  notes: ['Coordinates use unchanged Astronomy Engine 2.1.19 UTC/TT approximation and J2000 mean-ecliptic rotation.',
    'Reference vectors are independent Horizons heliocentric body-center vectors translated using Decimal arithmetic.',
    'Self-center distance is zero. No nonzero near-Earth body is provided by the Phase 3-B target set.',
    'Sampled dates do not guarantee continuous-time maximum error. Moon/probes and their absolute near-Earth accuracy remain Phase 3-C.'] };
if (process.argv.includes('--write-summary')) fs.writeFileSync(path.join(root, 'tests/fixtures/geocentric-validation-summary.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
if (failures) process.exitCode = 1;
