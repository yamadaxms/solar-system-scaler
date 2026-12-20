#!/usr/bin/env node
// 開発時専用。独立した中間時刻をHorizonsへ順次要求し、原応答を再利用する。
import { readSpacecraft } from './read-spacecraft.mjs';
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = process.env.SOLAR_VALIDATION_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RAW_DIR = join(ROOT, 'tests/fixtures/horizons-spacecraft');
const ENDPOINT = 'https://ssd.jpl.nasa.gov/api/horizons.api';
const USER_AGENT = 'SolarSystemScaler/1.6 (+https://github.com/yamadaxms/solar-system-scaler)';
const COMMON = { format: 'json', OBJ_DATA: "'YES'", MAKE_EPHEM: "'YES'", EPHEM_TYPE: "'VECTORS'",
  REF_PLANE: "'ECLIPTIC'", REF_SYSTEM: "'ICRF'", OUT_UNITS: "'AU-D'", VEC_CORR: "'NONE'",
  VEC_TABLE: "'1'", CSV_FORMAT: "'YES'", CAL_TYPE: "'GREGORIAN'", TIME_DIGITS: "'FRACSEC'", TLIST_TYPE: "'JD'" };
const TARGETS = [['voyager-1', -31], ['voyager-2', -32], ['pioneer-10', -23], ['pioneer-11', -24], ['new-horizons', -98]];
const hash = text => createHash('sha256').update(text).digest('hex');
const jd = utc => Date.parse(utc) / 86400000 + 2440587.5;
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const exists = async path => { try { await access(path); return true; } catch { return false; } };

function parseResponse(payload, targetId, centerId, timeScale) {
  if (!['1.2', '1.3'].includes(payload?.signature?.version) || payload.signature.source !== 'NASA/JPL Horizons API'
    || payload.error || typeof payload.result !== 'string') throw new Error('Horizons応答版またはエラーを確認してください');
  const result = payload.result;
  const target = result.match(/^Target body name:\s*(.+)$/m)?.[1]?.trim();
  const center = result.match(/^Center body name:\s*(.+)$/m)?.[1]?.trim();
  if (!target?.includes(`(${targetId})`) || !center?.includes(`(${centerId})`)
    || !/^Center-site name:\s*BODY CENTER\s*$/m.test(result)
    || !/^Reference frame\s*:\s*Ecliptic of J2000\.0\s*$/m.test(result)
    || !/^Output type\s*:\s*GEOMETRIC cartesian states\s*$/m.test(result)
    || !/^Output units\s*:\s*AU-D\s*$/m.test(result) || !result.includes('$$SOE') || !result.includes('$$EOE')) {
    throw new Error('独立参照の対象・中心・フレーム・単位・補正条件が不一致です');
  }
  if (!result.includes(timeScale === 'UT' ? 'JDUT' : 'JDTDB')) throw new Error('参照の出力時刻系が不一致です');
  const rows = result.split('$$SOE')[1].split('$$EOE')[0].trim().split(/\r?\n/).map(line => {
    const cells = line.split(',').map(value => value.trim());
    const offset = timeScale === 'UT' ? 3 : 2;
    const vector = cells.slice(offset, offset + 3).map(Number);
    if (!Number.isFinite(Number(cells[0])) || vector.length !== 3 || !vector.every(Number.isFinite)) throw new Error('不正な参照座標です');
    return { jd: Number(cells[0]), calendar: cells[1], tdbMinusUtS: timeScale === 'UT' ? Number(cells[2]) : null,
      vectorAu: { x: vector[0], y: vector[1], z: vector[2] } };
  });
  return { rows, target, center, apiSignature: payload.signature,
    ephemerisSource: target.match(/\{source:\s*([^}]+)\}/)?.[1]?.trim() ?? 'unknown' };
}

async function fetchCached(name, request, { targetId, centerId, timeScale, dates = null }) {
  await mkdir(RAW_DIR, { recursive: true });
  const rawPath = join(RAW_DIR, `${name}.json`);
  const requestPath = join(RAW_DIR, `${name}-request.json`);
  let text;
  if (await exists(rawPath)) {
    if (!(await exists(requestPath))) throw new Error(`${name}: 対応する取得条件がなく再利用できません`);
    const previous = await readJson(requestPath);
    if (JSON.stringify(previous.request) !== JSON.stringify(request)) throw new Error(`${name}: 既存参照の要求条件が違います。別名で取得してください`);
    text = await readFile(rawPath, 'utf8');
  } else {
    const url = new URL(ENDPOINT);
    for (const [key, value] of Object.entries(request)) url.searchParams.set(key, value);
    // リトライ連打・並列要求をしない。429/5xx時はエラーで終了し、保存済み応答を維持する。
    const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`Horizons HTTP ${response.status}。時間を置いて再実行してください`);
    text = await response.text();
    parseResponse(JSON.parse(text), targetId, centerId, timeScale);
    await writeFile(requestPath, `${JSON.stringify({ request, dates, retrievedAt: new Date().toISOString(), userAgent: USER_AGENT }, null, 2)}\n`, { flag: 'wx' });
    await writeFile(rawPath, text, { flag: 'wx' });
  }
  const parsed = parseResponse(JSON.parse(text), targetId, centerId, timeScale);
  const metadata = await readJson(requestPath);
  return { ...parsed, request, dates: metadata.dates, retrievedAt: metadata.retrievedAt,
    rawFile: `tests/fixtures/horizons-spacecraft/${name}.json`, sha256: hash(text) };
}

async function fetchSpacecraft() {
  const datasets = await readSpacecraft(ROOT);
  const requests = []; const cases = [];
  for (const [bodyId, targetId] of TARGETS) {
    const dataset = datasets.get(bodyId);
    const baseDates = ['2020-01-01T00:00:00Z', '2030-07-01T00:00:00Z', '2039-12-31T00:00:00Z'].map(jd);
    const selected = baseDates.flatMap(value => [0.25, 0.5, 0.75].map(fraction => value + fraction));
    // 曲率が比較的大きい日を追加。日時の選定だけに日刻みデータを使い、期待座標には使わない。
    const candidates = dataset.samples.slice(1, -1).map((sample, index) => ({
      jd: sample[0] + 0.5,
      curvature: Math.hypot(...sample.slice(1).map((value, axis) => dataset.samples[index][axis + 1] - 2 * value + dataset.samples[index + 2][axis + 1])),
    })).sort((a, b) => b.curvature - a.curvature);
    for (const item of candidates) if (selected.length < 12 && !selected.includes(item.jd)) selected.push(item.jd);
    if (bodyId === 'new-horizons') {
      // 公式データシートの予測モデル連結境界を日刻み補間が跨ぐ影響を独立に確認する。
      selected.push(...['2021-09-30T12:00:00Z', '2021-09-30T23:59:00Z', '2021-10-01T00:01:00Z', '2021-10-01T12:00:00Z',
        '2024-06-04T12:00:00Z', '2024-06-05T05:57:00Z', '2024-06-05T05:59:00Z', '2024-06-05T12:00:00Z'].map(jd));
    }
    const times = [...new Set(selected)].sort((a, b) => a - b);
    const request = { ...COMMON, COMMAND: `'${targetId}'`, CENTER: "'500@10'", TIME_TYPE: "'TDB'", TLIST: `'${times.map(value => value.toFixed(9)).join(',')}'` };
    const response = await fetchCached(`${bodyId}-midpoint-reference`, request, { targetId, centerId: 10, timeScale: 'TDB' });
    if (response.rows.length !== times.length || response.rows.some((row, index) => Math.abs(row.jd - times[index]) > 1e-8)) throw new Error(`${bodyId}: 参照日時が不一致です`);
    requests.push({ bodyId, ...response, rows: undefined });
    for (const row of response.rows) cases.push({ bodyId, jdTdb: row.jd, calendarTdb: `${row.calendar} TDB`, vectorAu: row.vectorAu, rawFile: response.rawFile });
    console.log(`${bodyId}: 独立中間参照 ${response.rows.length}件`);
  }
  await writeFile(join(ROOT, 'tests/fixtures/spacecraft-reference.json'), `${JSON.stringify({ referenceVersion: 'horizons-midpoints-2026-12-13-1',
    source: { name: 'NASA/JPL Horizons', api: ENDPOINT, documentation: 'https://ssd-api.jpl.nasa.gov/doc/horizons.html',
      frame: 'Ecliptic of J2000.0 / ICRF', center: '500@10', unit: 'AU', timeScale: 'TDB', correction: 'NONE',
      selection: '各機: 期間初期・中期・末期の1/4、1/2、3/4日点9件と、日刻み座標の二階差が大きい3区間の中間点。New Horizonsは2021-10-01および2024-06-05T05:58TDBのモデル連結境界の前後8件を追加。期待座標はすべてHorizonsから独立取得。',
      limitation: '抽出した有限個の日時の比較であり、全連続時刻・元軌道の実位置精度を保証しない。' }, requests, cases }, null, 2)}\n`);
}

async function fetchMoon() {
  const dates = [
    '1900-06-15T12:00:00Z', '1910-01-01T00:00:00Z', '1925-01-01T00:00:00Z', '1950-01-01T00:00:00Z',
    '1961-12-31T23:59:59Z', '1962-01-01T00:00:00Z', '1972-07-01T00:00:00Z', '1980-01-01T00:00:00Z',
    '2000-06-15T12:00:00Z', '2020-01-01T00:00:00Z', '2026-12-13T00:00:00Z', '2050-06-15T12:00:00Z',
    '2075-01-01T00:00:00Z', '2080-01-01T00:00:00Z', '2085-01-01T00:00:00Z', '2090-01-01T00:00:00Z',
    '2095-01-01T00:00:00Z', '2099-06-15T12:00:00Z', '2099-12-30T12:00:00Z', '2100-12-29T23:59:59Z',
    '2100-12-30T23:59:59Z', '2100-12-31T00:00:00Z', '2100-12-31T12:00:00Z', '2100-12-31T23:59:58Z',
    '2100-12-31T23:59:59.500Z', '2100-12-31T23:59:59.999Z',
  ];
  for (const [centerBodyId, centerId] of [['earth', 399], ['sun', 10]]) {
    const request = { ...COMMON, COMMAND: "'301'", CENTER: `'500@${centerId}'`, TIME_TYPE: "'UT'", VEC_DELTA_T: "'YES'",
      TLIST: `'${dates.map(value => jd(value).toFixed(9)).join(',')}'` };
    const response = await fetchCached(`moon-additional-${centerBodyId}`, request, { targetId: 301, centerId, timeScale: 'UT', dates });
    if (response.rows.length !== dates.length) throw new Error('月の追加参照件数が不一致です');
    console.log(`Moon ${centerBodyId}: 追加独立参照 ${response.rows.length}件`);
  }
}

if (process.argv.includes('--help')) console.log('Node.js 20+ 開発用独立参照取得。--spacecraft:探査機のみ / --moon:月のみ / 指定なし:両方。保存済み応答は取得条件を確認して再利用。既存の本番sampleは変更しません。');
else if (process.argv.includes('--spacecraft')) await fetchSpacecraft();
else if (process.argv.includes('--moon')) await fetchMoon();
else { await fetchSpacecraft(); await fetchMoon(); }
