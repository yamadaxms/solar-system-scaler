// 開発専用。実ライブラリと独立Horizons参照値を比較し、本番処理には含めない。
// 実行例: node scripts/validate-astronomy-reference.cjs --write-summary
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const libraryPath = path.join(root, 'lib/astronomy-engine-2.1.19/astronomy.browser.js');
const referencePath = path.join(root, 'tests/fixtures/astronomy-reference.json');
const library = fs.readFileSync(libraryPath, 'utf8');
const reference = JSON.parse(fs.readFileSync(referencePath, 'utf8'));
const context = vm.createContext({});
vm.runInContext(library, context);
const astronomy = context.Astronomy;
const rotation = astronomy.Rotation_EQJ_ECL();
const bodyNames = { mercury: 'Mercury', venus: 'Venus', earth: 'Earth', mars: 'Mars',
  jupiter: 'Jupiter', saturn: 'Saturn', uranus: 'Uranus', neptune: 'Neptune', pluto: 'Pluto' };
const tolerance = { relativeDistance: 0.001, relativeVector: 0.001, directionDeg: 1 / 60 };
const stats = {};
let failures = 0;
let maximumTimeDifference = { seconds: 0, utc: null };
for (const item of reference.cases) {
  // realmを跨ぐDateのinstanceofを避け、公式MakeTime(number)のUT日数を使う。
  const time = astronomy.MakeTime((Date.parse(item.utc) - Date.parse('2000-01-01T12:00:00Z')) / 86400000);
  const vector = astronomy.RotateVector(rotation, astronomy.HelioVector(astronomy.Body[bodyNames[item.bodyId]], time));
  const expected = item.vectorAu;
  const distanceAu = Math.hypot(vector.x, vector.y, vector.z);
  const vectorDifferenceAu = Math.hypot(vector.x - expected.x, vector.y - expected.y, vector.z - expected.z);
  const relativeDistance = Math.abs(distanceAu - item.distanceAu) / item.distanceAu;
  const relativeVector = vectorDifferenceAu / item.distanceAu;
  const cross = Math.hypot(vector.y * expected.z - vector.z * expected.y,
    vector.z * expected.x - vector.x * expected.z, vector.x * expected.y - vector.y * expected.x);
  const dot = vector.x * expected.x + vector.y * expected.y + vector.z * expected.z;
  const directionDeg = Math.atan2(cross, dot) * 180 / Math.PI;
  const timeDifferenceS = (time.tt - time.ut) * 86400 - item.tdbMinusUtS;
  const summary = stats[item.bodyId] ??= { count: 0, maxRelativeDistance: 0,
    maxRelativeVector: 0, maxVectorKm: 0, maxDirectionDeg: 0 };
  summary.count += 1;
  if (relativeDistance > summary.maxRelativeDistance) {
    summary.maxRelativeDistance = relativeDistance;
    summary.distanceWorstDate = item.utc;
  }
  if (relativeVector > summary.maxRelativeVector) {
    summary.maxRelativeVector = relativeVector;
    summary.vectorWorstDate = item.utc;
  }
  summary.maxVectorKm = Math.max(summary.maxVectorKm, vectorDifferenceAu * 149597870.7);
  summary.maxDirectionDeg = Math.max(summary.maxDirectionDeg, directionDeg);
  if (Math.abs(timeDifferenceS) > maximumTimeDifference.seconds) {
    maximumTimeDifference = { seconds: Math.abs(timeDifferenceS), utc: item.utc };
  }
  if (relativeDistance > tolerance.relativeDistance || relativeVector > tolerance.relativeVector
    || directionDeg > tolerance.directionDeg) failures += 1;
}
const frameChecks = reference.frameCheckCases.map((item) => {
  const time = astronomy.AstroTime.FromTerrestrialTime(item.ttJulianDay - 2451545);
  const vector = astronomy.RotateVector(rotation, astronomy.HelioVector(astronomy.Body[bodyNames[item.bodyId]], time));
  return { bodyId: item.bodyId, ttJulianDay: item.ttJulianDay,
    vectorDifferenceKm: Math.hypot(vector.x - item.vectorAu.x, vector.y - item.vectorAu.y,
      vector.z - item.vectorAu.z) * 149597870.7,
    relativeDistance: Math.abs(Math.hypot(vector.x, vector.y, vector.z)
      - Math.hypot(...Object.values(item.vectorAu))) / Math.hypot(...Object.values(item.vectorAu)) };
});
const report = { libraryVersion: '2.1.19',
  librarySha256: crypto.createHash('sha256').update(library).digest('hex'),
  referenceVersion: reference.referenceVersion, testedAt: '2026-12-07',
  environment: 'actual Astronomy Engine browser distribution evaluated in Node vm; browser integration tested separately',
  timeComparison: 'End-to-end: same civil labels as UTC (UT1 before 1962); Astronomy Engine default TT approximation versus Horizons UT conversion',
  caseCount: reference.cases.length, failures, tolerance, maximumTimeDifference,
  bodyStatistics: stats, frameChecks,
  limitations: ['Sampled dates do not prove a continuous worst-case bound.',
    'Horizons future UTC conversion freezes the last known leap second; future physical UTC is not known.',
    'Geocentric 100km and Moon/probe interpolation requirements belong to Phase 3-B/C and are not established by heliocentric tests.'] };
if (process.argv.includes('--write-summary')) {
  fs.writeFileSync(path.join(root, 'tests/fixtures/astronomy-validation-summary.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify(report, null, 2));
if (failures) process.exitCode = 1;
