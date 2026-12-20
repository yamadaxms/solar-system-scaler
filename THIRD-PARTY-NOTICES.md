# 外部ライブラリ・データの出典と利用条件

確認日: 2026-12-07。独自開発部分のライセンスは当面設定していません。以下の第三者のライセンス・利用条件は別途適用されます。

## Leaflet 1.9.4

- 著作権: Copyright (c) 2010-2023, Vladimir Agafonkin / Copyright (c) 2010-2011, CloudMade（正確な表記・条件は同梱原文を参照）。
- ライセンス: BSD-2-Clause。原文は[lib/leaflet-1.9.4/LICENSE](lib/leaflet-1.9.4/LICENSE)に同梱しています。
- [公式サイト](https://leafletjs.com/)、[1.9.4 API](https://leafletjs.com/reference-1.9.4.html)、[公式配布案内](https://leafletjs.com/download.html)。
- 配布元: JSは公式案内に掲載された[固定版配信](https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js)、CSS・画像は[公式1.9.4 release ZIP](https://github.com/Leaflet/Leaflet/releases/download/v1.9.4/leaflet.zip)。ソースマップと必要な画像も同梱します。
- アプリでの読み込みはローカル同梱ファイルです。実行時にCDNへ問い合わせません。

## OpenStreetMap

地図上に「© OpenStreetMap contributors」をリンク付きで表示します。地図データのライセンスについては[OpenStreetMap Copyright](https://www.openstreetmap.org/copyright)、標準タイルの配信条件は[Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/)を参照してください。

使用タイルは`https://tile.openstreetmap.org/{z}/{x}/{y}.png`です。帰属を隠さず、Referer送信と通常のHTTPキャッシュに従い、事前取得・大量取得・オフライン取得機能を設けません。自動テストはタイルを無効化・モックします。提供はbest effortであり、障害時にもアプリの計算と一覧を維持します。

## 天体データ（2026.12.06-1）

- [JPL Planetary Physical Parameters](https://ssd.jpl.nasa.gov/planets/phys_par.html): 惑星・冥王星のMean Radiusを2倍した直径。原資料の参照D: Archinal et al. (2018)。
- [JPL Approximate Positions of the Planets, Table 1](https://ssd.jpl.nasa.gov/planets/approx_pos.html): 8惑星のJ2000軌道長半径a0。地球の値はEM Bary（地球月系重心）由来です。
- [NASA Pluto Fact Sheet](https://nssdc.gsfc.nasa.gov/planetary/factsheet/plutofact.html): Pluto Mean Orbital Elements (J2000)の軌道長半径。
- [NASA Notes on the Fact Sheets](https://nssdc.gsfc.nasa.gov/planetary/factsheet/fact_notes.html): 平均軌道要素の定義。
- [NASA Sun Fact Sheet](https://nssdc.gsfc.nasa.gov/planetary/factsheet/sunfact.html): 半径695,700kmを2倍し、既決定の太陽直径1,391,400kmを採用。
- [JPL Astrodynamic Parameters](https://ssd.jpl.nasa.gov/astro_par.html): 1AUと光速の定義値。

配布JSONには数値と採用定義・単位・基準時点・取得日・出典を記録しています。軌道長半径は教育用平均モデルの固定代表値であり、現在の位置や厳密な距離の時間平均ではありません。数値を引用した出典を示すものであり、NASA/JPLによる本アプリの推奨・認証を意味しません。画像・ロゴを転載していません。

## Phase 2の測地計算と独立検証

本番の目的地点計算は`js/geodesy.js`の独立実装で、追加の実行時ライブラリはありません。[NGAのWGS84公式資料](https://earth-info.nga.mil/?action=wgs84&dir=wgs84)による長半径6,378,137m・扁平率1/298.257223563と、[NGSが公開するVincentyの測地計算法論文](https://www.ngs.noaa.gov/PUBS_LIB/inverse.pdf)のdirect法を参照しています。

独立検証には[GeographicLib Python 2.1](https://geographiclib.sourceforge.io/html/python/)（[MIT/X11ライセンス原文](https://github.com/geographiclib/geographiclib-python/blob/v2.1/LICENSE)）を開発時に使用し、生成した参照値と検証条件を`tests/fixtures/geodesy-reference.json`へ保持します。GeographicLibのライブラリ本体は本番へ同梱せず、ブラウザで読み込みません。視認用天体アイコンはHTML/CSSで描き、外部の画像素材は追加していません。Leafletの距離スケールは同梱Leafletの機能であり、WGS84測地精度を検証する参照値には使用しません。

## Astronomy Engine 2.1.19

- [公式v2.1.19](https://github.com/cosinekitty/astronomy/tree/v2.1.19)、[JavaScript API](https://github.com/cosinekitty/astronomy/tree/v2.1.19/source/js)。
- 著作権: Copyright (c) 2019-2023 Don Cross（正確な表記・条件は同梱原文を参照）。
- ライセンス: MIT。公式配布物`astronomy.browser.js`と[MITライセンス原文](lib/astronomy-engine-2.1.19/LICENSE)を`lib/astronomy-engine-2.1.19/`へ同梱します。独自コードのライセンスとは別に適用されます。
- Phase 3-Aで太陽・8惑星・冥王星の幾何学ベクトルを計算します。アプリ実行時はローカル配布物だけを読み込み、CDN・API・本番ビルドへ依存しません。
- 時刻系・座標系・対応期間・独立検証は[基本設計書](docs/basic-design.md)と[開発計画書](docs/development-plan.md)に記録します。元の軌道データや本アプリの研究・運用精度を保証するものではありません。

## JPL Horizonsの独立参照データと探査機データ

Phase 3-Aの精度検証用に[JPL Horizons API](https://ssd-api.jpl.nasa.gov/doc/horizons.html)から独立した幾何学ベクトルを開発時に取得し、対象本体199～999、太陽中心500@10、ECLIPTIC/J2000・ICRF、AU-D、無補正（NONE）、時刻系UTの条件・取得日時を`tests/fixtures/astronomy-reference.json`へ保持します。原応答は`tests/fixtures/horizons/`、再取得手順は`scripts/fetch-astronomy-reference.py`です。[公式マニュアル](https://ssd.jpl.nasa.gov/horizons/manual.html)と[API利用方針](https://ssd-api.jpl.nasa.gov/doc/)に従い、ブラウザからのAPI呼び出し・並列大量取得を行いません。出典表示はNASA/JPLによる本アプリの認証・推奨を意味しません。

Phase 3-Cは月の直径に[NASA Moon Fact Sheet](https://nssdc.gsfc.nasa.gov/planetary/factsheet/moonfact.html)、位置に同梱のAstronomy Engine 2.1.19（MIT）を使用します。月の検証値・探査機の位置と補間検証値はNASA/JPL Horizonsの幾何学ベクトルを加工したものです。[取得条件・機別のNASA/JPL資料](docs/spacecraft-data.md)と[月の検証条件](docs/moon-accuracy.md)を参照してください。データにライブラリのライセンスは適用しません。[JPLの利用方針](https://www.jpl.nasa.gov/jpl-image-use-policy/)と各資料の権利表示を確認し、再利用時には第三者の権利に留意してください。
