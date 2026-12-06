# Solar System Scaler 基本設計書

- 版: 1.0（初版・設計案）
- 作成日: 2026-12-06
- 関連: [要件定義書](requirements.md)、[開発計画書](development-plan.md)

## 1. アーキテクチャ
GitHub Pages → HTML/CSS/JavaScript → ブラウザ内計算・Leaflet描画。地図タイルのみ外部サービスから取得する。惑星位置はAstronomy Engine、探査機位置はJPL Horizons由来の事前取得JSONを利用する。ブラウザからHorizonsへ直接問い合わせる構成は採らない。データ取得方法・条件は実装時に公式仕様で確認する。

## 2. ディレクトリ構成
```text
solar-system-scaler/
├── index.html
├── css/style.css
├── js/
│   ├── app.js          # 状態・イベント・描画制御
│   ├── map.js          # Leaflet・地図レイヤー・測地座標
│   ├── scaler.js       # 縮尺・単位・光到達時間
│   ├── astronomy.js    # 天体位置・座標系変換
│   ├── spacecraft.js   # 探査機JSON読込・補間
│   ├── share.js        # URL生成・復元・検証
│   └── i18n.js         # 日英翻訳
├── data/bodies.json
├── data/spacecraft.json
├── lib/                # バージョン固定した外部ライブラリ・ライセンス
├── images/
├── tests/index.html    # ブラウザで実行できる単体テスト
├── docs/
├── README.md
└── THIRD-PARTY-NOTICES.md
```
相対パスを使用し、GitHub Pagesのリポジトリ配下でも動作させる。ES Modulesを採用し、開発時はVSCodeのローカルHTTPサーバー等を利用する（file://直開きは保証しない）。

## 3. 画面設計
ヘッダーに名称・言語・ヘルプ。PCは左側設定パネル、右側地図。スマートフォンは設定を折りたたみ、地図と距離一覧を縦配置する。

| 項目 | UI・動作 |
|---|---|
| 起点 | 地図クリック指定モード、現在地ボタン、座標表示 |
| 縮尺 | 数値入力と単位選択（cm/m）、プリセット10cm/1m/10m |
| 中心 | 太陽/地球 |
| 距離 | 平均/実距離、実距離時に日時入力 |
| 描画 | 同心円/直線/実配置 |
| 方位 | 0～359°、直線方位または実配置の回転 |
| 対象 | 天体・探査機のチェックボックス |
| 地図 | OSM/地理院標準/航空写真、全体表示ボタン |
| 詳細 | ポップアップおよび距離一覧、出典・基準時刻 |
| 共有 | URL生成・コピー、座標共有の注意 |

## 4. 状態管理
単一の状態オブジェクトをapp.jsで管理する。設定変更→検証→座標計算→描画→一覧更新の順序とする。地図の表示中心と天体の起点は独立させ、地図をパンしても起点を変更しない。

```js
const state = {
  origin: { lat: 43.0618, lng: 141.3545 },
  sunDiameterM: 1,
  center: 'sun', distanceMode: 'mean', displayMode: 'rings',
  date: new Date().toISOString(), rotationDeg: 90,
  basemap: 'osm', lang: 'ja', visibleBodies: []
};
```
visibleBodiesは初期化時に既定の対象IDを格納する。平均距離と地球起点/実配置の非対応組合せは実距離へ切り替える。

## 5. 縮尺・天文計算
定数（初版採用値）: 太陽直径1,392,700km、1AU=149,597,870.7km、光速299,792.458km/s。太陽直径は採用した近似値であり、出典とともに明示する。

```text
模型距離(m) = 実距離(km) / 太陽直径(km) × 模型太陽直径(m)
模型直径(m) = 天体直径(km) / 太陽直径(km) × 模型太陽直径(m)
光到達時間(s) = 実距離(km) / 光速(km/s)
```
平均距離モードは軌道長半径を使用し、月は太陽起点の平均距離モデルでは非表示（地球からの平均距離は詳細情報として表示可能）。探査機は別扱いで基準日時の実距離のみ表示する。

実距離モードでは全対象の幾何学的位置を同一日時・太陽中心・J2000平均黄道座標系・AUに統一する。Astronomy EngineのHelioVector等が返す赤道座標は、採用バージョンの公式APIで黄道座標へ変換する。地球中心ベクトルは対象の太陽中心ベクトルから地球のベクトルを減算する。観測視位置や光行差補正済み座標と混在させない。

```text
r = body - center
3D距離 = sqrt(x²+y²+z²)
黄道面投影距離 = sqrt(x²+y²)
方位角 = atan2(y,x) を度に変換 + 回転角
```
初期方位の定義は黄道+x方向を地図の北とする。回転は時計回り。地図の方位は地球上の配置用であり実際の空の方位ではない。同心円と直線は3D距離を使用し、実配置は黄道面投影距離を使用する。詳細欄に両距離を表示する。

## 6. 地図座標変換
起点緯度経度、模型距離m、方位角から球面上の到達点を求める。地球半径R=6,371,000mとする近似モデルを初版で採用する。

```text
δ = distanceM / R
lat2 = asin(sin(lat1)cos(δ) + cos(lat1)sin(δ)cos(θ))
lng2 = lng1 + atan2(sin(θ)sin(δ)cos(lat1), cos(δ)-sin(lat1)sin(lat2))
```
角度は計算時ラジアン。経度は-180～180°へ正規化する。同心円はLeaflet Circleのm単位半径を利用する。高緯度・日付変更線・広域表示の投影歪みを検証し、地図範囲を超える場合は警告する。地図の距離は教育用近似であり測量用途には使用しない。

## 7. データ設計
### bodies.json
```json
{"schemaVersion":1,"bodies":[{"id":"earth","name":{"ja":"地球","en":"Earth"},"type":"planet","diameterKm":12742,"semiMajorAxisAu":1,"sourceId":"source-id"}]}
```
実データでは採用値の出典・取得日を管理する。太陽・衛星・探査機など該当しない軌道長半径はnullとする。

### spacecraft.json
```json
{"schemaVersion":1,"frame":"ECLIPJ2000","center":"sun","unit":"AU","timeScale":"TDB","source":"JPL Horizons","retrievedAt":null,"objects":[]}
```
objectsにはid、Horizons対象識別子、validFrom、validTo、samples（JD TDBとx/y/z）、データ品質・推定情報を持つ。上記は構造例であり実軌道データではない。時刻変換はUTCとTDBを区別し、近似を用いる場合は誤差を文書化する。

サンプル間は線形補間。日単位を初期候補とし、期間と刻みは取得可能性および中間時刻の検証結果から決定する。範囲外の外挿は禁止。通信終了機は推定軌道と表示する。データ欠落は対象単位で処理し、他天体の表示を継続する。

## 8. URL共有
例: `?v=1&lat=43.0618&lng=141.3545&sun=1&center=sun&distance=actual&mode=rings&date=2026-12-06T00%3A00%3A00Z&rotation=90&lang=ja&map=osm&bodies=earth,mars`
URLSearchParamsを使用し、許容値・範囲・日時・天体IDを検証。不正値は既定値へ戻し通知する。共有ボタンは現在の設定を明示的にURLへ反映する。現在地は自動送信・永続保存しない（地図タイル通信と明示的共有は別）。

## 9. 外部サービス・障害対応
- Leaflet: https://leafletjs.com/
- Astronomy Engine: https://github.com/cosinekitty/astronomy
- JPL Horizons: https://ssd-api.jpl.nasa.gov/doc/horizons.html
- OSMタイル方針: https://operations.osmfoundation.org/policies/tiles/
- 地理院タイル: https://maps.gsi.go.jp/development/ichiran.html
- GitHub Pages: https://docs.github.com/pages

リンクは実装時の確認先。最新の利用規約・API仕様・ライセンスは本設計書では未検証。タイル大量取得・事前キャッシュを行わず、出典表示を維持する。外部ライブラリはバージョン固定し、ライセンス文を同梱する。JSON読込・タイル取得・位置情報拒否を個別に処理する。

## 10. テスト設計
- 太陽1m時の地球約107.4m、木星約559m、海王星約3.23km。縮尺2倍で全距離2倍。
- 中心天体の距離0、太陽–地球距離の中心切替対称性、投影距離≦3D距離。
- 指定日時の惑星座標をHorizons等の独立参照値と比較（目標: 距離相対誤差0.1%以下、近距離は絶対誤差も評価）。
- 探査機補間は中間時刻の独立データと比較し、目標誤差を模型距離1m以内（太陽1m基準）とする。達成不能なら刻み見直しまたは精度明示。
- 方位0/90/180/270°、日付変更線、入力境界、URL復元、地図エラー、モバイル表示、言語切替を確認。
