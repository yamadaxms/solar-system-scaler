// Leaflet 1.9.4による地図表示。計算・一覧の処理には依存しない。
import { destinationPoint } from './geodesy.js';

export const WEB_MERCATOR_MAX_LAT = 85.0511287798;
export const LEAFLET_EARTH_RADIUS_M = 6371000;
const DEG_PER_RAD = 180 / Math.PI;
const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

export function normalizeLongitude(longitude) {
  if (!Number.isFinite(longitude)) return NaN;
  return ((longitude + 180) % 360 + 360) % 360 - 180;
}

// 保存値と、日付変更線を跨いで連続描画する経度を分ける。
export function unwrapLongitude(longitude, referenceLongitude) {
  const normalized = normalizeLongitude(longitude);
  return normalized + 360 * Math.round((referenceLongitude - normalized) / 360);
}

function validOrigin(origin) {
  return origin && Number.isFinite(origin.lat) && Number.isFinite(origin.lng)
    && Math.abs(origin.lat) <= 90 && Math.abs(origin.lng) <= 180;
}

// これはCircleの描画安全性判定であり、WGS84楕円体の目的地点計算ではない。
export function assessCircleVisibility(origin, radiusM) {
  if (!validOrigin(origin)) return { visible: false, reason: 'invalid_origin' };
  if (!Number.isFinite(radiusM) || radiusM < 0) {
    return { visible: false, reason: 'invalid_radius' };
  }
  if (Math.abs(origin.lat) > WEB_MERCATOR_MAX_LAT) {
    return { visible: false, reason: 'outside_mercator' };
  }
  const angularRadius = radiusM / LEAFLET_EARTH_RADIUS_M;
  const latitudeReach = angularRadius * DEG_PER_RAD;
  // 円全体が投影内に収まる場合だけ描画する。恣意的な距離上限は設けない。
  if (Math.abs(origin.lat) + latitudeReach > WEB_MERCATOR_MAX_LAT) {
    return { visible: false, reason: 'circle_outside_mercator' };
  }
  const ratio = Math.sin(angularRadius) / Math.cos(origin.lat / DEG_PER_RAD);
  const longitudeReach = Math.asin(Math.min(1, Math.max(-1, ratio))) * DEG_PER_RAD;
  const longitude = normalizeLongitude(origin.lng);
  return {
    visible: true,
    reason: null,
    bounds: [
      [origin.lat - latitudeReach, longitude - longitudeReach],
      [origin.lat + latitudeReach, longitude + longitudeReach],
    ],
  };
}

export function createMapController({
  element,
  onOriginPick = () => {},
  onTileStatus = () => {},
  onError = () => {},
  onRenderStatus = () => {},
  onBodySelect = () => {},
  tilesEnabled = true,
  leaflet = globalThis.L,
} = {}) {
  let map = null;
  let circles = null;
  let originMarker = null;
  let pickMode = false;
  let firstView = true;
  let lastOrigin = null;
  let lastModel = null;
  let lastDrawingLongitude = null;
  let destroyed = false;
  let tileHadError = false;
  let failedTiles = new Set();
  let tileLayer = null;
  let rendering = false;
  let scaleControl = null;
  let lastRenderSucceeded = false;

  const notifyError = (reason, error) => {
    console.error(`[Solar System Scaler] ${reason}`, error, error?.stack);
    onError(reason, error);
  };

  // 位置情報・ユーザー入力に由来する文字列をHTMLへ挿入しない。
  const onMapClick = (event) => {
    if (!pickMode || !event.latlng) return;
    onOriginPick({ lat: event.latlng.lat, lng: normalizeLongitude(event.latlng.lng) });
  };

  const onMoveEnd = () => {
    if (!lastOrigin || !map || destroyed || firstView || rendering || !validOrigin(lastOrigin)) return;
    // 世界のコピーへパンした場合も起点の保存値は変えず、描画だけを移す。
    const nextLongitude = unwrapLongitude(lastOrigin.lng, map.getCenter().lng);
    if (nextLongitude === lastDrawingLongitude) return;
    const statuses = render({ ...lastModel, recenter: false, moving: true });
    onRenderStatus(statuses);
  };

  try {
    if (!leaflet || !element) throw new Error('map_unavailable');
    map = leaflet.map(element, {
      crs: leaflet.CRS.EPSG3857,
      minZoom: 2,
      maxZoom: 19,
      keyboard: true,
      zoomControl: true,
      attributionControl: true,
      worldCopyJump: false,
    });
    // 未初期化のmapへベクター層を登録すると、初回load時にSVG rendererより
    // group内の円が先に描画され得る。view設定が済むまでmapへ追加しない。
    circles = leaflet.layerGroup();
    map.on('click', onMapClick);
    map.on('moveend', onMoveEnd);
    if (tilesEnabled) {
      tileLayer = leaflet.tileLayer(OSM_TILE_URL, {
        attribution: OSM_ATTRIBUTION,
        minZoom: 2,
        maxZoom: 19,
        crossOrigin: false,
      });
      tileLayer.on('loading', () => { failedTiles = new Set(); });
      tileLayer.on('tileerror', (event) => {
        failedTiles.add(event.tile);
        tileHadError = true;
        onTileStatus('error');
      });
      tileLayer.on('load', () => {
        if (failedTiles.size === 0) {
          tileHadError = false;
          onTileStatus('ready');
        } else if (tileHadError) {
          onTileStatus('error');
        }
      });
    } else {
      // 統合テストではタイルを一切取得せず、帰属とベクターだけを確認する。
      map.attributionControl.addAttribution(OSM_ATTRIBUTION);
    }
  } catch (error) {
    if (map) {
      try { map.remove(); }
      catch (cleanupError) { console.error('[Solar System Scaler] map initialization cleanup failed', cleanupError, cleanupError.stack); }
    }
    map = null;
    notifyError('map_unavailable', error);
  }

  function bodyGeometry(origin, body, displayMode, bearingDeg) {
    const drawingDistanceM = displayMode === 'actual'
      ? body.mapDistanceM ?? body.modelDistanceM : body.modelDistanceM;
    const drawingBearingDeg = displayMode === 'actual'
      ? body.mapBearingDeg ?? 0 : displayMode === 'line' ? bearingDeg : 0;
    let assessment;
    if (displayMode === 'line' || displayMode === 'actual') {
      if (!validOrigin(origin)) return { visible: false, reason: 'invalid_origin' };
      if (!Number.isFinite(drawingDistanceM) || drawingDistanceM < 0) {
        return { visible: false, reason: 'invalid_radius' };
      }
      if (Math.abs(origin.lat) > WEB_MERCATOR_MAX_LAT) return { visible: false, reason: 'outside_mercator' };
      assessment = { visible: true, reason: null };
    } else {
      assessment = assessCircleVisibility(origin, drawingDistanceM);
    }
    if (!assessment.visible) return assessment;
    try {
      // 円はLeafletの球面近似、アイコンの位置は両方式ともWGS84楕円体。
      const point = destinationPoint(origin, drawingDistanceM, drawingBearingDeg);
      if (!validOrigin(point)) throw new Error(`Invalid destination for ${body.id}`);
      if (Math.abs(point.lat) > WEB_MERCATOR_MAX_LAT) {
        return { visible: false, reason: 'destination_outside_mercator' };
      }
      return { ...assessment, point };
    } catch (error) {
      console.error(`[Solar System Scaler] destination_failed: ${body.id}`, error, error?.stack);
      return { visible: false, reason: 'destination_failed' };
    }
  }

  function createBodyMarker(body, position, selected) {
    const doc = element.ownerDocument;
    const content = doc.createElement('div');
    const dot = doc.createElement('span');
    dot.className = 'body-icon-dot';
    dot.style.backgroundColor = body.color;
    dot.setAttribute('aria-hidden', 'true');
    const label = doc.createElement('span');
    label.className = 'body-icon-label';
    label.textContent = body.name.ja;
    content.append(dot, label);
    const marker = leaflet.marker(position, {
      icon: leaflet.divIcon({
        className: `body-map-icon${selected ? ' is-selected' : ''}`,
        html: content,
        iconSize: [14, 14],
        iconAnchor: [7, 7],
      }),
      title: body.name.ja,
      alt: body.name.ja,
      keyboard: true,
      autoPanOnFocus: false,
      bubblingMouseEvents: false,
      zIndexOffset: selected ? 1000 : 0,
    });
    marker.on('click', () => onBodySelect(body.id));
    marker.addTo(circles);
    const markerElement = marker.getElement();
    markerElement.dataset.bodyId = body.id;
    markerElement.setAttribute('aria-pressed', String(selected));
    // Leafletのkeyboardはフォーカスを可能にするが、popupなしの選択は自前で結ぶ。
    markerElement.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      onBodySelect(body.id);
    });
    return markerElement;
  }

  function render({ origin, bodies, recenter = false, moving = false, fit = false,
    displayMode = 'rings', bearingDeg = 0, visibleBodies, selectedBodyId = null, centerBodyId = 'sun' }) {
    const statuses = new Map();
    const geometry = new Map();
    const visibleIds = visibleBodies == null ? null : new Set(visibleBodies);
    lastRenderSucceeded = false;
    if (!moving) {
      lastOrigin = origin;
      lastModel = { origin, bodies, displayMode, bearingDeg, visibleBodies: visibleIds, selectedBodyId, centerBodyId };
    }
    for (const body of bodies) {
      const status = visibleIds && !visibleIds.has(body.id)
        ? { visible: false, reason: 'user_hidden' }
        : bodyGeometry(origin, body, displayMode, bearingDeg);
      geometry.set(body.id, status);
      statuses.set(body.id, { visible: status.visible, reason: status.reason });
    }
    if (!map || destroyed) {
      for (const body of bodies) {
        if (statuses.get(body.id).reason !== 'user_hidden') statuses.set(body.id, { visible: false, reason: 'map_unavailable' });
      }
      return statuses;
    }
    rendering = true;
    const focusedMarker = element.ownerDocument.activeElement?.closest?.('.body-map-icon');
    const focusedBodyId = focusedMarker && element.contains(focusedMarker) ? focusedMarker.dataset.bodyId : null;
    try {
      circles.clearLayers();
      if (originMarker) {
        map.removeLayer(originMarker);
        originMarker = null;
      }
      if (!validOrigin(origin) || Math.abs(origin.lat) > WEB_MERCATOR_MAX_LAT) return statuses;
      const viewLongitude = firstView ? origin.lng : map.getCenter().lng;
      const drawingLongitude = unwrapLongitude(origin.lng, viewLongitude);
      const center = [origin.lat, drawingLongitude];
      const visibleBounds = [center];
      for (const body of bodies) {
        const status = statuses.get(body.id);
        if (!status.visible) continue;
        const assessment = geometry.get(body.id);
        if (assessment.bounds) {
          const shift = drawingLongitude - normalizeLongitude(origin.lng);
          visibleBounds.push(
            [assessment.bounds[0][0], assessment.bounds[0][1] + shift],
            [assessment.bounds[1][0], assessment.bounds[1][1] + shift],
          );
        }
        visibleBounds.push([assessment.point.lat, unwrapLongitude(assessment.point.lng, drawingLongitude)]);
      }
      // 中心・zoom・描画領域を確定してから、SVGを使う層を追加する。
      if (element.clientWidth <= 0 || element.clientHeight <= 0) {
        throw new Error('Map container must have a positive width and height');
      }
      if (firstView) {
        // 未load時のinvalidateSizeはサイズキャッシュを更新しないため、まず
        // 有効なviewを作り、サイズを再取得してから初期範囲へ合わせる。
        map.setView(center, 13, { animate: false });
        map.invalidateSize({ pan: false });
        map.fitBounds(visibleBounds, { padding: [40, 40], maxZoom: 16, animate: false });
      } else {
        map.invalidateSize({ pan: false });
        if (fit) map.fitBounds(visibleBounds, { padding: [40, 40], maxZoom: 16, animate: false });
        else if (recenter) map.panTo(center, { animate: false });
      }
      // 初期viewの調整中に不要なタイル取得・load待ち登録を発生させない。
      if (tileLayer && !map.hasLayer(tileLayer)) tileLayer.addTo(map);
      if (!map.hasLayer(circles)) circles.addTo(map);
      if (!scaleControl) {
        // Leaflet標準スケールは地図中央の概略値で、測地計算の検証には使わない。
        scaleControl = leaflet.control.scale({ metric: true, imperial: false, position: 'bottomleft' });
        scaleControl.addTo(map);
      }
      // addToが失敗してもcleanup用の参照を保持する。
      const centerBody = bodies.find((body) => body.id === centerBodyId);
      originMarker = leaflet.circleMarker(center, {
        radius: 7,
        color: '#fff8d6',
        weight: 2,
        fillColor: centerBody?.color ?? '#ffca54',
        fillOpacity: 1,
        interactive: false,
        className: 'origin-marker',
      });
      originMarker.addTo(map);
      const originElement = originMarker.getElement();
      if (originElement) {
        originElement.dataset.centerBodyId = centerBodyId;
        originElement.setAttribute('role', 'img');
        originElement.setAttribute('aria-label', `${centerBody?.name.ja ?? centerBodyId}の基準位置`);
      }
      for (const body of bodies) {
        if (!statuses.get(body.id).visible) continue;
        const selected = body.id === selectedBodyId;
        if (displayMode === 'rings' && body.modelDistanceM > 0) {
          leaflet.circle(center, {
            radius: body.modelDistanceM,
            color: body.color,
            weight: selected ? 3.5 : 1.7,
            opacity: selected ? 1 : 0.85,
            fill: false,
            interactive: true,
            bubblingMouseEvents: false,
            className: selected ? 'body-circle is-selected' : 'body-circle',
          }).on('click', () => onBodySelect(body.id)).addTo(circles);
        }
        const point = geometry.get(body.id).point;
        const markerElement = createBodyMarker(body, [point.lat, unwrapLongitude(point.lng, drawingLongitude)], selected);
        // Enterで詳細を選択して同期再描画されても、地図内のフォーカスを維持する。
        if (body.id === focusedBodyId) markerElement.focus({ preventScroll: true });
      }
      // view設定もベクター描画も成功した場合だけ初回完了とする。
      firstView = false;
      lastDrawingLongitude = drawingLongitude;
      lastRenderSucceeded = true;
    } catch (error) {
      // 部分的な描画を残して、一覧の非表示状態と食い違わせない。
      try {
        circles.clearLayers();
        if (originMarker) map.removeLayer(originMarker);
        originMarker = null;
      } catch (cleanupError) {
        console.error('[Solar System Scaler] map render cleanup failed', cleanupError, cleanupError.stack);
      }
      // 全解除中も基準位置の描画は行うため、全体の失敗を必ず画面へ伝える。
      // 対象ごとのON/OFF状態自体は画面制御側のvisibleBodiesに保持される。
      for (const body of bodies) statuses.set(body.id, { visible: false, reason: 'render_failed' });
      notifyError('render_failed', error);
    } finally {
      rendering = false;
    }
    return statuses;
  }

  return {
    updateModel(model) {
      return render(model);
    },
    fitVisible() {
      if (!map || destroyed || !lastModel) return false;
      const statuses = render({ ...lastModel, fit: true, moving: true });
      onRenderStatus(statuses);
      return lastRenderSucceeded;
    },
    setPickMode(enabled) {
      pickMode = Boolean(enabled);
      if (element) element.classList.toggle('is-picking', pickMode);
    },
    getCenter() {
      if (!map || destroyed || firstView) return null;
      const center = map.getCenter();
      return { lat: center.lat, lng: normalizeLongitude(center.lng) };
    },
    destroy() {
      destroyed = true;
      if (map) {
        map.off('click', onMapClick);
        map.off('moveend', onMoveEnd);
        map.remove();
        map = null;
      }
    },
  };
}
