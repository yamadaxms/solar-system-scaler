// 幾何学ベクトルの中心変換・平面投影・回転だけを担当する。
// 座標軸はJ2000平均黄道のまま保ち、太陽／地球中心を区別する。
export function normalizeRotation(rotationDeg) {
  if (!Number.isFinite(rotationDeg) || rotationDeg < 0 || rotationDeg > 360) {
    throw new RangeError('rotationRange');
  }
  return rotationDeg === 360 ? 0 : rotationDeg;
}

function validatePosition(position) {
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite)
    || (position.frame != null && position.frame !== 'ECLJ2000')
    || (position.unit != null && position.unit !== 'AU')) {
    throw new Error('astronomyCalculation');
  }
}

export function relativePosition(position, centerPosition, { isCenter = false } = {}) {
  validatePosition(position);
  validatePosition(centerPosition);
  const x = isCenter ? 0 : position.x - centerPosition.x;
  const y = isCenter ? 0 : position.y - centerPosition.y;
  const z = isCenter ? 0 : position.z - centerPosition.z;
  return { x, y, z,
    distanceAu: Math.hypot(x, y, z),
    projectedDistanceAu: Math.hypot(x, y),
    relativeZAu: z,
    frame: 'ECLJ2000', unit: 'AU',
  };
}

// +xを北、+yを東に対応させ、正の回転は地図上で時計回り。
// 投影距離0では方位が未定義であり、便宜上の北向きを実方向として返さない。
export function projectForMap(vector, rotationDeg = 0) {
  validatePosition(vector);
  const rotation = normalizeRotation(rotationDeg);
  const angle = rotation * Math.PI / 180;
  const northAu = vector.x * Math.cos(angle) - vector.y * Math.sin(angle);
  const eastAu = vector.x * Math.sin(angle) + vector.y * Math.cos(angle);
  const projectedDistanceAu = Math.hypot(vector.x, vector.y);
  const bearingDeg = projectedDistanceAu === 0 ? null
    : ((Math.atan2(vector.y, vector.x) * 180 / Math.PI + rotation) % 360 + 360) % 360;
  return { northAu, eastAu, projectedDistanceAu, bearingDeg };
}
