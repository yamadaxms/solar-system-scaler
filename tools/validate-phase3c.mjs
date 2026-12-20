#!/usr/bin/env node
// 保存済みの独立Horizons参照値と実装を比較する開発用検証。外部通信は行わない。
import { readSpacecraft } from './read-spacecraft.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import vm from 'node:vm';

const ROOT = process.env.SOLAR_VALIDATION_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '..');
const AU_KM = 149597870.7;
const SUN_DIAMETER_KM = 1391400;
const json = async path => JSON.parse(await readFile(join(ROOT, path), 'utf8'));
const writeJson = async (path, value) => writeFile(join(ROOT, path), `${JSON.stringify(value, null, 2)}\n`);
const hash = text => createHash('sha256').update(text).digest('hex');
const axes = ['x', 'y', 'z'];
const length = v => Math.hypot(...axes.map(axis => v[axis]));

function compare(actual, expected) {
  const componentErrorAu = Object.fromEntries(axes.map(axis => [axis, actual[axis] - expected[axis]]));
  const componentErrorKm = Object.fromEntries(axes.map(axis => [axis, componentErrorAu[axis] * AU_KM]));
  const vectorErrorAu = length(componentErrorAu);
  const vectorKm = vectorErrorAu * AU_KM;
  const referenceDistanceAu = length(expected);
  const distanceErrorKm = Math.abs(length(actual) - referenceDistanceAu) * AU_KM;
  const cross = Math.hypot(actual.y * expected.z - actual.z * expected.y,
    actual.z * expected.x - actual.x * expected.z, actual.x * expected.y - actual.y * expected.x);
  const dot = axes.reduce((sum, axis) => sum + actual[axis] * expected[axis], 0);
  return { componentErrorAu, componentErrorKm, vectorErrorAu, vectorKm, referenceDistanceAu, distanceErrorKm,
    distanceRelative: distanceErrorKm / (referenceDistanceAu * AU_KM), vectorRelative: vectorErrorAu / referenceDistanceAu,
    directionArcmin: Math.atan2(cross, dot) * 180 / Math.PI * 60,
    projectionDistanceErrorKm: Math.abs(Math.hypot(actual.x, actual.y) - Math.hypot(expected.x, expected.y)) * AU_KM,
    signedZErrorKm: componentErrorKm.z,
    modelErrorMAtSun1m: vectorKm / SUN_DIAMETER_KM,
    modelErrorMAtSun100m: vectorKm / SUN_DIAMETER_KM * 100 };
}

async function validateSpacecraft() {
  const datasets = await readSpacecraft(ROOT);
  const { interpolateSpacecraft } = await import(pathToFileURL(join(ROOT, 'js/spacecraft.js')));
  const reference = await json('tests/fixtures/spacecraft-reference.json');
  const cases = []; const byBody = {};
  for (const request of reference.requests) {
    const rawText = await readFile(join(ROOT, request.rawFile), 'utf8');
    if (hash(rawText) !== request.sha256) throw new Error(`独立参照のハッシュ不一致: ${request.rawFile}`);
  }
  for (const bodyId of datasets.keys()) {
    if (!reference.cases.some(item => item.bodyId === bodyId)) throw new Error(bodyId + ': 独立参照なし');
    const dataset = datasets.get(bodyId);
    const originalRawFile = `tests/fixtures/horizons-spacecraft/raw/${bodyId}-2020-01-01-2040-01-01-1d.json`;
    const originalRawText = await readFile(join(ROOT, originalRawFile), 'utf8');
    const originalPayload = JSON.parse(originalRawText);
    const originalRaw = (originalPayload.payload ?? originalPayload).result;
    const originalSamples = originalRaw.split('$$SOE')[1].split('$$EOE')[0].trim().split(/\r?\n/).map(line => {
      const values = line.split(',').map(value => value.trim());
      return [Number(values[0]), ...values.slice(2, 5).map(Number)];
    });
    const samplesPreserved = JSON.stringify(originalSamples) === JSON.stringify(dataset.samples);
    if (!samplesPreserved) throw new Error(`${bodyId}: 元応答から取得済みの座標値が変更されています`);
    const sourceRequest = reference.requests.find(request => request.bodyId === bodyId);
    const result = { count: 0, sampleCount: dataset.samples.length, sampleStepDays: dataset.stepDays,
      period: dataset.validPeriod, sourceMatches: dataset.source.ephemerisSource === sourceRequest.ephemerisSource,
      originalEphemerisSource: dataset.source.ephemerisSource, referenceEphemerisSource: sourceRequest.ephemerisSource,
      samplesPreserved, originalRawFile, originalRawSha256: hash(originalRawText), sampleArraySha256: hash(JSON.stringify(dataset.samples)),
      maxVectorKm: 0, maxModelErrorMAtSun1m: 0, maxModelErrorMAtSun100m: 0, maxComponentErrorKm: { x: 0, y: 0, z: 0 }, passed: true };
    byBody[bodyId] = result;
    for (const item of reference.cases.filter(entry => entry.bodyId === bodyId)) {
      if (dataset.samples.some(sample => sample[0] === item.jdTdb)) throw new Error('中間参照が収録点と一致しています');
      const actual = interpolateSpacecraft(dataset, item.jdTdb);
      const metrics = compare(actual, item.vectorAu);
      const passed = metrics.vectorKm <= 13914 && result.sourceMatches;
      cases.push({ ...item, interpolatedVectorAu: { x: actual.x, y: actual.y, z: actual.z }, ...metrics, passed });
      result.count++;
      if (metrics.vectorKm > result.maxVectorKm) {
        result.maxVectorKm = metrics.vectorKm; result.maxErrorJdTdb = item.jdTdb; result.maxErrorCalendarTdb = item.calendarTdb;
      }
      result.maxModelErrorMAtSun1m = Math.max(result.maxModelErrorMAtSun1m, metrics.modelErrorMAtSun1m);
      result.maxModelErrorMAtSun100m = Math.max(result.maxModelErrorMAtSun100m, metrics.modelErrorMAtSun100m);
      for (const axis of axes) result.maxComponentErrorKm[axis] = Math.max(result.maxComponentErrorKm[axis], Math.abs(metrics.componentErrorKm[axis]));
      result.passed &&= passed;
    }
    console.log(`${bodyId}: ${result.count}参照、最大${result.maxVectorKm.toPrecision(9)}km / 模型1mで${result.maxModelErrorMAtSun1m.toExponential(6)}m ${result.passed ? 'PASS' : 'FAIL'}`);
  }
  const summary = { generatedAt: new Date().toISOString(), referenceVersion: reference.referenceVersion,
    method: 'Runtime linear interpolation vs independently fetched JPL Horizons geometric midpoint vectors, same ephemeris source',
    thresholds: { vectorKm: 13914, modelErrorMAtSun1m: 0.01, modelErrorMAtSun100m: 1 },
    caseCount: cases.length, passedCount: cases.filter(item => item.passed).length, failedCount: cases.filter(item => !item.passed).length,
    limitation: '有限個の抽出日時での補間誤差。収録期間内の全連続時刻または元の軌道データの実位置に対する精度保証ではない。',
    byBody, cases };
  await writeJson('tests/fixtures/spacecraft-validation-summary.json', summary);
  return summary.failedCount === 0;
}

function parseMoonRows(payload) {
  const raw = payload.result;
  if (!raw?.includes('$$SOE') || !/^Reference frame\s*:\s*Ecliptic of J2000\.0\s*$/m.test(raw)
    || !/^Output type\s*:\s*GEOMETRIC cartesian states\s*$/m.test(raw)) throw new Error('月独立参照条件が不一致です');
  return raw.split('$$SOE')[1].split('$$EOE')[0].trim().split(/\r?\n/).map(line => {
    const row = line.split(',').map(value => value.trim());
    return { jdUt: Number(row[0]), tdbMinusUtS: Number(row[2]), vectorAu: { x: Number(row[3]), y: Number(row[4]), z: Number(row[5]) } };
  });
}

async function validateMoon() {
  const context = { Date }; vm.createContext(context);
  vm.runInContext(await readFile(join(ROOT, 'lib/astronomy-engine-2.1.19/astronomy.browser.js'), 'utf8'), context);
  const engine = context.Astronomy;
  const { calculateMoonPosition, getTimeMetadata } = await import(pathToFileURL(join(ROOT, 'js/astronomy.js')));
  const cases = []; const byCenter = {}; const requests = [];
  let maxRoundTripVectorKm = 0;
  for (const centerBodyId of ['earth', 'sun']) {
    const result = { count: 0, passedCount: 0, failedCount: 0, maxDistanceErrorKm: 0, maxDistanceRelative: 0,
      maxVectorKm: 0, maxVectorRelative: 0, maxDirectionArcmin: 0, maxTimeScaleDifferenceS: 0,
      maxTimeAlignedDistanceErrorKm: 0, maxTimeAlignedVectorKm: 0, maxTimeAlignedDirectionArcmin: 0 };
    byCenter[centerBodyId] = result;
    for (const prefix of ['moon-preflight', 'moon-additional']) {
      const base = `tests/fixtures/horizons-spacecraft/${prefix}-${centerBodyId}`;
      const rawText = await readFile(join(ROOT, `${base}.json`), 'utf8');
      const raw = JSON.parse(rawText);
      const request = await json(`${base}-request.json`);
      const rows = parseMoonRows(raw);
      if (rows.length !== request.dates.length) throw new Error('月参照日時数が不一致です');
      requests.push({ centerBodyId, rawFile: `${base}.json`, sha256: hash(rawText), request: request.request,
        retrievedAt: request.retrievedAt ?? null, apiSignature: raw.signature });
      for (let index = 0; index < rows.length; index++) {
        const utc = request.dates[index]; const reference = rows[index];
        const position = calculateMoonPosition(utc, { engine });
        const actual = centerBodyId === 'earth' ? position.geocentricVectorAu : position;
        const metrics = compare(actual, reference.vectorAu);
        const time = getTimeMetadata(utc, { engine });
        const timeScaleDifferenceS = time.ttMinusUtcSeconds - reference.tdbMinusUtS;
        // 原因分離専用の反実仮想。TDB≈TT（周期差最大2ms）として参照と同一の力学時で評価する。
        // 参照側の時刻差を使うのは診断だけに限定する。
        const alignedTime = engine.AstroTime.FromTerrestrialTime(reference.jdUt - 2451545 + reference.tdbMinusUtS / 86400);
        const rotation = engine.Rotation_EQJ_ECL();
        const alignedGeo = engine.RotateVector(rotation, engine.GeoMoon(alignedTime));
        const alignedEarth = engine.RotateVector(rotation, engine.HelioVector(engine.Body.Earth, alignedTime));
        const aligned = centerBodyId === 'earth' ? alignedGeo : Object.fromEntries(axes.map(axis => [axis, alignedGeo[axis] + alignedEarth[axis]]));
        const timeAlignedMetrics = compare(aligned, reference.vectorAu);
        const earth = engine.RotateVector(rotation, engine.HelioVector(engine.Body.Earth, engine.AstroTime.FromTerrestrialTime(time.ttDays)));
        maxRoundTripVectorKm = Math.max(maxRoundTripVectorKm, Math.hypot(...axes.map(axis => position[axis] - earth[axis] - position.geocentricVectorAu[axis])) * AU_KM);
        const distancePassed = centerBodyId === 'earth' ? metrics.distanceErrorKm <= 100 : metrics.distanceRelative <= 0.001;
        const vectorPassed = metrics.vectorRelative <= 0.001;
        const directionPassed = metrics.directionArcmin <= 1;
        const passed = distancePassed && vectorPassed && directionPassed;
        cases.push({ centerBodyId, utc, rawFile: `${base}.json`, referenceVectorAu: reference.vectorAu,
          actualVectorAu: Object.fromEntries(axes.map(axis => [axis, actual[axis]])), metrics,
          ttMinusUtcSeconds: time.ttMinusUtcSeconds, referenceTdbMinusUtS: reference.tdbMinusUtS, timeScaleDifferenceS,
          timeAlignedMetrics, distancePassed, vectorPassed, directionPassed, passed });
        result.count++; if (passed) result.passedCount++; else result.failedCount++;
        for (const [key, value] of Object.entries({ maxDistanceErrorKm: metrics.distanceErrorKm,
          maxDistanceRelative: metrics.distanceRelative, maxVectorKm: metrics.vectorKm, maxVectorRelative: metrics.vectorRelative,
          maxDirectionArcmin: metrics.directionArcmin, maxTimeScaleDifferenceS: Math.abs(timeScaleDifferenceS),
          maxTimeAlignedDistanceErrorKm: timeAlignedMetrics.distanceErrorKm, maxTimeAlignedVectorKm: timeAlignedMetrics.vectorKm,
          maxTimeAlignedDirectionArcmin: timeAlignedMetrics.directionArcmin })) {
          if (value > result[key]) { result[key] = value; result[`${key}Utc`] = utc; }
        }
      }
    }
    console.log(`Moon ${centerBodyId}: ${result.count}参照、距離最大${result.maxDistanceErrorKm.toFixed(6)}km、方向最大${result.maxDirectionArcmin.toFixed(9)}分角、失敗${result.failedCount}。同一TT診断方向最大${result.maxTimeAlignedDirectionArcmin.toFixed(9)}分角`);
  }
  const summary = { generatedAt: new Date().toISOString(), engineVersion: '2.1.19',
    source: { name: 'NASA/JPL Horizons', documentation: 'https://ssd.jpl.nasa.gov/horizons/manual.html',
      frame: 'J2000 mean ecliptic / ICRF', unit: 'AU', correction: 'NONE', timeScale: 'UT input/output; UTC from 1962, prior epochs UT1' },
    method: 'Before 2017 UTC≈UT1 and default Espenak/Meeus ΔT, from 2017 TT−UTC = 69.184 s; coordinate and angle errors computed against independent Horizons vectors',
    angleFormula: 'atan2(norm(actual × reference), actual · reference) × 180/π × 60',
    thresholds: { geocentricDistanceKm: 100, heliocentricDistanceRelative: 0.001, vectorRelative: 0.001, directionArcmin: 1 },
    timeAlignedExperiment: 'Diagnostic only: AstroTime.FromTerrestrialTime(JDUT−2451545+(TDB−UT)/86400), approximating TDB≈TT within 2ms. Production time conversion unchanged.',
    maxHeliocentricSubtractionRoundTripKm: maxRoundTripVectorKm,
    caseCount: cases.length, passedCount: cases.filter(item => item.passed).length, failedCount: cases.filter(item => !item.passed).length,
    status: cases.some(item => !item.passed) ? 'awaiting_user_decision' : 'passed',
    limitation: '有限個の抽出日時の結果であり全連続時刻の保証ではない。将来UTCはHorizonsも最後の既知うるう秒を延長する仮定であり、将来の実UTCとの一致を保証しない。',
    byCenter, requests, cases };
  await writeJson('tests/fixtures/moon-validation-summary.json', summary);
  return summary.failedCount === 0;
}

let passed = true;
if (process.argv.includes('--spacecraft')) passed = await validateSpacecraft();
else if (process.argv.includes('--moon')) passed = await validateMoon();
else { const spacecraftPassed = await validateSpacecraft(); const moonPassed = await validateMoon(); passed = spacecraftPassed && moonPassed; }
if (!passed) process.exitCode = 1;
