# 42GRAM Indexer（Cloudflare Workers 版）

Anchor V4（CAW NAME TEST・testCAW）の記録を 42 Chain から読み、D1 にためて、
42GRAM の画面にスナップショットを渡します。パソコンの `compare-server.mjs` の Indexer と
同じ読み方（`../src/sync-core.mjs`）で、同じ答えを出します（`validator/e2e/anvil-v4.mjs` の 9 で確認）。
秘密鍵は持たず、取引も送りません。Workers Paid が必要です。

- `GET  /api/names-v4/snapshot`：スナップショット
- `GET  /api/names-v4/idgram-state`：スナップショット・設定・名前（tokenURI）。全部入り。CAWGRAM と、idgram-view より前の画面が読む
- `GET  /api/names-v4/idgram-view?view=…`：画面 1 ページ分（2026-12-06、`src/page-views.mjs`）。42GRAM と 42Channel はこれを読む。新しい順に 30 件ずつ（`limit` で増やす）。`view` は home・account・post・search・posts（ブックマーク）・follows・notifications・none・board（42Channel のトピック一覧、50 件ずつ）・topic（トピック 1 つ）。❤・ReCAW・返信・👎・フォロワーの数は Indexer が数えて付ける。`write=<CAW NAME>` を付けると、書き込みの確かめに使う履歴（連番・前の記録）も同じブロックで付く。ホームは `feed=following` で自分とフォロー中の人の分だけ。`bells=<番号>@<押した時刻>,…`（ベル、ブラウザーに保存）を付けると、フォロー中のその人たちの、押したあとの新しい投稿（返信は除く）と 42Channel に立てたトピック（コメントは除く）が通知と未読の数に入る（2026-12-06）。Worker は、置かれたスナップショットを 1 回だけ読んで索引を作り、次に同期が置き直すまで使い回す
- `POST /api/names-v4/sync`：いますぐ新しいブロックを読む（`ALLOWED_ORIGINS` のページだけ）
- `POST /api/names-v4/chain`：試験のコントラクトについての読み取りだけを RPC に渡す（同上）
- `GET  /health`：どこまで読んだか
- `GET  /v1/media/<写真のCIDのバイト列>`：その写真を載せている生きている投稿・削除された投稿の数（写真サーバーが、削除された投稿の写真を消してよいか確かめるため）。この Indexer の設定で作ったデータベースからだけ答えます

Cron が1分ごとに新しいブロックを読みます（最初は数分かけて、置いたブロックから追いつきます）。
同時に読むのは1つだけです（D1 のロック）。D1 の決まり（1回の処理で 1,000 文まで、1つの値は 2 MB まで）
に合わせて、取引とスナップショットは分けて保存し、取引は1回だけ保存します。

## 置き方（本人の PowerShell）

```powershell
npx wrangler@4.158.0 d1 create idgram-indexer   # 出てきた database_id を wrangler.toml に書く
npx wrangler@4.158.0 deploy                     # dist/worker.mjs（npm run build で作ったもの）をそのまま置く
```

## テスト（本人の PowerShell）

`npm test` は Miniflare（パソコンの中の Cloudflare）で動きます。共通の部品（`shared/bound-envelope.mjs`）が
リポジトリのいちばん上の `node_modules` の ethers を使うので、最初に一度だけ、いちばん上で `npm install` をします
（ビルドはこれがなくても通ります。2026-12-05、テストネットで確かめた）。

```powershell
cd <このリポジトリのフォルダー>
npm install
cd indexer\worker
npm test
```
