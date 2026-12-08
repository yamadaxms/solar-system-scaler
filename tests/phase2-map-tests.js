// タイルを取得せず、実アプリと実Leafletの連動を検証する。
export async function runPhase2MapTests({ test, assert, near, data, template, createApp, createMapController }) {
  const L = globalThis.L;
  const dispatch = (element, type) => element.dispatchEvent(new Event(type, { bubbles: true }));

  async function fixture(configure = () => {}) {
    const root = template.querySelector('[data-solar-app]').cloneNode(true);
    root.classList.add('test-fixture');
    Object.assign(root.style, { display: 'block', position: 'absolute', left: '-10000px', top: '0', width: '1200px' });
    const mapElement = root.querySelector('#map');
    Object.assign(mapElement.style, { display: 'block', width: '640px', height: '420px', minHeight: '420px' });
    document.body.append(root);
    const record = { map: null, controller: null, states: null, model: null, fits: [], errors: [] };
    const api = { ...L, map(...args) {
      const map = L.map(...args);
      record.map = map;
      const nativeFit = map.fitBounds;
      map.fitBounds = function (bounds, ...options) {
        record.fits.push(L.latLngBounds(bounds));
        return nativeFit.call(this, bounds, ...options);
      };
      return map;
    } };
    configure(api, record);
    let app;
    try {
      app = await createApp({ root, loadData: async () => data, geolocation: null, mapFactory(options) {
        const controller = createMapController({ ...options, tilesEnabled: false, leaflet: api,
          onError(reason, error) { record.errors.push({ reason, error }); options.onError(reason, error); },
          onRenderStatus(states) { record.states = states; options.onRenderStatus(states); },
        });
        record.controller = controller;
        const update = controller.updateModel;
        controller.updateModel = (model) => {
          record.model = model;
          record.states = update(model);
          return record.states;
        };
        return controller;
      } });
    } catch (error) {
      record.controller?.destroy(); root.remove(); throw error;
    }
    return {
      root, mapElement, record, app,
      find: id => root.querySelector(`#${id}`),
      state: () => app.getState(),
      markers: () => [...mapElement.querySelectorAll('.body-map-icon')],
      circles: () => {
        const values = [];
        record.map.eachLayer(layer => { if (layer instanceof L.Circle) values.push(layer); });
        return values;
      },
      marker(id) {
        let found;
        record.map.eachLayer(layer => {
          if (layer instanceof L.Marker && layer.getElement()?.dataset.bodyId === id) found = layer;
        });
        return found;
      },
      select(id) { root.querySelector(`[data-select-body="${id}"]`).click(); },
      show(id, enabled) {
        const input = root.querySelector(`[data-body-visible="${id}"]`);
        input.checked = enabled; dispatch(input, 'change');
      },
      mode(value) { const input = root.querySelector('#display-mode'); input.value = value; dispatch(input, 'change'); },
      bearing(value) { const input = root.querySelector('#line-bearing'); input.value = value; dispatch(input, 'input'); },
      scale(value) { const input = root.querySelector('#sun-diameter'); input.value = value; dispatch(input, 'input'); },
      origin(lat, lng) {
        root.querySelector('#latitude').value = lat;
        root.querySelector('#longitude').value = lng;
        root.querySelector('#coordinate-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      },
      detail(field) { return root.querySelector(`#body-details [data-detail-field="${field}"]`); },
      destroy() { app?.destroy(); root.remove(); },
    };
  }

  async function withFixture(run, configure) {
    const ui = await fixture(configure);
    try { await run(ui); } finally { ui.destroy(); }
  }
  const model = (ui, id) => ui.state().models.find(body => body.id === id);
  const originCount = ui => ui.mapElement.querySelectorAll('path.origin-marker').length;
  const visible = ui => [...ui.record.states.values()].filter(value => value.visible).length;
  const assertSelected = (ui, id) => {
    assert(ui.state().selectedBodyId === id, `${id}の選択状態`);
    assert(ui.marker(id)?.getElement().classList.contains('is-selected'), `${id}の実マーカー強調`);
    assert(ui.detail('modelDistanceM'), '模型距離の詳細項目');
    near(Number(ui.detail('modelDistanceM').dataset.value), model(ui, id).modelDistanceM);
  };

  await test('Phase 2 実Leaflet: 初期10アイコン・9円・基準太陽・距離スケール', () => withFixture(ui => {
    assert(ui.markers().length === 10 && ui.circles().length === 9);
    assert(originCount(ui) === 1 && visible(ui) === 10);
    assert(ui.mapElement.querySelector('.leaflet-control-scale-line'), '実Leaflet距離スケール');
    assert(ui.find('legend').textContent.includes('地球'), '文字でも識別できる凡例');
    assert(ui.mapElement.querySelector('.leaflet-control-attribution').textContent.includes('OpenStreetMap'));
  }));

  await test('Phase 2 実Leaflet: 直線への切替で円を除去し同じ模型距離を維持', () => withFixture(ui => {
    const distances = ui.state().models.map(body => body.modelDistanceM);
    ui.mode('line');
    assert(ui.state().displayMode === 'line' && ui.state().bearingDeg === 0);
    assert(ui.circles().length === 0 && ui.markers().length === 10 && originCount(ui) === 1);
    ui.state().models.forEach((body, index) => near(body.modelDistanceM, distances[index]));
    ui.mode('rings');
    assert(ui.circles().length === 9 && ui.markers().length === 10);
    ui.state().models.forEach((body, index) => near(body.modelDistanceM, distances[index]));
  }));

  await test('Phase 2 実Leaflet: 北東南西・任意37.5度・360度の実配置方向', () => withFixture(ui => {
    ui.mode('line');
    const origin = ui.state().origin;
    const distance = model(ui, 'pluto').modelDistanceM;
    let north;
    for (const bearing of [0, 90, 180, 270, 37.5, 360]) {
      ui.bearing(bearing);
      const point = ui.marker('pluto').getLatLng();
      assert(ui.state().bearingDeg === bearing, '入力値を保持し、計算時だけ360度を0度とする');
      near(model(ui, 'pluto').modelDistanceM, distance);
      if (bearing === 0) { assert(point.lat > origin.lat); north = point; }
      if (bearing === 90) assert(point.lng > origin.lng);
      if (bearing === 180) assert(point.lat < origin.lat);
      if (bearing === 270) assert(point.lng < origin.lng);
      if (bearing === 37.5) assert(point.lat > origin.lat && point.lng > origin.lng);
      if (bearing === 360) { near(point.lat, north.lat); near(point.lng, north.lng); }
    }
  }));

  await test('Phase 2 実Leaflet: 方位スライダーと数値入力の同期', () => withFixture(ui => {
    ui.mode('line');
    ui.find('bearing-slider').value = '123'; dispatch(ui.find('bearing-slider'), 'input');
    near(ui.state().bearingDeg, 123);
    near(Number(ui.find('line-bearing').value), 123);
    ui.bearing(123.5); near(ui.state().bearingDeg, 123.5);
    ui.bearing(270);
    near(Number(ui.find('bearing-slider').value), 270);
    assert(ui.marker('earth').getLatLng().lng < ui.state().origin.lng);
  }));

  await test('Phase 2 実Leaflet: 天体別非表示で対象の円・アイコンだけを除去', () => withFixture(ui => {
    const distance = model(ui, 'pluto').modelDistanceM;
    ui.show('pluto', false);
    assert(!ui.state().visibleBodies.includes('pluto'));
    assert(!ui.marker('pluto') && ui.markers().length === 9 && ui.circles().length === 8);
    assert(ui.record.states.get('pluto').reason === 'user_hidden');
    near(model(ui, 'pluto').modelDistanceM, distance);
    assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10);
  }));

  await test('Phase 2 実Leaflet: 全解除しても起点の太陽基準は1つ維持', () => withFixture(ui => {
    ui.find('clear-all').click();
    assert(ui.state().visibleBodies.length === 0);
    assert(ui.markers().length === 0 && ui.circles().length === 0 && originCount(ui) === 1);
    assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    assert([...ui.record.states.values()].every(status => status.reason === 'user_hidden'));
  }));

  await test('Phase 2 実Leaflet: 全選択で全10アイコンと9円を回復', () => withFixture(ui => {
    ui.find('clear-all').click(); ui.find('select-all').click();
    assert(ui.state().visibleBodies.length === 10 && ui.markers().length === 10 && ui.circles().length === 9);
    assert([...ui.root.querySelectorAll('[data-body-visible]')].every(input => input.checked));
    assert(originCount(ui) === 1 && visible(ui) === 10);
  }));

  await test('Phase 2 実Leaflet: 一覧選択が実円・アイコン・詳細を同期', () => withFixture(ui => {
    ui.select('earth'); assertSelected(ui, 'earth');
    const selected = ui.circles().filter(circle => circle.getElement().classList.contains('is-selected'));
    assert(selected.length === 1);
    near(selected[0].getRadius(), model(ui, 'earth').modelDistanceM);
    assert(ui.root.querySelector('[data-select-body="earth"]').getAttribute('aria-pressed') === 'true');
  }));

  await test('Phase 2 実Leaflet: 地図上の実マーカークリックがアプリ詳細を更新', () => withFixture(ui => {
    ui.marker('jupiter').fire('click');
    assertSelected(ui, 'jupiter');
    assert(ui.find('body-details').textContent.includes('木星'));
  }));

  await test('Phase 2 実Leaflet: 実円クリックが一覧と詳細を更新', () => withFixture(ui => {
    const earthCircle = ui.circles().find(circle => Math.abs(circle.getRadius() - model(ui, 'earth').modelDistanceM) < 1e-8);
    assert(earthCircle, '地球の実Leaflet Circle');
    earthCircle.fire('click'); assertSelected(ui, 'earth');
    assert(ui.find('body-details').textContent.includes('地球'));
  }));

  await test('Phase 2 実Leaflet: 非表示天体も一覧から詳細確認でき表示指定は保持', () => withFixture(ui => {
    ui.show('neptune', false); ui.select('neptune');
    assert(ui.state().selectedBodyId === 'neptune' && !ui.state().visibleBodies.includes('neptune'));
    assert(!ui.marker('neptune') && ui.find('body-details').textContent.includes('海王星'));
    near(Number(ui.detail('modelDistanceM').dataset.value), model(ui, 'neptune').modelDistanceM);
  }));

  await test('Phase 2 実Leaflet: 全体表示の範囲から非表示の外惑星を除外', () => withFixture(ui => {
    ui.scale(100); ui.find('clear-all').click(); ui.show('earth', true);
    ui.find('fit-visible').click();
    const bounds = ui.record.fits.at(-1);
    assert(bounds.getNorth() - bounds.getSouth() < 0.3, '地球までの模型半径だけで全体表示');
    assert(ui.markers().length === 1 && ui.circles().length === 1 && originCount(ui) === 1);
    assert(bounds.contains(ui.marker('earth').getLatLng()));
  }));

  await test('Phase 2 実Leaflet: 全非表示時の全体表示は起点へ安全に復帰', () => withFixture(ui => {
    ui.find('clear-all').click();
    ui.record.map.setView([10, -20], 3, { animate: false });
    ui.find('fit-visible').click();
    const center = ui.record.map.getCenter();
    near(center.lat, ui.state().origin.lat); near(center.lng, ui.state().origin.lng);
    assert(Number.isFinite(ui.record.map.getZoom()) && originCount(ui) === 1);
    assert(ui.markers().length === 0 && !ui.find('map-status').classList.contains('is-error'));
  }));

  await test('Phase 2 実Leaflet: 直線が日付変更線を跨いでも狭い連続範囲で全体表示', () => withFixture(ui => {
    ui.scale(100); ui.origin(0, 179.999); ui.mode('line'); ui.bearing(90); ui.find('fit-visible').click();
    const bounds = ui.record.fits.at(-1);
    assert(bounds.getEast() - bounds.getWest() < 5 && bounds.getEast() > 180);
    assert(ui.marker('pluto').getLatLng().lng > 180 && ui.markers().length === 10);
    near(ui.state().origin.lng, 179.999);
    assert(ui.record.map.getBounds().getEast() - ui.record.map.getBounds().getWest() < 15);
  }));

  await test('Phase 2 実Leaflet: 日付変更線の同心円も全世界へズームしない', () => withFixture(ui => {
    ui.scale(100); ui.origin(0, -179.999); ui.find('fit-visible').click();
    const bounds = ui.record.fits.at(-1);
    assert(bounds.getEast() - bounds.getWest() < 10);
    assert(ui.circles().length === 9 && ui.markers().length === 10 && visible(ui) === 10);
    near(ui.state().origin.lng, -179.999);
  }));

  await test('Phase 2 実Leaflet: 極域で描画できない円だけ除外し全数値・詳細を維持', () => withFixture(ui => {
    ui.scale(100); ui.origin(84, 0); ui.select('pluto');
    assert(visible(ui) > 0 && visible(ui) < 10);
    assert(ui.record.states.get('pluto').reason === 'circle_outside_mercator');
    assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    assert(model(ui, 'pluto').modelDistanceM > 424000 && !ui.marker('pluto'));
    near(Number(ui.detail('modelDistanceM').dataset.value), model(ui, 'pluto').modelDistanceM);
    assert(originCount(ui) === 1 && ui.record.errors.length === 0);
  }));

  await test('Phase 2 実Leaflet: 北向き直線の目的地点が投影限界を超える対象を除外', () => withFixture(ui => {
    ui.scale(100); ui.origin(84, 0); ui.mode('line'); ui.bearing(0);
    assert(visible(ui) > 0 && visible(ui) < 10);
    assert(ui.record.states.get('pluto').reason === 'destination_outside_mercator');
    assert(ui.circles().length === 0 && originCount(ui) === 1);
    assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10 && model(ui, 'pluto').modelDistanceM > 424000);
  }));

  await test('Phase 2 実Leaflet: 世界コピーへの移動でも表示選択と保存起点は不変', () => withFixture(ui => {
    ui.mode('line'); ui.bearing(90); ui.show('pluto', false); ui.select('earth');
    const before = ui.state();
    ui.record.map.setView([before.origin.lat, before.origin.lng + 360], ui.record.map.getZoom(), { animate: false });
    ui.record.map.fire('moveend');
    const after = ui.state();
    near(after.origin.lng, before.origin.lng);
    assert(after.displayMode === 'line' && after.bearingDeg === 90 && after.selectedBodyId === 'earth');
    assert(!after.visibleBodies.includes('pluto') && !ui.marker('pluto'));
    assert(ui.marker('earth').getLatLng().lng > 360 && ui.markers().length === 9);
    assertSelected(ui, 'earth');
  }));

  await test('Phase 2 実Leaflet: マーカーへ置いたキーボードフォーカスを再描画後も維持', () => withFixture(ui => {
    const previous = ui.marker('mercury').getElement();
    previous.focus();
    assert(document.activeElement === previous, '実マーカーへフォーカス');
    ui.scale(2);
    const current = ui.marker('mercury').getElement();
    assert(current !== previous && document.activeElement === current);
    current.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    assertSelected(ui, 'mercury');
    assert(document.activeElement?.dataset.bodyId === 'mercury');
  }));

  let failNextMarker = false;
  const injectedError = new Error('test: Phase 2 body marker failure');
  await test('Phase 2 実Leaflet: アイコン描画失敗後も計算・詳細を維持し再描画で回復', () => withFixture(ui => {
    ui.select('earth'); failNextMarker = true; ui.scale(2);
    assert(ui.record.errors.some(value => value.error === injectedError), '元の例外を通知');
    assert(ui.find('map-status').classList.contains('is-error'));
    assert(ui.markers().length === 0 && ui.circles().length === 0);
    assert(ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    near(Number(ui.detail('modelDistanceM').dataset.value), model(ui, 'earth').modelDistanceM);
    assert(ui.state().sunDiameterM === 2 && ui.state().selectedBodyId === 'earth');
    ui.scale(3);
    assert(ui.markers().length === 10 && ui.circles().length === 9 && originCount(ui) === 1);
    assert(!ui.find('map-status').classList.contains('is-error'));
    assertSelected(ui, 'earth');
  }, api => {
    api.marker = (...args) => {
      if (failNextMarker) { failNextMarker = false; throw injectedError; }
      return L.marker(...args);
    };
  }));
}
