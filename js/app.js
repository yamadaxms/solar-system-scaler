import { calculateMeanModel, calculateActualModel, formatDistance, formatDimension, formatDuration, parseBearing, parseRotation, parseOrigin, parseSunDiameter } from './scaler.js';
import { loadBodyData } from './data.js';
import { message } from './messages.js';
import { createMapController, normalizeLongitude } from './map.js';
import { ASTRONOMY_ENGINE_VERSION, calculateHeliocentricPositions, parseLocalDateTime, toLocalDateTime, describeTimeZone, validateUtcDate, utcToTdbJulianDay } from './astronomy.js';
import { loadSpacecraftData, createUnavailableSpacecraftData } from './spacecraft.js';

export const INITIAL_ORIGIN = Object.freeze({ lat: 43.0618, lng: 141.3545 });

export async function createApp({
  root = document.querySelector('[data-solar-app]'),
  loadData = loadBodyData,
  mapFactory = createMapController,
  geolocation = globalThis.navigator?.geolocation,
  now = () => new Date(),
  calculatePositions = calculateHeliocentricPositions,
  loadSpacecraft = loadSpacecraftData,
} = {}) {
  const element = (id) => root.querySelector(`#${id}`);
  const doc = root.ownerDocument;
  const events = new AbortController();
  const state = { origin: { ...INITIAL_ORIGIN }, sunDiameterM: 1, models: [], data: null,
    displayMode: 'rings', bearingDeg: 0, visibleBodies: new Set(), selectedBodyId: 'earth',
    centerBodyId: 'sun', rotationDeg: 0,
    distanceMode: 'mean', dateUtc: new Date(Math.floor(now().getTime() / 1000) * 1000).toISOString() };
  let positionCache = null;
  let spacecraftStore = null;
  let map = null;
  let mapAvailable = true;
  let renderFailed = false;
  let tileStatusKey = 'tilesLoading';
  let destroyed = false;
  let picking = false;
  let geoRequestId = 0;
  let visibility = new Map();

  function status(key) {
    element('action-status').textContent = message(key);
  }

  function mapStatus(key, isError = false) {
    element('map-status').textContent = message(key);
    element('map-status').classList.toggle('is-error', isError);
  }

  function refreshMapStatus() {
    const key = !mapAvailable ? 'mapUnavailable' : renderFailed ? 'mapRender' : tileStatusKey;
    mapStatus(key, !mapAvailable || renderFailed || tileStatusKey === 'tilesError');
  }

  function fieldError(id, inputIds, key = null) {
    element(id).hidden = !key;
    element(id).textContent = key ? message(key) : '';
    inputIds.forEach((inputId) => element(inputId).setAttribute('aria-invalid', String(Boolean(key))));
  }

  function syncScaleInputs() {
    const unit = element('diameter-unit').value;
    const factor = unit === 'cm' ? 100 : 1;
    element('sun-diameter').value = Number((state.sunDiameterM * factor).toPrecision(12));
    element('sun-diameter').min = 0.01 * factor;
    element('sun-diameter').max = 100 * factor;
    element('scale-slider').value = Math.log10(state.sunDiameterM);
    element('scale-slider').setAttribute('aria-valuetext', `${state.sunDiameterM}メートル`);
    root.querySelectorAll('[data-diameter]').forEach((button) => {
      button.setAttribute('aria-pressed', String(Math.abs(Number(button.dataset.diameter) - state.sunDiameterM) < 1e-12));
    });
  }

  function calculateModels({ diameter = state.sunDiameterM, mode = state.distanceMode, dateUtc = state.dateUtc,
    centerBodyId = state.centerBodyId, displayMode = state.displayMode, rotationDeg = state.rotationDeg } = {}) {
    if (mode === 'mean') return calculateMeanModel(state.data, diameter, { spacecraft: spacecraftStore });
    const options = { centerBodyId, displayMode, rotationDeg, spacecraft: spacecraftStore,
      jdTdb: spacecraftStore ? utcToTdbJulianDay(dateUtc) : undefined };
    if (positionCache?.dateUtc !== dateUtc) {
      // 同じ日時の縮尺・表示変更では軌道計算を繰り返さない。
      const positions = calculatePositions(dateUtc, { includeMoon: state.data.bodies.some((body) => body.id === 'moon') });
      const models = calculateActualModel(state.data, diameter, positions, dateUtc, options);
      // 一部対象に失敗した座標はキャッシュせず、同じ日時でも再試行できるようにする。
      if (![...positions.values()].some(position => position.available === false)) positionCache = { dateUtc, positions };
      return models;
    }
    return calculateActualModel(state.data, diameter, positionCache.positions, dateUtc, options);
  }

  function astronomyError(error) {
    console.error('[Solar System Scaler] astronomy calculation failed', error, error.stack);
    const statusElement = element('astronomy-status');
    statusElement.textContent = message(error.message === 'astronomyUnavailable' ? 'astronomyUnavailable' : 'astronomyCalculation');
    statusElement.hidden = false;
  }

  function syncDateInputs() {
    const date = new Date(state.dateUtc);
    const local = toLocalDateTime(date);
    element('observation-date').value = local.date;
    element('observation-time').value = local.time;
    element('timezone-label').textContent = describeTimeZone(date);
    element('datetime-summary').textContent = `${local.date} ${local.time}（${describeTimeZone(date)}）`;
  }

  function renderModelContext() {
    const actual = state.distanceMode === 'actual';
    const center = state.data.bodies.find((body) => body.id === state.centerBodyId);
    const placement = state.displayMode === 'actual' ? message('actualPlacement') : message(state.displayMode);
    const context = `${message(state.distanceMode)} · ${center.name.ja}起点 · ${placement} · ${actual ? state.dateUtc : '軌道長半径'}`;
    element('distance-mode').value = state.distanceMode;
    element('center-body').value = state.centerBodyId;
    element('display-mode').value = state.displayMode;
    element('bearing-controls').hidden = state.displayMode !== 'line';
    element('rotation-controls').hidden = state.displayMode !== 'actual';
    element('distance-model-note').textContent = message(actual ? 'actualModelNote' : 'meanModelNote');
    element('model-context').textContent = context;
    element('body-table-caption').textContent = `${context}。${state.displayMode === 'actual' ? '三次元距離と地図用の投影距離' : '起点からの模型距離'}の一覧。`;
    element('bodies-heading').textContent = `${center.name.ja}からの模型距離`;
    element('origin-heading').textContent = `${center.name.ja}を置く場所`;
    element('map-mode-label').textContent = `${center.name.ja}起点 · ${placement} · ${actual ? '実距離' : '平均距離'}`;
    element('placement-note').textContent = message(state.displayMode === 'actual' ? 'actualPlacementNote' : state.displayMode === 'line' ? 'linePlacementNote' : 'ringPlacementNote');
  }

  // 組み合わせを正規化し、計算が成功してから関連状態をまとめて確定する。
  function setConfiguration(changes) {
    let distanceMode = changes.distanceMode ?? state.distanceMode;
    let centerBodyId = changes.centerBodyId ?? state.centerBodyId;
    let displayMode = changes.displayMode ?? state.displayMode;
    if (!['mean', 'actual'].includes(distanceMode) || !['sun', 'earth'].includes(centerBodyId)
      || !['rings', 'line', 'actual'].includes(displayMode)) return false;
    let notice = null;
    if (changes.distanceMode === 'mean') {
      if (centerBodyId !== 'sun' || displayMode === 'actual') notice = 'autoMeanReset';
      centerBodyId = 'sun';
      if (displayMode === 'actual') displayMode = 'rings';
    } else if (distanceMode === 'mean' && (centerBodyId === 'earth' || displayMode === 'actual')) {
      distanceMode = 'actual';
      notice = changes.centerBodyId === 'earth' ? 'autoActualEarth' : 'autoActualPlacement';
    }
    try {
      const models = calculateModels({ mode: distanceMode, centerBodyId, displayMode });
      Object.assign(state, { distanceMode, centerBodyId, displayMode });
      element('astronomy-status').hidden = true;
      element('combination-status').hidden = !notice;
      element('combination-status').textContent = notice ? message(notice) : '';
      render({ models });
      return true;
    } catch (error) {
      renderModelContext();
      astronomyError(error);
      return false;
    }
  }

  function setDate(date) {
    let dateUtc;
    try { dateUtc = validateUtcDate(date).toISOString(); }
    catch (error) { fieldError('datetime-error', ['observation-date', 'observation-time'], error.message); return; }
    let models;
    try { models = calculateModels({ dateUtc }); }
    catch (error) { astronomyError(error); return; }
    state.dateUtc = dateUtc;
    fieldError('datetime-error', ['observation-date', 'observation-time']);
    element('astronomy-status').hidden = true;
    syncDateInputs();
    render({ models });
  }

  function applyDateInputs() {
    try { setDate(parseLocalDateTime(element('observation-date').value, element('observation-time').value)); }
    catch (error) { fieldError('datetime-error', ['observation-date', 'observation-time'], error.message); }
  }

  function renderList() {
    // 行の置換で、キーボード操作中のフォーカスを失わない。
    const active = doc.activeElement;
    const focusId = element('body-list').contains(active)
      ? active.dataset.bodyVisible ?? active.dataset.selectBody : null;
    const focusKind = active?.hasAttribute('data-body-visible') ? 'bodyVisible' : 'selectBody';
    const fragment = doc.createDocumentFragment();
    let previousType = null;
    for (const body of state.models) {
      if (body.type !== previousType) {
        const group = doc.createElement('tr'); group.className = 'body-group';
        const heading = doc.createElement('th'); heading.colSpan = 3; heading.scope = 'rowgroup';
        heading.textContent = message(body.type); group.append(heading); fragment.append(group);
        previousType = body.type;
      }
      const row = doc.createElement('tr');
      row.dataset.bodyId = body.id;
      row.classList.toggle('is-selected', body.id === state.selectedBodyId);
      const name = doc.createElement('td');
      const checkbox = doc.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = state.visibleBodies.has(body.id);
      checkbox.dataset.bodyVisible = body.id;
      checkbox.setAttribute('aria-label', `${body.name.ja}を地図に表示`);
      const dot = doc.createElement('span');
      dot.className = 'body-dot';
      dot.style.backgroundColor = body.color;
      dot.setAttribute('aria-hidden', 'true');
      const select = doc.createElement('button');
      select.type = 'button';
      select.className = 'body-select';
      select.dataset.selectBody = body.id;
      select.setAttribute('aria-pressed', String(body.id === state.selectedBodyId));
      select.setAttribute('aria-controls', 'body-details');
      select.append(dot, doc.createTextNode(body.name.ja));
      name.append(checkbox, select);
      const distance = doc.createElement('td');
      if (body.available !== false) distance.dataset.modelDistance = String(body.modelDistanceM);
      distance.textContent = body.available === false ? '—' : formatDistance(body.modelDistanceM);
      if (state.displayMode === 'actual' && body.available !== false) {
        const projected = doc.createElement('small');
        projected.className = 'projected-distance';
        projected.dataset.mapDistance = String(body.mapDistanceM);
        projected.textContent = `投影 ${formatDistance(body.modelProjectedDistanceM)}`;
        distance.prepend(doc.createTextNode('3D '));
        distance.append(projected);
      }
      const mapState = visibility.get(body.id);
      const statusCell = doc.createElement('td');
      statusCell.className = 'body-map-state';
      statusCell.textContent = mapState?.visible ? message(body.id === state.centerBodyId ? 'origin' : 'shown') : message('hidden');
      statusCell.classList.toggle('is-hidden', !mapState?.visible);
      row.append(name, distance, statusCell);
      fragment.append(row);
      if (mapState?.reason && !mapState.visible && (state.visibleBodies.has(body.id) || body.available === false)) {
        const reasonRow = doc.createElement('tr');
        const reason = doc.createElement('td');
        reason.colSpan = 3;
        reason.className = 'body-reason';
        reason.textContent = message(body.available === false ? body.unavailableReason ?? body.reason : mapState.reason);
        reasonRow.append(reason);
        fragment.append(reasonRow);
      }
    }
    element('body-list').replaceChildren(fragment);
    if (focusId) {
      [...element('body-list').querySelectorAll('input,button')]
        .find((control) => control.dataset[focusKind] === focusId)?.focus({ preventScroll: true });
    }
    element('visible-count').textContent = `${state.visibleBodies.size} / ${state.models.length}天体`;
    const example = state.models.find((body) => body.id === (state.centerBodyId === 'earth' ? 'sun' : 'earth'));
    element('earth-distance').textContent = formatDistance(example.modelDistanceM);
    element('summary-target').textContent = state.centerBodyId === 'earth' ? '地球から太陽は' : '地球は';
    element('sun-summary').textContent = formatDistance(state.sunDiameterM);
  }

  function renderLegend() {
    const items = state.models.filter((body) => state.visibleBodies.has(body.id)).map((body) => {
      const item = doc.createElement('li');
      const button = doc.createElement('button');
      button.type = 'button';
      button.dataset.legendBody = body.id;
      button.setAttribute('aria-pressed', String(body.id === state.selectedBodyId));
      button.setAttribute('aria-controls', 'body-details');
      const dot = doc.createElement('span');
      dot.className = 'body-dot';
      dot.style.backgroundColor = body.color;
      dot.setAttribute('aria-hidden', 'true');
      button.append(dot, doc.createTextNode(body.name.ja));
      const mapState = visibility.get(body.id);
      if (mapState?.reason) button.title = message(mapState.reason);
      item.append(button);
      return item;
    });
    if (!items.length) {
      const item = doc.createElement('li');
      item.textContent = message(state.centerBodyId === 'sun' ? 'noVisibleBodies' : 'noVisibleBodiesAtCenter');
      items.push(item);
    }
    const focused = doc.activeElement?.dataset.legendBody;
    element('legend').replaceChildren(...items);
    if (focused) [...element('legend').querySelectorAll('button')]
      .find((button) => button.dataset.legendBody === focused)?.focus({ preventScroll: true });
  }

  function renderDetails() {
    const body = state.models.find((model) => model.id === state.selectedBodyId);
    if (!body) return;
    const actual = state.distanceMode === 'actual';
    const probe = body.type === 'spacecraft';
    const geometry = actual || probe;
    const available = body.available !== false;
    const metadata = body.spacecraftMetadata;
    const intervals = metadata?.validIntervals?.length ? metadata.validIntervals
      : metadata?.validPeriod ? [metadata.validPeriod] : [];
    const centerName = state.data.bodies.find((entry) => entry.id === state.centerBodyId).name.ja;
    element('details-heading').textContent = `${body.name.ja}の詳細 · ${message(state.distanceMode)}`;
    const grid = doc.createElement('dl');
    grid.className = 'body-details-grid';
    const number = (value, digits = 4) => Number.isFinite(value)
      ? new Intl.NumberFormat('ja-JP', { maximumFractionDigits: digits }).format(value) : '—';
    const distance = (value) => Number.isFinite(value) ? formatDistance(value) : '—';
    const km = (value) => Number.isFinite(value) ? `${number(value, 3)} km` : '—';
    const au = (value) => Number.isFinite(value) ? `${number(value, 8)} AU` : '—';
    const tdb = (jd) => {
      const date = new Date((jd - 2440587.5) * 86400000);
      return Number.isFinite(jd) && Number.isFinite(date.getTime()) ? `${date.toISOString().replace('Z', '')} TDB` : '—';
    };
    const qualityText = metadata?.quality ? message(metadata.quality)
      : [...new Set((metadata?.validIntervals ?? []).map(item => message(item.quality)))].join(' / ') || message('unknown');
    const fields = [
      ['name', '天体名', `${body.name.ja} / ${body.name.en}`, body.id],
      ['type', '分類', message(body.type), body.type],
      ...(probe ? [
        ['representativeDimensionKm', '代表寸法（球形の直径ではありません）', Number.isFinite(body.representativeDimensionKm) ? `${number(body.representativeDimensionKm * 1000)} m` : '未確認', body.representativeDimensionKm],
        ['representativeDimensionDefinition', '代表寸法の採用定義', metadata?.representativeDimensionDefinition ?? '未確認', metadata?.representativeDimensionDefinition],
        ['modelRepresentativeDimensionM', '代表寸法の模型換算値', Number.isFinite(body.modelRepresentativeDimensionM) ? formatDimension(body.modelRepresentativeDimensionM) : '未確認', body.modelRepresentativeDimensionM],
      ] : [
        ['diameterKm', '実際の直径（採用値）', `${number(body.diameterKm)} km`, body.diameterKm],
        ['semiMajorAxisAu', '平均モデルの採用軌道長半径', body.semiMajorAxisAu == null ? '該当なし' : au(body.semiMajorAxisAu), body.semiMajorAxisAu],
        ['modelDiameterM', '模型直径', Number.isFinite(body.modelDiameterM) ? formatDimension(body.modelDiameterM) : '—', body.modelDiameterM],
      ]),
      ['modelDistanceM', geometry ? '三次元距離の模型換算値' : '太陽からの模型距離', distance(body.modelDistanceM), body.modelDistanceM],
      ...(geometry ? [
        ['centerBodyId', '起点天体', centerName, state.centerBodyId],
        ['geometricDistanceKm', `${probe && !actual ? '共通基準日時' : '指定日時'}の三次元幾何学距離`, km(body.geometricDistanceKm), body.geometricDistanceKm],
        ['geometricDistanceAu', '三次元距離（AU）', au(body.geometricDistanceAu), body.geometricDistanceAu],
        ...(probe && !actual ? [['referenceEpochJdTdb', '共通基準日時（指定日時に依存しません）', tdb(body.referenceEpochJdTdb), body.referenceEpochJdTdb]]
          : [['dateUtc', '計算対象日時（UTC）', body.dateUtc ?? state.dateUtc, body.dateUtc ?? state.dateUtc]]),
        ['projectedDistanceKm', '平面への投影距離', km(body.projectedDistanceKm), body.projectedDistanceKm],
        ['modelProjectedDistanceM', '投影距離の模型換算値', distance(body.modelProjectedDistanceM), body.modelProjectedDistanceM],
        ['relativeZKm', '起点からのZ相対位置（符号付き）', km(body.relativeZKm), body.relativeZKm],
        ['modelZOffsetM', 'Z相対位置の模型換算値', Number.isFinite(body.modelZOffsetM) ? `${body.modelZOffsetM < 0 ? '−' : body.modelZOffsetM > 0 ? '+' : ''}${distance(Math.abs(body.modelZOffsetM))}` : '—', body.modelZOffsetM],
        ['mapDistanceM', '地図配置に使う距離', distance(body.mapDistanceM), body.mapDistanceM],
        ['mapBearingDeg', '実配置の地図方位', !available ? '—' : body.mapBearingDeg == null ? '未定義（投影距離0）' : `${number(body.mapBearingDeg, 3)}°`, body.mapBearingDeg],
        ['frame', '座標系・中心', `J2000平均黄道座標 · ${centerName}中心 · AU`, body.frame],
        ...['x', 'y', 'z'].map(axis => [`vector${axis.toUpperCase()}Au`, `${axis} 座標（AU）`, au(body.vectorAu?.[axis]), body.vectorAu?.[axis]]),
      ] : [['meanDistanceKm', '採用距離の実寸値', km(body.meanDistanceKm), body.meanDistanceKm]]),
      ['lightTravelTimeS', `光到達時間（${geometry ? '幾何学距離' : '採用距離'}・片道）`, Number.isFinite(body.lightTravelTimeS) ? formatDuration(body.lightTravelTimeS) : '—', body.lightTravelTimeS],
      ...(probe ? [
        ['positionJdTdb', '位置データの対象時刻', tdb(body.positionJdTdb), body.positionJdTdb],
        ['validIntervals', 'データ有効区間（両端を含む）', intervals.map(item => `${tdb(item.startJdTdb)} ～ ${tdb(item.endJdTdb)}`).join(' / ') || 'データなし', ''],
        ['quality', '軌道品質（通信状態とは別）', qualityText, metadata?.quality],
        ['qualityNote', '軌道品質の根拠・制約', metadata?.qualityNote ?? ([...new Set((metadata?.validIntervals ?? []).map(item => item.qualityNote).filter(Boolean))].join(' / ') || '未確認'), ''],
        ['communication', '通信状態の確認記録（計算対象日時の状態ではありません）', message(metadata?.communication?.status ?? 'unknown'), metadata?.communication?.status],
        ['communicationAsOf', '通信情報の確認日時', metadata?.communication?.asOf ?? '未確認', metadata?.communication?.asOf],
        ['communicationReportedAt', '通信・運用情報の資料日付', metadata?.communication?.reportedAt ?? '資料に日付なし', metadata?.communication?.reportedAt],
        ['retrievedAt', '軌道データの取得日時', metadata?.retrievedAt ?? 'データなし', metadata?.retrievedAt],
        ['dataVersion', '配布セット版 / 個別リビジョン', `${spacecraftStore?.manifest?.dataVersion ?? '—'} / ${metadata?.revision ?? metadata?.dataVersion ?? '—'}`, metadata?.revision ?? metadata?.dataVersion],
      ] : []),
    ];
    for (const [key, label, text, value] of fields) {
      const group = doc.createElement('div');
      const term = doc.createElement('dt'); term.textContent = label;
      const description = doc.createElement('dd');
      description.dataset.detailField = key;
      description.dataset.value = value == null ? '' : String(value);
      description.textContent = text;
      group.append(term, description); grid.append(group);
    }
    const note = doc.createElement('p'); note.className = 'body-detail-note';
    note.textContent = `${!available ? `${message(body.unavailableReason ?? body.reason)} ` : ''}${probe ? '探査機は静的な軌道データを補間した位置で、実測された現在位置や平均公転距離ではありません。通信情報は確認時点の記録です。' : actual ? '指定日時の幾何学的位置を計算しています。光行時間・光行差の補正なし。' : '軌道長半径による固定モデルです。指定日時の実距離ではありません。'} 光到達時間は三次元距離/cの換算で、実際の光行時間補正は含みません。投影面は起点を通りJ2000平均黄道XY平面に平行で、Zの正は黄道北側です。アイコンは視認用です。${metadata?.communication?.note ?? ''} ${body.notes ?? ''}`;
    if (actual) note.textContent += ' ' + message('timeApproximation');
    const sources = doc.createElement('p'); sources.className = 'detail-sources';
    sources.append(doc.createTextNode('出典: '));
    for (const id of new Set([body.diameterSourceId, body.semiMajorAxisSourceId].filter(Boolean))) {
      const source = state.data.sources.find((entry) => entry.id === id);
      if (!source) continue;
      const link = doc.createElement('a'); link.href = source.url; link.textContent = source.title ?? source.id;
      sources.append(link);
    }
    if (actual && !probe) {
      const link = doc.createElement('a');
      link.href = 'https://github.com/cosinekitty/astronomy/tree/v2.1.19/source/js';
      link.textContent = `指定日時の座標: Astronomy Engine ${ASTRONOMY_ENGINE_VERSION}`;
      sources.append(link);
    }
    if (probe) {
      const qualitySources = [...new Set([metadata?.qualitySource, ...intervals.map(item => item.qualitySource)].filter(Boolean))];
      for (const [label, url] of [['軌道データ: NASA/JPL Horizons', metadata?.source?.url], ...qualitySources.map(url => ['軌道品質の根拠', url]), ['通信情報の出典', metadata?.communication?.source], ['代表寸法の出典', metadata?.representativeDimensionSource]]) {
        if (typeof url !== 'string' || !/^https:\/\//.test(url)) continue;
        const link = doc.createElement('a'); link.href = url; link.textContent = label; sources.append(link);
      }
    }
    element('body-details').replaceChildren(grid, note, sources);
  }

  function renderInformation() { renderModelContext(); renderList(); renderLegend(); renderDetails(); }

  function selectBody(id) {
    if (!state.models.some((body) => body.id === id)) return;
    state.selectedBodyId = id;
    element('body-detail-panel').open = true;
    render();
  }

  function render({ recenter = false, models = null } = {}) {
    try { state.models = models ?? calculateModels(); }
    catch (error) { astronomyError(error); return; }
    const withAvailability = statuses => new Map(state.models.map(body => [body.id, body.available === false
      ? { visible: false, reason: body.unavailableReason ?? body.reason }
      : statuses.get(body.id) ?? { visible: false, reason: state.visibleBodies.has(body.id) ? 'map_unavailable' : 'user_hidden' }]));
    visibility = withAvailability(new Map());
    // 地図の成否より先に計算値を表示し、地図例外が一覧更新を妨げないようにする。
    renderInformation();
    if (map) {
      try {
        visibility = withAvailability(map.updateModel({ origin: state.origin, bodies: state.models.filter(body => body.available !== false), recenter,
          displayMode: state.displayMode, bearingDeg: state.bearingDeg,
          centerBodyId: state.centerBodyId,
          visibleBodies: state.visibleBodies, selectedBodyId: state.selectedBodyId }));
        // 再描画成功時は描画エラーのみを解除し、タイル障害は維持する。
        renderFailed = [...visibility.values()].some((item) => item.reason === 'render_failed');
        refreshMapStatus();
      } catch (error) {
        console.error('[Solar System Scaler] map update failed', error, error.stack);
        renderFailed = true;
        refreshMapStatus();
        visibility = withAvailability(new Map(state.models.map((body) => [body.id, { visible: false, reason: state.visibleBodies.has(body.id) ? 'render_failed' : 'user_hidden' }])));
      }
      renderInformation();
    }
  }

  function setScale(value, { sync = true, unit = 'm' } = {}) {
    try {
      const diameter = parseSunDiameter(value, unit);
      let models;
      try { models = calculateModels({ diameter }); }
      catch (error) { astronomyError(error); return false; }
      state.sunDiameterM = diameter;
      fieldError('scale-error', ['sun-diameter']);
      if (sync) syncScaleInputs();
      else {
        element('scale-slider').value = Math.log10(state.sunDiameterM);
        element('scale-slider').setAttribute('aria-valuetext', `${state.sunDiameterM}メートル`);
      }
      render({ models });
      return true;
    } catch (error) {
      fieldError('scale-error', ['sun-diameter'], error.message);
      return false;
    }
  }

  function setPicking(value) {
    picking = value;
    element('pick-origin').setAttribute('aria-pressed', String(value));
    try { map?.setPickMode(value); }
    catch (error) {
      console.error('[Solar System Scaler] map picking update failed', error, error.stack);
      renderFailed = true;
      refreshMapStatus();
    }
  }

  function setOrigin(origin) {
    try {
      const next = parseOrigin(origin.lat, normalizeLongitude(origin.lng));
      state.origin = next;
      geoRequestId += 1;
      element('use-location').disabled = false;
      element('latitude').value = Number(next.lat.toFixed(6));
      element('longitude').value = Number(next.lng.toFixed(6));
      element('origin-readout').textContent = `緯度 ${next.lat.toFixed(6)}° · 経度 ${next.lng.toFixed(6)}°`;
      fieldError('coordinate-error', ['latitude', 'longitude']);
      setPicking(false);
      render({ recenter: true });
      status('originUpdated');
      return true;
    } catch (error) {
      fieldError('coordinate-error', ['latitude', 'longitude'], error.message);
      return false;
    }
  }

  const on = (id, type, callback) => element(id).addEventListener(type, callback, { signal: events.signal });
  on('distance-mode', 'change', () => setConfiguration({ distanceMode: element('distance-mode').value }));
  on('center-body', 'change', () => setConfiguration({ centerBodyId: element('center-body').value }));
  on('datetime-form', 'submit', (event) => { event.preventDefault(); applyDateInputs(); });
  on('observation-date', 'change', applyDateInputs);
  on('observation-time', 'change', applyDateInputs);
  on('use-current-time', 'click', () => setDate(new Date(Math.floor(now().getTime() / 1000) * 1000)));
  on('display-mode', 'change', () => setConfiguration({ displayMode: element('display-mode').value }));
  function setRotation(value, sync = false) {
    try {
      const rotationDeg = parseRotation(value);
      let models;
      try { models = calculateModels({ rotationDeg }); }
      catch (error) { astronomyError(error); return; }
      state.rotationDeg = rotationDeg;
      fieldError('rotation-error', ['rotation-angle']);
      if (sync) element('rotation-angle').value = rotationDeg;
      element('rotation-slider').value = rotationDeg;
      element('rotation-slider').setAttribute('aria-valuetext', `${rotationDeg}度`);
      render({ models });
    } catch (error) { fieldError('rotation-error', ['rotation-angle'], error.message); }
  }
  on('rotation-angle', 'input', () => setRotation(element('rotation-angle').value));
  on('rotation-slider', 'input', () => setRotation(element('rotation-slider').value, true));
  on('reset-rotation', 'click', () => setRotation(0, true));
  function setBearing(value, sync = false) {
    try {
      state.bearingDeg = parseBearing(value);
      fieldError('bearing-error', ['line-bearing']);
      if (sync) element('line-bearing').value = state.bearingDeg;
      element('bearing-slider').value = state.bearingDeg;
      element('bearing-slider').setAttribute('aria-valuetext', `${state.bearingDeg}度`);
      render();
    } catch (error) { fieldError('bearing-error', ['line-bearing'], error.message); }
  }
  on('line-bearing', 'input', () => setBearing(element('line-bearing').value));
  on('bearing-slider', 'input', () => setBearing(element('bearing-slider').value, true));
  on('select-all', 'click', () => { state.visibleBodies = new Set(state.models.map((body) => body.id)); render(); });
  on('clear-all', 'click', () => { state.visibleBodies.clear(); render(); });
  on('body-list', 'change', (event) => {
    const id = event.target.dataset.bodyVisible;
    if (!state.models.some((body) => body.id === id)) return;
    if (event.target.checked) state.visibleBodies.add(id);
    else state.visibleBodies.delete(id);
    render();
  });
  on('body-list', 'click', (event) => {
    const button = event.target.closest('[data-select-body]');
    if (button) selectBody(button.dataset.selectBody);
  });
  on('legend', 'click', (event) => {
    const button = event.target.closest('[data-legend-body]');
    if (button) selectBody(button.dataset.legendBody);
  });
  on('fit-visible', 'click', () => {
    try { if (!map?.fitVisible()) status('fitFailed'); }
    catch (error) {
      console.error('[Solar System Scaler] map fit failed', error, error.stack);
      status('fitFailed');
    }
  });
  on('sun-diameter', 'input', () => setScale(element('sun-diameter').value, { sync: false, unit: element('diameter-unit').value }));
  on('sun-diameter', 'change', () => {
    if (!element('scale-error').hidden) return;
    syncScaleInputs();
  });
  on('diameter-unit', 'change', () => { syncScaleInputs(); fieldError('scale-error', ['sun-diameter']); });
  on('scale-slider', 'input', () => setScale(10 ** Number(element('scale-slider').value)));
  root.querySelectorAll('[data-diameter]').forEach((button) => button.addEventListener('click', () => setScale(button.dataset.diameter), { signal: events.signal }));
  on('coordinate-form', 'submit', (event) => {
    event.preventDefault();
    try { setOrigin(parseOrigin(element('latitude').value, element('longitude').value)); }
    catch (error) { fieldError('coordinate-error', ['latitude', 'longitude'], error.message); }
  });
  on('pick-origin', 'click', () => { setPicking(!picking); status(picking ? 'pickOn' : 'pickOff'); });
  on('use-map-center', 'click', () => {
    try {
      const center = map?.getCenter();
      if (center) setOrigin(center);
      else status('noMapCenter');
    } catch { status('noMapCenter'); }
  });
  on('use-location', 'click', () => {
    if (!geolocation || !globalThis.isSecureContext) { status('geoUnsupported'); return; }
    status('locating');
    element('use-location').disabled = true;
    const requestId = ++geoRequestId;
    const fail = (error) => {
      if (destroyed || requestId !== geoRequestId) return;
      element('use-location').disabled = false;
      status(({ 1: 'geoDenied', 2: 'geoUnavailable', 3: 'geoTimeout' })[error?.code] ?? 'geoUnavailable');
    };
    try {
      geolocation.getCurrentPosition((position) => {
        if (destroyed || requestId !== geoRequestId) return;
        element('use-location').disabled = false;
        if (!setOrigin({ lat: position.coords.latitude, lng: position.coords.longitude })) status('geoUnavailable');
      }, fail, { enableHighAccuracy: false, timeout: 10000, maximumAge: 0 });
    } catch { fail({ code: 2 }); }
  });

  try {
    state.data = await loadData();
    if (destroyed) return null;
    state.visibleBodies = new Set(state.data.bodies.filter(body => body.type !== 'satellite' && body.type !== 'spacecraft').map((body) => body.id));
    root.querySelectorAll('input, select, button').forEach((control) => { control.disabled = false; });
    element('data-status').textContent = '';
    element('data-version').textContent = `天体データ: ${state.data.dataVersion}`;
    element('astronomy-version').textContent = `天文計算: Astronomy Engine ${ASTRONOMY_ENGINE_VERSION} · J2000平均黄道座標（AU）`;
    element('date-range').textContent = message('dateRange');
    const sources = state.data.sources.map((source) => {
      const item = doc.createElement('li');
      const link = doc.createElement('a');
      link.href = source.url;
      link.textContent = source.title ?? source.name ?? source.id;
      item.append(link);
      return item;
    });
    element('data-sources').replaceChildren(...sources);
    mapStatus('tilesLoading');
    try {
      map = mapFactory({
        element: element('map'),
        onOriginPick: setOrigin,
        onBodySelect: selectBody,
        onTileStatus: (value) => {
          const failed = value === 'error' || value?.status === 'error';
          tileStatusKey = failed ? 'tilesError' : 'tilesReady';
          refreshMapStatus();
        },
        onError: (reason) => {
          if (reason === 'map_unavailable') mapAvailable = false;
          else renderFailed = true;
          refreshMapStatus();
        },
        onRenderStatus: (statuses) => {
          // 世界のコピーへの移動等、地図内部で再描画した結果も一覧へ反映する。
          visibility = new Map(state.models.map(body => [body.id, body.available === false
            ? { visible: false, reason: body.unavailableReason ?? body.reason }
            : statuses.get(body.id) ?? { visible: false, reason: 'user_hidden' }]));
          renderFailed = [...statuses.values()].some((item) => item.reason === 'render_failed');
          refreshMapStatus();
          renderInformation();
        },
      });
    } catch (error) {
      console.error('[Solar System Scaler] map controller initialization failed', error, error.stack);
      mapAvailable = false;
      refreshMapStatus();
    }
    if (!map || !mapAvailable) {
      element('pick-origin').disabled = true;
      element('use-map-center').disabled = true;
      element('fit-visible').disabled = true;
    }
    syncScaleInputs();
    syncDateInputs();
    render({ recenter: true });
    // 惑星の初期描画後に独立して読み込む。1機の失敗で基礎機能を停止しない。
    element('spacecraft-status').textContent = '探査機データを読み込んでいます…';
    try { spacecraftStore = await loadSpacecraft(); }
    catch (error) {
      console.error('[Solar System Scaler] spacecraft loading failed', error, error.stack);
      spacecraftStore = createUnavailableSpacecraftData(error);
    }
    if (destroyed) return null;
    if (spacecraftStore) {
      const entries = [...spacecraftStore.entries.values()];
      const loaded = entries.filter(entry => entry.dataset && !entry.error).length;
      element('spacecraft-status').textContent = `探査機データ: ${loaded} / ${entries.length}機を読み込みました。`;
      element('spacecraft-version').textContent = `探査機データセット: ${spacecraftStore.manifest?.dataVersion ?? '読込失敗'}`;
      const reference = spacecraftStore.referenceEpochJdTdb;
      const referenceDate = new Date((reference - 2440587.5) * 86400000);
      element('spacecraft-reference').textContent = Number.isFinite(reference) && Number.isFinite(referenceDate.getTime())
        ? `平均モデルの探査機は共通基準 ${referenceDate.toISOString().replace('Z', ' TDB')} の距離です。指定日時では変わりません。`
        : '探査機の共通基準日時を読み込めません。';
      render();
    } else element('spacecraft-status').textContent = '';
  } catch (error) {
    console.error('[Solar System Scaler] application data initialization failed', error, error.stack);
    element('data-status').textContent = message(error.message === 'dataInvalid' ? 'dataInvalid' : 'dataLoad');
    mapStatus('dataLoad', true);
  }

  return {
    getState: () => ({ origin: { ...state.origin }, sunDiameterM: state.sunDiameterM,
      displayMode: state.displayMode, bearingDeg: state.bearingDeg,
      distanceMode: state.distanceMode, dateUtc: state.dateUtc,
      centerBodyId: state.centerBodyId, rotationDeg: state.rotationDeg,
      visibleBodies: [...state.visibleBodies], selectedBodyId: state.selectedBodyId,
      models: state.models.map((body) => ({ ...body })) }),
    destroy: () => { destroyed = true; geoRequestId += 1; events.abort(); map?.destroy(); },
  };
}

const root = globalThis.document?.querySelector('[data-solar-app]');
if (root) createApp({ root });
