import { calculateHeliocentricPositions, toLocalDateTime } from '../js/astronomy.js';

// 組み合わせ・入力・状態の確定を検証する。目的点と描画は別の実Leaflet試験で評価する。
export async function runPhase3BUiTests({ test, assert, near, data, template, createApp }) {
  const dispatch = (element, type = 'change') => element.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  async function fixture({ calculatePositions = calculateHeliocentricPositions, failMap = false } = {}) {
    const root = template.querySelector('[data-solar-app]').cloneNode(true);
    root.classList.add('test-fixture'); document.body.append(root);
    const record = { models: [], errors: [], options: null };
    const app = await createApp({ root, loadData: async () => data, now: () => new Date('2026-12-08T03:04:05Z'), calculatePositions,
      mapFactory(options) {
        record.options = options;
        return {
          updateModel(model) {
            record.models.push(model);
            if (failMap) throw new Error('test: Phase 3-B map failure');
            return new Map(model.bodies.map(body => [body.id, { visible: model.visibleBodies.has(body.id), reason: model.visibleBodies.has(body.id) ? null : 'user_hidden' }]));
          },
          setPickMode() {}, getCenter: () => ({ lat: 35, lng: 139 }), fitVisible: () => true, destroy() {},
        };
      } });
    return { app, root, record, state: () => app.getState(), find: id => root.querySelector(`#${id}`),
      change(id, value, type = 'change') { const control = root.querySelector(`#${id}`); control.value = value; dispatch(control, type); },
      date(utc) { const local = toLocalDateTime(utc); this.find('observation-date').value = local.date; this.find('observation-time').value = local.time; dispatch(this.find('datetime-form'), 'submit'); },
      detail(key) { return root.querySelector(`#body-details [data-detail-field="${key}"]`); },
      destroy() { app.destroy(); root.remove(); },
    };
  }
  const withFixture = async (run, options) => { const ui = await fixture(options); try { await run(ui); } finally { ui.destroy(); } };
  const body = (ui, id) => ui.state().models.find(item => item.id === id);
  const configuration = ui => [ui.state().distanceMode, ui.state().centerBodyId, ui.state().displayMode].join('/');

  for (const [distanceMode, centerBodyId, displayMode] of [
    ['mean', 'sun', 'rings'], ['mean', 'sun', 'line'],
    ['actual', 'sun', 'rings'], ['actual', 'sun', 'line'], ['actual', 'sun', 'actual'],
    ['actual', 'earth', 'rings'], ['actual', 'earth', 'line'], ['actual', 'earth', 'actual'],
  ]) {
    await test(`Phase 3-B UI 有効組み合わせ: ${distanceMode}/${centerBodyId}/${displayMode}`, () => withFixture(ui => {
      const origin = ui.state().origin;
      ui.change('distance-mode', distanceMode); ui.change('center-body', centerBodyId); ui.change('display-mode', displayMode);
      assert(configuration(ui) === `${distanceMode}/${centerBodyId}/${displayMode}`);
      assert(ui.state().models.length === 10 && body(ui, centerBodyId).modelDistanceM === 0);
      assert(ui.state().origin.lat === origin.lat && ui.state().origin.lng === origin.lng);
      assert(ui.find('model-context').textContent.includes(centerBodyId === 'earth' ? '地球起点' : '太陽起点'));
      assert(ui.find('rotation-controls').hidden === (displayMode !== 'actual'));
      assert(ui.find('bearing-controls').hidden === (displayMode !== 'line'));
      ui.state().models.forEach(model => near(model.mapDistanceM, displayMode === 'actual' ? model.modelProjectedDistanceM : model.modelDistanceM));
    }));
  }
  await test('Phase 3-B UI: 地球・実配置への選択は実距離へ切替し理由表示', () => withFixture(ui => {
    ui.change('center-body', 'earth');
    assert(configuration(ui) === 'actual/earth/rings');
    assert(!ui.find('combination-status').hidden && ui.find('combination-status').textContent.includes('地球起点'));
    ui.change('distance-mode', 'mean');
    assert(configuration(ui) === 'mean/sun/rings' && !ui.find('combination-status').hidden);
    ui.change('display-mode', 'actual');
    assert(configuration(ui) === 'actual/sun/actual' && ui.find('combination-status').textContent.includes('実配置'));
    ui.change('distance-mode', 'mean');
    assert(configuration(ui) === 'mean/sun/rings' && ui.find('display-mode').value === 'rings');
    ui.change('display-mode', 'line'); ui.change('center-body', 'earth'); ui.change('distance-mode', 'mean');
    assert(configuration(ui) === 'mean/sun/line', '直線の設定は平均復帰でも維持');
  }));
  await test('Phase 3-B UI: 実配置と地球中の平均選択を一括で太陽・同心円へ復帰', () => withFixture(ui => {
    ui.change('center-body', 'earth'); ui.change('display-mode', 'actual');
    ui.change('distance-mode', 'mean');
    assert(configuration(ui) === 'mean/sun/rings');
    assert(ui.find('center-body').value === 'sun' && ui.find('distance-mode').value === 'mean');
    assert(ui.find('combination-status').textContent.includes('太陽'));
  }));
  await test('Phase 3-B UI: 不正回転は旧角度を保持、slider・360・resetと直線方位は独立', () => withFixture(ui => {
    ui.change('display-mode', 'line'); ui.change('line-bearing', '37.5', 'input');
    ui.change('display-mode', 'actual'); ui.change('rotation-angle', '123.5', 'input');
    assert(ui.state().rotationDeg === 123.5 && ui.state().bearingDeg === 37.5);
    const distances = ui.state().models.map(model => model.modelProjectedDistanceM);
    for (const invalid of ['', '-1', '361']) {
      ui.change('rotation-angle', invalid, 'input');
      assert(ui.state().rotationDeg === 123.5 && !ui.find('rotation-error').hidden);
    }
    ui.change('rotation-slider', '270', 'input'); assert(ui.find('rotation-angle').value === '270');
    ui.change('rotation-angle', '360', 'input'); assert(ui.state().rotationDeg === 360);
    ui.state().models.forEach((model, index) => near(model.modelProjectedDistanceM, distances[index]));
    ui.find('reset-rotation').click(); assert(ui.state().rotationDeg === 0 && ui.find('rotation-slider').value === '0');
    ui.change('display-mode', 'line'); assert(ui.state().bearingDeg === 37.5 && ui.find('line-bearing').value === '37.5');
  }));
  await test('Phase 3-B UI: 起点・3D・投影・signedZ・光時間と出典の詳細', () => withFixture(ui => {
    ui.change('center-body', 'earth'); ui.change('display-mode', 'actual');
    ui.root.querySelector('[data-select-body="mercury"]').click();
    const mercury = body(ui, 'mercury');
    for (const key of ['geometricDistanceKm', 'modelDistanceM', 'projectedDistanceKm', 'modelProjectedDistanceM', 'relativeZKm', 'modelZOffsetM', 'diameterKm', 'modelDiameterM', 'lightTravelTimeS', 'mapDistanceM']) {
      near(Number(ui.detail(key).dataset.value), mercury[key], 1e-12);
    }
    assert(ui.detail('centerBodyId').textContent === '地球' && ui.detail('frame').textContent.includes('地球中心'));
    assert(ui.detail('dateUtc').textContent === ui.state().dateUtc);
    near(mercury.lightTravelTimeS, mercury.geometricDistanceKm / data.constants.speedOfLightKmS, 1e-14);
    assert(ui.find('placement-note').textContent.includes('三次元距離とは異なる'));
    assert(ui.find('body-details').textContent.includes('Astronomy Engine 2.1.19'));
    assert(ui.root.querySelectorAll('[data-map-distance]').length === 10);
  }));
  await test('Phase 3-B UI: 日時・縮尺・地理起点の更新と表示選択維持', () => withFixture(ui => {
    ui.change('center-body', 'earth'); ui.change('display-mode', 'actual');
    const checkbox = ui.root.querySelector('[data-body-visible="pluto"]'); checkbox.checked = false; dispatch(checkbox);
    ui.root.querySelector('[data-select-body="sun"]').click();
    const previous = body(ui, 'sun').mapBearingDeg;
    ui.date('2000-07-01T12:00:00Z');
    assert(body(ui, 'sun').mapBearingDeg !== previous && ui.detail('dateUtc').textContent === ui.state().dateUtc);
    const distance = body(ui, 'sun').modelProjectedDistanceM;
    ui.change('sun-diameter', '2', 'input'); near(body(ui, 'sun').modelProjectedDistanceM, distance * 2);
    ui.change('latitude', '0'); ui.change('longitude', '179.999'); dispatch(ui.find('coordinate-form'), 'submit');
    assert(Math.abs(ui.state().origin.lng - 179.999) < 1e-9);
    assert(configuration(ui) === 'actual/earth/actual' && !ui.state().visibleBodies.includes('pluto') && ui.state().selectedBodyId === 'sun');
  }));
  await test('Phase 3-B UI: 天文失敗で組み合わせ・日時・結果を一括保持し再試行', async () => {
    let fail = true;
    await withFixture(ui => {
      const before = ui.state();
      ui.change('center-body', 'earth');
      assert(configuration(ui) === 'mean/sun/rings' && ui.find('center-body').value === 'sun');
      assert(ui.state().dateUtc === before.dateUtc && !ui.find('astronomy-status').hidden);
      ui.change('display-mode', 'actual'); assert(configuration(ui) === 'mean/sun/rings');
      fail = false; ui.change('center-body', 'earth'); ui.change('display-mode', 'actual');
      const valid = ui.state(); const distance = body(ui, 'sun').modelDistanceM;
      fail = true; ui.date('2000-01-01T12:00:00Z');
      assert(ui.state().dateUtc === valid.dateUtc && ui.detail('dateUtc').textContent === valid.dateUtc);
      near(body(ui, 'sun').modelDistanceM, distance);
      assert(ui.find('model-context').textContent.includes(valid.dateUtc));
      assert(!ui.find('model-context').textContent.includes('2000-01-01'));
      fail = false; ui.date('2000-01-01T12:00:00Z'); assert(ui.state().dateUtc === '2000-01-01T12:00:00.000Z');
    }, { calculatePositions: utc => { if (fail) throw new Error('astronomyCalculation'); return calculateHeliocentricPositions(utc); } });
  });
  await test('Phase 3-B UI: 地図障害時も地球起点・投影距離・詳細と日時を更新', () => withFixture(ui => {
    ui.change('center-body', 'earth'); ui.change('display-mode', 'actual'); ui.date('2000-07-01T12:00:00Z');
    assert(configuration(ui) === 'actual/earth/actual');
    assert(ui.find('map-status').classList.contains('is-error') && ui.root.querySelectorAll('tr[data-body-id]').length === 10);
    assert(ui.detail('dateUtc').textContent === '2000-07-01T12:00:00.000Z');
    assert(ui.detail('relativeZKm') && body(ui, 'sun').geometricDistanceKm > 0);
    ui.find('clear-all').click(); assert(ui.state().models.length === 10);
  }, { failMap: true }));
}
