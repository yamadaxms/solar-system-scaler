// 探査機の静的データ読込・形式検証・区間判定・補間を担当する。
// Horizonsへの問い合わせやUTC変換は行わない。入力時刻は明示的なJD TDB。
export const SPACECRAFT_CATALOG = Object.freeze([
  { id: 'voyager-1', horizonsId: -31, name: { ja: 'ボイジャー1号', en: 'Voyager 1' }, color: '#8353a2' },
  { id: 'voyager-2', horizonsId: -32, name: { ja: 'ボイジャー2号', en: 'Voyager 2' }, color: '#ad4b8f' },
  { id: 'pioneer-10', horizonsId: -23, name: { ja: 'パイオニア10号', en: 'Pioneer 10' }, color: '#567a58' },
  { id: 'pioneer-11', horizonsId: -24, name: { ja: 'パイオニア11号', en: 'Pioneer 11' }, color: '#8b6940' },
  { id: 'new-horizons', horizonsId: -98, name: { ja: 'ニュー・ホライズンズ', en: 'New Horizons' }, color: '#307e94' },
]);

const QUALITIES = new Set(['tracked', 'reconstructed', 'predicted', 'approximate', 'unknown']);
const MANIFEST_URL = new URL('../data/spacecraft/manifest.json', import.meta.url);
const validatedDatasets = new WeakSet();

export class SpacecraftDataError extends Error {
  constructor(code, cause) { super(code, cause ? { cause } : undefined); this.name = 'SpacecraftDataError'; this.code = code; }
}

const invalid = () => { throw new SpacecraftDataError('spacecraft_data_invalid'); };
const finite = value => typeof value === 'number' && Number.isFinite(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const isDate = value => nonempty(value) && Number.isFinite(Date.parse(value));
const unquote = value => typeof value === 'string' ? value.replace(/^['"]|['"]$/g, '').toUpperCase() : '';
const isRevision = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(value);

// 旧データのdataVersionは個別版として読み替える。配布セット版とは比較しない。
export const spacecraftRevision = value => value?.revision ?? value?.dataVersion;

function isLocalDataFile(entry) {
  if (entry.file === `./${entry.id}.json`) return true;
  return isRevision(spacecraftRevision(entry)) && entry.file === `./${entry.id}.${spacecraftRevision(entry)}.json`;
}

function reportDataError(context, error) {
  console.error(`[Solar System Scaler] spacecraft ${context}`, error, error?.stack, error?.cause);
}

function bodyMetadata(entry) {
  return { ...entry, name: { ...entry.name }, type: 'spacecraft', diameterKm: null,
    semiMajorAxisAu: null, representativeDimensionKm: entry.representativeDimensionKm ?? null };
}

export function validateSpacecraftManifest(manifest) {
  if (!manifest || manifest.schemaVersion !== 1 || !nonempty(manifest.dataVersion)
    || !finite(manifest.referenceEpochJdTdb) || !Array.isArray(manifest.spacecraft)
    || manifest.spacecraft.length !== SPACECRAFT_CATALOG.length) invalid();
  const seen = new Set();
  for (const entry of manifest.spacecraft) {
    const catalog = SPACECRAFT_CATALOG.find(item => item.id === entry?.id);
    if (!catalog || seen.has(entry.id) || entry.horizonsId !== catalog.horizonsId
      || !entry.name || !nonempty(entry.name.ja) || !nonempty(entry.name.en)
      || !/^#[0-9a-f]{6}$/i.test(entry.color)
      || !isLocalDataFile(entry)
      || (entry.revision != null && !isRevision(entry.revision))
      || (entry.dataVersion != null && !isRevision(entry.dataVersion))) invalid();
    seen.add(entry.id);
  }
  return manifest;
}

export function validateSpacecraftData(dataset, expectedId = dataset?.id) {
  const catalog = SPACECRAFT_CATALOG.find(item => item.id === expectedId);
  if (!dataset || !catalog || dataset.schemaVersion !== 1 || dataset.id !== expectedId
    || dataset.horizonsId !== catalog.horizonsId || !isRevision(spacecraftRevision(dataset))
    || !dataset.name || !nonempty(dataset.name.ja) || !nonempty(dataset.name.en)
    || dataset.frame !== 'ECLJ2000' || dataset.center !== 'sun' || dataset.unit !== 'AU'
    || dataset.timeScale !== 'TDB' || !finite(dataset.stepDays) || dataset.stepDays <= 0
    || !isDate(dataset.retrievedAt) || !dataset.source || !nonempty(dataset.source.url)
    || !dataset.request || !Array.isArray(dataset.samples) || dataset.samples.length === 0
    || !Array.isArray(dataset.validIntervals) || dataset.validIntervals.length === 0) invalid();
  const expectedRequest = { EPHEM_TYPE: 'VECTORS', CENTER: '500@10', REF_PLANE: 'ECLIPTIC',
    REF_SYSTEM: 'ICRF', OUT_UNITS: 'AU-D', TIME_TYPE: 'TDB', VEC_CORR: 'NONE' };
  for (const [key, value] of Object.entries(expectedRequest)) if (unquote(dataset.request[key]) !== value) invalid();
  if (!dataset.communication || !['active', 'ended', 'unknown'].includes(dataset.communication.status)
    || !isDate(dataset.communication.asOf) || !nonempty(dataset.communication.source)) invalid();
  if (dataset.representativeDimensionKm != null
    && (!finite(dataset.representativeDimensionKm) || dataset.representativeDimensionKm <= 0
      || !nonempty(dataset.representativeDimensionSource))) invalid();
  let priorEnd = -Infinity;
  for (const interval of dataset.validIntervals) {
    if (!interval || !finite(interval.startJdTdb) || !finite(interval.endJdTdb)
      || interval.startJdTdb > interval.endJdTdb || interval.startJdTdb <= priorEnd
      || !QUALITIES.has(interval.quality) || !nonempty(interval.qualitySource)) invalid();
    priorEnd = interval.endJdTdb;
  }
  let priorTime = -Infinity;
  let intervalIndex = 0;
  const times = new Set();
  for (const sample of dataset.samples) {
    if (!Array.isArray(sample) || sample.length !== 4 || !sample.every(finite)
      || sample[0] <= priorTime || !Number.isFinite(Math.hypot(...sample.slice(1)))) invalid();
    while (intervalIndex < dataset.validIntervals.length && sample[0] > dataset.validIntervals[intervalIndex].endJdTdb) intervalIndex++;
    const interval = dataset.validIntervals[intervalIndex];
    if (!interval || sample[0] < interval.startJdTdb) invalid();
    priorTime = sample[0]; times.add(sample[0]);
  }
  // 区間端点を架空の補間可能期間として広げない。
  for (const interval of dataset.validIntervals) if (!times.has(interval.startJdTdb) || !times.has(interval.endJdTdb)) invalid();
  validatedDatasets.add(dataset);
  return dataset;
}

async function readJson(url, fetchImpl) {
  let response;
  try { response = await fetchImpl(url); }
  catch (cause) { throw new SpacecraftDataError('spacecraft_json_load', cause); }
  if (!response?.ok) throw new SpacecraftDataError('spacecraft_json_load');
  try { return await response.json(); }
  catch (cause) { throw new SpacecraftDataError('spacecraft_json_parse', cause); }
}

// manifestまたは1機の故障が他の天体の計算を止めないよう、対象別の結果を返す。
export async function loadSpacecraftData(fetchImpl = globalThis.fetch) {
  let manifest;
  try { manifest = validateSpacecraftManifest(await readJson(MANIFEST_URL, fetchImpl)); }
  catch (error) {
    reportDataError('manifest load/validation failed', error);
    return createUnavailableSpacecraftData(error);
  }
  const loaded = await Promise.allSettled(manifest.spacecraft.map(async entry => {
    const dataset = validateSpacecraftData(await readJson(new URL(entry.file, MANIFEST_URL), fetchImpl), entry.id);
    if (spacecraftRevision(dataset) !== (spacecraftRevision(entry) ?? manifest.dataVersion)) invalid();
    return { body: bodyMetadata(entry), dataset, error: null };
  }));
  loaded.forEach((result, index) => {
    if (result.status === 'rejected') reportDataError(`${manifest.spacecraft[index].id} load/validation failed`, result.reason);
  });
  return { manifest, referenceEpochJdTdb: manifest.referenceEpochJdTdb,
    entries: new Map(manifest.spacecraft.map((entry, index) => [entry.id,
      loaded[index].status === 'fulfilled' ? loaded[index].value
        : { body: bodyMetadata(entry), dataset: null, error: loaded[index].reason }])) };
}

export function createUnavailableSpacecraftData(reason = 'spacecraft_json_load') {
  const error = reason instanceof Error ? reason : new SpacecraftDataError(reason);
  return { manifest: null, referenceEpochJdTdb: null, error,
    entries: new Map(SPACECRAFT_CATALOG.map(entry => [entry.id, { body: bodyMetadata(entry), dataset: null, error }])) };
}

export function interpolateSpacecraft(dataset, jdTdb) {
  if (!dataset || typeof dataset !== 'object') throw new SpacecraftDataError('spacecraft_data_unavailable');
  if (!validatedDatasets.has(dataset)) validateSpacecraftData(dataset);
  if (!finite(jdTdb)) throw new SpacecraftDataError('spacecraft_interpolation_failed');
  const samples = dataset.samples;
  if (jdTdb < samples[0][0] || jdTdb > samples.at(-1)[0]) throw new SpacecraftDataError('spacecraft_out_of_range');
  const interval = dataset.validIntervals.find(item => jdTdb >= item.startJdTdb && jdTdb <= item.endJdTdb);
  if (!interval) throw new SpacecraftDataError('spacecraft_missing_interval');
  let low = 0; let high = samples.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (samples[middle][0] === jdTdb) { low = middle; break; }
    if (samples[middle][0] < jdTdb) low = middle + 1;
    else high = middle - 1;
  }
  const right = samples[low];
  let values;
  let sampleExact = false;
  if (right?.[0] === jdTdb) { values = right.slice(1); sampleExact = true; }
  else {
    const left = samples[low - 1];
    if (!left || !right || left[0] < interval.startJdTdb || right[0] > interval.endJdTdb
      || right[0] - left[0] > dataset.stepDays * (1 + 1e-10)) {
      throw new SpacecraftDataError('spacecraft_missing_interval');
    }
    const fraction = (jdTdb - left[0]) / (right[0] - left[0]);
    values = left.slice(1).map((value, index) => value + fraction * (right[index + 1] - value));
  }
  if (!values.every(finite)) throw new SpacecraftDataError('spacecraft_interpolation_failed');
  const [x, y, z] = values;
  return { x, y, z, distanceAu: Math.hypot(x, y, z), frame: 'ECLJ2000', unit: 'AU', jdTdb,
    quality: interval.quality, qualitySource: interval.qualitySource, sampleExact };
}

export function spacecraftMetadata(entry, position = null) {
  const dataset = entry?.dataset;
  if (!dataset) {
    // JSONを読めなくてもmanifestで確認できる期間・通信情報は残す。
    const body = entry?.body;
    return { id: body?.id, horizonsId: body?.horizonsId, source: body?.source ?? null,
      dataVersion: body?.dataVersion, revision: spacecraftRevision(body), validPeriod: body?.validPeriod,
      communication: body?.communication, representativeDimensionKm: body?.representativeDimensionKm ?? null,
      representativeDimensionSource: body?.representativeDimensionSource,
      representativeDimensionDefinition: body?.representativeDimensionDefinition };
  }
  const { id, horizonsId, dataVersion, revision, retrievedAt, source, request, frame, center, unit, validPeriod,
    timeScale, validIntervals, stepDays, communication, representativeDimensionKm,
    representativeDimensionSource, representativeDimensionDefinition } = dataset;
  return { id, horizonsId, dataVersion, revision: revision ?? dataVersion, retrievedAt, source, request, frame, center, unit, validPeriod,
    timeScale, validIntervals, stepDays, communication, representativeDimensionKm,
    representativeDimensionSource, representativeDimensionDefinition,
    quality: position?.quality ?? null, qualitySource: position?.qualitySource ?? null };
}
