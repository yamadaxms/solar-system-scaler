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

// 天文定数は配布データだけから受け取る。日時の位置計算はPhase 3で追加する。
export function calculateMeanModel(data, sunDiameterM) {
  parseSunDiameter(sunDiameterM);
  const { auKm, sunDiameterKm, speedOfLightKmS } = data.constants;
  return data.bodies.map((body) => {
    const meanDistanceKm = body.id === 'sun' ? 0 : body.semiMajorAxisAu * auKm;
    return {
      ...body,
      meanDistanceKm,
      modelDistanceM: meanDistanceKm / sunDiameterKm * sunDiameterM,
      modelDiameterM: body.diameterKm / sunDiameterKm * sunDiameterM,
      lightTravelTimeS: meanDistanceKm / speedOfLightKmS,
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
