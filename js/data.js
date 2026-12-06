const BODY_IDS = ['sun', 'mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'];

// 外部入力を表示や計算へ渡す前に、Phase 1のデータ契約を確認する。
export function validateBodyData(data) {
  if (!data || data.schemaVersion !== 1 || typeof data.dataVersion !== 'string'
      || !data.dataVersion || !Array.isArray(data.bodies)
      || data.bodies.length !== BODY_IDS.length || !Array.isArray(data.sources)) {
    throw new Error('dataInvalid');
  }
  const constants = data.constants;
  if (!constants || !['sunDiameterKm', 'auKm', 'speedOfLightKmS']
    .every((key) => Number.isFinite(constants[key]) && constants[key] > 0)) {
    throw new Error('dataInvalid');
  }
  const sourceIds = new Set(data.sources.map((source) => source.id));
  if (sourceIds.size !== data.sources.length || data.sources.some((source) =>
    typeof source.id !== 'string' || !/^https:\/\//.test(source.url))) {
    throw new Error('dataInvalid');
  }
  const ids = new Set();
  for (const body of data.bodies) {
    if (!BODY_IDS.includes(body.id) || ids.has(body.id)
        || typeof body.name?.ja !== 'string' || typeof body.name?.en !== 'string'
        || !body.name.ja || !body.name.en || typeof body.type !== 'string'
        || !Number.isFinite(body.diameterKm) || body.diameterKm <= 0
        || !/^#[0-9a-f]{6}$/i.test(body.color)
        || !sourceIds.has(body.diameterSourceId)
        || (body.id === 'sun' ? body.semiMajorAxisAu !== null
          : !Number.isFinite(body.semiMajorAxisAu) || body.semiMajorAxisAu <= 0
            || !sourceIds.has(body.semiMajorAxisSourceId))) {
      throw new Error('dataInvalid');
    }
    ids.add(body.id);
  }
  if (data.bodies.find((body) => body.id === 'sun').diameterKm !== constants.sunDiameterKm) {
    throw new Error('dataInvalid');
  }
  return data;
}

export async function loadBodyData(fetcher = globalThis.fetch) {
  const response = await fetcher(new URL('../data/bodies.json', import.meta.url));
  if (!response.ok) throw new Error('dataLoad');
  return validateBodyData(await response.json());
}
