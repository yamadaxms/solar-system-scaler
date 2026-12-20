import { getTimeMetadata, utcToTdbJulianDay, calculateHeliocentricPositions, toLocalDateTime } from '../js/astronomy.js';
import { loadSpacecraftData, interpolateSpacecraft } from '../js/spacecraft.js';

export async function runPhase3CTests({ test, assert, near, data, template, createApp, createMapController }) {
  const json = async path => (await fetch('./fixtures/' + path + '.json')).json();
  const store = await loadSpacecraftData();
  const probes = ['voyager-1', 'voyager-2', 'pioneer-10', 'pioneer-11', 'new-horizons'];
  const extra = ['moon', ...probes];
  const au = data.constants.auKm;
  const utc = '2026-06-15T12:00:00Z';
  const dispatch = (target, type) => target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  await test('3-C 2017年UTC切替直前は従来のΔT、境界以降はTT−UTC固定', () => {
    const before = getTimeMetadata('2016-12-31T23:59:59Z');
    const start = getTimeMetadata('2017-01-01T00:00:00Z');
    near(before.ttMinusUtcSeconds, 69.99302318436, 1e-9);
    assert(getTimeMetadata('2016-12-31T23:59:59.999Z').ttMinusUtcSeconds > 69.99);
    near((start.ttDays - before.ttDays) * 86400, 0.1909768, 1e-5);
    for (const date of ['2017-01-01T00:00:00Z', utc, '2100-12-31T23:59:59Z']) {
      const meta = getTimeMetadata(date);
      assert(meta.ttMinusUtcSeconds === 69.184 && meta.jdTdb === meta.jdTt);
      assert(meta.dateUtc === new Date(date).toISOString());
      assert(Math.abs((meta.ttDays - meta.utDays) * 86400 - 69.184) < 1e-6);
    }
  });

  await test('3-C 全5機のTDB収録両端とUTC換算前後1ms', () => {
    for (const [epoch, jd, outside] of [['2019-12-31T23:58:50.816Z', 2458849.5, -1],
      ['2039-12-31T23:58:50.816Z', 2466154.5, 1]]) {
      assert(utcToTdbJulianDay(epoch) === jd);
      for (const id of probes) {
        const at = ms => interpolateSpacecraft(store.entries.get(id).dataset,
          utcToTdbJulianDay(new Date(Date.parse(epoch) + ms)));
        assert(at(0).sampleExact && !at(-outside).sampleExact);
        let failure;
        try { at(outside); } catch (e) { failure = e; }
        assert(failure?.message === 'spacecraft_out_of_range');
      }
    }
  });

  async function ui(name, run, options = {}) {
    await test('3-C ' + name, async () => {
      const root = template.querySelector('[data-solar-app]').cloneNode(true);
      root.classList.add('test-map');
      document.body.append(root);
      const find = selector => root.querySelector(selector);
      Object.assign(find('#map').style, { width: '640px', height: '420px' });
      let app;
      try {
        app = await createApp({ root, now: () => new Date(utc),
          mapFactory: args => createMapController({ ...args, tilesEnabled: false }), ...options });
        await run({
          root, find, state: app.getState, model: id => app.getState().models.find(b => b.id === id),
          change(id, value, type = 'change') {
            const el = find('#' + id); el.value = value; dispatch(el, type);
          },
          date(value) {
            const local = toLocalDateTime(value);
            find('#observation-date').value = local.date;
            find('#observation-time').value = local.time;
            dispatch(find('#datetime-form'), 'submit');
          },
          select: id => find('[data-select-body="' + id + '"]').click(),
          marker: id => find('#map [data-body-id="' + id + '"]'),
          detail: key => find('[data-detail-field="' + key + '"]').textContent,
        });
      } finally { app?.destroy(); root.remove(); }
    });
  }

  await ui('本番読込・16対象・初期選択10と未選択6・月の理由・起点0', ({ root, model, state, select, detail, find }) => {
    assert(root.querySelectorAll('tr[data-body-id]').length === 16);
    assert(state().visibleBodies.length === 10);
    for (const b of state().models) {
      assert(find('[data-body-visible="' + b.id + '"]').checked === !extra.includes(b.id));
    }
    find('[data-body-visible="moon"]').click();
    select('moon');
    assert(model('moon').unavailableReason === 'moon_mean_unavailable' && detail('modelDistanceM') === '—');
    assert(find('tr[data-body-id="moon"]').nextElementSibling.textContent.includes('実距離'));
    select('sun');
    assert(model('sun').modelDistanceM === 0 && detail('modelDistanceM').includes('0'));
  });

  for (const id of probes) {
    await ui(id + ' 基準日時・個別表示・地図選択・詳細・非表示', ({ find, model, state, marker, detail }) => {
      const toggle = () => find('[data-body-visible="' + id + '"]').click();
      const b = model(id);
      assert(b.available && b.positionJdTdb === 2461041.5 && b.dateMode === 'reference');
      const row = store.entries.get(id).dataset.samples.find(s => s[0] === 2461041.5);
      near(b.distanceKm, Math.hypot(...row.slice(1)) * au);
      toggle();
      assert(marker(id) && find('[data-legend-body="' + id + '"]'));
      marker(id).dispatchEvent(new MouseEvent('click', { bubbles: true }));
      assert(state().selectedBodyId === id);
      for (const key of ['quality', 'communication', 'communicationAsOf', 'retrievedAt', 'validIntervals', 'dataVersion', 'positionJdTdb']) {
        assert(detail(key) && !/未確認|データなし|undefined/.test(detail(key)), key);
      }
      assert(detail('representativeDimensionKm') === ({'voyager-1': '3.7', 'voyager-2': '3.7', 'pioneer-10': '2.74', 'pioneer-11': '2.74', 'new-horizons': '2.5'})[id] + ' m');
      toggle(); assert(!marker(id));
    });
    await test('3-C ' + id + ' 独立参照・両端・外挿禁止', async () => {
      const dataset = store.entries.get(id).dataset;
      assert(dataset.samples.length === 7306);
      for (const jd of [2458849.5, 2466154.5]) assert(interpolateSpacecraft(dataset, jd).sampleExact);
      for (const jd of [2458849.49, 2466154.51]) {
        let error;
        try { interpolateSpacecraft(dataset, jd); } catch (e) { error = e; }
        assert(error?.message === 'spacecraft_out_of_range');
      }
      const cases = (await json('spacecraft-reference')).cases.filter(c => c.bodyId === id);
      assert(cases.length === (id === 'new-horizons' ? 19 : 12));
      for (const c of cases) {
        const point = interpolateSpacecraft(dataset, c.jdTdb);
        assert(Math.hypot(...['x','y','z'].map(k => point[k] - c.vectorAu[k])) * au <= 13914);
      }
    });
  }

  await ui('全8構成・全選択と解除・中心差・3D/XY/Z・回転・方位・縮尺・時刻', ({ find, model, state, marker, change, date }) => {
    find('#select-all').click();
    assert(state().visibleBodies.length === 16);
    let count = 0;
    for (const distance of ['mean', 'actual']) {
      change('distance-mode', distance);
      for (const center of distance === 'mean' ? ['sun'] : ['sun', 'earth']) {
        change('center-body', center);
        for (const mode of distance === 'mean' ? ['rings', 'line'] : ['rings', 'line', 'actual']) {
          change('display-mode', mode); count++;
          assert(state().distanceMode === distance && state().centerBodyId === center && state().displayMode === mode);
          find('#fit-visible').click();
          if (mode === 'line') { change('line-bearing', '90', 'input'); assert(state().bearingDeg === 90); }
          for (const id of distance === 'mean' ? probes : extra) {
            const b = model(id);
            assert(marker(id), id);
            const { x, y, z } = b.vectorAu;
            near(b.distanceKm, Math.hypot(x,y,z) * au);
            near(b.relativeZKm, z * au);
            near(b.lightTravelTimeS, b.distanceKm / 299792.458);
            near(b.mapDistanceM, (mode === 'actual' ? Math.hypot(x,y) : Math.hypot(x,y,z)) * au / 1391400);
          }
        }
      }
    }
    assert(count === 8);
    const positions = calculateHeliocentricPositions(utc, { includeMoon: true });
    for (const id of extra) {
      const b = model(id);
      const p = id === 'moon' ? positions.get(id) : interpolateSpacecraft(store.entries.get(id).dataset, b.positionJdTdb);
      for (const k of ['x','y','z']) near(b.vectorAu[k], p[k] - positions.get('earth')[k]);
    }
    const old = model('voyager-1');
    change('rotation-angle', '90', 'input');
    near(model(old.id).mapBearingDeg, (old.mapBearingDeg + 90) % 360);
    find('[data-diameter="10"]').click();
    near(model(old.id).mapDistanceM, old.mapDistanceM * 10);
    date('2027-06-12T01:00:00Z');
    assert(model(old.id).distanceKm !== old.distanceKm);
    date('2050-06-12T01:00:00Z');
    assert(!marker(old.id) && model(old.id).unavailableReason === 'spacecraft_out_of_range' && marker('moon'));
    date(utc); assert(marker(old.id));
    change('distance-mode', 'mean');
    assert(model(old.id).positionJdTdb === 2461041.5);
    find('#clear-all').click(); assert(!state().visibleBodies.length && !marker(old.id));
  });

  await test('3-C 非有限日時は補間不能、非有限座標は形式不正', () => {
    const dataset = store.entries.get('voyager-1').dataset;
    for (const value of [NaN, Infinity, -Infinity]) {
      let timeError, dataError;
      try { interpolateSpacecraft(dataset, value); } catch (error) { timeError = error; }
      assert(timeError?.message === 'spacecraft_interpolation_failed');
      const invalid = structuredClone(dataset);
      invalid.samples[0][1] = value;
      try { interpolateSpacecraft(invalid, invalid.samples[0][0]); } catch (error) { dataError = error; }
      assert(dataError?.message === 'spacecraft_data_invalid', dataError?.message);
    }
  });

  for (const fault of ['manifest', 'http', 'json', 'schema', 'revision', 'gap', 'missing']) {
    const loadSpacecraft = () => loadSpacecraftData(async url => {
      if (fault === 'manifest') throw new Error('offline');
      if (!url.pathname.endsWith('/' + store.manifest.spacecraft.find(e => e.id === 'voyager-1').file.slice(2))) return fetch(url);
      if (fault === 'http') return { ok: false };
      if (fault === 'json') return new Response('{');
      const d = structuredClone(store.entries.get('voyager-1').dataset);
      if (fault === 'schema') d.samples[0][1] = null;
      if (fault === 'revision') d.revision = 'incompatible';
      if (fault === 'gap') {
        const range = d.validIntervals[0];
        d.validIntervals = [{ ...range, endJdTdb: 2461040.5 }, { ...range, startJdTdb: 2461042.5 }];
      }
      if (fault === 'gap' || fault === 'missing') d.samples = d.samples.filter(row => row[0] !== 2461041.5);
      return { ok: true, json: async () => d };
    });
    await ui('障害分離 ' + fault, ({ model, select, detail, state }) => {
      assert(state().models.length === 16 && model('earth').distanceKm > 0);
      assert(model('voyager-2').available === (fault !== 'manifest'));
      select('voyager-1');
      const b = model('voyager-1');
      assert(!b.available && b.vectorAu === null && b.unavailableReason);
      if (['gap','missing'].includes(fault)) assert(b.unavailableReason === 'spacecraft_missing_interval', b.unavailableReason);
      for (const key of ['modelDistanceM','vectorXAu','lightTravelTimeS']) assert(detail(key) === '—', key);
    }, { loadSpacecraft });
  }
  await ui('月計算のみ失敗・再試行', ({ model, change }) => {
    change('distance-mode', 'actual');
    assert(!model('moon').available && model('earth').available && model('voyager-1').available);
    change('display-mode', 'line'); assert(model('moon').available);
  }, { calculatePositions: (() => {
    let first = true;
    return (date, options) => {
      const engine = first ? { ...globalThis.Astronomy, GeoMoon() { throw new Error('moon'); } } : globalThis.Astronomy;
      first = false;
      return calculateHeliocentricPositions(date, { ...options, engine });
    };
  })() });
  await ui('地図障害でも月と探査機の詳細を維持', ({ change, select, detail }) => {
    change('center-body', 'earth');
    for (const id of extra) { select(id); assert(detail('geometricDistanceKm').includes('km')); }
  }, { mapFactory() { throw new Error('map'); } });

  for (const center of ['earth', 'sun']) {
    const angles = [];
    await test('3-C 月 Horizons ' + center + ' 距離・ベクトル・投影・Z', async () => {
      for (const stage of ['preflight','additional']) {
        const file = 'horizons-spacecraft/moon-' + stage + '-' + center;
        const { dates } = await json(file + '-request');
        const rows = (await json(file)).result.split('$$SOE')[1].split('$$EOE')[0].trim().split(/\r?\n/);
        assert(rows.length === dates.length);
        rows.forEach((row,i) => {
          const moon = calculateHeliocentricPositions(dates[i], { includeMoon: true }).get('moon');
          const { x,y,z } = center === 'earth' ? moon.geocentricVectorAu : moon;
          const [a,b,c] = row.split(',').slice(3,6).map(Number);
          const r = Math.hypot(a,b,c);
          assert(Math.abs(Math.hypot(x,y,z)-r) <= (center === 'earth' ? 100/au : r*0.001));
          assert(Math.hypot(x-a,y-b,z-c) <= r*0.001);
          assert(Math.abs(Math.hypot(x,y)-Math.hypot(a,b)) <= r*0.001 && Math.abs(z-c) <= r*0.001);
          angles.push(Math.atan2(Math.hypot(y*c-z*b,z*a-x*c,x*b-y*a), x*a+y*b+z*c)*10800/Math.PI);
        });
      }
      assert(angles.length === 43);
    });
    await test('3-C 月 Horizons ' + center + ' 方向1分角以下', () => {
      assert(angles.length === 43 && angles.every(v => v <= 1),
        angles.filter(v => v > 1).length + '件超過、最大' + Math.max(...angles) + '分角');
    });
  }
}
