#!/usr/bin/env node
// 開発専用。Node.js 20以上の標準機能だけを使い、API要求は必ず順次実行する。
// JPL公式仕様: https://ssd-api.jpl.nasa.gov/doc/horizons.html
// 利用方針: https://ssd-api.jpl.nasa.gov/doc/ （同時要求禁止・結果の再利用）
import { readFile, writeFile, mkdir, rename, rm, access, link } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateSpacecraftManifest, validateSpacecraftData, spacecraftRevision } from '../js/spacecraft.js';

export const TARGETS = Object.freeze([
  { id: 'voyager-1', horizonsId: -31, name: { ja: 'ボイジャー1号', en: 'Voyager 1' }, color: '#8b3db0' },
  { id: 'voyager-2', horizonsId: -32, name: { ja: 'ボイジャー2号', en: 'Voyager 2' }, color: '#b94c8b' },
  { id: 'pioneer-10', horizonsId: -23, name: { ja: 'パイオニア10号', en: 'Pioneer 10' }, color: '#507c37' },
  { id: 'pioneer-11', horizonsId: -24, name: { ja: 'パイオニア11号', en: 'Pioneer 11' }, color: '#6a672e' },
  { id: 'new-horizons', horizonsId: -98, name: { ja: 'ニュー・ホライズンズ', en: 'New Horizons' }, color: '#7e563b' },
]);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ENDPOINT = 'https://ssd.jpl.nasa.gov/api/horizons.api';
export const USER_AGENT = 'SolarSystemScaler/1.6 (+https://github.com/yamadaxms/solar-system-scaler)';
export const COMMON_REQUEST = Object.freeze({
  format: 'json', OBJ_DATA: "'YES'", MAKE_EPHEM: "'YES'", EPHEM_TYPE: "'VECTORS'",
  CENTER: "'500@10'", REF_PLANE: "'ECLIPTIC'", REF_SYSTEM: "'ICRF'", OUT_UNITS: "'AU-D'",
  VEC_CORR: "'NONE'", VEC_TABLE: "'1'", CSV_FORMAT: "'YES'", TIME_TYPE: "'TDB'",
  CAL_TYPE: "'GREGORIAN'", TIME_DIGITS: "'FRACSEC'",
});
const SUPPORTED_API_VERSIONS = new Set(['1.2', '1.3']);
const quote = value => `'${value}'`;
export const sha256 = text => createHash('sha256').update(text).digest('hex');

// Dateは暦ラベル→JDの算術にのみ使用し、TDBをUTCへ読み替えるものではない。
export function calendarToJulianDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('日付はYYYY-MM-DDで指定してください');
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error('不正な暦日です');
  return date.getTime() / 86400000 + 2440587.5;
}

export function parseHorizonsResponse(payload, expectedId, { timeScale = 'TDB', centerId = 10 } = {}) {
  if (!payload?.signature || !SUPPORTED_API_VERSIONS.has(payload.signature.version)
    || payload.signature.source !== 'NASA/JPL Horizons API') {
    throw new Error(`未確認のHorizons API版です: ${payload?.signature?.version ?? 'なし'}`);
  }
  if (payload.error || typeof payload.result !== 'string') throw new Error(`Horizons取得不能: ${payload.error ?? 'resultなし'}`);
  const text = payload.result;
  const target = text.match(/^Target body name:\s*(.+)$/m)?.[1]?.trim();
  const center = text.match(/^Center body name:\s*(.+)$/m)?.[1]?.trim();
  if (!target?.includes(`(${expectedId})`)) throw new Error(`対象IDが不一致です: ${target}`);
  if (!center?.includes(`(${centerId})`)) throw new Error(`中心天体が不一致です: ${center}`);
  if (!/^Center-site name:\s*BODY CENTER\s*$/m.test(text)
    || !/^Output units\s*:\s*AU-D\s*$/m.test(text)
    || !/^Output type\s*:\s*GEOMETRIC cartesian states\s*$/m.test(text)
    || !/^Reference frame\s*:\s*Ecliptic of J2000\.0\s*$/m.test(text)) {
    throw new Error('座標系・単位・中心・幾何学補正のヘッダー検証に失敗しました');
  }
  if (timeScale === 'TDB' && !/JDTDB/.test(text)) throw new Error('TDB時刻系が確認できません');
  if (!text.includes('$$SOE') || !text.includes('$$EOE')) throw new Error('位置データが提供されていません');
  const rows = text.split('$$SOE')[1].split('$$EOE')[0].trim().split(/\r?\n/);
  const samples = rows.map(line => {
    const cells = line.split(',').map(cell => cell.trim());
    // VEC_TABLE=1、CSV: JD, 暦日TDB, X, Y, Z
    // CSVの暦日セルは時刻系の接尾辞を省略する。JDTDBとヘッダーを基準にする。
    if (cells.length < 5 || [cells[0], ...cells.slice(2, 5)].some(value => value === '')) throw new Error('位置座標が欠落しています');
    const sample = [Number(cells[0]), ...cells.slice(2, 5).map(Number)];
    if (sample.length !== 4 || sample.some(value => !Number.isFinite(value))) throw new Error('位置座標が有限数ではありません');
    return sample;
  });
  if (!samples.length) throw new Error('位置サンプルなし');
  for (let index = 1; index < samples.length; index++) {
    if (samples[index][0] <= samples[index - 1][0]) throw new Error('位置時刻の重複または逆順を検出しました');
  }
  return { samples, target, center, apiSignature: payload.signature,
    ephemerisSource: text.match(/\{source:\s*([^}]+)\}/)?.[1]?.trim() ?? 'unknown',
    dataSheet: text.split('Ephemeris /')[0].trim() };
}

export function makeDataset(target, response, request, { start, end, stepDays = 1, dataVersion, retrievedAt, communication } = {}) {
  const parsed = parseHorizonsResponse(response, target.horizonsId);
  const startJdTdb = calendarToJulianDay(start); const endJdTdb = calendarToJulianDay(end);
  const expectedCount = Math.round((endJdTdb - startJdTdb) / stepDays) + 1;
  if (parsed.samples[0][0] !== startJdTdb || parsed.samples.at(-1)[0] !== endJdTdb || parsed.samples.length !== expectedCount) {
    throw new Error(`${target.id}: 要求した全期間のデータが連続して提供されませんでした`);
  }
  for (let index = 1; index < parsed.samples.length; index++) {
    if (Math.abs(parsed.samples[index][0] - parsed.samples[index - 1][0] - stepDays) > 1e-9) {
      throw new Error(`${target.id}: 欠損・不連続区間を検出しました。正常な旧データを維持します`);
    }
  }
  const source = {
    name: 'NASA/JPL Horizons', url: 'https://ssd.jpl.nasa.gov/horizons/', api: ENDPOINT,
    documentation: 'https://ssd-api.jpl.nasa.gov/doc/horizons.html',
    manual: 'https://ssd.jpl.nasa.gov/horizons/manual.html',
    target: parsed.target, center: parsed.center, ephemerisSource: parsed.ephemerisSource,
    apiSignature: parsed.apiSignature,
  };
  return { schemaVersion: 1, dataVersion, revision: dataVersion, id: target.id, horizonsId: target.horizonsId, name: target.name,
    source, retrievedAt, request, frame: 'ECLJ2000', center: 'sun', unit: 'AU', timeScale: 'TDB', stepDays,
    validPeriod: { startJdTdb, endJdTdb, startTdb: `${start}T00:00:00 TDB`, endTdb: `${end}T00:00:00 TDB` },
    validIntervals: [{ startJdTdb, endJdTdb, quality: 'unknown', qualitySource: source.manual,
      qualityNote: '応答には区間別の品質保証がないため不明。通信状態や日時から推測しない。' }],
    communication: communication ?? { status: 'unknown', asOf: retrievedAt, verifiedAt: retrievedAt,
      source: source.url, note: '通信状態は軌道データの提供から判定できないため未確認。現在または過去の通信実績を保証しない。' },
    representativeDimensionKm: null,
    samples: parsed.samples,
  };
}

export async function fetchHorizons(parameters, { timeoutMs = 60000, fetchImpl = globalThis.fetch } = {}) {
  const response = await fetchImpl(`${ENDPOINT}?${new URLSearchParams(parameters)}`, {
    headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Horizons HTTP ${response.status}。自動再試行せず終了します`);
  const payload = await response.json();
  if (payload.error) throw new Error(`Horizons: ${payload.error}`);
  return payload;
}

async function exists(path) { try { await access(path); return true; } catch { return false; } }

const DEFAULT_FILESYSTEM = { readFile, writeFile, mkdir, rename, rm, access, link };

// 個別ファイルは不変とし、最後にmanifestだけを置き換える。
// 中断しても旧manifestの参照先は一切変更されない。未参照ファイルは削除せず残っていても安全。
export async function publishDatasets(datasets, { outputDir, overwrite = false, referenceEpochJdTdb = 2461041.5,
  dataVersion = datasets?.[0]?.dataVersion ?? spacecraftRevision(datasets?.[0]), fileSystem = DEFAULT_FILESYSTEM } = {}) {
  const io = { ...DEFAULT_FILESYSTEM, ...fileSystem };
  if (!Array.isArray(datasets) || datasets.length === 0 || !Number.isFinite(referenceEpochJdTdb)
    || !/^[a-zA-Z0-9._-]{1,80}$/.test(dataVersion)) throw new Error('更新対象・配布セット版・基準JDが不正です');
  const updatedIds = new Set();
  for (const dataset of datasets) {
    validateSpacecraftData(dataset);
    if (updatedIds.has(dataset.id)) throw new Error('更新対象IDが重複しています');
    updatedIds.add(dataset.id);
  }
  await io.mkdir(outputDir, { recursive: true });
  const manifestPath = join(outputDir, 'manifest.json');
  const lockPath = join(outputDir, '.update-lock');
  try { await io.mkdir(lockPath); }
  catch (cause) { throw new Error('別の更新処理または中断時の.update-lockが存在します。旧manifestを確認してから再実行してください', { cause }); }
  const createdFiles = [];
  try {
    let previous = null;
    try { previous = validateSpacecraftManifest(JSON.parse(await io.readFile(manifestPath, 'utf8'))); }
    catch (cause) {
      if (cause.code !== 'ENOENT') throw new Error('既存manifestを読めないため更新を中止します', { cause });
    }
    if (!previous && updatedIds.size !== TARGETS.length) throw new Error('新規データセットは初回に--body allで5機を取得してください');
    const entries = new Map((previous?.spacecraft ?? []).map(entry => [entry.id, entry]));
    // 更新対象外の実ファイルも先に検証し、壊れたセットを新manifestで確定しない。
    for (const entry of entries.values()) {
      const oldDataset = validateSpacecraftData(JSON.parse(await io.readFile(join(outputDir, entry.file), 'utf8')), entry.id);
      if (spacecraftRevision(oldDataset) !== (spacecraftRevision(entry) ?? previous.dataVersion)) throw new Error(`${entry.id}: 既存個別版の不整合`);
      if (updatedIds.has(entry.id) && !overwrite) throw new Error(`${entry.id}: 既存データを保護しました。更新には--overwriteが必要です`);
    }
    for (const dataset of datasets) {
      const revision = spacecraftRevision(dataset);
      const file = `./${dataset.id}.${revision}.json`;
      const targetPath = join(outputDir, file);
      const text = JSON.stringify({ ...dataset, revision }) + '\n';
      const stagedPath = join(lockPath, `${dataset.id}.json`);
      // 途中書き込みのファイルは作業領域だけに置き、完全な内容だけを個別版名で公開する。
      await io.writeFile(stagedPath, text, { flag: 'wx' });
      try {
        // hard linkは既存名を置き換えず、新規名を原子的に追加する。同一ファイルシステム内のみ。
        await io.link(stagedPath, targetPath);
        createdFiles.push(targetPath);
      } catch (cause) {
        if (cause.code !== 'EEXIST' || await io.readFile(targetPath, 'utf8') !== text) {
          throw new Error(`${dataset.id}: 同一個別版の別内容またはファイル書き込み失敗。新しい--data-versionを指定してください`, { cause });
        }
      }
      const target = TARGETS.find(item => item.id === dataset.id);
      const prior = entries.get(dataset.id);
      entries.set(dataset.id, { id: dataset.id, horizonsId: dataset.horizonsId, name: dataset.name,
        file, color: prior?.color ?? target.color, revision, dataVersion: dataset.dataVersion ?? revision,
        source: dataset.source, validPeriod: dataset.validPeriod, communication: dataset.communication,
        representativeDimensionKm: dataset.representativeDimensionKm });
    }
    // 旧manifestが個別版を持たない場合も、元のセット版を個別版として明記する。
    for (const entry of entries.values()) entry.revision ??= entry.dataVersion ?? previous?.dataVersion;
    const manifest = validateSpacecraftManifest({ schemaVersion: 1, dataVersion,
      retrievedAt: datasets.map(dataset => dataset.retrievedAt).sort().at(-1),
      referenceEpochJdTdb, referenceEpochTdb: new Date((referenceEpochJdTdb - 2440587.5) * 86400000).toISOString().replace('Z', ' TDB'),
      spacecraft: TARGETS.map(target => entries.get(target.id)) });
    const pendingManifest = join(lockPath, 'manifest.json');
    await io.writeFile(pendingManifest, JSON.stringify(manifest) + '\n', { flag: 'wx' });
    await io.rename(pendingManifest, manifestPath);
    return manifest;
  } catch (error) {
    // 旧ファイルには触れないため、途中で止まっても旧manifestの全参照を保てる。
    for (const file of createdFiles.reverse()) await io.rm(file, { force: true }).catch(() => {});
    throw error;
  } finally {
    // manifest確定後の片付け失敗は、正常な公開結果を更新失敗として扱わない。
    await io.rm(lockPath, { recursive: true, force: true }).catch(error => console.warn('[update-spacecraft-data] .update-lockの片付けに失敗しました', error));
  }
}

export function parseArguments(args) {
  const options = { bodies: 'all', start: '2020-01-01', end: '2040-01-01', stepDays: 1,
    timeoutMs: 60000, outputDir: join(ROOT, 'data', 'spacecraft'), overwrite: false, cacheDir: null,
    dataVersion: `horizons-${new Date().toISOString().slice(0, 10)}-1` };
  const names = { '--body': 'bodies', '--start': 'start', '--end': 'end', '--step-days': 'stepDays',
    '--timeout-ms': 'timeoutMs', '--output': 'outputDir', '--cache': 'cacheDir', '--data-version': 'dataVersion', '--reference-jd': 'referenceEpochJdTdb' };
  for (let index = 0; index < args.length; index++) {
    const key = args[index];
    if (key === '--help') { options.help = true; continue; }
    if (key === '--overwrite') { options.overwrite = true; continue; }
    if (!names[key] || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`不正なオプションです: ${key}`);
    options[names[key]] = args[++index];
  }
  options.stepDays = Number(options.stepDays); options.timeoutMs = Number(options.timeoutMs);
  options.referenceEpochJdTdb = Number(options.referenceEpochJdTdb ?? 2461041.5);
  if (!Number.isInteger(options.stepDays) || options.stepDays < 1 || options.stepDays > 365
    || !Number.isFinite(options.timeoutMs) || options.timeoutMs < 1000 || options.timeoutMs > 300000
    || !Number.isFinite(options.referenceEpochJdTdb)) throw new Error('取得間隔・timeout・基準JDが不正です');
  const span = calendarToJulianDay(options.end) - calendarToJulianDay(options.start);
  if (span <= 0 || span > 366 * 100 || span % options.stepDays !== 0) throw new Error('期間は正・100年以内、間隔で終端まで分割可能にしてください');
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(options.dataVersion)) throw new Error('データ版の形式が不正です');
  options.targets = options.bodies === 'all' ? TARGETS : options.bodies.split(',').map(id => {
    const target = TARGETS.find(item => item.id === id); if (!target) throw new Error(`未知の探査機: ${id}`); return target;
  });
  if (new Set(options.targets.map(target => target.id)).size !== options.targets.length) throw new Error('対象IDの重複');
  options.outputDir = resolve(options.outputDir); if (options.cacheDir) options.cacheDir = resolve(options.cacheDir);
  return options;
}

export async function runUpdate(options, { fetchImpl = globalThis.fetch, log = console.log } = {}) {
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Node.js 20以上が必要です');
  if (options.help) { log('Node.js 20+ 開発専用\n--body all|voyager-1,voyager-2,pioneer-10,pioneer-11,new-horizons\n--start YYYY-MM-DD --end YYYY-MM-DD（TDB暦・両端を含む）\n--step-days 1 --output data/spacecraft --cache <raw応答保存先> --overwrite\n--timeout-ms 60000 --data-version <版> --reference-jd 2461041.5'); return; }
  let previous = null;
  try { previous = validateSpacecraftManifest(JSON.parse(await readFile(join(options.outputDir, 'manifest.json'), 'utf8'))); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('既存manifestを検証できないため取得を中止します', { cause: error }); }
  if (!previous && options.targets.length !== TARGETS.length) throw new Error('新規データセットは初回に--body allで5機を取得してください');
  const datasets = [];
  for (const target of options.targets) {
    const request = { ...COMMON_REQUEST, COMMAND: quote(target.horizonsId), START_TIME: quote(options.start),
      STOP_TIME: quote(options.end), STEP_SIZE: quote(`${options.stepDays} d`) };
    let payload; let retrievedAt;
    const cacheName = `${target.id}-${options.start}-${options.end}-${options.stepDays}d.json`;
    const cachePath = options.cacheDir ? join(options.cacheDir, cacheName) : null;
    if (cachePath && await exists(cachePath)) {
      const cached = JSON.parse(await readFile(cachePath, 'utf8'));
      if (JSON.stringify(cached.request) !== JSON.stringify(request)) throw new Error('キャッシュ取得条件の不一致');
      payload = cached.payload; retrievedAt = cached.retrievedAt; log(`${target.id}: キャッシュ再利用`);
    } else {
      log(`${target.id}: Horizonsから順次取得`);
      payload = await fetchHorizons(request, { timeoutMs: options.timeoutMs, fetchImpl }); retrievedAt = new Date().toISOString();
      parseHorizonsResponse(payload, target.horizonsId);
      if (cachePath) { await mkdir(dirname(cachePath), { recursive: true }); await writeFile(cachePath, JSON.stringify({ retrievedAt, request, payload }) + '\n'); }
    }
    // 通信状態は軌道を再取得しても更新しない。公式調査の独立した確認日時を維持する。
    const oldEntry = previous?.spacecraft.find(entry => entry.id === target.id);
    const oldDataset = oldEntry
      ? validateSpacecraftData(JSON.parse(await readFile(join(options.outputDir, oldEntry.file), 'utf8')), target.id) : null;
    const dataset = makeDataset(target, payload, request, { ...options, retrievedAt, communication: oldDataset?.communication });
    for (const key of ['representativeDimensionKm', 'representativeDimensionSource', 'representativeDimensionDefinition']) {
      if (oldDataset && oldDataset[key] != null) dataset[key] = oldDataset[key];
    }
    datasets.push(dataset); log(`${target.id}: ${dataset.samples.length}サンプル、${dataset.validPeriod.startTdb}～${dataset.validPeriod.endTdb}、品質不明`);
  }
  const manifest = await publishDatasets(datasets, options);
  log(`検証済み${datasets.length}機とmanifestを更新しました（${manifest.dataVersion}）。Git操作は行いません。`);
  return { datasets, manifest };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { await runUpdate(parseArguments(process.argv.slice(2))); }
  catch (error) { console.error(`[update-spacecraft-data] ${error.message}`); process.exitCode = 1; }
}
