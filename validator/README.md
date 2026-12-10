# 42GRAM バリデーター（Anchor V3 / V4）

**状態:** 実験版 / 未監査 / **未デプロイ**。使い捨ての試験用チェーン（Anvil）と、
Cloudflare のローカル版（Miniflare）で確認済みです。

使う人は投稿に**署名するだけ**です。バリデーターがその署名を受け取り、
いくつかまとめて `CAWDBPAnchorV3.publishEvents` に送ります。ガス代（42）は
バリデーターのウォレットが払います（caw.is と同じ向き）。

```
画面（署名だけ） → POST /v1/events → バリデーター（確認して順番待ちへ）
                                      ↓ 数秒ごと（Cloudflare は Cron）
                         publishEvents（まとめて1回の取引） → チェーン → Indexer
```

## 受け付ける前に確かめること

- 署名・本文・形式（Indexer と同じ `decodeSignedEnvelope` を使用）
- 許可した名前 NFT か、チェーン ID と Anchor の住所が合っているか
- 署名した人が、いまその名前の持ち主か（コントラクトの `checkEvent`）
- 期限まで 2 分以上あるか
- 同じ名前で待っている記録があれば、その続き（sequence と前の記録）になっているか
- 1つの名前で待てるのは 5 件まで、1日 300 件まで

## 送るときの安全策

- 送る前に取引を記録し、nonce で「送れたか」を判断します。二重に送りません。
- 前の取引が決着するまで、次の取引は送りません（取引は常に1つだけ）。
- 1日に使う 42 の上限（`DAILY_LIMIT_42`）と、ウォレットの残高を毎回確認します。
- 持ち主が「自分で送る」で先に記録していたら、送らずに「記録済み」にします。
- 名前が売られた場合は、コントラクトが飛ばします（skipped）。その続きの記録は送りません。
- バッチの大きさは件数だけでは決めません。送る前に、候補バッチを1件ずつ足しながら
  その正確な引数で `publishEvents` のガスを見積もり（`eth_estimateGas`、送り役自身の
  アカウントから）、見積りが安全目標を超える手前でバッチを閉じます。安全目標は
  既定で 9,000,000 ガス（チェーン 421018 のブロック上限 10,000,000 に対する余裕分。
  チェーンからブロック上限が読める場合はその 90% がこれより小さければそちらを使い、
  設定 `batchGasTarget` で上書きできます）。残りは次の送信回に回します。
  `MAX_BATCH`（最大50件）は件数の上限として別に効きます。
  1件だけで見積りが目標を超える記録は、無限に待ち続けず `failed`
  （理由 `EVENT_TOO_LARGE`）にしてログに残し、残りの順番待ちは送ります。

## Anchor V4（CAW の支払いとチップ、testCAW で試験中）

設定に `"ANCHOR_VERSION": "4"` を書くと、Anchor V4 用に動きます。V4 では、使う人の
名前に預けた CAW から caw.is と同じ枚数（投稿 5,000 など）が引かれ、署名に書いたチップが
バリデーターの名前に入ります。設計は「42GRAM 操作の CAW とチップ 設計書」にあります。

| 設定 | 中身 |
|---|---|
| `ANCHOR_VERSION` | `4` |
| `VALIDATOR_TOKEN_ID` | バリデーターのウォレットが持つ名前の番号。チップはこの名前に入ります |
| `VALIDATOR_COLLECTION` | その名前のコレクション（省略すると `COLLECTIONS` の最初） |
| `MIN_TIP_42` | 1件あたりのチップの最低額を 42 で（例 `0.0005`） |
| `TIP_PER_KB_42` | 本文（body）が `TIP_FREE_BODY_BYTES` を超えたとき、1,024 バイトごとに足すチップを 42 で（省略すると 0。本番 `0.0001`） |
| `TIP_FREE_BODY_BYTES` | 最低チップだけで受け付ける本文の大きさ（バイト、省略すると 2048） |
| `CAW_PER_42` | 1 42 が何 CAW か（例 `21000000`）。この2つの掛け算で、チップの最低額（CAW）が決まります |

- チップが最低額より少ない記録は受け付けません（`TIP_TOO_LOW`）。最低額は `GET /v1/health` の `minTipCaw` に出ます。
- 受け付けるときと送る前に、同じ名前で待っている記録と一緒に `publishEvents` を試しに実行し（送信はしない）、
  コントラクトが飛ばすもの（残高不足 `LOW_CAW_BALANCE`、順番違い `SEQUENCE_MISMATCH` など）は送らずに戻します。
  飛ばされる記録のためにガス代を払うことはありません。
- 前の記録を持ち主が「自分で送る」で送っている間、その続きは戻さずに待ちます。

## API

| | |
|---|---|
| `POST /v1/events` | `{"envelope":"0x…"}`。202 = 順番待ちに入った、200 = 受付済み |
| `GET /v1/events/<commitment>` | `queued` / `sending` / `committed` / `skipped` / `rejected` / `expired` / `failed` |
| `GET /v1/health` | バリデーターのウォレットの住所、待っている件数、今日使った 42 |

エラーは `{"error":"NOT_OWNER"}` のような短いコードで返します（画面で日本語にします）。

## PC で動かす

```sh
cd validator
npm install --omit=dev
node src/server.mjs validator.names-v3.json   # 42 Chain の CAW NAME TEST（V3、2026-11-13 に置いたもの）
node src/server.mjs validator.names-v4.json   # 同じ名前の Anchor V4（CAW の支払い、testCAW。2026-11-14 に置いたもの）
```

V3 と V4 の送り役は同じウォレットを使うので、**同時に動かさないでください**（取引の順番がずれます）。
V4 の送り役の名前（チップの受け取り先）は @idgramsender（#5）で、`scripts/mint-name.mjs` でミントしました。

本番（42GRAM CAW Social、AnchorV4Bound／bound-v1）用の設定ひな形は
`validator.production.example.json` です。本番のコントラクトを置いたら、
`__PRODUCTION_...__` の値を実アドレス等に置き換えて使います。
`MAX_BATCH` は 50 件（コントラクトの上限）ですが、50件のバッチが1ブロックに
入るとは限りません（実測では50件でブロック上限を超えることがあります）。
そのため実際のバッチは上記の「見積もって分割する」方法で安全目標以内に収めます。
`SOFT_CAP_CAW_PER_NAME`（100,000,000 CAW）と `SOFT_CAP_CAW_TOTAL`（10,000,000,000 CAW、預け箱全体＝Anchor の `totalCaw()`。2026-12-06 に 100,000・10,000,000 から上げた）は
預入上限の目安（ソフト上限）です。画面（`web/src/deposit-guard.mjs`）が同じ値で確かめます。預入は画面から持ち主自身が送るもので、
バリデーターは通らないため、この値はバリデーターのコードでは読みません。
上限の運用（画面での案内と段階的な引き上げ）のための目安として置いてあります。
コントラクト自体に上限は無く、直接コントラクトへ預けることは止められません。

鍵は `indexer/real-post-trial/new-validator-wallet.mjs` が作ったファイル
（ホームフォルダーの `idgram-validator\validator-key.txt`）から読みます。別の場所なら
設定に `VALIDATOR_KEY_FILE` を書きます。設定ファイルに鍵そのものは書けません（書くと止まります）。
画面からは、このパソコンのサーバー（`names-v3-validator.json` の `http://127.0.0.1:8790`）経由で渡します。

Cloudflare の無料プランは、1回あたりの CPU 時間が 10ms です。受け付け1回で約 10ms
（最初の1回は約 60ms）かかるため、Cloudflare に置くときは Workers Paid（月 $5）が必要です。

## 鍵の控えと、貯まったチップ

- **送り役の鍵のファイルは、送り役のウォレットのただ一つの鍵です。** シークレットリカバリーフレーズはなく、
  Cloudflare に入れた鍵もあとから読み出せません。なくすと、送り役の名前（チップの受け取り先）と、そこに貯まった
  チップを二度と動かせません。作ったらすぐ、USB メモリなどネットにつながない場所に控えをコピーしてください
  （クラウド・メール・チャット・GitHub には置かない）。
- チップは、送り役の名前の預け箱に貯まります。引き出せるのは、その名前を持つ送り役のウォレットだけです
  （AnchorV4Bound の `withdraw` / `withdrawAll`）。引き出してあなたのウォレットに送るには：

  ```
  node scripts/withdraw-tips.mjs validator.rehearsal.json 0x（送り先の住所）          （全部）
  node scripts/withdraw-tips.mjs validator.rehearsal.json 0x（送り先の住所） 50000    （50,000 だけ）
  ```

  鍵は設定の `VALIDATOR_KEY_FILE` から読み、画面には出しません。内容を表示して「y」のときだけ、引き出しと送金の
  2回を送ります（手数料は送り役の 42）。送り役が取引を送っている途中なら送りません。途中で止まっても、もう一度
  実行すると残っている分だけを送ります（`e2e/withdraw-tips-anvil.mjs` で確かめています）。

## Cloudflare で動かす（Anchor V4、Workers Paid）

`wrangler.toml` は 42 Chain の Anchor V4（testCAW）用です。秘密鍵はファイルに書かず、
本人が Cloudflare に入れます。パソコンの送り役とは同じウォレットなので、**先にパソコンの送り役を止めます**。

```powershell
npm run build                                   # dist/worker.mjs（そのままアップロードする）
npx wrangler@4.158.0 login                      # ブラウザーで本人がログイン
npx wrangler@4.158.0 d1 create idgram-validator # 出てきた database_id を wrangler.toml に書く
npx wrangler@4.158.0 deploy
(Get-Content $HOME\idgram-validator\validator-key.txt) | npx wrangler@4.158.0 secret put VALIDATOR_PRIVATE_KEY
```

`https://idgram-validator.<アカウントのサブドメイン>.workers.dev/v1/health` で、ウォレットの住所と
`anchorVersion: 4` が見えれば動いています。パソコンの画面からは、`names-v4-validator.json` の
`url` をこの住所にすると、このパソコンのサーバー経由で Cloudflare の送り役に渡します。

Cron が1分ごとに動き、1回につき約50秒、数秒おきに送ります。リクエストごと・Cron の1回ごとに
チェーンへの接続を作り直します（Cloudflare では、ひとつのリクエストで始めた処理を別のリクエストで
続けられないため）。続けて持つものは、すべて D1 にあります。

## 試験

```sh
npm test                     # 単体テスト（偽のチェーン）
npm run build                # Worker を dist/worker.mjs にまとめる
node e2e/anvil.mjs           # Anvil 上で PC 版と Worker 版を通しで確認（forge build と anvil が必要）
```
