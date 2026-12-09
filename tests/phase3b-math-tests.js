import { calculateActualModel, calculateMeanModel, parseRotation } from '../js/scaler.js';
import { relativePosition, projectForMap, normalizeRotation } from '../js/placement.js';
import { calculateHeliocentricPositions } from '../js/astronomy.js';

// 保存済みの独立参照と純粋な座標・模型計算を検証する。外部通信は行わない。
export async function runPhase3BMathTests({ test, assert, near, data }) {
  const utc = '2026-12-07T03:04:05Z';
  const position = (x, y, z) => ({ x, y, z, distanceAu: Math.hypot(x, y, z), frame: 'ECLJ2000', unit: 'AU' });
  const rejects = (run, key) => {
    let error; try { run(); } catch (caught) { error = caught; }
    assert(error && (!key || error.message === key), `例外${key ?? ''}が必要: ${error?.message ?? 'なし'}`);
  };
  const close = (actual, expected, tolerance = 1e-12) => assert(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
  const synthetic = () => new Map(data.bodies.map((body, index) => [body.id, position(index, index / 2, -index / 3)]));

  await test('Phase 3-B 数式: 地球中心は対象−地球、原点自身は厳密ゼロ', () => {
    const positions = synthetic(); positions.set('earth', position(3, 4, -12));
    const earth = calculateActualModel(data, 1, positions, utc, { centerBodyId: 'earth' });
    const self = earth.find(body => body.id === 'earth');
    assert(self.vectorAu.x === 0 && self.vectorAu.y === 0 && self.vectorAu.z === 0);
    assert(self.geometricDistanceAu === 0 && self.projectedDistanceAu === 0 && self.relativeZAu === 0);
    assert(self.modelDistanceM === 0 && self.mapDistanceM === 0 && self.lightTravelTimeS === 0 && self.mapBearingDeg === null);
    const sun = earth.find(body => body.id === 'sun');
    near(sun.vectorAu.x, -3); near(sun.vectorAu.y, -4); near(sun.vectorAu.z, 12);
    assert(sun.centerBodyId === 'earth' && sun.frame === 'ECLJ2000');
    near(sun.geometricDistanceAu, 13); near(sun.projectedDistanceAu, 5); near(sun.relativeZAu, 12);
  });

  await test('Phase 3-B 数式: 太陽→地球と地球→太陽の対称性・符号反転', () => {
    const positions = calculateHeliocentricPositions(utc);
    const solar = calculateActualModel(data, 1, positions, utc).find(body => body.id === 'earth');
    const terrestrial = calculateActualModel(data, 1, positions, utc, { centerBodyId: 'earth' }).find(body => body.id === 'sun');
    near(solar.geometricDistanceAu, terrestrial.geometricDistanceAu, 1e-14);
    near(solar.projectedDistanceAu, terrestrial.projectedDistanceAu, 1e-14);
    near(solar.lightTravelTimeS, terrestrial.lightTravelTimeS, 1e-14);
    for (const axis of 'xyz') near(solar.vectorAu[axis], -terrestrial.vectorAu[axis], 1e-14);
  });

  await test('Phase 3-B 数式: 3D・XY投影・signedZは別値でピタゴラス関係を満たす', () => {
    for (const z of [12, -12, 0]) {
      const vector = relativePosition(position(3, 4, z), position(0, 0, 0));
      near(vector.projectedDistanceAu, 5);
      near(vector.distanceAu, Math.hypot(5, z));
      assert(vector.projectedDistanceAu <= vector.distanceAu && vector.relativeZAu === z);
      near(vector.distanceAu ** 2, vector.projectedDistanceAu ** 2 + vector.relativeZAu ** 2, 1e-14);
    }
    const onlyZ = projectForMap(position(0, 0, -5), 90);
    assert(onlyZ.projectedDistanceAu === 0 && onlyZ.bearingDeg === null);
  });

  await test('Phase 3-B 数式: 回転0度の+x北/+y東、90/180/270/360度の時計回り', () => {
    for (const [vector, initial] of [[position(1, 0, 0), 0], [position(0, 1, 0), 90], [position(-1, 0, 0), 180], [position(0, -1, 0), 270]]) {
      for (const rotation of [0, 90, 180, 270, 360]) {
        const projected = projectForMap(vector, rotation);
        const expected = (initial + rotation) % 360;
        close(projected.bearingDeg, expected);
        close(projected.northAu, Math.cos(expected * Math.PI / 180));
        close(projected.eastAu, Math.sin(expected * Math.PI / 180));
        near(projected.projectedDistanceAu, 1, 1e-14);
      }
    }
  });

  await test('Phase 3-B 数式: 回転は全対象の平面上の相互距離・3D距離・模型直径を維持', () => {
    const positions = calculateHeliocentricPositions(utc);
    const before = calculateActualModel(data, 1, positions, utc, { centerBodyId: 'earth', displayMode: 'actual' });
    for (const rotationDeg of [90, 180, 270, 37.5, 360]) {
      const after = calculateActualModel(data, 1, positions, utc, { centerBodyId: 'earth', displayMode: 'actual', rotationDeg });
      after.forEach((body, index) => {
        near(body.geometricDistanceAu, before[index].geometricDistanceAu, 1e-14);
        near(body.projectedDistanceAu, before[index].projectedDistanceAu, 1e-14);
        near(body.modelDiameterM, before[index].modelDiameterM, 1e-14);
        near(body.modelZOffsetM, before[index].modelZOffsetM, 1e-14);
      });
      for (let a = 0; a < before.length; a++) for (let b = a + 1; b < before.length; b++) {
        const previous = Math.hypot(before[a].mapNorthM - before[b].mapNorthM, before[a].mapEastM - before[b].mapEastM);
        const current = Math.hypot(after[a].mapNorthM - after[b].mapNorthM, after[a].mapEastM - after[b].mapEastM);
        near(current, previous, 1e-12);
      }
    }
  });

  await test('Phase 3-B 数式: 円/直線は3D、実配置だけ投影を地図距離へ渡す', () => {
    const positions = synthetic(); positions.set('pluto', position(3, 4, -12));
    for (const displayMode of ['rings', 'line', 'actual']) {
      const model = calculateActualModel(data, 1, positions, utc, { displayMode }).find(body => body.id === 'pluto');
      near(model.geometricDistanceAu, 13); near(model.projectedDistanceAu, 5);
      near(model.modelDistanceM / model.modelProjectedDistanceM, 13 / 5, 1e-14);
      assert(model.mapDistanceM === (displayMode === 'actual' ? model.modelProjectedDistanceM : model.modelDistanceM));
      assert(model.modelZOffsetM < 0 && model.relativeZKm < 0);
      near(model.lightTravelTimeS, 13 * data.constants.auKm / data.constants.speedOfLightKmS, 1e-14);
    }
  });

  await test('Phase 3-B 数式: 地球起点でも太陽直径基準、縮尺2倍で全模型量2倍', () => {
    const positions = calculateHeliocentricPositions(utc);
    const models = [0.01, 1, 2, 100].map(scale => calculateActualModel(data, scale, positions, utc, { centerBodyId: 'earth', displayMode: 'actual' }));
    for (const [index, scale] of [0.01, 1, 2, 100].entries()) {
      models[index].forEach((body, bodyIndex) => {
        for (const field of ['modelDistanceM', 'modelProjectedDistanceM', 'modelZOffsetM', 'modelDiameterM', 'mapDistanceM']) {
          near(body[field], models[1][bodyIndex][field] * scale, 1e-13);
        }
        near(body.lightTravelTimeS, models[1][bodyIndex].lightTravelTimeS, 1e-14);
      });
      near(models[index].find(body => body.id === 'sun').modelDiameterM, scale, 1e-14);
    }
    calculateMeanModel(data, 1).forEach(body => assert(body.mapDistanceM === body.modelDistanceM && body.centerBodyId === 'sun'));
  });

  await test('Phase 3-B 数式: 不正な起点・モード・方位・座標の拒否', () => {
    const positions = synthetic();
    for (const centerBodyId of ['moon', '', null]) rejects(() => calculateActualModel(data, 1, positions, utc, { centerBodyId }), 'invalidConfiguration');
    rejects(() => calculateActualModel(data, 1, positions, utc, { displayMode: 'unknown' }), 'invalidConfiguration');
    for (const value of [-1, 361, Infinity, NaN, '90']) rejects(() => normalizeRotation(value), 'rotationRange');
    for (const value of ['', 'NaN', '-1', '361']) rejects(() => parseRotation(value));
    assert(parseRotation('360') === 360 && normalizeRotation(360) === 0 && parseRotation('37.5') === 37.5);
    const invalid = synthetic(); invalid.set('earth', position(NaN, 0, 0));
    rejects(() => calculateActualModel(data, 1, invalid, utc, { centerBodyId: 'earth' }), 'astronomyCalculation');
    rejects(() => relativePosition({ ...position(0, 0, 0), frame: 'EQJ' }, position(0, 0, 0)), 'astronomyCalculation');
    rejects(() => relativePosition({ ...position(0, 0, 0), unit: 'km' }, position(0, 0, 0)), 'astronomyCalculation');
  });

  const response = await fetch('./fixtures/geocentric-reference.json');
  assert(response.ok, '独立地心参照JSONの取得');
  const reference = await response.json();
  const modelsCache = new Map();
  const modelsAt = date => {
    if (!modelsCache.has(date)) modelsCache.set(date, new Map(calculateActualModel(data, 1,
      calculateHeliocentricPositions(date), date, { centerBodyId: 'earth', displayMode: 'actual' }).map(body => [body.id, body])));
    return modelsCache.get(date);
  };
  const metrics = { referenceVersion: reference.referenceVersion, caseCount: reference.cases.length,
    tolerance: { distanceRelative: 0.001, vectorRelative: 0.001, directionArcmin: 1,
      nearEarthDistanceAu: 0.01, nearEarthAbsoluteDistanceKm: 100 }, nearEarthNonzeroCount: 0, byBody: {} };
  globalThis.__geocentricValidation = metrics;
  const maximum = (stats, key, value, date) => {
    if (stats[key] == null || value > stats[key]) { stats[key] = value; stats[`${key}Utc`] = date; }
  };
  for (const id of data.bodies.map(body => body.id)) {
    await test(`Phase 3-B 独立Horizons地心: ${id}の距離・投影・Z・位置・方向`, () => {
      const stats = { count: 0, minimumDistanceAu: Infinity }; metrics.byBody[id] = stats;
      for (const item of reference.cases.filter(entry => entry.bodyId === id)) {
        const model = modelsAt(item.utc).get(id);
        const actual = model.vectorAu; const expected = item.vectorAu;
        const vectorDifference = Math.hypot(actual.x - expected.x, actual.y - expected.y, actual.z - expected.z);
        const distanceDifference = Math.abs(model.geometricDistanceAu - item.distanceAu);
        const projectedDifference = Math.abs(model.projectedDistanceAu - item.projectedDistanceAu);
        const zDifference = Math.abs(model.relativeZAu - item.relativeZAu);
        const distanceRelative = item.distanceAu === 0 ? 0 : distanceDifference / item.distanceAu;
        const vectorRelative = item.distanceAu === 0 ? 0 : vectorDifference / item.distanceAu;
        const cross = Math.hypot(actual.y * expected.z - actual.z * expected.y, actual.z * expected.x - actual.x * expected.z, actual.x * expected.y - actual.y * expected.x);
        const dot = actual.x * expected.x + actual.y * expected.y + actual.z * expected.z;
        const directionArcmin = item.distanceAu === 0 ? 0 : Math.atan2(cross, dot) * 180 / Math.PI * 60;
        stats.count++; stats.minimumDistanceAu = Math.min(stats.minimumDistanceAu, item.distanceAu);
        for (const [key, value] of Object.entries({ distanceRelative, vectorRelative, directionArcmin,
          distanceKm: distanceDifference * data.constants.auKm, vectorKm: vectorDifference * data.constants.auKm,
          projectedKm: projectedDifference * data.constants.auKm, zKm: zDifference * data.constants.auKm })) maximum(stats, key, value, item.utc);
        assert(model.projectedDistanceAu <= model.geometricDistanceAu, `${item.utc}: 投影距離<=3D`);
        assert(model.relativeZAu === model.vectorAu.z, `${item.utc}: signedZを保持`);
        if (item.distanceAu === 0) {
          assert(vectorDifference === 0 && model.geometricDistanceAu === 0 && model.projectedDistanceAu === 0);
        } else {
          if (item.distanceAu <= 0.01) {
            metrics.nearEarthNonzeroCount++;
            assert(distanceDifference * data.constants.auKm <= 100, `${item.utc}: 近傍100km`);
          } else assert(distanceRelative <= 0.001, `${item.utc}: 距離相対差${distanceRelative}`);
          assert(vectorRelative <= 0.001 && directionArcmin <= 1, `${item.utc}: vector=${vectorRelative}, direction=${directionArcmin}分角`);
          assert(projectedDifference / item.distanceAu <= 0.001 && zDifference / item.distanceAu <= 0.001,
            `${item.utc}: 投影・Zの参照3D距離比`);
        }
      }
      assert(stats.count === 241, '独立参照の全241日時');
    });
  }
}
