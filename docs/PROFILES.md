# 共有プロフィールとアイコン（画像・NFT）（Cloudflare Workers + D1）

**状態:** 実験版 / 未監査 / **未デプロイ**。`profiles/` の Worker と、ローカル（Anvil + Miniflare）での動作確認のみです。

表示名・自己紹介・アイコンは **SNS（42GRAM）側の情報**で、オンチェーンの CAWDBProtocol には入れません。
これまではこのブラウザーだけに保存していましたが、共有サービス（Cloudflare Workers + D1）に置くことで、ほかの人の画面にも表示されるようにしました。
公開デモ（`index.html`）は外部と通信しない作りのままなので、従来どおりブラウザー内だけのプロフィールです。

## しくみ

```
ブラウザー（local.html）
  ├─ 書く: ウォレットで EIP-712 署名（ガス代なし） → PUT /v1/profiles
  └─ 読む: GET /v1/profiles?accounts=… → 表示
Cloudflare Worker（profiles/src/worker.mjs）
  ├─ 署名・入力・時刻を確認し、チェーンの ownerOf で持ち主を確認して D1 に保存
  └─ 読むたびに ownerOf をもう一度確認（JSON-RPC の一括呼び出し1回）
```

- **書き込めるのは、アカウント（名前NFT）の今の持ち主だけ**です。署名した人＝`ownerOf` の結果、でなければ断ります。
- **持ち主が許可した投稿用の鍵も署名できます**（2026-12-06、`docs/DELEGATION.md`）。署名の中の owner は持ち主のアドレスのままで、署名した鍵がチェーンで許可されていて（`ANCHOR_ADDRESS` の Anchor の `delegationOf`）、期限内・取り消されていない・名前が移っていない・「プロフィール・固定・ブロック」（範囲のビット 12）があるときだけ受け取ります。プロフィール・固定・ブロックの 3 つとも同じです。そうでなければ `KEY_NOT_ALLOWED`（403）。`ANCHOR_ADDRESS` を設定していないところでは、今までどおり持ち主の署名だけです（それ以外は `INVALID_SIGNATURE`）。読み出しは変わりません（表示するのは、保存した owner が今も持ち主のあいだだけ）。
- **アイコンは「アップロードした画像」か「NFT」のどちらか**です（両方は不可）。
  - **画像**: 投稿の写真と同じ保存先（`POST /v1/media`）に預け、その CID を署名に入れます。画面では X と同じように正方形の範囲を選んでから送ります（512×512）。この Worker に預けた画像でなければ `AVATAR_IMAGE_NOT_FOUND` で断ります。
  - **NFT**: 同じチェーンの ERC-721 の「コントラクト＋トークンID」で指定します。保存時に、署名した人がそのNFTを持っていることと、画像を安全に表示できることを確かめます。画面では、**NFTのアイコンは角丸の四角、アップロードした画像は丸**で表示して見分けられるようにします。
- **ヘッダー画像**（アカウントのページのいちばん上の横長の写真、2026-11-22）: アイコンの画像と同じく `POST /v1/media` に預け、その CID を署名に入れます。画面では X と同じように横3：縦1の範囲を選んでから送ります（1500×500）。この Worker に預けた画像でなければ `HEADER_IMAGE_NOT_FOUND` で断ります。ヘッダーに使われている画像も、投稿の削除で保存先から外しません。
- **読むたびに持ち主を確認します**。
  - アイコンのNFTを手放すと、アイコンだけが外れます。
  - 名前NFTを譲渡すると、プロフィール全体が表示されなくなります。新しい持ち主はすぐに自分のプロフィールを書けます。前の持ち主の古い署名は戻せません。
  - チェーンに接続できないときは、確認できないまま表示せず、エラー（`RPC_UNAVAILABLE`）を返します。
- Worker は鍵を持たず、取引も送りません。

## 署名する内容（EIP-712）

- domain: `{ name: "IDGRAM Profile", version: "2", chainId: アカウントのチェーン }`
- `Profile(string account, address owner, string name, string bio, address avatarContract, uint256 avatarTokenId, string avatarImage, string headerImage, uint64 updatedAt)`
  - `account` は accountRef（`cawdbp:eip155:<chain>:<collection>:<tokenId>`、小文字・正規形のみ）
  - `avatarImage` はアップロードした画像の CID（CIDv1・base32）。画像でなければ空文字
  - NFTでなければ `avatarContract = 0x000…000`、`avatarTokenId = 0`。画像とNFTを同時には指定できません
  - `headerImage` はヘッダー画像の CID。なければ空文字（2026-11-22 に足した欄。足す前の署名は、新しく保存するときには受け付けません。domain は変えていません）
  - version 1（画像アイコンを足す前）の署名は、新しく保存するときには受け付けません。保存済みのプロフィールはそのまま表示されます
  - `updatedAt` は秒。サーバー時刻の前10分〜後2分のみ受け付け、前回より新しいものだけ保存します
- 形式の定義は `web/src/profile-schema.mjs` にあり、ブラウザーと Worker が同じものを使います。

## API

| メソッド | パス | 内容 |
| --- | --- | --- |
| GET | `/v1/profiles?accounts=<ref>,<ref>` | 最大25件。持ち主確認に通ったものだけ `{ profiles: { <ref>: { owner, name, bio, updatedAt, avatar } }, cards: { <ref>: { contract, tokenId, image } } }`（`cards` は下の「名前NFTの絵」） |
| PUT | `/v1/profiles` | `{ account, owner, name, bio, avatar: null \| { cid } \| { contract, tokenId }, updatedAt, signature }` |
| OPTIONS | `/v1/profiles` | CORS の事前確認 |
| POST | `/v1/media` | 投稿用の写真を預ける（本文は画像のバイト列そのまま）。`{ cid, mime, sizeBytes }` を返す。詳しくは [MEDIA.md](MEDIA.md) |
| GET / HEAD | `/v1/media/<cid>` | 預かった写真を表示する（R2 から返す。Pinata に預けた写真は IPFS ゲートウェイへ転送） |
| POST | `/v1/media/release` | `{ cids }`。削除された投稿だけに載っている写真を保存先から外す。詳しくは [MEDIA.md](MEDIA.md) |
| GET | `/v1/nfts?owner=<アドレス>` | そのウォレットが持っていて、アイコンに使える NFT（最大100件、名前NFTが先）。プロフィール編集の「持っているNFTから選ぶ」が使う |
| GET / HEAD | `/v1/nft-image/<コントラクト>/<トークンID>` | そのNFTの画像を Worker が取ってきて返す（PNG・JPEG・WebP・GIF、5MBまで） |
| GET | `/health` | 稼働確認 |

読み取りの `avatar` は `null`、`{ kind: "image", cid }`、`{ kind: "nft", contract, tokenId, image }` のどれかです。画面は、画像を `<サービス>/v1/media/<cid>` から、NFTの画像を `<サービス>/v1/nft-image/…` から読みます（小さな `data:image` はそのまま）。

主なエラー: `INVALID_SIGNATURE`(401)、`NOT_ACCOUNT_OWNER` / `NOT_AVATAR_OWNER` / `ORIGIN_DENIED`(403)、`STALE_UPDATE`(409)、`AVATAR_IMAGE_UNAVAILABLE` / `AVATAR_IMAGE_NOT_FOUND`(422)、`TOO_FREQUENT` / `TOO_MANY_WRITES`(429)、`RPC_UNAVAILABLE`(503)。

## 着せ替えアバター（42gAvatarMaker）

42gAvatarMaker のアバター NFT は、付けている特別アイテムで絵が変わります。`tokenURI` の絵はアイテムなしなので、
**`dressedTokenURI(uint256 tokenId)`**（`data:application/json;base64` の JSON。`image` がアイテム入りの SVG）を読みます。

- 対象のコントラクトは Worker の設定 `DRESSED_AVATAR_CONTRACTS`（カンマ区切り）に書きます。
  通し稽古はテストの 0xc5CA1062d7A6813390B0670975e1bf8D4DA00504（2026-11-30 に置き直したもの）、本番は置いたあとのアドレスを書きます。
  特別アイテム（42AMSI、ERC-1155。テストは 0x22B285ad740b9Af5179Cd285Fa570f22C552dfD6）は書きません。アバターの `dressedTokenURI` が、付けているアイテムを読んで絵にします。
- 保存のときは、ほかの NFT と同じく `ownerOf` で持ち主を確かめ、`dressedTokenURI` の絵が読めることを確かめます。
  **絵はコピーせず、コントラクトとトークンIDだけ**を保存します（`avatar_image` は NULL）。
- 読み取りでは `avatar` が `{ kind: "nft", contract, tokenId, image: null, dressed: true }` になり、画面は絵を
  `/v1/nft-image/<コントラクト>/<トークンID>` から読みます。Worker はそのたびに `dressedTokenURI` から読み直し、
  **1分だけ**とっておきます（アイテムや背景を変えると、遅くとも1分ほどで絵が変わります。2026-12-09 に5分から短くした）。
- SVG は画像としてだけ返します（`Content-Security-Policy: default-src 'none'; … sandbox`。スクリプトや外への読み込みは動きません）。
- 前に絵をコピーして保存したプロフィールも、設定に入ったコントラクトなら、保存し直さなくても `dressedTokenURI` の絵になります。
- 「持っているNFTから選ぶ」の一覧でも、アイテム入りの絵が出ます。
- 42gAvatarMaker の「42GRAMで使う」（2026-12-10）：メーカーで自分のアバターを開いているとき（ミントした直後か、
  「自分のアバター」で選んだとき）、ボタンの行き先が `<42GRAM>/#/icon/<コントラクト>/<トークンID>` になります
  （`web/src/icon-link.mjs`）。42GRAM はこのリンクを開くと、ウォレットがつながるのを待ってプロフィールの編集を開き、
  「持っているNFTから選ぶ」でその NFT を選んだ状態にします。一覧にまだ出ていないとき（エクスプローラーが新しいミントを
  まだ読んでいないなど）は、「番号を直接入れる」に番号を入れます。**リンクだけでは何も保存しません**。「保存する」
  （署名）で決まり、持ち主と絵はいつもどおり Worker が確かめます。選べるのは、つないだウォレットの NFT だけです。

## アイコンを決めていない人（名前NFTの絵）

アイコンを決めていない人（プロフィールがない人、NFTのアイコンを手放した人も）は、**そのアカウントの名前NFT（CAW NAME）の絵**をアイコンとして表示します。署名も保存もいりません。

- Worker が読み取りのたびに、名前NFTの `tokenURI` を同じ一括呼び出しで読み、`cards` として返します。中に書かれた（`data:`）メタデータだけを使い、外へは読みに行きません。
- NFTなので、ほかのNFTのアイコンと同じ角丸の四角で表示します。

## アイコンの画像の読み込み

42GRAM の画面は、画像を**自分と同じ場所からしか読み込まない**設定です（`img-src 'self' data:`）。見ている人のIPアドレスが、NFTの画像を置いているサーバーに伝わらないようにするためです。

- アップロードした画像: 投稿の写真と同じく `/v1/media/<cid>` から。アイコンに使われている画像は、同じ写真の投稿が削除されても保存先から外しません（`/v1/media/release` は `in_use` を返します）。
- NFTの画像: Worker が代わりに取ってきます（`/v1/nft-image/…`）。保存済みのアイコンなら保存時に確かめたURLを、まだ誰のアイコンでもないNFT（選ぶ画面）なら tokenURI から読んだURLを使います。後者は接続元ごとに1時間600回まで（`NFT_IMAGES_PER_HOUR`）。PNG・JPEG・WebP・GIF の5MBまでで、それ以外は返しません。
- NFT のメタデータや画像が **IPFS のゲートウェイのURL**（`https://<どこか>/ipfs/<CID>/…` や `https://<CID>.ipfs.<どこか>/…`）なら、まず Worker の設定 `IPFS_GATEWAY` のゲートウェイから読み、だめなら元のURLから読みます。IPFS は中身で名前が決まるので、どのゲートウェイでも同じファイルです。作者が使っていたゲートウェイが閉じていても表示できます（ID の IID Punks がそうでした）。
- `ipfs.io` はボット確認の画面を返すことがあり、Worker からは読めません。試験用の写真サーバーは `https://ipfs.filebase.io/ipfs/` を使います。本番の `wrangler.toml` もローンチ前に見直してください。
- 読み込めない画像は、頭文字のアイコンに戻ります。

## 持っているNFTの一覧（アイコン選び）

- 候補は、エクスプローラー（Blockscout。`NFT_EXPLORER_API`、例: `https://scan.infinitedrive.xyz`）がそのウォレットに表示している ERC-721 から探します（4ページ・最大200件）。設定がないとき・読めないときは、チェーンの Transfer イベント（受け取った側がそのウォレット、新しく受け取った順）から探します。
- エクスプローラーの答えは「候補」としてだけ使い、必ず `ownerOf` で今も持っているものだけ残します。売ったり送ったりしたNFTは出ません。
- 画像は保存のときと同じ確認（`https://`・`ipfs://`・小さな `data:image`）を通ったものだけ。名前NFT（CAW NAME）も選べます。
- 誰のウォレットでも見られます（チェーン上で公開されている情報です）。接続元ごとに1時間30回まで（`NFT_LISTS_PER_HOUR`）。
- エクスプローラーを使わず、本番の RPC が長い範囲の `eth_getLogs` を断る場合は、`NFT_SCAN_FROM_BLOCK` に探し始めるブロック番号を入れてください。一覧が出せないときも、「番号を直接入れる」からコントラクトとトークンIDで指定できます。

## 安全のための制限

- 表示名50文字・自己紹介280文字、制御文字は不可。リクエストは4KBまで。未知のキーは拒否します。
- 同じ持ち主の書き込みは10秒に1回まで。古い署名の再送は `STALE_UPDATE` で断ります。
- プロフィール・固定・ブロックの書き込みは、同じ接続元から1時間に60回まで（3つを合わせて数える。`PROFILE_WRITES_PER_HOUR` で変更、`TOO_MANY_WRITES` 429）。書き込みは保存の前にチェーンを読む（持ち主、投稿用の鍵の許可）ので、その前に数えます。接続元は IP アドレスのハッシュで数え、1日たった記録は消します。
- 画像として使えるのは、`https://`、`ipfs://`（ゲートウェイ経由）、小さな `data:image/...;base64` だけです。画面では必ず `<img>` で表示し（`referrerpolicy=no-referrer`）、HTMLとして埋め込みません。悪意のあるSVGでもスクリプトは動きません。
- NFTのメタデータは `data:` か `https://` / `ipfs://` から読み、64KBまでです。
- CORS は `ALLOWED_ORIGINS` に書いたオリジンだけを許可します。Origin のないサーバー間の読み取りは許可します。
- プロフィールは公開情報です。個人情報は書かないでください。

## ローカルで試す

```sh
anvil --host 127.0.0.1 --port 8545 --chain-id 31337 --hardfork cancun
cd indexer && npm run deploy:local:names && npm run serve:local   # 名前NFT＋テスト用アートNFT
cd profiles && npm ci && npm run dev:local                        # Worker を 127.0.0.1:8788 で起動（D1はメモリ内）
cd web && npm run dev                                             # http://127.0.0.1:5173/local.html
```

- 「プロフィールを編集」から、表示名・自己紹介・アイコン（「画像をアップロード」か「持っているNFTから選ぶ」）を入れて「保存する」を押します。「番号を直接入れる」のコントラクト欄には、テスト用のアートNFTのアドレスが最初から入っています。
- `@idgramtest@ID` はアート #1、`@cawfriend@ID` はアート #2 を持っています。
- `cd profiles && npm test`（Miniflare の単体テスト）、`node e2e/local-profiles.mjs`（実 Anvil での一連の流れ）。

## Cloudflare に置く手順（本番前の確認が済んでから）

1. `cd profiles && npm ci`、`cd ../web && npm ci`（Worker は `web/src/profile-schema.mjs` を一緒にまとめます）
2. `npx wrangler d1 create idgram-profiles` で D1 を作り、表示された ID を `wrangler.toml` の `database_id` に入れる
3. `npx wrangler d1 execute idgram-profiles --remote --file=schema.sql`（画像アイコンより前に作ったデータベースなら、続けて `--file=migrations/0002_avatar_cid.sql` を一度だけ。写真の「消す確認中」の欄より前に作ったデータベースなら、`--file=migrations/0003_media_releasing.sql` も一度だけ。ブロックの表より前に作ったデータベースなら、`--file=migrations/0004_blocks.sql` も一度だけ（`schema.sql` をもう一度流しても足されます）。ヘッダー画像より前に作ったデータベースなら、`--file=migrations/0005_header_cid.sql` も一度だけ（欄を足すので、`schema.sql` を流しても足されません）。新しい写真サーバーはこの欄を読むので、置く前に足してください）
4. `wrangler.toml` の `ACCOUNT_COLLECTIONS`（デプロイした CawNames）と `ALLOWED_ORIGINS`（42GRAM の公開URL）を書き換える。NFTの一覧にエクスプローラーを使うなら `NFT_EXPLORER_API` も。RPC にAPIキーがあるなら `npx wrangler secret put RPC_URL`
5. 写真を使うなら R2 のバケットを作り、`wrangler.toml` の `INDEXER_URL` を自分の Indexer にする: `npx wrangler r2 bucket create idgram-media`（[MEDIA.md](MEDIA.md)。バケットも Pinata の JWT もなければ、写真の受け付けは止まったまま）
6. `npx wrangler deploy`
7. 公開版の画面から Worker のURLを使うように設定する（いまの `local.html` は開発用の `/profiles-api` 経由です）

無料枠の目安として、読み取り1回で Worker の外部通信（RPC）は1回です（一括呼び出し）。RPC が一括呼び出しに対応している必要があります。
アクセスが増えたら、Cloudflare のレート制限ルールやキャッシュを追加してください。

## ブロック（42GRAM の画面の機能）

- `PUT /v1/blocks`：CAW NAME の持ち主が、その CAW NAME でブロックするアカウントの一覧を丸ごと署名して保存します（EIP-712、領域は `IDGRAM Profile` のまま、型は `BlockList`。手数料なし。500 件まで）。
- `GET /v1/blocks`：全員の一覧。署名した人がいまもその CAW NAME を持っているものだけを返します（売られた CAW NAME のブロックは消えます）。
- 42GRAM の画面だけがこれを使って表示を変えます（ブロックした人からは相手が見えない、ブロックされた人からは相手の投稿が見えず返信・ReCAW・いいね・フォローができない。相手がすでにつけた返信と ReCAW は、ほかの人にはそのまま見える）。チェーンの記録や送り役（バリデーター）には関係しません。ほかの画面は自由です。
- 誰が誰をブロックしたかは、`GET /v1/blocks` で誰でも読めます。
