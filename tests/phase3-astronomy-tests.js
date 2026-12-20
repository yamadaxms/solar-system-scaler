import {
  ASTRONOMY_ENGINE_VERSION, MIN_DATE_UTC, MAX_DATE_UTC_EXCLUSIVE,
  calculateHeliocentricPositions, validateUtcDate, parseLocalDateTime,
  toLocalDateTime, describeTimeZone, getTimeMetadata,
} from '../js/astronomy.js';
import { calculateMeanModel, calculateActualModel } from '../js/scaler.js';

// 天文数値と、実アプリ・実Leafletへの反映を分けて検証する。
// Horizonsへの通信やOSMタイル取得は行わず、保存済みの独立参照値を使う。
export async function runPhase3AstronomyTests({ test, assert, near, data, template, createApp, createMapController }) {
  const engine = globalThis.Astronomy;
  const L = globalThis.L;
  const throws = (run, key) => {
    let error;
    try { run(); } catch (caught) { error = caught; }
    assert(error && (!key || error.message === key), `例外 ${key ?? ''} が必要: ${error?.message ?? 'なし'}`);
  };
  const change = element => element.dispatchEvent(new Event('change', { bubbles: true }));
  const input = element => element.dispatchEvent(new Event('input', { bubbles: true }));
  const body = (ui, id = 'earth') => ui.app.getState().models.find(model => model.id === id);
  const fields = ui => [...ui.root.querySelectorAll('tr[data-body-id] [data-model-distance]')].map(cell => Number(cell.dataset.modelDistance));

  await test('Phase 3-A: Astronomy Engine固定版の読み込み・MIT・相対パス', async () => {
    assert(ASTRONOMY_ENGINE_VERSION === '2.1.19');
    assert(engine && ['HelioVector', 'Rotation_EQJ_ECL', 'RotateVector', 'MakeTime'].every(key => typeof engine[key] === 'function'));
    for (const path of ['../lib/astronomy-engine-2.1.19/astronomy.browser.js', '../lib/astronomy-engine-2.1.19/LICENSE', '../js/astronomy.js']) {
      const response = await fetch(path);
      assert(response.ok, `${path}の取得`);
      if (path.endsWith('LICENSE')) {
        const license = await response.text();
        assert(license.includes('MIT License') && license.includes('Don Cross') && license.includes('Permission is hereby granted'));
      }
    }
    assert(template.querySelector('script[src="./lib/astronomy-engine-2.1.19/astronomy.browser.js"]'), '同梱原本の相対参照');
  });

  await test('Phase 3-A: EQJ→固定J2000平均黄道の既知軸・ノルム', () => {
    const rotation = engine.Rotation_EQJ_ECL();
    const time = engine.MakeTime(new Date('2000-01-01T12:00:00Z'));
    const x = engine.RotateVector(rotation, new engine.Vector(1, 0, 0, time));
    const y = engine.RotateVector(rotation, new engine.Vector(0, 1, 0, time));
    const z = engine.RotateVector(rotation, new engine.Vector(0, 0, 1, time));
    near(x.x, 1, 1e-14); near(x.y, 0); near(x.z, 0);
    near(y.y, 0.9174821430670688, 1e-14); near(y.z, -0.3977769691083922, 1e-14);
    near(z.y, 0.3977769691083922, 1e-14); near(z.z, 0.9174821430670688, 1e-14);
    for (const value of [x, y, z]) near(Math.hypot(value.x, value.y, value.z), 1, 1e-14);
  });

  await test('Phase 3-A: 太陽と9本体の同一日時の幾何学位置だけを計算', () => {
    const calls = [];
    const api = { ...engine,
      HelioVector(target, date) { calls.push({ target, date }); return engine.HelioVector(target, date); },
      Ecliptic() { throw new Error('日付真黄道は禁止'); },
      GeoVector() { throw new Error('見かけ位置は禁止'); },
      BackdatePosition() { throw new Error('光行時間補正は禁止'); },
    };
    const positions = calculateHeliocentricPositions('2026-12-07T03:04:05Z', { engine: api });
    assert(positions.size === 10 && calls.length === 10);
    assert(calls.every(call => call.date === calls[0].date), '同じAstroTimeを使用');
    assert(positions.get('sun').distanceAu === 0 && !positions.has('moon') && !positions.has('voyager1'));
    for (const [id, value] of positions) {
      assert(value.frame === 'ECLJ2000' && value.unit === 'AU');
      near(value.distanceAu, Math.hypot(value.x, value.y, value.z), 1e-14);
      assert(value.dateUtc === '2026-12-07T03:04:05.000Z', `${id}のUTC`);
    }
  });

  const referenceResponse = await fetch('./fixtures/astronomy-reference.json');
  assert(referenceResponse.ok, '独立Horizons参照ファイルの読み込み');
  const reference = await referenceResponse.json();
  const cache = new Map();
  const positionsAt = utc => {
    if (!cache.has(utc)) cache.set(utc, calculateHeliocentricPositions(utc));
    return cache.get(utc);
  };
  const metrics = { sourceVersion: reference.referenceVersion, caseCount: reference.cases.length, byBody: {}, maxTimeScaleDifferenceS: 0, maxTimeScaleDifferenceUtc: null };
  globalThis.__astronomyValidation = metrics;
  const maximum = (result, key, value, utc) => {
    if (value > result[key]) { result[key] = value; result[`${key}Utc`] = utc; }
  };
  for (const id of [...new Set(reference.cases.map(item => item.bodyId))]) {
    await test(`Phase 3-A 独立Horizons: ${id}の1900–2100年ベクトル・距離・方向`, () => {
      const result = { count: 0, maxDistanceRelative: 0, maxVectorRelative: 0, maxVectorKm: 0, maxAngleDeg: 0 };
      metrics.byBody[id] = result;
      for (const item of reference.cases.filter(entry => entry.bodyId === id)) {
        const actual = positionsAt(item.utc).get(id);
        const expected = item.vectorAu;
        const difference = Math.hypot(actual.x - expected.x, actual.y - expected.y, actual.z - expected.z);
        const distanceRelative = Math.abs(actual.distanceAu - item.distanceAu) / item.distanceAu;
        const vectorRelative = difference / item.distanceAu;
        const cross = Math.hypot(actual.y * expected.z - actual.z * expected.y,
          actual.z * expected.x - actual.x * expected.z, actual.x * expected.y - actual.y * expected.x);
        const dot = actual.x * expected.x + actual.y * expected.y + actual.z * expected.z;
        const angleDeg = Math.atan2(cross, dot) * 180 / Math.PI;
        maximum(result, 'maxDistanceRelative', distanceRelative, item.utc);
        maximum(result, 'maxVectorRelative', vectorRelative, item.utc);
        maximum(result, 'maxVectorKm', difference * data.constants.auKm, item.utc);
        maximum(result, 'maxAngleDeg', angleDeg, item.utc);
        const timeDifference = Math.abs(getTimeMetadata(item.utc).ttMinusUtcSeconds - item.tdbMinusUtS);
        if (timeDifference > metrics.maxTimeScaleDifferenceS) {
          metrics.maxTimeScaleDifferenceS = timeDifference; metrics.maxTimeScaleDifferenceUtc = item.utc;
        }
        result.count++;
        assert(distanceRelative <= 0.001, `${item.utc}: 距離相対差 ${distanceRelative}`);
        assert(vectorRelative <= 0.001, `${item.utc}: 位置ベクトル相対差 ${vectorRelative}`);
        assert(angleDeg <= 1 / 60, `${item.utc}: 方向差 ${angleDeg}°`);
      }
      assert(result.count >= 200, '年次・端点・追加日時を含む');
    });
  }

  await test('Phase 3-A: UTC対応境界と不正日時・うるう秒を検証', () => {
    for (const value of [MIN_DATE_UTC, '2100-12-31T23:59:59.999Z']) {
      const positions = calculateHeliocentricPositions(value);
      assert(positions.size === 10 && [...positions.values()].every(position => Number.isFinite(position.distanceAu)));
    }
    for (const value of ['1899-12-31T23:59:59.999Z', MAX_DATE_UTC_EXCLUSIVE]) throws(() => validateUtcDate(value), 'dateRange');
    for (const value of ['', '2000-02-30T00:00:00Z', '2000-01-01T00:00:60Z', '2000-01-01T24:00:00Z', '2000-01-01', new Date(NaN), 0]) {
      throws(() => validateUtcDate(value), 'invalidDateTime');
    }
    near(validateUtcDate('2000-01-01T00:00:00.1Z').getMilliseconds(), 100);
  });

  await test('Phase 3-A: ローカル入力・UTC変換・対象日時のタイムゾーン表示', () => {
    for (const utc of ['1900-01-01T00:00:00Z', '2000-02-29T12:34:56Z', '2026-01-15T12:00:00Z', '2026-07-15T12:00:00Z', '2100-12-31T23:59:59Z']) {
      const local = toLocalDateTime(utc);
      assert(parseLocalDateTime(local.date, local.time).toISOString() === new Date(utc).toISOString());
      assert(describeTimeZone(utc).includes('UTC'));
    }
    for (const args of [['2026-02-30', '12:00'], ['2026-01-01', '24:00'], ['2026-01-01', '12:60'], ['2026-01-01', '12:00:60'], ['', '12:00'], ['2026-01-01', '']]) {
      throws(() => parseLocalDateTime(...args), 'invalidDateTime');
    }
  });

  await test('Phase 3-A: 採用時刻系メタデータと読込・計算障害の区別', () => {
    const metadata = getTimeMetadata('2000-01-01T12:00:00Z');
    assert(metadata.jdUtc === 2451545 && metadata.utDays === 0);
    near(metadata.deltaTSeconds, 63.847089569816944, 1e-12);
    near((metadata.ttDays - metadata.utDays) * 86400, metadata.deltaTSeconds, 1e-12);
    throws(() => calculateHeliocentricPositions('2000-01-01T12:00:00Z', { engine: null }), 'astronomyUnavailable');
    throws(() => calculateHeliocentricPositions('2000-01-01T12:00:00Z', { engine: { ...engine, HelioVector() { throw new Error('test: astronomical failure'); } } }), 'astronomyCalculation');
    throws(() => calculateHeliocentricPositions('2000-01-01T12:00:00Z', { engine: { ...engine, HelioVector() { return { x: NaN, y: 0, z: 0 }; } } }), 'astronomyCalculation');
  });

  await test('Phase 3-A: 3D距離の縮尺換算・太陽0・光到達時間・平均値との分離', () => {
    const positions = calculateHeliocentricPositions('2000-01-01T12:00:00Z');
    const one = calculateActualModel(data, 1, positions, '2000-01-01T12:00:00Z');
    const two = calculateActualModel(data, 2, positions, '2000-01-01T12:00:00Z');
    const mean = calculateMeanModel(data, 1);
    one.forEach((model, index) => {
      near(model.geometricDistanceAu, Math.hypot(...Object.values(model.vectorAu)), 1e-14);
      near(model.geometricDistanceKm, model.geometricDistanceAu * data.constants.auKm, 1e-14);
      near(model.lightTravelTimeS, model.geometricDistanceKm / data.constants.speedOfLightKmS, 1e-14);
      near(two[index].modelDistanceM, model.modelDistanceM * 2, 1e-14);
      near(two[index].modelDiameterM, model.modelDiameterM * 2, 1e-14);
      near(model.meanDistanceKm, mean[index].meanDistanceKm, 1e-14);
    });
    assert(one[0].geometricDistanceAu === 0 && one[0].lightTravelTimeS === 0);
    assert(one[3].modelDistanceM !== mean[3].modelDistanceM);
    throws(() => calculateActualModel(data, 1, new Map(), '2000-01-01T12:00:00Z'), 'astronomyCalculation');
  });

  async function fixture({ calculatePositions = calculateHeliocentricPositions, now, mapFailure = false, configureMap = () => {} } = {}) {
    const root = template.querySelector('[data-solar-app]').cloneNode(true);
    root.classList.add('test-fixture');
    Object.assign(root.style, { display: 'block', position: 'absolute', left: '-10000px', top: '0', width: '1200px' });
    const mapElement = root.querySelector('#map');
    Object.assign(mapElement.style, { width: '640px', height: '420px', minHeight: '420px' });
    document.body.append(root);
    const record = { map: null, models: [], calculateCalls: 0, failRender: false };
    const api = { ...L, map(...args) { record.map = L.map(...args); return record.map; } };
    configureMap(api, record);
    const app = await createApp({ root, loadData: async () => data, geolocation: null,
      now: now ?? (() => new Date('2026-12-07T03:04:05Z')),
      calculatePositions: (...args) => { record.calculateCalls++; return calculatePositions(...args); },
      mapFactory(options) {
        if (mapFailure) throw new Error('test: Phase 3 map initialization failure');
        const controller = createMapController({ ...options, tilesEnabled: false, leaflet: api });
        const nativeUpdate = controller.updateModel;
        controller.updateModel = model => { record.models.push(model); return nativeUpdate(model); };
        return controller;
      },
    });
    return { root, app, record, mapElement,
      find: id => root.querySelector(`#${id}`),
      detail: key => root.querySelector(`[data-detail-field="${key}"]`),
      mode(value) { const control = root.querySelector('#distance-mode'); control.value = value; change(control); },
      display(value) { const control = root.querySelector('#display-mode'); control.value = value; change(control); },
      scale(value) { const control = root.querySelector('#sun-diameter'); control.value = value; input(control); },
      date(utc) {
        const local = toLocalDateTime(utc);
        root.querySelector('#observation-date').value = local.date;
        root.querySelector('#observation-time').value = local.time;
        root.querySelector('#datetime-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      },
      destroy() { app.destroy(); root.remove(); },
    };
  }
  async function withFixture(run, options) {
    const ui = await fixture(options);
    try { await run(ui); } finally { ui.destroy(); }
  }

  await test('Phase 3-A 実アプリ: 初期は開いた日時・平均モデル・タイムゾーンと範囲', () => withFixture(ui => {
    const state = ui.app.getState();
    assert(state.dateUtc === '2026-12-07T03:04:05.000Z' && state.distanceMode === 'mean');
    assert(ui.record.calculateCalls === 0, '平均モデルは日時軌道計算に依存しない');
    assert(ui.find('timezone-label').textContent.includes('UTC') && ui.find('date-range').textContent.includes('2101'));
    assert(ui.find('astronomy-version').textContent.includes('2.1.19'));
    assert(ui.find('distance-model-note').textContent.includes('日時を変えても'));
    assert(ui.mapElement.querySelectorAll('.body-map-icon').length === 10);
  }));

  await test('Phase 3-A 実アプリ: 平均→実距離→平均と一覧・円・詳細の同期', () => withFixture(ui => {
    const original = fields(ui);
    ui.mode('actual');
    assert(ui.app.getState().distanceMode === 'actual' && body(ui).modelDistanceM !== original[3]);
    assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    assert(ui.mapElement.querySelectorAll('.body-map-icon').length === 10);
    const radii = [];
    ui.record.map.eachLayer(layer => { if (layer instanceof L.Circle) radii.push(layer.getRadius()); });
    assert(radii.some(radius => Math.abs(radius - body(ui).modelDistanceM) < 1e-10));
    near(Number(ui.detail('geometricDistanceKm').dataset.value), body(ui).geometricDistanceKm);
    assert(ui.find('distance-model-note').textContent.includes('軌道そのものではありません'));
    ui.mode('mean');
    fields(ui).forEach((value, index) => near(value, original[index], 1e-14));
    assert(!ui.detail('geometricDistanceKm') && ui.detail('meanDistanceKm'));
  }));

  await test('Phase 3-A 実アプリ: 日時変更で距離が変化し平均模型値は変わらない', () => withFixture(ui => {
    const mean = fields(ui);
    ui.date('2000-01-01T12:00:00Z');
    fields(ui).forEach((value, index) => near(value, mean[index], 1e-14));
    assert(ui.record.calculateCalls === 0);
    ui.mode('actual'); const january = body(ui).geometricDistanceKm;
    ui.date('2000-07-01T12:00:00Z');
    assert(Math.abs(body(ui).geometricDistanceKm - january) > 1000000);
    assert(ui.app.getState().dateUtc === '2000-07-01T12:00:00.000Z');
    assert(ui.detail('dateUtc').textContent === '2000-07-01T12:00:00.000Z');
    ui.mode('mean'); fields(ui).forEach((value, index) => near(value, mean[index], 1e-14));
  }));

  await test('Phase 3-A 実アプリ: 実距離の同心円・直線は数値一致し縮尺は2倍', () => withFixture(ui => {
    ui.mode('actual');
    const initial = fields(ui); const geometric = body(ui).geometricDistanceKm;
    const count = ui.record.calculateCalls;
    ui.display('line'); fields(ui).forEach((value, index) => near(value, initial[index], 1e-14));
    assert(ui.mapElement.querySelectorAll('.body-map-icon').length === 10);
    ui.scale(2); fields(ui).forEach((value, index) => near(value, initial[index] * 2, 1e-14));
    near(body(ui).geometricDistanceKm, geometric, 1e-14);
    assert(ui.record.calculateCalls === count, '同日時の表示・縮尺変更では座標を再利用');
    ui.display('rings'); fields(ui).forEach((value, index) => near(value, initial[index] * 2, 1e-14));
  }));

  await test('Phase 3-A 実アプリ: 3D座標・UTC・出典表示、表示対象と選択を維持', () => withFixture(ui => {
    const checkbox = ui.root.querySelector('[data-body-visible="pluto"]'); checkbox.checked = false; change(checkbox);
    ui.root.querySelector('[data-select-body="mars"]').click();
    ui.mode('actual'); ui.date('2000-01-01T12:00:00Z');
    const state = ui.app.getState(); const mars = body(ui, 'mars');
    assert(!state.visibleBodies.includes('pluto') && state.selectedBodyId === 'mars');
    assert(!ui.mapElement.querySelector('.body-map-icon[data-body-id="pluto"]'));
    for (const axis of ['X', 'Y', 'Z']) near(Number(ui.detail(`vector${axis}Au`).dataset.value), mars.vectorAu[axis.toLowerCase()], 1e-14);
    assert(ui.detail('frame').textContent.includes('J2000平均黄道') && ui.find('body-details').textContent.includes('Astronomy Engine 2.1.19'));
    assert(ui.find('model-context').textContent.includes(state.dateUtc));
    ui.mode('mean'); assert(ui.app.getState().selectedBodyId === 'mars' && !ui.app.getState().visibleBodies.includes('pluto'));
  }));

  await test('Phase 3-A 実アプリ: 現在日時ボタンはその時点のUTCを設定', async () => {
    let current = new Date('2026-12-07T03:04:05.987Z');
    await withFixture(ui => {
      assert(ui.app.getState().dateUtc === '2026-12-07T03:04:05.000Z');
      ui.mode('actual');
      current = new Date('2027-01-02T04:05:06.789Z');
      ui.find('use-current-time').click();
      assert(ui.app.getState().dateUtc === '2027-01-02T04:05:06.000Z');
      assert(ui.detail('dateUtc').textContent === '2027-01-02T04:05:06.000Z');
    }, { now: () => new Date(current) });
  });

  await test('Phase 3-A 実アプリ: 不正日時は直前の日時・距離・描画を維持', () => withFixture(ui => {
    ui.mode('actual'); const before = ui.app.getState(); const previous = fields(ui);
    for (const pair of [['', '12:00'], ['2000-02-30', '12:00'], ['2026-01-01', '24:00'], ['2026-01-01', '12:00:60']]) {
      ui.find('observation-date').value = pair[0]; ui.find('observation-time').value = pair[1];
      ui.find('datetime-form').dispatchEvent(new Event('submit', { cancelable: true }));
      assert(!ui.find('datetime-error').hidden && ui.app.getState().dateUtc === before.dateUtc);
      fields(ui).forEach((value, index) => near(value, previous[index], 1e-14));
    }
    ui.date('2000-02-29T12:00:00Z');
    assert(ui.find('datetime-error').hidden && ui.app.getState().dateUtc === '2000-02-29T12:00:00.000Z');
  }));

  await test('Phase 3-A 実アプリ: UTC範囲の両端をローカル入力で設定', () => withFixture(ui => {
    ui.mode('actual');
    for (const utc of [MIN_DATE_UTC, '2100-12-31T23:59:59Z']) {
      ui.date(utc);
      assert(ui.find('datetime-error').hidden && ui.app.getState().dateUtc === new Date(utc).toISOString());
    }
    const before = ui.app.getState().dateUtc;
    const outOfRange = new Date(MAX_DATE_UTC_EXCLUSIVE);
    const pad = value => String(value).padStart(2, '0');
    ui.find('observation-date').value = `${outOfRange.getFullYear()}-${pad(outOfRange.getMonth() + 1)}-${pad(outOfRange.getDate())}`;
    ui.find('observation-time').value = `${pad(outOfRange.getHours())}:${pad(outOfRange.getMinutes())}:${pad(outOfRange.getSeconds())}`;
    ui.find('datetime-form').dispatchEvent(new Event('submit', { cancelable: true }));
    assert(!ui.find('datetime-error').hidden && ui.app.getState().dateUtc === before);
  }));

  await test('Phase 3-A 実アプリ: ライブラリ障害時も平均・一覧を維持し再試行で回復', async () => {
    let fail = true;
    await withFixture(ui => {
      const before = fields(ui);
      ui.mode('actual');
      assert(ui.app.getState().distanceMode === 'mean' && ui.find('distance-mode').value === 'mean');
      assert(!ui.find('astronomy-status').hidden && ui.find('astronomy-status').textContent.includes('読み込めません'));
      fields(ui).forEach((value, index) => near(value, before[index], 1e-14));
      fail = false; ui.mode('actual');
      assert(ui.app.getState().distanceMode === 'actual' && ui.find('astronomy-status').hidden);
      assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    }, { calculatePositions: utc => { if (fail) throw new Error('astronomyUnavailable'); return calculateHeliocentricPositions(utc); } });
  });

  await test('Phase 3-A 実アプリ: 計算例外時に日時・結果をロールバックし回復', async () => {
    let fail = false;
    await withFixture(ui => {
      ui.mode('actual'); const before = ui.app.getState(); const previous = fields(ui);
      fail = true; ui.date('2000-01-01T12:00:00Z');
      assert(ui.app.getState().dateUtc === before.dateUtc && !ui.find('astronomy-status').hidden);
      fields(ui).forEach((value, index) => near(value, previous[index], 1e-14));
      assert(ui.detail('dateUtc').textContent === before.dateUtc && ui.mapElement.querySelectorAll('.body-map-icon').length === 10);
      fail = false; ui.date('2000-01-01T12:00:00Z');
      assert(ui.app.getState().dateUtc === '2000-01-01T12:00:00.000Z' && ui.find('astronomy-status').hidden);
    }, { calculatePositions: utc => { if (fail) throw new Error('test: Phase 3 astronomy failure'); return calculateHeliocentricPositions(utc); } });
  });

  await test('Phase 3-A 実アプリ: 不完全な位置結果をキャッシュせず同日時で再試行', async () => {
    let fail = true;
    await withFixture(ui => {
      ui.mode('actual');
      assert(ui.app.getState().distanceMode === 'mean' && !ui.find('astronomy-status').hidden);
      fail = false; ui.mode('actual');
      assert(ui.app.getState().distanceMode === 'actual' && ui.find('astronomy-status').hidden);
    }, { calculatePositions: utc => fail ? new Map() : calculateHeliocentricPositions(utc) });
  });

  await test('Phase 3-A 実アプリ: 地図初期化失敗時も実距離・日時・詳細を更新', () => withFixture(ui => {
    ui.mode('actual'); ui.date('2000-01-01T12:00:00Z'); ui.scale(2);
    assert(ui.app.getState().distanceMode === 'actual' && ui.app.getState().sunDiameterM === 2);
    assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    near(Number(ui.detail('geometricDistanceKm').dataset.value), body(ui).geometricDistanceKm);
    assert(ui.detail('dateUtc').textContent === '2000-01-01T12:00:00.000Z');
    assert(ui.find('map-status').textContent.includes('初期化'));
  }, { mapFailure: true }));

  await test('Phase 3-A 実Leaflet: 描画失敗時も実距離一覧・詳細を維持し再描画で回復', () => withFixture(ui => {
    ui.mode('actual'); ui.record.failRender = true; ui.date('2000-01-01T12:00:00Z');
    assert(ui.find('map-status').classList.contains('is-error'));
    assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10 && ui.detail('dateUtc').textContent === '2000-01-01T12:00:00.000Z');
    near(Number(ui.detail('modelDistanceM').dataset.value), body(ui).modelDistanceM);
    ui.scale(2);
    assert(!ui.find('map-status').classList.contains('is-error') && ui.mapElement.querySelectorAll('.body-map-icon').length === 10);
    assert(ui.app.getState().distanceMode === 'actual');
  }, { configureMap(api, record) {
    api.circle = (...args) => {
      if (record.failRender) { record.failRender = false; throw new Error('test: Phase 3 circle failure'); }
      return L.circle(...args);
    };
  } }));
}
