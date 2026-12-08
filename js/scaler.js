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
      modelDistanceM: meanDistanceKm / sunDiameterKm * sunDiameterM,
      modelDiameterM: body.diameterKm / sunDiameterKm * sunDiameterM,
      lightTravelTimeS: meanDistanceKm / speedOfLightKmS,
    };
  });
}

// 地図・時刻系に依存せず、確定したAU座標を同じ縮尺に換算する。
export function calculateActualModel(data, sunDiameterM, positions, dateUtc) {
  return calculateMeanModel(data, sunDiameterM).map((body) => {
    const position = positions.get(body.id);
    if (!position || ![position.x, position.y, position.z, position.distanceAu].every(Number.isFinite)
      || position.distanceAu < 0) throw new Error('astronomyCalculation');
    const geometricDistanceKm = position.distanceAu * data.constants.auKm;
    return { ...body,
      distanceMode: 'actual', dateUtc, frame: position.frame,
      vectorAu: { x: position.x, y: position.y, z: position.z },
      geometricDistanceAu: position.distanceAu, geometricDistanceKm,
      distanceKm: geometricDistanceKm,
      modelDistanceM: geometricDistanceKm / data.constants.sunDiameterKm * sunDiameterM,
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
