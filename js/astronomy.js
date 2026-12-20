// 天文計算・時刻入力だけを担当する。縮尺やLeafletには依存しない。
// API仕様: https://github.com/cosinekitty/astronomy/tree/v2.1.19/source/js
export const ASTRONOMY_ENGINE_VERSION = '2.1.19';
export const MIN_DATE_UTC = '1900-01-01T00:00:00.000Z';
export const MAX_DATE_UTC_EXCLUSIVE = '2101-01-01T00:00:00.000Z';

const MIN_DATE_MS = Date.parse(MIN_DATE_UTC);
const MAX_DATE_MS = Date.parse(MAX_DATE_UTC_EXCLUSIVE);
const MILLISECONDS_PER_DAY = 86400000;
const J2000_UTC_MS = Date.parse('2000-01-01T12:00:00.000Z');
const BODY_NAMES = Object.freeze({
  sun: 'Sun', mercury: 'Mercury', venus: 'Venus', earth: 'Earth', mars: 'Mars',
  jupiter: 'Jupiter', saturn: 'Saturn', uranus: 'Uranus', neptune: 'Neptune', pluto: 'Pluto',
});

// 外部からの文字列はZ付きUTCのISO形式だけを許可する。
// ローカル入力は別の厳密な検証を経由し、Dateの暗黙の繰り上げを認めない。
export function validateUtcDate(value) {
  let date;
  if (value instanceof Date) {
    date = new Date(value.getTime());
  } else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
    date = new Date(value);
    const expected = value.replace(/(?:\.(\d{1,3}))?Z$/, (_, fraction = '') => `.${fraction.padEnd(3, '0')}Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== expected) throw new RangeError('invalidDateTime');
  } else {
    throw new RangeError('invalidDateTime');
  }
  if (!Number.isFinite(date.getTime())) throw new RangeError('invalidDateTime');
  if (date.getTime() < MIN_DATE_MS || date.getTime() >= MAX_DATE_MS) throw new RangeError('dateRange');
  return date;
}

function localParts(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()];
}

function sameParts(date, parts) {
  return localParts(date).every((part, index) => part === parts[index]);
}

// 存在しない日付・夏時間の欠落時刻・二重に存在する時刻を拒否する。
// 重複時刻を使う場合は「現在日時」で実際のUTCを確定できる。
export function parseLocalDateTime(dateText, timeText) {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateText));
  const timeMatch = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(timeText));
  if (!dateMatch || !timeMatch) throw new RangeError('invalidDateTime');
  const parts = [...dateMatch.slice(1).map(Number), ...timeMatch.slice(1).map((value) => Number(value ?? 0))];
  const [year, month, day, hour, minute, second] = parts;
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31
    || hour > 23 || minute > 59 || second > 59) throw new RangeError('invalidDateTime');
  // Date.UTCの丸めで2月30日などの暦日を先に排除する。
  const wallTime = Date.UTC(year, month - 1, day, hour, minute, second);
  const calendar = new Date(wallTime);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() + 1 !== month
    || calendar.getUTCDate() !== day) throw new RangeError('invalidDateTime');
  const candidate = new Date(year, month - 1, day, hour, minute, second);
  if (!sameParts(candidate, parts)) throw new RangeError('nonexistentLocalTime');
  // 前後のUTCオフセットも試し、30分・2時間等の夏時間変更も検出する。
  // 秒単位の歴史的オフセットをgetTimezoneOffsetの分丸めに依存せず扱う。
  const offsets = new Set();
  for (const dayDelta of [-2, -1, 0, 1, 2]) {
    const probe = new Date(candidate.getTime() + dayDelta * MILLISECONDS_PER_DAY);
    const [y, m, d, h, min, sec] = localParts(probe);
    offsets.add(Date.UTC(y, m - 1, d, h, min, sec) - probe.getTime());
  }
  for (const offset of offsets) {
    const alternative = new Date(wallTime - offset);
    if (alternative.getTime() !== candidate.getTime() && sameParts(alternative, parts)) {
      throw new RangeError('ambiguousLocalTime');
    }
  }
  return validateUtcDate(candidate);
}

export function toLocalDateTime(dateUtc) {
  const date = validateUtcDate(dateUtc);
  const [year, month, day, hour, minute, second] = localParts(date);
  const pad = (value) => String(value).padStart(2, '0');
  return { date: `${year}-${pad(month)}-${pad(day)}`, time: `${pad(hour)}:${pad(minute)}:${pad(second)}` };
}

export function describeTimeZone(dateUtc) {
  const date = validateUtcDate(dateUtc);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'ローカル時刻';
  const parts = new Intl.DateTimeFormat('en', { timeZoneName: 'longOffset' }).formatToParts(date);
  const offset = parts.find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  return `${zone} · ${offset.replace('GMT', 'UTC')}`;
}

function requireEngine(engine) {
  if (!engine?.Body || !['MakeTime', 'HelioVector', 'Rotation_EQJ_ECL', 'RotateVector'].every((key) => typeof engine[key] === 'function')) {
    throw new Error('astronomyUnavailable');
  }
  return engine;
}

const FIXED_OFFSET_START_MS = Date.UTC(2017, 0, 1);
const TT_MINUS_UTC_SECONDS = 69.184; // TT−TAI 32.184秒 + TAI−UTC 37秒を将来へ延長

// FromTerrestrialTimeのutとdateはライブラリが逆算した値。入力UTCには戻さない。
function calculationEpoch(engine, date) {
  const utcDays = (date.getTime() - J2000_UTC_MS) / MILLISECONDS_PER_DAY;
  if (date.getTime() < FIXED_OFFSET_START_MS) {
    const time = engine.MakeTime(date);
    return { time, utcDays, ttMinusUtcSeconds: (time.tt - utcDays) * 86400 };
  }
  if (typeof engine.AstroTime?.FromTerrestrialTime !== 'function') throw new Error('astronomyUnavailable');
  const time = engine.AstroTime.FromTerrestrialTime(utcDays + TT_MINUS_UTC_SECONDS / 86400);
  return { time, utcDays, ttMinusUtcSeconds: TT_MINUS_UTC_SECONDS };
}

export function getTimeMetadata(dateUtc, { engine = globalThis.Astronomy } = {}) {
  const date = validateUtcDate(dateUtc);
  const { time, utcDays, ttMinusUtcSeconds } = calculationEpoch(requireEngine(engine), date);
  return {
    dateUtc: date.toISOString(),
    jdUtc: 2451545 + utcDays,
    jdTt: 2451545 + time.tt,
    jdTdb: 2451545 + time.tt,
    tdbApproximation: 'TDB ≈ TT (periodic difference at most 0.002 s)',
    utDays: utcDays,
    ttDays: time.tt,
    ttMinusUtcSeconds,
    // ΔTはTT−UT1の推定値。2017年以降のTT−UTCとは区別する。
    deltaTSeconds: (time.tt - time.ut) * 86400,
  };
}

export function utcToTdbJulianDay(dateUtc, options = {}) {
  return getTimeMetadata(dateUtc, options).jdTdb;
}

function moonPositionAt(astronomy, date, time, rotation, earth) {
  if (typeof astronomy.GeoMoon !== 'function') throw new Error('astronomyUnavailable');
  // GeoVectorは光行時間補正済みなので使わない。GeoMoonは同時刻の幾何学的EQJ。
  const geocentric = astronomy.RotateVector(rotation, astronomy.GeoMoon(time));
  const geocentricVectorAu = { x: geocentric.x, y: geocentric.y, z: geocentric.z };
  if (!Object.values(geocentricVectorAu).every(Number.isFinite)) throw new Error('astronomyCalculation');
  const x = earth.x + geocentric.x;
  const y = earth.y + geocentric.y;
  const z = earth.z + geocentric.z;
  return { x, y, z, distanceAu: Math.hypot(x, y, z),
    frame: 'ECLJ2000', unit: 'AU', dateUtc: date.toISOString(),
    // 地球起点では小さな月ベクトルをそのまま使い、太陽中心位置同士の減算を避ける。
    geocentricVectorAu };
}

export function calculateMoonPosition(dateUtc, { engine = globalThis.Astronomy } = {}) {
  const date = validateUtcDate(dateUtc);
  const astronomy = requireEngine(engine);
  try {
    const { time } = calculationEpoch(astronomy, date);
    const rotation = astronomy.Rotation_EQJ_ECL();
    const earth = astronomy.RotateVector(rotation, astronomy.HelioVector(astronomy.Body.Earth, time));
    return moonPositionAt(astronomy, date, time, rotation, earth);
  } catch (cause) {
    throw new Error('astronomyCalculation', { cause });
  }
}

export function calculateHeliocentricPositions(dateUtc, { engine = globalThis.Astronomy, includeMoon = false } = {}) {
  const date = validateUtcDate(dateUtc);
  const astronomy = requireEngine(engine);
  try {
    const { time } = calculationEpoch(astronomy, date);
    const rotation = astronomy.Rotation_EQJ_ECL();
    const positions = new Map();
    for (const [id, name] of Object.entries(BODY_NAMES)) {
      // HelioVectorは同一日時の幾何学的EQJ/AU。日付の真黄道Ecliptic()は使わない。
      const equatorial = astronomy.HelioVector(astronomy.Body[name], time);
      const ecliptic = astronomy.RotateVector(rotation, equatorial);
      const { x, y, z } = ecliptic;
      if (![x, y, z].every(Number.isFinite)) throw new Error(`Invalid position: ${id}`);
      positions.set(id, { x, y, z, distanceAu: Math.hypot(x, y, z),
        frame: 'ECLJ2000', unit: 'AU', dateUtc: date.toISOString() });
    }
    if (includeMoon) {
      // 月だけの障害を惑星へ波及させず、古い月座標への置き換えもしない。
      try { positions.set('moon', moonPositionAt(astronomy, date, time, rotation, positions.get('earth'))); }
      catch (error) {
        console.error('[Solar System Scaler] Moon calculation failed', error, error.stack);
        positions.set('moon', { available: false, unavailableReason: 'moon_position_unavailable',
          dateUtc: date.toISOString(), error });
      }
    }
    return positions;
  } catch (cause) {
    throw new Error('astronomyCalculation', { cause });
  }
}
