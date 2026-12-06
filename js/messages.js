// Phase 1は日本語。文言を集約し、Phase 4の日英切替へ引き継ぐ。
export const messages = Object.freeze({
  scaleRange: '太陽の模型直径は0.01～100m（1～10,000cm）で入力してください。',
  invalidNumber: '空欄や文字列を避け、有限の数値を入力してください。',
  invalidUnit: '単位を選び直してください。',
  coordinateRange: '緯度は−90～90°、経度は−180～180°で入力してください。',
  originUpdated: '起点を変更しました。',
  pickOn: '地図をクリックすると起点を変更できます。もう一度ボタンを押すと解除します。',
  pickOff: '地図クリック指定を解除しました。',
  locating: '現在地を取得しています…',
  geoDenied: '位置情報の利用が許可されませんでした。他の方法で起点を指定できます。',
  geoUnavailable: '現在地を取得できませんでした。他の方法で起点を指定してください。',
  geoTimeout: '現在地の取得がタイムアウトしました。他の方法で起点を指定できます。',
  geoUnsupported: 'この環境では現在地取得を利用できません。座標入力などをご利用ください。',
  dataLoad: '天体データを読み込めませんでした。ローカルHTTPサーバーで開き、再読み込みしてください。',
  dataInvalid: '天体データの形式が正しくないため、計算できません。',
  mapUnavailable: '地図を初期化できませんでした。計算と一覧は利用できます。',
  mapRender: '地図の描画に失敗しました。計算と一覧は維持しています。',
  tilesError: '地図タイルを取得できません。計算と一覧は利用できます。通信状況をご確認ください。',
  tilesReady: 'OpenStreetMapを表示しています。',
  tilesLoading: 'OpenStreetMapの地図タイルを読み込んでいます…',
  origin: '起点',
  shown: '表示',
  hidden: '非表示',
  loading: 'データを読み込んでいます…',
  sourceTitle: '天体データの出典',
  noMapCenter: '地図の中心を取得できません。座標入力をご利用ください。',
  invalid_origin: '起点の座標が不正なため地図に表示できません。',
  outside_mercator: '起点がWeb Mercatorの表示可能緯度を超えています。',
  invalid_radius: '円の半径が不正なため地図に表示できません。',
  circle_outside_mercator: 'この円は安全に描画できる緯度範囲を超えます。',
  map_unavailable: '地図を利用できません。計算値は維持しています。',
  render_failed: '円の描画に失敗しました。計算値は維持しています。',
});

export function message(key) {
  return messages[key] ?? messages.mapRender;
}
