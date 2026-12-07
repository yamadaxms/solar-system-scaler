// WGS84楕円体上の目的地点計算。距離はm、緯度・経度・北から時計回りの方位は度。
// 定数: NGA WGS84 https://earth-info.nga.mil/?action=wgs84&dir=wgs84
// 式: T. Vincenty (1975), direct formula (1)–(11)。原論文の数式から独立実装。
// https://www.ngs.noaa.gov/PUBS_LIB/inverse.pdf
// Phase 2の0〜425,000mをGeographicLib 2.1の独立参照値で検証する。
// 地図投影やLeaflet Circleの球面近似とは分離し、外部ライブラリには依存しない。
const SEMI_MAJOR_AXIS_M = 6378137;
const FLATTENING = 1 / 298.257223563;
const SEMI_MINOR_AXIS_M = SEMI_MAJOR_AXIS_M * (1 - FLATTENING);
const RAD_PER_DEG = Math.PI / 180;
const MAX_ITERATIONS = 100;
const SIGMA_TOLERANCE_RAD = 1e-13;

function validateNumber(value, label, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${label}が有効範囲外です。`);
  }
}

function normalizeLongitude(longitude) {
  // 保存用経度。連続した描画用経度への展開は地図層で行う。
  return ((longitude + 180) % 360 + 360) % 360 - 180;
}

/** 入力方位は0〜360度。北を0度とし、360度も北として扱う。 */
export function normalizeBearing(bearingDeg) {
  validateNumber(bearingDeg, '方位', 0, 360);
  return bearingDeg === 360 || Object.is(bearingDeg, -0) ? 0 : bearingDeg;
}

/**
 * 起点から指定測地距離・初期方位にあるWGS84上の目的地点を返す。
 * 地図で表示できる緯度範囲の判定は呼び出し側で行い、ここでは極も計算する。
 * 距離0は起点そのものとし、方位を使って位置を動かさない。
 * 反復不収束や数値異常では近似値に黙って置き換えず例外を返す。
 */
export function destinationPoint(origin, distanceM, bearingDeg) {
  if (!origin || typeof origin !== 'object') {
    throw new TypeError('起点には緯度・経度が必要です。');
  }
  validateNumber(origin.lat, '緯度', -90, 90);
  validateNumber(origin.lng, '経度', -180, 180);
  validateNumber(distanceM, '距離', 0, Number.MAX_VALUE);
  const bearing = normalizeBearing(bearingDeg);
  if (distanceM === 0) {
    return { lat: origin.lat, lng: normalizeLongitude(origin.lng) };
  }

  const latitude = origin.lat * RAD_PER_DEG;
  const azimuth = bearing * RAD_PER_DEG;
  const sinAzimuth = Math.sin(azimuth);
  const cosAzimuth = Math.cos(azimuth);
  // atan(tan(lat))を避けて極でも安定した縮約緯度を得る。
  const reducedLatitude = Math.atan2((1 - FLATTENING) * Math.sin(latitude), Math.cos(latitude));
  const sinU = Math.sin(reducedLatitude);
  const cosU = Math.cos(reducedLatitude);
  const sigma1 = Math.atan2(sinU, cosU * cosAzimuth);
  const sinAlpha = cosU * sinAzimuth;
  const cosSquaredAlpha = Math.max(0, 1 - sinAlpha * sinAlpha);
  const uSquared = cosSquaredAlpha *
    (SEMI_MAJOR_AXIS_M ** 2 - SEMI_MINOR_AXIS_M ** 2) / SEMI_MINOR_AXIS_M ** 2;
  const coefficientA = 1 + uSquared / 16384 *
    (4096 + uSquared * (-768 + uSquared * (320 - 175 * uSquared)));
  const coefficientB = uSquared / 1024 *
    (256 + uSquared * (-128 + uSquared * (74 - 47 * uSquared)));
  const baseSigma = distanceM / (SEMI_MINOR_AXIS_M * coefficientA);
  let sigma = baseSigma;
  let converged = false;

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration += 1) {
    const sinSigma = Math.sin(sigma);
    const cosSigma = Math.cos(sigma);
    const cosTwoSigmaM = Math.cos(2 * sigma1 + sigma);
    const deltaSigma = coefficientB * sinSigma * (cosTwoSigmaM + coefficientB / 4 *
      (cosSigma * (-1 + 2 * cosTwoSigmaM ** 2) - coefficientB / 6 * cosTwoSigmaM *
        (-3 + 4 * sinSigma ** 2) * (-3 + 4 * cosTwoSigmaM ** 2)));
    const nextSigma = baseSigma + deltaSigma;
    if (Math.abs(nextSigma - sigma) <= SIGMA_TOLERANCE_RAD) {
      sigma = nextSigma;
      converged = true;
      break;
    }
    sigma = nextSigma;
  }
  if (!converged || !Number.isFinite(sigma)) {
    throw new Error('WGS84目的地点計算が収束しませんでした。');
  }

  const sinSigma = Math.sin(sigma);
  const cosSigma = Math.cos(sigma);
  const cosTwoSigmaM = Math.cos(2 * sigma1 + sigma);
  const latitudeTerm = sinU * sinSigma - cosU * cosSigma * cosAzimuth;
  const endLatitude = Math.atan2(
    sinU * cosSigma + cosU * sinSigma * cosAzimuth,
    (1 - FLATTENING) * Math.hypot(sinAlpha, latitudeTerm)
  );
  const lambda = Math.atan2(
    sinSigma * sinAzimuth,
    cosU * cosSigma - sinU * sinSigma * cosAzimuth
  );
  const coefficientC = FLATTENING / 16 * cosSquaredAlpha *
    (4 + FLATTENING * (4 - 3 * cosSquaredAlpha));
  const longitudeDelta = lambda - (1 - coefficientC) * FLATTENING * sinAlpha *
    (sigma + coefficientC * sinSigma *
      (cosTwoSigmaM + coefficientC * cosSigma * (-1 + 2 * cosTwoSigmaM ** 2)));
  const result = {
    lat: endLatitude / RAD_PER_DEG,
    lng: normalizeLongitude(origin.lng + longitudeDelta / RAD_PER_DEG)
  };
  if (!Number.isFinite(result.lat) || !Number.isFinite(result.lng)) {
    throw new Error('WGS84目的地点計算で有限な座標を得られませんでした。');
  }
  return result;
}
