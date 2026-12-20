import { calculateMeanModel, parseNumber, parseSunDiameter, parseOrigin, parseBearing, formatDimension, formatDuration } from '../js/scaler.js';
import { loadBodyData, validateBodyData } from '../js/data.js';
import { runPhase3CTests } from './phase3c-tests.js';
import { createApp as createProductionApp } from '../js/app.js';
import { createMapController, normalizeLongitude, assessCircleVisibility } from '../js/map.js';
import { destinationPoint, normalizeBearing } from '../js/geodesy.js';
import { runPhase2MapTests } from './phase2-map-tests.js';
import { runPhase3AstronomyTests } from './phase3-astronomy-tests.js';
import { runPhase3BMathTests } from './phase3b-math-tests.js';
import { runPhase3BMapTests } from './phase3b-map-tests.js';
import { runPhase3BUiTests } from './phase3b-ui-tests.js';

const results = [];
const browserErrors = [];
const geodesyEndpoints = [];
window.addEventListener('error', (event) => browserErrors.push(event.message));
window.addEventListener('unhandledrejection', (event) => browserErrors.push(String(event.reason)));
const assert = (condition, message = 'assertion failed') => { if (!condition) throw new Error(message); };
const near = (actual, expected, tolerance = 1e-6) => assert(expected === 0 ? actual === 0 : Math.abs(actual - expected) / Math.abs(expected) <= tolerance, `${actual} != ${expected}`);
const rejects = (fn) => { let threw = false; try { fn(); } catch { threw = true; } assert(threw, '例外が必要'); };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function test(name, run) {
  try { await run(); results.push({ name, passed: true }); }
  catch (error) { results.push({ name, passed: false, error: error.message }); }
  const item = document.createElement('li');
  const last = results.at(-1);
  item.className = last.passed ? 'pass' : 'fail';
  item.textContent = `${last.passed ? 'PASS' : 'FAIL'}: ${name}${last.error ? ` — ${last.error}` : ''}`;
  document.querySelector('#test-results').append(item);
}

try {
  const fullData = await loadBodyData();
  // 旧フェーズの10天体契約を独立に再試験。3-Cは下で本番の全データを使用。
  const data = { ...fullData, bodies: fullData.bodies.filter(body => body.id !== 'moon') };
  const createApp = options => createProductionApp({ loadData: async () => data, ...options, loadSpacecraft: async () => null });
  const reference = await (await fetch('./fixtures/scale-reference.json')).json();
  const template = new DOMParser().parseFromString(await (await fetch('../index.html')).text(), 'text/html');

  async function uiFixture({ geolocation, mapThrows = false, updateThrows = false, loadData = async () => data } = {}) {
    const root = template.querySelector('[data-solar-app]').cloneNode(true);
    root.classList.add('test-fixture');
    document.body.append(root);
    const mapRecord = { options: null, updates: [], picking: false, fits: 0, center: { lat: 35, lng: 139 } };
    const app = await createApp({ root, geolocation, loadData, mapFactory: (options) => {
      if (mapThrows) throw new Error('map failure');
      mapRecord.options = options;
      return {
        updateModel(model) {
          mapRecord.updates.push(model);
          if (updateThrows) throw new Error('render failure');
          return new Map(model.bodies.map((body) => [body.id, { visible: model.visibleBodies.has(body.id), reason: model.visibleBodies.has(body.id) ? null : 'user_hidden' }]));
        },
        getCenter: () => ({ ...mapRecord.center }),
        setPickMode: (value) => { mapRecord.picking = value; },
        fitVisible: () => { mapRecord.fits++; return true; },
        destroy: () => {},
      };
    } });
    return { root, app, mapRecord, find: (id) => root.querySelector(`#${id}`), destroy: () => { app?.destroy(); root.remove(); } };
  }

  await test('10天体・初期対象・公式出典のデータ契約', () => {
    assert(data.bodies.map((body) => body.id).join(',') === 'sun,mercury,venus,earth,mars,jupiter,saturn,uranus,neptune,pluto');
    assert(data.bodies[0].diameterKm === 1391400);
    assert(data.constants.auKm === 149597870.7 && data.constants.speedOfLightKmS === 299792.458);
    assert(reference.sourceDataVersion === (data.planetDataVersion ?? data.dataVersion));
    validateBodyData(data);
  });
  for (const item of reference.cases) {
    await test(`独立検算: ${item.bodyId} / 太陽${item.sunDiameterM}m`, () => {
      const model = calculateMeanModel(data, Number(item.sunDiameterM)).find((body) => body.id === item.bodyId);
      near(model.modelDistanceM, Number(item.modelDistanceM));
      near(model.modelDiameterM, Number(item.modelDiameterM));
    });
  }
  await test('縮尺2倍で全10天体の距離・直径も2倍', () => {
    const one = calculateMeanModel(data, 1); const two = calculateMeanModel(data, 2);
    one.forEach((body, index) => { near(two[index].modelDistanceM, body.modelDistanceM * 2); near(two[index].modelDiameterM, body.modelDiameterM * 2); });
  });
  await test('地球の模型距離は太陽1mで約107.516m', () => {
    const earth = calculateMeanModel(data, 1).find((body) => body.id === 'earth');
    assert(Math.abs(earth.modelDistanceM - 107.516) < 0.001);
  });
  await test('縮尺の境界・cm単位・指数表記', () => {
    assert(parseSunDiameter('0.01') === 0.01 && parseSunDiameter('100') === 100);
    assert(parseSunDiameter('1', 'cm') === 0.01 && parseSunDiameter('10000', 'cm') === 100);
    assert(parseSunDiameter('1e-2') === 0.01);
  });
  await test('空欄・非数・負数・ゼロ・範囲外を拒否', () => {
    ['', ' ', 'abc', 'NaN', 'Infinity', '0x10', '-1', '0', '0.009', '100.001', '1e309'].forEach((value) => rejects(() => parseSunDiameter(value)));
    rejects(() => parseSunDiameter(1, 'km'));
    rejects(() => parseNumber(null));
  });
  await test('緯度経度の境界・不正入力', () => {
    assert(parseOrigin('-90', '-180').lat === -90 && parseOrigin('90', '180').lng === 180);
    [['', '0'], ['0', ''], ['91', '0'], ['-91', '0'], ['0', '181'], ['0', '-181'], ['NaN', '0']].forEach((args) => rejects(() => parseOrigin(...args)));
  });
  await test('日付変更線の保存経度正規化', () => {
    near(normalizeLongitude(181), -179); near(normalizeLongitude(-181), 179); near(normalizeLongitude(541), -179);
  });
  await test('安全範囲判定: 札幌・極域・半径が緯度限界を跨ぐ円', () => {
    assert(assessCircleVisibility({ lat: 43.0618, lng: 141.3545 }, 5000).visible);
    assert(!assessCircleVisibility({ lat: 90, lng: 0 }, 100).visible);
    assert(!assessCircleVisibility({ lat: 84, lng: 0 }, 1000000).visible);
    assert(!assessCircleVisibility({ lat: 0, lng: 0 }, Infinity).visible);
    assert(assessCircleVisibility({ lat: 0, lng: 179.999 }, 5000).visible);
  });
  await test('データ欠損・重複・不正色を拒否', () => {
    for (const change of [d => { d.bodies.pop(); }, d => { d.bodies[1].id = 'sun'; }, d => { d.bodies[1].color = 'javascript:bad'; }, d => { d.bodies[1].semiMajorAxisAu = null; }, d => { d.constants.auKm = -1; }]) {
      const invalid = structuredClone(data); change(invalid); rejects(() => validateBodyData(invalid));
    }
  });
  await test('HTTP失敗をデータロード失敗として通知', async () => {
    let failed = false;
    try { await loadBodyData(async () => ({ ok: false })); } catch { failed = true; }
    assert(failed);
  });
  await test('UI初期状態・10天体一覧・必要なラベル', async () => {
    const ui = await uiFixture();
    assert(ui.app.getState().origin.lat === 43.0618 && ui.app.getState().sunDiameterM === 1);
    assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    assert(ui.find('earth-distance').textContent.includes('107.516'));
    for (const id of ['sun-diameter', 'latitude', 'longitude', 'scale-slider']) assert(ui.root.querySelector(`label[for="${id}"]`));
    assert(!ui.find('pick-origin').disabled && !ui.find('use-map-center').disabled);
    ui.destroy();
  });
  await test('数値入力・slider・プリセット・単位変更が即時反映', async () => {
    const ui = await uiFixture(); const initial = ui.app.getState().models.find(body => body.id === 'earth').modelDistanceM;
    ui.find('sun-diameter').value = '2'; ui.find('sun-diameter').dispatchEvent(new Event('input'));
    near(ui.app.getState().models.find(body => body.id === 'earth').modelDistanceM, initial * 2);
    assert(ui.mapRecord.updates.at(-1).bodies[3].modelDistanceM > initial);
    ui.find('diameter-unit').value = 'cm'; ui.find('diameter-unit').dispatchEvent(new Event('change'));
    assert(ui.find('sun-diameter').value === '200');
    ui.find('scale-slider').value = '-2'; ui.find('scale-slider').dispatchEvent(new Event('input'));
    assert(ui.app.getState().sunDiameterM === 0.01);
    ui.root.querySelector('[data-diameter="10"]').click(); assert(ui.app.getState().sunDiameterM === 10);
    ui.destroy();
  });
  await test('UI不正縮尺では直前の計算を維持してエラー表示', async () => {
    const ui = await uiFixture();
    for (const invalid of ['', '-1', '0', '101']) {
      ui.find('sun-diameter').value = invalid; ui.find('sun-diameter').dispatchEvent(new Event('input'));
      assert(ui.app.getState().sunDiameterM === 1 && !ui.find('scale-error').hidden);
      assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    }
    ui.destroy();
  });
  await test('座標入力・地図中心・クリック指定とパンの独立', async () => {
    const ui = await uiFixture();
    ui.find('latitude').value = '35'; ui.find('longitude').value = '179.999';
    ui.find('coordinate-form').dispatchEvent(new Event('submit', { cancelable: true }));
    near(ui.app.getState().origin.lng, 179.999);
    assert(ui.mapRecord.updates.at(-1).recenter);
    ui.mapRecord.center = { lat: 34, lng: -179.999 };
    assert(ui.app.getState().origin.lat === 35, 'パン相当では起点不変');
    ui.find('use-map-center').click(); assert(ui.app.getState().origin.lat === 34);
    ui.find('pick-origin').click(); assert(ui.mapRecord.picking && ui.find('pick-origin').getAttribute('aria-pressed') === 'true');
    ui.mapRecord.options.onOriginPick({ lat: 36, lng: 140 });
    assert(ui.app.getState().origin.lat === 36 && !ui.mapRecord.picking);
    ui.find('latitude').value = '91'; ui.find('coordinate-form').dispatchEvent(new Event('submit', { cancelable: true }));
    assert(ui.app.getState().origin.lat === 36 && !ui.find('coordinate-error').hidden);
    ui.destroy();
  });
  for (const [code, text] of [[1, '許可'], [2, '取得できません'], [3, 'タイムアウト']]) {
    await test(`現在地取得エラー ${code}: 拒否・失敗・タイムアウト`, async () => {
      let calls = 0;
      const ui = await uiFixture({ geolocation: { getCurrentPosition(success, error, options) { calls++; assert(options.timeout === 10000); error({ code }); } } });
      assert(calls === 0); ui.find('use-location').click();
      assert(calls === 1 && ui.find('action-status').textContent.includes(text));
      assert(ui.app.getState().origin.lat === 43.0618 && !ui.find('latitude').disabled && !ui.find('use-location').disabled);
      ui.destroy();
    });
  }
  await test('現在地取得成功・非対応・同期例外', async () => {
    const success = await uiFixture({ geolocation: { getCurrentPosition(callback) { callback({ coords: { latitude: 34.5, longitude: 135.5 } }); } } });
    success.find('use-location').click(); assert(success.app.getState().origin.lat === 34.5); success.destroy();
    const unsupported = await uiFixture({ geolocation: null }); unsupported.find('use-location').click(); assert(unsupported.find('action-status').textContent.includes('利用できません')); unsupported.destroy();
    const throwing = await uiFixture({ geolocation: { getCurrentPosition() { throw new Error(); } } }); throwing.find('use-location').click(); assert(!throwing.find('use-location').disabled); throwing.destroy();
  });
  await test('後から届いた現在地結果は手動指定を上書きしない', async () => {
    let success;
    const ui = await uiFixture({ geolocation: { getCurrentPosition(callback) { success = callback; } } });
    ui.find('use-location').click(); ui.find('use-map-center').click();
    success({ coords: { latitude: 1, longitude: 1 } }); assert(ui.app.getState().origin.lat === 35); ui.destroy();
  });
  await test('地図初期化失敗時も縮尺計算・一覧・座標入力を維持', async () => {
    const ui = await uiFixture({ mapThrows: true });
    ui.find('sun-diameter').value = '2'; ui.find('sun-diameter').dispatchEvent(new Event('input'));
    assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10 && ui.app.getState().sunDiameterM === 2);
    assert(ui.find('map-status').textContent.includes('初期化') && !ui.find('latitude').disabled);
    ui.destroy();
  });
  await test('描画例外とタイル障害時も一覧更新を維持', async () => {
    const broken = await uiFixture({ updateThrows: true });
    broken.root.querySelector('[data-diameter="10"]').click();
    assert(broken.app.getState().sunDiameterM === 10 && broken.root.querySelectorAll('tr[data-body-id]').length === 10);
    assert(broken.find('map-status').textContent.includes('描画')); broken.destroy();
    const ui = await uiFixture(); ui.mapRecord.options.onTileStatus('error');
    ui.find('sun-diameter').value = '2'; ui.find('sun-diameter').dispatchEvent(new Event('input'));
    assert(ui.find('map-status').textContent.includes('タイル') && ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    ui.mapRecord.options.onTileStatus('ready'); assert(!ui.find('map-status').classList.contains('is-error')); ui.destroy();
  });
  await test('データ取得失敗時は明示し、値を捏造しない', async () => {
    const ui = await uiFixture({ loadData: async () => { throw new Error('dataLoad'); } });
    assert(ui.find('data-status').textContent.includes('読み込めません') && ui.find('sun-diameter').disabled);
    assert(ui.root.querySelectorAll('tr[data-body-id]').length === 0); ui.destroy();
  });

  await test('Leaflet統合: タイルなしで円描画・縮尺更新・極域・日付変更線', async () => {
    const mapElement = document.createElement('div'); mapElement.className = 'test-map'; document.body.append(mapElement);
    const controller = createMapController({ element: mapElement, tilesEnabled: false });
    let states = controller.updateModel({ origin: { lat: 43.0618, lng: 141.3545 }, bodies: calculateMeanModel(data, 1), recenter: true });
    assert(states.size === 10 && [...states.values()].every(item => item.visible), `札幌: ${JSON.stringify([...states])}`);
    assert(mapElement.querySelectorAll('.leaflet-overlay-pane path').length >= 9, 'SVG円が9個以上');
    assert(mapElement.querySelector('.leaflet-control-attribution').textContent.includes('OpenStreetMap'), 'OSM帰属');
    states = controller.updateModel({ origin: { lat: 0, lng: 179.999 }, bodies: calculateMeanModel(data, 100), recenter: true });
    assert([...states.values()].every(item => item.visible), `日付変更線: ${JSON.stringify([...states])}`);
    states = controller.updateModel({ origin: { lat: 90, lng: 0 }, bodies: calculateMeanModel(data, 1), recenter: true });
    assert([...states.values()].every(item => !item.visible), '極域は全対象非表示');
    controller.destroy(); mapElement.remove(); await tick();
  });

  // Leafletそのものを使い、失敗箇所だけを1回注入して同じcontrollerで回復を確認する。
  function realMapFixture(configure = () => {}, { width = 640, height = 420 } = {}) {
    const mapElement = document.createElement('div'); mapElement.className = 'test-map';
    mapElement.style.width = `${width}px`; mapElement.style.height = `${height}px`;
    document.body.append(mapElement);
    let realMap;
    const errors = [];
    const renderUpdates = [];
    const api = { ...L, map(...args) { realMap = L.map(...args); return realMap; } };
    configure(api, () => realMap);
    const controller = createMapController({ element: mapElement, tilesEnabled: false, leaflet: api, onError: (reason, error) => errors.push({ reason, error }), onRenderStatus: statuses => renderUpdates.push(statuses) });
    return { mapElement, controller, errors, renderUpdates, get map() { return realMap; },
      update: (origin = { lat: 43.0618, lng: 141.3545 }, scale = 1) => controller.updateModel({ origin, bodies: calculateMeanModel(data, scale), recenter: true }),
      destroy() { controller.destroy(); mapElement.remove(); } };
  }
  const paths = (fixture) => fixture.mapElement.querySelectorAll('.leaflet-overlay-pane path').length;
  const allVisible = (states) => states.size === 10 && [...states.values()].every(item => item.visible);

  await test('実Leaflet: 初回fitBounds失敗後も初回設定を再試行して回復', () => {
    let fitCalls = 0;
    const original = new Error('test: first fitBounds failure');
    const fixture = realMapFixture((api) => {
      api.map = (...args) => {
        const map = L.map(...args); const fit = map.fitBounds;
        map.fitBounds = function (...values) { if (++fitCalls === 1) throw original; return fit.apply(this, values); };
        return map;
      };
    });
    try {
      assert([...fixture.update().values()].every(item => item.reason === 'render_failed'));
      assert(fixture.errors[0].error === original && fixture.errors[0].error.stack.includes('test.js'));
      assert(fixture.controller.getCenter() === null && paths(fixture) === 0);
      assert(allVisible(fixture.update()) && fitCalls === 2 && paths(fixture) === 10);
      assert(fixture.controller.getCenter() !== null);
      assert(allVisible(fixture.update(undefined, 2)) && fitCalls === 2 && paths(fixture) === 10);
    } finally { fixture.destroy(); }
  });
  await test('実Leaflet: 円追加途中の失敗を後始末し、重複なく再描画', () => {
    let additions = 0;
    const fixture = realMapFixture((api) => {
      api.circle = (...args) => {
        const circle = L.circle(...args); const addTo = circle.addTo;
        circle.addTo = function (...values) { const result = addTo.apply(this, values); if (++additions === 2) throw new Error('test: circle addition failure'); return result; };
        return circle;
      };
    });
    try {
      assert([...fixture.update().values()].every(item => item.reason === 'render_failed'));
      assert(paths(fixture) === 0 && fixture.controller.getCenter() === null);
      assert(allVisible(fixture.update()) && paths(fixture) === 10);
      assert(allVisible(fixture.update(undefined, 0.01)) && paths(fixture) === 10);
      assert(allVisible(fixture.update(undefined, 100)) && paths(fixture) === 10);
    } finally { fixture.destroy(); }
  });
  await test('実Leaflet: 初回setView失敗後も回復', () => {
    let viewCalls = 0;
    const fixture = realMapFixture(api => {
      api.map = (...args) => {
        const map = L.map(...args); const setView = map.setView;
        map.setView = function (...values) { if (++viewCalls === 1) throw new Error('test: setView failure'); return setView.apply(this, values); };
        return map;
      };
    });
    try {
      assert([...fixture.update({ lat: 85.05112, lng: 0 }).values()].every(item => item.reason === 'render_failed'));
      assert(allVisible(fixture.update()) && viewCalls >= 2 && paths(fixture) === 10);
    } finally { fixture.destroy(); }
  });
  await test('実Leaflet: 初回が極域でも、有効な起点へ変更すると描画', () => {
    const fixture = realMapFixture();
    try {
      assert([...fixture.update({ lat: 90, lng: 0 }).values()].every(item => !item.visible));
      assert(fixture.controller.getCenter() === null);
      assert(allVisible(fixture.update({ lat: 0, lng: 179.999 })) && paths(fixture) === 10);
      fixture.map.panTo([0, 539.999], { animate: false });
      assert(paths(fixture) === 10);
      const centers = []; fixture.map.eachLayer(layer => { if (layer instanceof L.CircleMarker) centers.push(layer.getLatLng().lng); });
      assert(centers.length === 10 && centers.every(lng => Math.abs(lng - 539.999) < 1e-6));
    } finally { fixture.destroy(); }
  });
  await test('実Leaflet: サイズ0での初回失敗後、サイズ確定で回復', () => {
    const fixture = realMapFixture(() => {}, { width: 0, height: 0 });
    try {
      const initial = fixture.update();
      assert([...initial.values()].every(item => item.reason === 'render_failed'), `サイズ0: ${JSON.stringify([...initial])}`);
      fixture.mapElement.style.width = '640px'; fixture.mapElement.style.height = '420px';
      const recovered = fixture.update();
      assert(allVisible(recovered) && paths(fixture) === 10, `サイズ回復: ${JSON.stringify([...recovered])}; paths=${paths(fixture)}`);
    } finally { fixture.destroy(); }
  });
  await test('実Leaflet: 世界コピー内部再描画の失敗と回復を画面へ通知', () => {
    let failOnce = false;
    const fixture = realMapFixture(api => {
      api.circle = (...args) => { if (failOnce) { failOnce = false; throw new Error('test: world copy render failure'); } return L.circle(...args); };
    });
    try {
      assert(allVisible(fixture.update()));
      failOnce = true;
      fixture.map.panTo([43.0618, 501.3545], { animate: false });
      assert([...fixture.renderUpdates.at(-1).values()].every(item => item.reason === 'render_failed'));
      fixture.map.panTo([43.0618, 502.3545], { animate: false });
      assert(allVisible(fixture.renderUpdates.at(-1)) && paths(fixture) === 10);
    } finally { fixture.destroy(); }
  });
  await test('描画成功で描画エラーだけ解除し、タイルエラーは維持', async () => {
    const ui = await uiFixture();
    ui.mapRecord.options.onTileStatus('ready');
    ui.mapRecord.options.onError('render_failed', new Error('test: render failure'));
    assert(ui.find('map-status').classList.contains('is-error'));
    ui.mapRecord.options.onRenderStatus(new Map(ui.app.getState().models.map(body => [body.id, { visible: true, reason: null }])));
    assert(!ui.find('map-status').classList.contains('is-error'));
    ui.mapRecord.options.onTileStatus('error');
    ui.mapRecord.options.onError('render_failed', new Error('test: render failure'));
    ui.root.querySelector('[data-diameter="1"]').click();
    assert(ui.find('map-status').classList.contains('is-error') && ui.find('map-status').textContent.includes('タイル'));
    ui.destroy();
  });
  await test('初期化失敗の元例外とスタックをconsole.errorへ保持', () => {
    const original = new Error('test: map constructor failure');
    const logged = [];
    const originalConsoleError = console.error;
    console.error = (...args) => { logged.push(args); };
    let fixture;
    try {
      fixture = realMapFixture(api => { api.map = () => { throw original; }; });
      assert(fixture.errors[0].error === original);
      assert(logged.some(args => args[1] === original && args[2] === original.stack));
    } finally { console.error = originalConsoleError; fixture?.destroy(); }
  });
  await test('実Leaflet＋画面制御: 初回失敗後の縮尺変更で地図と表示が回復', async () => {
    const root = template.querySelector('[data-solar-app]').cloneNode(true);
    root.style.cssText = 'position:absolute;left:-10000px;top:0;width:1200px';
    const mapElement = root.querySelector('#map'); mapElement.style.cssText = 'width:640px;height:420px';
    document.body.append(root);
    let failOnce = true;
    const api = { ...L, circleMarker(...args) {
      const marker = L.circleMarker(...args); const addTo = marker.addTo;
      marker.addTo = function (...values) { const result = addTo.apply(this, values); if (failOnce) { failOnce = false; throw new Error('test: marker addition failure'); } return result; };
      return marker;
    } };
    const app = await createApp({ root, loadData: async () => data, mapFactory: options => createMapController({ ...options, tilesEnabled: false, leaflet: api }) });
    try {
      assert(root.querySelector('#map-status').classList.contains('is-error'));
      assert(mapElement.querySelectorAll('.leaflet-overlay-pane path').length === 0);
      root.querySelector('[data-diameter="10"]').click();
      assert(!root.querySelector('#map-status').classList.contains('is-error'));
      assert(mapElement.querySelectorAll('.leaflet-overlay-pane path').length === 10);
      assert(root.querySelectorAll('tr[data-body-id]').length === 10);
      assert(!root.querySelector('.body-map-state.is-hidden'));
    } finally { app.destroy(); root.remove(); }
  });
  await test('Leaflet固定版・ライセンス・サブディレクトリ相対パス', async () => {
    assert(globalThis.L.version === '1.9.4', `Leaflet版 ${globalThis.L.version}`);
    const license = await (await fetch('../lib/leaflet-1.9.4/LICENSE')).text();
    assert(license.includes('BSD 2-Clause License') && license.includes('Redistribution') && license.includes('CloudMade'), 'BSDライセンス本文');
    for (const path of ['../lib/leaflet-1.9.4/leaflet.css', '../js/app.js', '../data/bodies.json']) {
      assert((await fetch(path)).ok, path);
    }
    assert(!template.querySelector('script[src^="https:"]'), 'ライブラリは同梱');
    assert(template.querySelector('meta[name="referrer"]').content === 'strict-origin-when-cross-origin');
  });
  // GeographicLibが生成した座標とWGS84のECEF位置で比較する。
  // 実装の目的点関数を期待値生成や逆解の代用には使わない。
  const geodesyReference = await (await fetch('./fixtures/geodesy-reference.json')).json();
  const ecef = ({ lat, lng }) => {
    const latitude = lat * Math.PI / 180; const longitude = lng * Math.PI / 180;
    const f = 1 / 298.257223563; const e2 = f * (2 - f);
    const n = 6378137 / Math.sqrt(1 - e2 * Math.sin(latitude) ** 2);
    return [n * Math.cos(latitude) * Math.cos(longitude), n * Math.cos(latitude) * Math.sin(longitude), n * (1 - e2) * Math.sin(latitude)];
  };
  for (const item of geodesyReference.cases) {
    await test(`独立WGS84目的点: ${item.id}`, () => {
      const point = destinationPoint(item.origin, item.distanceM, item.bearingDeg);
      geodesyEndpoints.push({ id: item.id, point });
      const actual = ecef(point); const expected = ecef(item.expected);
      const errorM = Math.hypot(...actual.map((value, index) => value - expected[index]));
      assert(errorM <= 0.0001, `終点位置誤差 ${errorM}m`);
      if (item.distanceM > 0) assert(errorM / item.distanceM <= 0.001, `距離に対する終点誤差 ${errorM / item.distanceM}`);
      if (item.distanceM === 0) assert(point.lat === item.origin.lat && point.lng === normalizeLongitude(item.origin.lng));
    });
  }
  await test('WGS84計算の入力検証・方位正規化', () => {
    for (const origin of [null, {}, { lat: 91, lng: 0 }, { lat: 0, lng: 181 }, { lat: NaN, lng: 0 }]) rejects(() => destinationPoint(origin, 1, 0));
    for (const distance of [-1, Infinity, NaN, '1']) rejects(() => destinationPoint({ lat: 0, lng: 0 }, distance, 0));
    for (const bearing of [Infinity, NaN, '0']) rejects(() => destinationPoint({ lat: 0, lng: 0 }, 1, bearing));
    assert(normalizeBearing(360) === 0 && normalizeBearing(270) === 270);
    rejects(() => normalizeBearing(-90));
  });
  await test('方位入力の0・360・任意方位・範囲外', () => {
    assert(parseBearing('0') === 0 && parseBearing('360') === 360 && parseBearing('37.5') === 37.5);
    ['', 'NaN', '-0.1', '360.1', 'Infinity'].forEach(value => rejects(() => parseBearing(value)));
  });
  const detailReference = await (await fetch('./fixtures/detail-reference.json')).json();
  await test('全10天体の光到達時間: 独立Decimal参照・縮尺に依存しない', () => {
    for (const scale of [0.01, 1, 100]) {
      for (const body of calculateMeanModel(data, scale)) near(body.lightTravelTimeS, Number(detailReference.lightTravelTimeS[body.id]), 1e-12);
    }
    assert(formatDimension(0.009).includes('mm') && formatDimension(1).includes('m'));
    assert(formatDuration(0).includes('秒') && formatDuration(499).includes('分') && formatDuration(20000).includes('時間'));
  });
  await test('Phase2 UI: 両モードで同じ数値・方位入力とスライダー・不正値維持', async () => {
    const ui = await uiFixture();
    try {
      const distances = ui.app.getState().models.map(body => body.modelDistanceM);
      ui.find('display-mode').value = 'line'; ui.find('display-mode').dispatchEvent(new Event('change'));
      assert(ui.app.getState().displayMode === 'line' && !ui.find('bearing-controls').hidden);
      assert(ui.app.getState().bearingDeg === 0);
      for (const value of ['90', '180', '270', '37.5', '360']) {
        ui.find('line-bearing').value = value; ui.find('line-bearing').dispatchEvent(new Event('input'));
        assert(ui.app.getState().bearingDeg === Number(value));
      }
      for (const value of ['', '-1', '361']) {
        ui.find('line-bearing').value = value; ui.find('line-bearing').dispatchEvent(new Event('input'));
        assert(ui.app.getState().bearingDeg === 360 && !ui.find('bearing-error').hidden);
      }
      ui.find('bearing-slider').value = '123'; ui.find('bearing-slider').dispatchEvent(new Event('input'));
      assert(ui.app.getState().bearingDeg === 123 && ui.find('line-bearing').value === '123' && ui.find('bearing-error').hidden);
      assert(ui.app.getState().models.every((body, index) => body.modelDistanceM === distances[index]));
      ui.find('display-mode').value = 'rings'; ui.find('display-mode').dispatchEvent(new Event('change'));
      assert(ui.find('bearing-controls').hidden && ui.app.getState().displayMode === 'rings');
    } finally { ui.destroy(); }
  });
  await test('Phase2 UI: 全解除・全選択・個別切替・凡例・フォーカス維持', async () => {
    const ui = await uiFixture();
    try {
      ui.find('clear-all').click();
      assert(ui.app.getState().visibleBodies.length === 0 && ui.root.querySelectorAll('tr[data-body-id]').length === 10);
      assert(ui.find('legend').textContent.includes('基準位置') && ui.find('body-details').textContent.includes('107.516'));
      ui.find('select-all').click();
      assert(ui.app.getState().visibleBodies.length === 10 && ui.find('legend').querySelectorAll('button').length === 10);
      const checkbox = ui.root.querySelector('[data-body-visible="earth"]');
      checkbox.checked = false; checkbox.dispatchEvent(new Event('change', { bubbles: true }));
      assert(!ui.app.getState().visibleBodies.includes('earth') && ui.find('legend').querySelectorAll('button').length === 9);
      ui.root.querySelector('[data-select-body="pluto"]').click();
      assert(ui.app.getState().selectedBodyId === 'pluto' && ui.find('details-heading').textContent.includes('冥王星'));
      ui.find('legend').querySelector('[data-legend-body="mars"]').click();
      assert(ui.app.getState().selectedBodyId === 'mars');
      ui.find('fit-visible').click(); assert(ui.mapRecord.fits === 1);
    } finally { ui.destroy(); }
  });
  await test('Phase2 UI: 詳細の全項目・データ出典・地図障害時も更新', async () => {
    const ui = await uiFixture({ updateThrows: true });
    try {
      for (const id of ['earth', 'sun', 'pluto']) {
        ui.root.querySelector(`[data-select-body="${id}"]`).click();
        const body = ui.app.getState().models.find(item => item.id === id);
        for (const key of ['diameterKm', 'modelDiameterM', 'modelDistanceM', 'lightTravelTimeS']) {
          near(Number(ui.find('body-details').querySelector(`[data-detail-field="${key}"]`).dataset.value), body[key]);
        }
        assert(ui.find('body-details').querySelectorAll('.detail-sources a').length >= 1);
        assert(ui.find('body-details').textContent.includes('指定日時の実距離ではありません'));
      }
      ui.root.querySelector('[data-diameter="10"]').click();
      const model = ui.app.getState().models.find(body => body.id === 'pluto');
      near(Number(ui.find('body-details').querySelector('[data-detail-field="modelDistanceM"]').dataset.value), model.modelDistanceM);
      assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    } finally { ui.destroy(); }
  });
  await runPhase2MapTests({ test, assert, near, data, template, createApp, createMapController });
  await runPhase3AstronomyTests({ test, assert, near, data, template, createApp, createMapController });
  await runPhase3BMathTests({ test, assert, near, data });
  await runPhase3BMapTests({ test, assert, near, data, template, createApp, createMapController });
  await runPhase3BUiTests({ test, assert, near, data, template, createApp });
  await runPhase3CTests({ test, assert, near, data: fullData, template, createApp: createProductionApp, createMapController });
  await test('ブラウザの未捕捉例外・Promise失敗がない', () => assert(browserErrors.length === 0, browserErrors.join('; ')));
} catch (error) {
  await test('テスト初期化', () => { throw error; });
}

const failed = results.filter((item) => !item.passed);
const report = { done: true, passed: results.length - failed.length, failed: failed.length, results, browserErrors, geodesyEndpoints,
  astronomyValidation: globalThis.__astronomyValidation,
  geocentricValidation: globalThis.__geocentricValidation };
window.__testResults = report;
document.documentElement.dataset.testStatus = failed.length ? 'failed' : 'passed';
document.querySelector('#test-summary').textContent = `${report.passed}件成功 / ${report.failed}件失敗。OSM実タイル取得なし。`;
document.querySelector('#test-results-json').textContent = JSON.stringify(report, null, 2);
