# 探査機の配布データと更新手順

## 取得・座標・有効期間

[NASA/JPL Horizons API](https://ssd-api.jpl.nasa.gov/doc/horizons.html)のVECTORSを開発時に順次取得する。[利用方針](https://ssd-api.jpl.nasa.gov/doc/)と[時刻・座標仕様](https://ssd.jpl.nasa.gov/horizons/manual.html)を参照。配信時は相対パスの静的JSONを読み込む。太陽中心500@10、ICRF基準のJ2000平均黄道、AU-Dの位置成分AU、TDB、VEC_CORR=NONE。見かけの位置や通信光行時間の補正は含まない。

全5機とも2020-01-01 00:00～2040-01-01 00:00 TDB、JD 2458849.5～2466154.5、両端を含み1日間隔で各7,306点。2040年末まではない。指定日時はアプリのUTC→TT推定を経てTDB≒TT（周期差最大約2ms）として比較する。2017年以降のTT−UTCは69.184秒固定。収録両端はアプリのUTC換算で2019-12-31 23:58:50.816と2039-12-31 23:58:50.816。秒単位のUIでは開始を23:58:51、終端を23:58:50までとして扱える。平均モデルは2026-01-01 00:00 TDB（JD 2461041.5）固定の太陽中心位置を地図にも使用する。

## 形式と版

[data/spacecraft/manifest.json](../data/spacecraft/manifest.json) の schemaVersion=1 が形式、dataVersion=horizons-2026-12-13-1 が配布セット、referenceEpochJdTdb が共通基準。spacecraft 配列の各 id・horizonsId・name・color・file・revision 等を個別JSONと照合する。現在の個別 revision は horizons-2026-12-13-metadata-1。旧 dataVersion=horizons-2026-12-09-1 の座標は原応答と一致。revision のない旧形式では個別 dataVersion を使用する。更新対象以外の revision は維持する。

個別JSONは request・source・retrievedAt（取得日時）・frame・center・unit・timeScale・stepDays・validPeriod・validIntervals・communication・代表寸法と出典等を保持。samples の各行は [JD TDB, x, y, z]。昇順かつ有限であることを検証し、二分探索で一致点を採用するか、同一有効区間内の隣接点間で各軸を時間比で線形補間する。欠落日の横断、区間外の補間・外挿は禁止。地球起点は同時刻の地球ベクトルを引く。読込・検証・補間で失敗した対象は理由を示し数値を未計算にする。他の対象は継続する。

## 通信・品質・代表寸法

2026-12-13の資料確認記録。通信は指定日時の推定やリアルタイム監視ではない。軌道品質は各JSONの validIntervals と[保存したHorizons資料](../tests/fixtures/horizons/)に基づく。Voyagerの過去の追跡情報と再調整、New Horizonsの予測区間、Pioneerの旧軌道の制約を区別する。代表寸法は機体の球直径ではない。

- **Voyager 1（-31）**　[通信 active](https://science.nasa.gov/blogs/voyager/2026/12/10/nasas-voyager-1-sending-data-to-earth-again/)。NASAの2026-12-10発表では12-08に工学データ送信を再開し、科学データ送信は停止中。これは資料確認時の記録で、指定日時の通信状態や現在のリアルタイム状態を表さない。 軌道は predicted。[高利得アンテナの径3.7mを代表寸法として採用。本体全体・ブーム展開時の最大寸法ではない。（3.7m）](https://science.nasa.gov/mission/voyager/spacecraft/)。
- **Voyager 2（-32）**　[通信 active](https://science.nasa.gov/mission/voyager/voyager-2/)。NASA公式ミッションページでActive / Extended Missionの掲載を確認。最新の個別通信日時は本資料では特定できない。指定日時の通信実績やリアルタイムの接続状態は不明。 軌道は predicted。[高利得アンテナの径3.7mを代表寸法として採用。本体全体・ブーム展開時の最大寸法ではない。（3.7m）](https://science.nasa.gov/mission/voyager/spacecraft/)。
- **Pioneer 10（-23）**　[通信 ended](https://science.nasa.gov/mission/pioneer-10/)。NASA公式資料の最終信号は2003-01-23。最終テレメトリ2002-04-27と区別する。これは確認時の通信終了記録で、指定された過去日時の状態を計算するものではない。 軌道は approximate。[高利得アンテナの径2.74mを代表寸法として採用。本体全体・ブーム展開時の最大寸法ではない。（2.74m）](https://ntrs.nasa.gov/api/citations/20190002224/downloads/20190002224.pdf)。
- **Pioneer 11（-24）**　[通信 ended](https://science.nasa.gov/mission/pioneer-11/)。NASA公式資料ではAmesの最終接触1995-09-30、その後の最終工学データ受信1995-11-24を区別している。確認時の通信終了記録で、指定日時の通信状態ではない。 軌道は approximate。[高利得アンテナの径2.74mを代表寸法として採用。本体全体・ブーム展開時の最大寸法ではない。（2.74m）](https://ntrs.nasa.gov/api/citations/20190002224/downloads/20190002224.pdf)。
- **New Horizons（-98）**　[通信 active](https://science.nasa.gov/missions/new-horizons/nasas-new-horizons-spacecraft-wakes-from-hibernation-in-good-health/)。NASAの2026-07-07発表で6月の休眠解除と状態ビーコンの受信を確認。資料日付時点の通信・運用報告であり、指定日時の状態やリアルタイムの接続状態は不明。 軌道は predicted。[Horizons付属ミッション資料に記載された幅約2.5mを代表寸法として採用。球形の直径やブームを含む最大寸法ではない。（2.5m）](https://ssd.jpl.nasa.gov/api/horizons.api?format=text&COMMAND=%27-98%27&MAKE_EPHEM=%27NO%27)。

## 補間の独立検証

期間初期・中期・末期の日内1/4・1/2・3/4点、曲率の大きい区間、New Horizonsの軌道接続付近を別途Horizonsに照会。[独立参照](../tests/fixtures/spacecraft-reference.json)と[成分差・各時刻の結果](../tests/fixtures/spacecraft-validation-summary.json)を保存した。各成分の最大絶対誤差とベクトル差ノルムの最大値は同一時刻とは限らない。

| 機体 | 点数 | X / Y / Z 最大差 km | 最大位置差 km | 太陽1m時 m | 太陽100m時 m |
|---|---:|---|---:|---:|---:|
| voyager-1 | 12 | 0.245307 / 0.444118 / 0.142051 | 0.465830162 | 3.347924e-07 | 3.347924e-05 |
| voyager-2 | 12 | 0.200356 / 0.511814 / 0.22024 | 0.589755652 | 4.238577e-07 | 4.238577e-05 |
| pioneer-10 | 12 | 0.194265 / 0.519599 / 0.0171399 | 0.538682682 | 3.871516e-07 | 3.871516e-05 |
| pioneer-11 | 12 | 0.210044 / 0.733982 / 0.127237 | 0.772627659 | 5.55288e-07 | 5.55288e-05 |
| new-horizons | 19 | 1816.31 / 3281.3 / 2858.36 | 4715.52409 | 0.00338905 | 0.338905 |

67/67点が太陽1mで1cm以下。最大はNew Horizonsの2021-10-01 00:01 TDB付近。有限の検証点で同じ元軌道の補間を評価した結果であり、全時刻や実機の位置精度を保証しない。

## 更新と復旧

リポジトリ直下でNode.js 24を使用。下記は別々の実行例。毎回未使用の版を指定し、初回は全5機を指定する。更新前に現在のmanifest・ファイル・原応答を保全し、更新用コピーで検証する。--cache は版ごとに別ディレクトリを用いる。

```sh
node tools/update-spacecraft-data.mjs --body voyager-1 --overwrite --data-version horizons-2026-12-21-1 --cache /tmp/solar-raw-1
node tools/update-spacecraft-data.mjs --body all --overwrite --data-version horizons-2026-12-21-2 --cache /tmp/solar-raw-2
node --test tests/spacecraft-updater-tests.mjs
node tools/validate-phase3c.mjs --spacecraft
```

更新ツールは .update-lock で多重更新を防ぎ、同一ファイルシステムの一時領域から版別ファイルをハードリンクで配置し、検証後にmanifestを最後にrenameする。旧ファイルは保持する。失敗時は現行manifestの参照先5件が読めることを確認する。中断時にロックが残った場合、他の更新がないことと参照先の整合性を確認してから残存ロックを退避し、未使用版で再試行する。公開後の復旧は保存した旧manifestと対応ファイルを一組で戻す。

検証はmanifestの現行ファイルと tests/fixtures/horizons-spacecraft/raw の原応答を照合する。元軌道が更新された場合は対応する原応答を保存し、旧参照と区別して tools/fetch-phase3c-reference.mjs で中間点を再取得する。既存キャッシュを再利用するため新規取得は旧資料を保全した別作業コピーで行い、参照版・対象期間・取得条件も確認する。現在の検証スクリプトは上記期間・日刻み専用。検証後に /tests/ とアプリで5/5読込・個別版・位置日時・境界・地図・品質・通信記録を確認する。配信は版別ファイルを先に用意し、manifestを最後に切り替える。
