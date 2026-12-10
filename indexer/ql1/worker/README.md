# CAWGRAM の QL1 読み取り（Cloudflare Workers 版）

QL1（チェーン 766）にある CAW のコミュニティ移植版の記録を読み、D1 にためて、
CAWGRAM の画面にタイムラインを渡します。秘密鍵は持たず、取引も送りません。Workers Paid が必要です。

- `GET /api/ql1/status`：どこまで読んだか、いくつ持っているか
- `GET /api/ql1/feed?before=<seq>&limit=<1-50>&name=<名前>`：タイムライン（新しい順）
- `GET /api/ql1/post/<seq>`：投稿と返信
- `GET /api/ql1/name/<名前 または 番号>`：名前のフォロー数・フォロワー数・投稿数
- `GET /api/ql1/search?q=<ことば>`：本文と名前で探す
- `GET /health`

読み方は `../src/`（`decode.mjs`・`sync.mjs`・`d1-store.mjs`）にあります。

- 1 分ごとに Cron が新しいブロックを読みます。最初は 2025-04-30 のブロック 5,170,681 から追いつきます（数分）。
- 正本はチェーンです。RPC は履歴をすべて持つノード（アーカイブ）が必要です。
  `evm-rpc-ql1.mschihuahua.org` は約 1 週間分しか持たず、古い範囲には「何もない」と答えるので使えません。
  読むたびに、チェーン 766 であること・CawActions のコードが変わっていないこと・最初の取引が読めることを確かめます。
- 契約が受け付けた操作（`ActionProcessed` の印があるもの）だけを数えます。
- いいね・ReCAW は、契約と同じく「相手（作者）＋cawId」で投稿に結びつけます。
  最初のアプリ（〜2026-02）のいいねは毎回ちがう cawId を使っていて、どの投稿も指さないので、どの投稿の数にも入りません。
- 返信は CAW Social アプリの決まり（本文の最後の行の `[caw:reply:…]`）で読みます。

読み方は、コミュニティのサイト「CAW SocialFi（QL1）」（MIT、
github.com/QL1-Infinite42-Guppy-Histoire/caw-social-ql1）の解析を参考にし、記録された実際の取引すべて（2026-11-15 時点）で確かめました。

## 試す

```sh
cd indexer && npm run test:ql1          # 記録した QL1 の履歴（test/fixtures）で
cd indexer/ql1/worker && npm ci && npm test   # Worker として（Miniflare: ローカル D1 + Cron）
```

## 置き方（本人の PowerShell）

```powershell
cd indexer\ql1\worker
npx wrangler@4.158.0 d1 create cawgram-ql1   # 出てきた database_id を wrangler.toml に書く
npx wrangler@4.158.0 deploy                  # dist/worker.mjs（npm run build で作ったもの）をそのまま置く
```

読み取りが止まったとき（`/api/ql1/status` の `status` が `HALTED`）は、`haltedCode` が理由です
（`CONTRACT_CHANGED`：CawActions のコードが変わった、`WRONG_CHAIN`：別のチェーン）。
原因を確かめてから、次で再開します。

```powershell
npx wrangler@4.158.0 d1 execute cawgram-ql1 --remote --command "UPDATE ql1_meta SET v='READY' WHERE k='status'"
```
