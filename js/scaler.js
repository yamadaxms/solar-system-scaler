import { normalizeRotation, projectForMap, relativePosition } from './placement.js';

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
export function calculateMeanModel(data, sunDiameterM) {
  parseSunDiameter(sunDiameterM);
  const { auKm, sunDiameterKm, speedOfLightKmS } = data.constants;
  return data.bodies.map((body) => {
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
    };
  });
}

// 地図・時刻系に依存せず、確定したAU座標を同じ縮尺に換算する。
export function calculateActualModel(data, sunDiameterM, positions, dateUtc, {
  centerBodyId = 'sun', displayMode = 'rings', rotationDeg = 0,
} = {}) {
  if (!['sun', 'earth'].includes(centerBodyId) || !['rings', 'line', 'actual'].includes(displayMode)) {
    throw new RangeError('invalidConfiguration');
  }
  if (!positions || typeof positions.get !== 'function') throw new Error('astronomyCalculation');
  normalizeRotation(rotationDeg);
  const centerPosition = positions?.get?.(centerBodyId);
  const metersPerAu = data.constants.auKm / data.constants.sunDiameterKm * sunDiameterM;
  return calculateMeanModel(data, sunDiameterM).map((body) => {
    const position = positions.get(body.id);
    if (!position || ![position.x, position.y, position.z, position.distanceAu].every(Number.isFinite)
      || position.distanceAu < 0) throw new Error('astronomyCalculation');
    const relative = relativePosition(position, centerPosition, { isCenter: body.id === centerBodyId });
    const projection = projectForMap(relative, rotationDeg);
    const geometricDistanceKm = relative.distanceAu * data.constants.auKm;
    const projectedDistanceKm = relative.projectedDistanceAu * data.constants.auKm;
    const relativeZKm = relative.relativeZAu * data.constants.auKm;
    const modelDistanceM = relative.distanceAu * metersPerAu;
    const modelProjectedDistanceM = relative.projectedDistanceAu * metersPerAu;
    return { ...body,
      distanceMode: 'actual', dateUtc, frame: relative.frame, centerBodyId,
      vectorAu: { x: relative.x, y: relative.y, z: relative.z },
      geometricDistanceAu: relative.distanceAu, geometricDistanceKm,
      projectedDistanceAu: relative.projectedDistanceAu, projectedDistanceKm,
      relativeZAu: relative.relativeZAu, relativeZKm,
      distanceKm: geometricDistanceKm,
      modelDistanceM, modelProjectedDistanceM,
      modelZOffsetM: relative.relativeZAu * metersPerAu,
      mapDistanceM: displayMode === 'actual' ? modelProjectedDistanceM : modelDistanceM,
      mapBearingDeg: projection.bearingDeg,
      mapNorthM: projection.northAu * metersPerAu,
      mapEastM: projection.eastAu * metersPerAu,
      lightTravelTimeS: geometricDistanceKm / data.constants.speedOfLightKmS,
    };
  });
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
