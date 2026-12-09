// 実Leafletを使い、地図タイルなしでPhase 3-Bの描画経路を検証する。
import { destinationPoint } from '../js/geodesy.js';

export async function runPhase3BMapTests({ test, assert, near, data, template, createApp, createMapController }) {
  const L = globalThis.L;
  const origin = { lat: 43.0618, lng: 141.3545 };
  const reference = await (await fetch('./fixtures/geodesy-reference.json')).json();
  const pointReference = reference.cases.find((item) => item.id === 'sapporo-100m-37.5deg').expected;
  const bodies = (overrides = {}) => data.bodies.map((body) => ({ ...body,
    modelDistanceM: 0, mapDistanceM: 0, mapBearingDeg: null, ...overrides[body.id],
  }));
  const dispatch = (element, type) => element.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  const expandedReference = await (await fetch('./fixtures/phase3b-geodesy-reference.json')).json();

  await test('Phase 3-B WGS84: 地球起点を含む0〜560kmの独立GeographicLib参照210件', () => {
    const ecef = ({ lat, lng }) => {
      const latitude = lat * Math.PI / 180; const longitude = lng * Math.PI / 180;
      const f = 1 / 298.257223563; const e2 = f * (2 - f);
      const n = 6378137 / Math.sqrt(1 - e2 * Math.sin(latitude) ** 2);
      return [n * Math.cos(latitude) * Math.cos(longitude), n * Math.cos(latitude) * Math.sin(longitude), n * (1 - e2) * Math.sin(latitude)];
    };
    let maxEndpointErrorM = 0;
    let maxEndpointErrorRelative = 0;
    for (const item of expandedReference.cases) {
      const actual = ecef(destinationPoint(item.origin, item.distanceM, item.bearingDeg));
      const expected = ecef(item.expected);
      const errorM = Math.hypot(...actual.map((value, index) => value - expected[index]));
      assert(errorM <= expandedReference.validation.positionAbsoluteToleranceM, `${item.id}: 終点位置誤差${errorM}m`);
      if (item.distanceM > 0) {
        assert(errorM / item.distanceM <= expandedReference.validation.distanceRelativeTolerance, `${item.id}: 目的点誤差/指定距離`);
        maxEndpointErrorRelative = Math.max(maxEndpointErrorRelative, errorM / item.distanceM);
      }
      maxEndpointErrorM = Math.max(maxEndpointErrorM, errorM);
    }
    window.__phase3bGeodesyValidation = { caseCount: expandedReference.cases.length, maxDistanceM: 560000, maxEndpointErrorM, maxEndpointErrorRelative };
  });

  function mapFixture(configure = () => {}) {
    const element = document.createElement('div');
    element.className = 'test-map';
    Object.assign(element.style, { width: '640px', height: '420px' });
    document.body.append(element);
    const record = { map: null, errors: [], states: null, fits: [] };
    const api = { ...L, map(...args) {
      const map = L.map(...args); record.map = map;
      const fit = map.fitBounds;
      map.fitBounds = function (bounds, ...options) {
        record.fits.push(L.latLngBounds(bounds));
        return fit.call(this, bounds, ...options);
      };
      return map;
    } };
    configure(api, record);
    const controller = createMapController({ element, tilesEnabled: false, leaflet: api,
      onError(reason, error) { record.errors.push({ reason, error }); },
      onRenderStatus(states) { record.states = states; },
    });
    return { element, controller, record,
      update(model) { record.states = controller.updateModel({ origin, bodies: bodies(), displayMode: 'actual', ...model }); return record.states; },
      marker(id) {
        let found;
        record.map.eachLayer(layer => { if (layer instanceof L.Marker && layer.getElement()?.dataset.bodyId === id) found = layer; });
        return found;
      },
      circles() { const values = []; record.map.eachLayer(layer => { if (layer instanceof L.Circle) values.push(layer); }); return values; },
      destroy() { controller.destroy(); element.remove(); },
    };
  }

  await test('Phase 3-B 実Leaflet: 実配置は3D距離でなく投影距離と方位を使用', () => {
    const fixture = mapFixture();
    try {
      fixture.update({ bodies: bodies({ earth: { modelDistanceM: 150, mapDistanceM: 100, mapBearingDeg: 37.5 } }), visibleBodies: ['sun', 'earth'] });
      const point = fixture.marker('earth').getLatLng();
      assert(Math.abs(point.lat - pointReference.lat) < 1e-9 && Math.abs(point.lng - pointReference.lng) < 1e-9, 'GeographicLib独立100m目的点');
      assert(fixture.circles().length === 0 && fixture.element.querySelectorAll('.body-map-icon').length === 2);
      assert(fixture.element.querySelectorAll('path.origin-marker').length === 1);
    } finally { fixture.destroy(); }
  });

  await test('Phase 3-B 実Leaflet: 直線・同心円は3D距離を維持', () => {
    const fixture = mapFixture();
    const modelBodies = bodies({ earth: { modelDistanceM: 100, mapDistanceM: 70, mapBearingDeg: 90 } });
    try {
      fixture.update({ bodies: modelBodies, displayMode: 'line', bearingDeg: 37.5, visibleBodies: ['sun', 'earth'] });
      const point = fixture.marker('earth').getLatLng();
      assert(Math.abs(point.lat - pointReference.lat) < 1e-9 && Math.abs(point.lng - pointReference.lng) < 1e-9);
      fixture.update({ bodies: modelBodies, displayMode: 'rings', visibleBodies: ['sun', 'earth'] });
      assert(fixture.circles().length === 1 && fixture.circles()[0].getRadius() === 100);
      near(fixture.marker('earth').getLatLng().lng, origin.lng);
      assert(fixture.marker('earth').getLatLng().lat > origin.lat);
    } finally { fixture.destroy(); }
  });

  await test('Phase 3-B 実Leaflet: 投影距離0で方向未定義でも起点へ描画', () => {
    const fixture = mapFixture();
    try {
      fixture.update({ bodies: bodies({ earth: { modelDistanceM: 500, mapDistanceM: 0, mapBearingDeg: null } }), visibleBodies: ['earth'] });
      const point = fixture.marker('earth').getLatLng();
      near(point.lat, origin.lat); near(point.lng, origin.lng);
      assert(fixture.record.errors.length === 0 && fixture.circles().length === 0);
    } finally { fixture.destroy(); }
  });

  await test('Phase 3-B 実Leaflet: 起点切替は地図座標を変えず基準色を変更', () => {
    const fixture = mapFixture();
    try {
      fixture.update({ centerBodyId: 'sun', visibleBodies: [] });
      const before = fixture.controller.getCenter();
      fixture.update({ centerBodyId: 'earth', visibleBodies: [] });
      const after = fixture.controller.getCenter();
      near(after.lat, before.lat); near(after.lng, before.lng);
      const path = fixture.element.querySelector('path.origin-marker');
      assert(path.dataset.centerBodyId === 'earth');
      assert(path.getAttribute('fill') === data.bodies.find(body => body.id === 'earth').color);
      assert(path.getAttribute('aria-label').includes('地球'));
      assert(fixture.element.querySelectorAll('.body-map-icon').length === 0 && fixture.element.querySelectorAll('path.origin-marker').length === 1);
    } finally { fixture.destroy(); }
  });

  await test('Phase 3-B 実Leaflet: 北東南西と360度で実配置の目的地点を更新', () => {
    const fixture = mapFixture();
    try {
      let north;
      for (const bearing of [0, 90, 180, 270, 360]) {
        fixture.update({ bodies: bodies({ earth: { modelDistanceM: 200, mapDistanceM: 100, mapBearingDeg: bearing } }), visibleBodies: ['earth'] });
        const point = fixture.marker('earth').getLatLng();
        if (bearing === 0) { north = point; assert(point.lat > origin.lat); }
        if (bearing === 90) assert(point.lng > origin.lng);
        if (bearing === 180) assert(point.lat < origin.lat);
        if (bearing === 270) assert(point.lng < origin.lng);
        if (bearing === 360) { near(point.lat, north.lat); near(point.lng, north.lng); }
      }
      assert(fixture.circles().length === 0 && fixture.record.errors.length === 0);
    } finally { fixture.destroy(); }
  });

  await test('Phase 3-B 実Leaflet: 日付変更線の実配置と全体表示を連続経度で処理', () => {
    const fixture = mapFixture();
    try {
      fixture.update({ origin: { lat: 0, lng: 179.999 }, centerBodyId: 'earth',
        bodies: bodies({ sun: { modelDistanceM: 200000, mapDistanceM: 100000, mapBearingDeg: 90 } }), visibleBodies: ['sun', 'earth'] });
      assert(fixture.controller.fitVisible());
      const bounds = fixture.record.fits.at(-1);
      assert(bounds.getEast() > 180 && bounds.getEast() - bounds.getWest() < 2);
      assert(fixture.marker('sun').getLatLng().lng > 180);
      assert(fixture.record.errors.length === 0);
    } finally { fixture.destroy(); }
  });

  await test('Phase 3-B 実Leaflet: 拡張範囲560kmの目的地点も日付変更線を跨いで配置', () => {
    const fixture = mapFixture();
    try {
      const item = expandedReference.cases.find(value => value.id === 'dateline-east-560000m-90deg');
      fixture.update({ origin: item.origin, centerBodyId: 'earth',
        bodies: bodies({ sun: { modelDistanceM: 600000, mapDistanceM: item.distanceM, mapBearingDeg: item.bearingDeg } }), visibleBodies: ['sun', 'earth'] });
      const point = fixture.marker('sun').getLatLng();
      assert(Math.abs(point.lat - item.expected.lat) < 1e-9 && Math.abs(point.lng - (item.expected.lng + 360)) < 1e-9);
      assert(fixture.controller.fitVisible());
      const bounds = fixture.record.fits.at(-1);
      assert(bounds.getEast() - bounds.getWest() < 6 && bounds.getEast() > 180);
      assert(fixture.record.errors.length === 0 && fixture.circles().length === 0);
    } finally { fixture.destroy(); }
  });

  await test('Phase 3-B 実Leaflet: 表示限界外の実配置だけを非表示', () => {
    const fixture = mapFixture();
    try {
      const states = fixture.update({ origin: { lat: 84.9, lng: 0 }, centerBodyId: 'earth',
        bodies: bodies({ sun: { modelDistanceM: 200000, mapDistanceM: 100000, mapBearingDeg: 0 } }), visibleBodies: ['sun', 'earth'] });
      assert(states.get('sun').reason === 'destination_outside_mercator' && !fixture.marker('sun'));
      assert(states.get('earth').visible && fixture.marker('earth'));
      assert(fixture.element.querySelectorAll('path.origin-marker').length === 1 && fixture.record.errors.length === 0);
    } finally { fixture.destroy(); }
  });

  await test('Phase 3-B 実Leaflet: 世界コピーでも起点天体と投影配置を保持', () => {
    const fixture = mapFixture();
    try {
      fixture.update({ centerBodyId: 'earth', bodies: bodies({ sun: { modelDistanceM: 200, mapDistanceM: 100, mapBearingDeg: 90 } }), visibleBodies: ['earth', 'sun'], selectedBodyId: 'sun' });
      fixture.record.map.setView([origin.lat, origin.lng + 360], fixture.record.map.getZoom(), { animate: false });
      fixture.record.map.fire('moveend');
      assert(fixture.marker('sun').getLatLng().lng > 360);
      assert(fixture.element.querySelector('path.origin-marker').dataset.centerBodyId === 'earth');
      assert(fixture.marker('sun').getElement().classList.contains('is-selected') && fixture.circles().length === 0);
    } finally { fixture.destroy(); }
  });

  let failMarker = false;
  await test('Phase 3-B 実Leaflet: 実配置マーカーの途中失敗後に重複なく回復', () => {
    const original = new Error('test: actual placement marker failure');
    const fixture = mapFixture(api => {
      api.marker = (...args) => { if (failMarker) { failMarker = false; throw original; } return L.marker(...args); };
    });
    const model = { centerBodyId: 'earth', bodies: bodies({ sun: { modelDistanceM: 200, mapDistanceM: 100, mapBearingDeg: 37.5 } }), visibleBodies: ['sun', 'earth'] };
    try {
      fixture.update(model); failMarker = true;
      assert([...fixture.update(model).values()].every(item => item.reason === 'render_failed'));
      assert(fixture.record.errors.at(-1).error === original && fixture.element.querySelectorAll('.body-map-icon').length === 0);
      const recovered = fixture.update(model);
      assert(recovered.get('sun').visible && recovered.get('earth').visible);
      assert(fixture.element.querySelectorAll('.body-map-icon').length === 2 && fixture.element.querySelectorAll('path.origin-marker').length === 1);
    } finally { fixture.destroy(); }
  });

  // 実アプリを使い、中心や回転のUIから描画まで接続されていることを確認する。
  async function appFixture() {
    const root = template.querySelector('[data-solar-app]').cloneNode(true);
    Object.assign(root.style, { display: 'block', position: 'absolute', left: '-10000px', top: '0', width: '1200px' });
    const mapElement = root.querySelector('#map');
    Object.assign(mapElement.style, { width: '640px', height: '420px', minHeight: '420px' });
    document.body.append(root);
    let map;
    const api = { ...L, map(...args) { map = L.map(...args); return map; } };
    const app = await createApp({ root, loadData: async () => data, now: () => new Date('2026-12-08T03:04:05Z'),
      mapFactory: options => createMapController({ ...options, leaflet: api, tilesEnabled: false }) });
    const find = id => root.querySelector(`#${id}`);
    return { root, app, mapElement, find,
      change(id, value, type = 'change') { find(id).value = value; dispatch(find(id), type); },
      marker(id) { let result; map.eachLayer(layer => { if (layer instanceof L.Marker && layer.getElement()?.dataset.bodyId === id) result = layer; }); return result; },
      destroy() { app.destroy(); root.remove(); },
    };
  }

  await test('Phase 3-B 実アプリ: 地球起点の実配置・地図座標維持・回転と縮尺', async () => {
    const ui = await appFixture();
    try {
      const geographicOrigin = ui.app.getState().origin;
      ui.change('center-body', 'earth'); ui.change('display-mode', 'actual');
      const before = ui.app.getState();
      assert(before.centerBodyId === 'earth' && before.distanceMode === 'actual' && before.displayMode === 'actual');
      assert(before.origin.lat === geographicOrigin.lat && before.origin.lng === geographicOrigin.lng);
      const earthPoint = ui.marker('earth').getLatLng();
      near(earthPoint.lat, geographicOrigin.lat); near(earthPoint.lng, geographicOrigin.lng);
      assert(ui.marker('sun') && ui.mapElement.querySelectorAll('.body-circle').length === 0);
      ui.change('rotation-angle', '90', 'input');
      const rotated = ui.app.getState();
      assert(rotated.rotationDeg === 90 && rotated.bearingDeg === before.bearingDeg);
      for (const model of rotated.models) {
        const prior = before.models.find(body => body.id === model.id);
        near(model.modelDistanceM, prior.modelDistanceM); near(model.modelDiameterM, prior.modelDiameterM);
        near(model.modelProjectedDistanceM, prior.modelProjectedDistanceM);
      }
      ui.change('sun-diameter', '2', 'input');
      const scaledSun = ui.app.getState().models.find(body => body.id === 'sun');
      near(scaledSun.modelProjectedDistanceM, before.models.find(body => body.id === 'sun').modelProjectedDistanceM * 2);
      ui.find('reset-rotation').click(); assert(ui.app.getState().rotationDeg === 0);
    } finally { ui.destroy(); }
  });

  await test('Phase 3-B 実アプリ: 実配置の全解除・再表示・地図選択・全体表示', async () => {
    const ui = await appFixture();
    try {
      ui.change('center-body', 'earth'); ui.change('display-mode', 'actual');
      ui.find('clear-all').click();
      assert(ui.mapElement.querySelectorAll('.body-map-icon').length === 0 && ui.mapElement.querySelectorAll('path.origin-marker').length === 1);
      ui.find('fit-visible').click();
      assert(!ui.find('map-status').classList.contains('is-error'));
      ui.find('select-all').click(); assert(ui.mapElement.querySelectorAll('.body-map-icon').length === 10);
      ui.marker('sun').fire('click');
      assert(ui.app.getState().selectedBodyId === 'sun' && ui.find('body-details').textContent.includes('太陽'));
      ui.find('fit-visible').click(); assert(!ui.find('map-status').classList.contains('is-error'));
      assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    } finally { ui.destroy(); }
  });
}
