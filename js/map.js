// Leaflet 1.9.4によるPhase 1の地図表示。計算・一覧の処理には依存しない。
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
  tilesEnabled = true,
  leaflet = globalThis.L,
} = {}) {
  let map = null;
  let circles = null;
  let originMarker = null;
  let pickMode = false;
  let firstView = true;
  let lastOrigin = null;
  let lastBodies = [];
  let lastDrawingLongitude = null;
  let destroyed = false;
  let tileHadError = false;
  let failedTiles = new Set();
  let tileLayer = null;
  let rendering = false;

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
    const statuses = render({ origin: lastOrigin, bodies: lastBodies, recenter: false, moving: true });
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

  function render({ origin, bodies, recenter = false, moving = false }) {
    const statuses = new Map();
    if (!moving) {
      lastOrigin = origin;
      lastBodies = bodies;
    }
    for (const body of bodies) {
      const status = assessCircleVisibility(origin, body.modelDistanceM);
      statuses.set(body.id, { visible: status.visible, reason: status.reason });
    }
    if (!map || destroyed) {
      for (const body of bodies) statuses.set(body.id, { visible: false, reason: 'map_unavailable' });
      return statuses;
    }
    rendering = true;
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
      const visibleBounds = [];
      for (const body of bodies) {
        const status = statuses.get(body.id);
        if (!status.visible || body.modelDistanceM === 0) continue;
        const assessment = assessCircleVisibility(origin, body.modelDistanceM);
        const shift = drawingLongitude - normalizeLongitude(origin.lng);
        visibleBounds.push(
          [assessment.bounds[0][0], assessment.bounds[0][1] + shift],
          [assessment.bounds[1][0], assessment.bounds[1][1] + shift],
        );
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
        // 初期表示の範囲だけを合わせる。Phase 2の全体表示UIは追加しない。
        if (visibleBounds.length) map.fitBounds(visibleBounds, { padding: [24, 24], maxZoom: 16, animate: false });
      } else {
        map.invalidateSize({ pan: false });
        if (recenter) map.panTo(center, { animate: false });
      }
      // 初期viewの調整中に不要なタイル取得・load待ち登録を発生させない。
      if (tileLayer && !map.hasLayer(tileLayer)) tileLayer.addTo(map);
      if (!map.hasLayer(circles)) circles.addTo(map);
      // addToが失敗してもcleanup用の参照を保持する。
      originMarker = leaflet.circleMarker(center, {
        radius: 7,
        color: '#fff8d6',
        weight: 2,
        fillColor: '#ffca54',
        fillOpacity: 1,
        interactive: false,
        className: 'origin-marker',
      });
      originMarker.addTo(map);
      for (const body of bodies) {
        if (!statuses.get(body.id).visible || body.modelDistanceM === 0) continue;
        leaflet.circle(center, {
          radius: body.modelDistanceM,
          color: body.color,
          weight: 1.7,
          opacity: 0.85,
          fill: false,
          interactive: false,
        }).addTo(circles);
      }
      // view設定もベクター描画も成功した場合だけ初回完了とする。
      firstView = false;
      lastDrawingLongitude = drawingLongitude;
    } catch (error) {
      // 部分的な描画を残して、一覧の非表示状態と食い違わせない。
      try {
        circles.clearLayers();
        if (originMarker) map.removeLayer(originMarker);
        originMarker = null;
      } catch (cleanupError) {
        console.error('[Solar System Scaler] map render cleanup failed', cleanupError, cleanupError.stack);
      }
      for (const body of bodies) statuses.set(body.id, { visible: false, reason: 'render_failed' });
      notifyError('render_failed', error);
    } finally {
      rendering = false;
    }
    return statuses;
  }

  return {
    updateModel({ origin, bodies, recenter = false }) {
      return render({ origin, bodies, recenter });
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
