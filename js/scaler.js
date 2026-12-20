import { normalizeRotation, projectForMap, relativePosition } from './placement.js';
import { interpolateSpacecraft, spacecraftMetadata } from './spacecraft.js';

export const MIN_SUN_DIAMETER_M = 0.01;
export const MAX_SUN_DIAMETER_M = 100;

// 空欄や16進数などを数値0・通常の十進数として受け入れない。
export function parseNumber(value) {
  const text = String(value ?? '').trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) {
    throw new RangeError('invalidNumber');
  }
  const number = Number(text);
  if (!Number.isFinite(number)) throw new RangeError('invalidNumber');
  return number;
}

export function parseSunDiameter(value, unit = 'm') {
  if (!['m', 'cm'].includes(unit)) throw new RangeError('invalidUnit');
  const meters = parseNumber(value) / (unit === 'cm' ? 100 : 1);
  if (meters < MIN_SUN_DIAMETER_M || meters > MAX_SUN_DIAMETER_M) {
    throw new RangeError('scaleRange');
  }
  return meters;
}

export function parseOrigin(latitude, longitude) {
  const lat = parseNumber(latitude);
  const lng = parseNumber(longitude);
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new RangeError('coordinateRange');
  }
  return { lat, lng };
}

export function parseBearing(value) {
  const bearing = parseNumber(value);
  if (bearing < 0 || bearing > 360) throw new RangeError('bearingRange');
  return bearing;
}

export function parseRotation(value) {
  const rotation = parseNumber(value);
  normalizeRotation(rotation);
  return rotation;
}

// 天文定数は配布データだけから受け取る。座標計算はastronomy.jsへ分離する。
export function calculateMeanModel(data, sunDiameterM, { spacecraft = null } = {}) {
  parseSunDiameter(sunDiameterM);
  const { auKm, sunDiameterKm, speedOfLightKmS } = data.constants;
  const models = data.bodies.map((body) => {
    if (body.id === 'moon') return unavailableModel(body, data, sunDiameterM, 'moon_mean_unavailable', { distanceMode: 'mean', centerBodyId: 'sun' });
    const meanDistanceKm = body.id === 'sun' ? 0 : body.semiMajorAxisAu * auKm;
    return {
      ...body,
      meanDistanceKm,
      distanceKm: meanDistanceKm,
      distanceMode: 'mean',
      centerBodyId: 'sun',
      modelDistanceM: meanDistanceKm / sunDiameterKm * sunDiameterM,
      mapDistanceM: meanDistanceKm / sunDiameterKm * sunDiameterM,
      modelDiameterM: body.diameterKm / sunDiameterKm * sunDiameterM,
      lightTravelTimeS: meanDistanceKm / speedOfLightKmS,
      available: true,
    };
  });
  return [...models, ...calculateSpacecraftModels(data, sunDiameterM, spacecraft, null, null,
    { centerBodyId: 'sun', displayMode: 'rings', rotationDeg: 0, distanceMode: 'mean' })];
}

function unavailableModel(body, data, sunDiameterM, reason, context = {}) {
  return { ...body,
    meanDistanceKm: null, distanceKm: null, geometricDistanceAu: null, geometricDistanceKm: null,
    projectedDistanceAu: null, projectedDistanceKm: null, relativeZAu: null, relativeZKm: null,
    vectorAu: null, modelDistanceM: null, modelProjectedDistanceM: null, modelZOffsetM: null,
    mapDistanceM: null, mapBearingDeg: null, mapNorthM: null, mapEastM: null, lightTravelTimeS: null,
    modelDiameterM: Number.isFinite(body.diameterKm) ? body.diameterKm / data.constants.sunDiameterKm * sunDiameterM : null,
    modelRepresentativeDimensionM: Number.isFinite(body.representativeDimensionKm)
      ? body.representativeDimensionKm / data.constants.sunDiameterKm * sunDiameterM : null,
    available: false, unavailable: true, featureImplemented: true, unavailableReason: reason, reason,
    ...context,
  };
}

function geometryModel(body, data, sunDiameterM, relative, { dateUtc, centerBodyId, displayMode, rotationDeg }) {
  const metersPerAu = data.constants.auKm / data.constants.sunDiameterKm * sunDiameterM;
  const projection = projectForMap(relative, rotationDeg);
  const geometricDistanceKm = relative.distanceAu * data.constants.auKm;
  const modelDistanceM = relative.distanceAu * metersPerAu;
  const modelProjectedDistanceM = relative.projectedDistanceAu * metersPerAu;
  return { ...body,
    available: true, unavailable: false, unavailableReason: null, reason: null, featureImplemented: true,
    distanceMode: 'actual', dateUtc, frame: relative.frame, centerBodyId,
    vectorAu: { x: relative.x, y: relative.y, z: relative.z },
    geometricDistanceAu: relative.distanceAu, geometricDistanceKm,
    projectedDistanceAu: relative.projectedDistanceAu, projectedDistanceKm: relative.projectedDistanceAu * data.constants.auKm,
    relativeZAu: relative.relativeZAu, relativeZKm: relative.relativeZAu * data.constants.auKm,
    distanceKm: geometricDistanceKm, modelDistanceM, modelProjectedDistanceM,
    modelZOffsetM: relative.relativeZAu * metersPerAu,
    mapDistanceM: displayMode === 'actual' ? modelProjectedDistanceM : modelDistanceM,
    mapBearingDeg: projection.bearingDeg,
    mapNorthM: projection.northAu * metersPerAu, mapEastM: projection.eastAu * metersPerAu,
    lightTravelTimeS: geometricDistanceKm / data.constants.speedOfLightKmS,
  };
}

function calculateSpacecraftModels(data, sunDiameterM, store, positions, dateUtc, {
  centerBodyId = 'sun', displayMode = 'rings', rotationDeg = 0, distanceMode = 'actual', jdTdb,
} = {}) {
  if (!store?.entries) return [];
  const reference = distanceMode === 'mean';
  const positionJdTdb = reference ? store.referenceEpochJdTdb : jdTdb;
  const context = { distanceMode, dateUtc: reference ? null : dateUtc, centerBodyId,
    dateMode: reference ? 'reference' : 'specified', positionJdTdb,
    referenceEpochJdTdb: reference ? store.referenceEpochJdTdb : null };
  return [...store.entries.values()].map(entry => {
    const dimensions = { ...entry.body,
      representativeDimensionKm: entry.dataset?.representativeDimensionKm ?? null,
      modelRepresentativeDimensionM: Number.isFinite(entry.dataset?.representativeDimensionKm)
        ? entry.dataset.representativeDimensionKm / data.constants.sunDiameterKm * sunDiameterM : null,
      modelDiameterM: null, meanDistanceKm: null };
    let metadata = spacecraftMetadata(entry);
    try {
      if (entry.error) throw entry.error;
      if (!entry.dataset) throw new Error('spacecraft_data_unavailable');
      if (reference && !Number.isFinite(positionJdTdb)) throw new Error('spacecraft_reference_unavailable');
      const position = interpolateSpacecraft(entry.dataset, positionJdTdb);
      metadata = spacecraftMetadata(entry, position);
      const center = reference || centerBodyId === 'sun' ? { x: 0, y: 0, z: 0 } : positions?.get(centerBodyId);
      const relative = relativePosition(position, center);
      return { ...geometryModel(dimensions, data, sunDiameterM, relative,
        { dateUtc, centerBodyId, displayMode, rotationDeg }), ...context, spacecraftMetadata: metadata };
    } catch (error) {
      const reason = reference && error.message === 'spacecraft_out_of_range' ? 'spacecraft_reference_unavailable'
        : error.code ?? (String(error.message).startsWith('spacecraft_') ? error.message : 'spacecraft_interpolation_failed');
      if (!entry.error && !['spacecraft_out_of_range', 'spacecraft_reference_unavailable', 'spacecraft_missing_interval'].includes(reason)) {
        console.error(`[Solar System Scaler] spacecraft calculation failed: ${entry.body.id}`, error, error.stack);
      }
      return unavailableModel(dimensions, data, sunDiameterM, reason, { ...context, spacecraftMetadata: metadata });
    }
  });
}

// 地図・時刻系に依存せず、確定したAU座標を同じ縮尺に換算する。
export function calculateActualModel(data, sunDiameterM, positions, dateUtc, {
  centerBodyId = 'sun', displayMode = 'rings', rotationDeg = 0, spacecraft = null, jdTdb,
} = {}) {
  if (!['sun', 'earth'].includes(centerBodyId) || !['rings', 'line', 'actual'].includes(displayMode)) {
    throw new RangeError('invalidConfiguration');
  }
  if (!positions || typeof positions.get !== 'function') throw new Error('astronomyCalculation');
  normalizeRotation(rotationDeg);
  const centerPosition = positions?.get?.(centerBodyId);
  const models = calculateMeanModel(data, sunDiameterM).map((body) => {
    const position = positions.get(body.id);
    if (body.id === 'moon' && (!position || position.available === false)) {
      return unavailableModel(body, data, sunDiameterM, position?.unavailableReason ?? 'moon_position_unavailable',
        { dateUtc, distanceMode: 'actual', centerBodyId });
    }
    if (!position || ![position.x, position.y, position.z, position.distanceAu].every(Number.isFinite)
      || position.distanceAu < 0) throw new Error('astronomyCalculation');
    // 月の地心ベクトルは約1AU同士の減算を経由せず、直接計算した値を使う。
    const relative = body.id === 'moon' && centerBodyId === 'earth' && position.geocentricVectorAu
      ? relativePosition({ ...position.geocentricVectorAu, frame: 'ECLJ2000', unit: 'AU' }, { x: 0, y: 0, z: 0 })
      : relativePosition(position, centerPosition, { isCenter: body.id === centerBodyId });
    return geometryModel(body, data, sunDiameterM, relative, { dateUtc, centerBodyId, displayMode, rotationDeg });
  });
  return [...models, ...calculateSpacecraftModels(data, sunDiameterM, spacecraft, positions, dateUtc,
    { centerBodyId, displayMode, rotationDeg, distanceMode: 'actual', jdTdb })];
}

export function formatDimension(meters) {
  const millimeters = meters < 1;
  return `${new Intl.NumberFormat('ja-JP', { maximumSignificantDigits: 6 }).format(millimeters ? meters * 1000 : meters)} ${millimeters ? 'mm' : 'm'}`;
}

export function formatDuration(seconds) {
  const unit = seconds >= 3600 ? '時間' : seconds >= 60 ? '分' : '秒';
  const divisor = seconds >= 3600 ? 3600 : seconds >= 60 ? 60 : 1;
  return `${new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 3 }).format(seconds / divisor)} ${unit}`;
}

export function formatDistance(meters) {
  const km = meters >= 1000;
  return `${new Intl.NumberFormat('ja-JP', {
    maximumFractionDigits: 3,
  }).format(km ? meters / 1000 : meters)} ${km ? 'km' : 'm'}`;
}
