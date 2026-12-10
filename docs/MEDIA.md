# 投稿の写真（Cloudflare R2）

**状態:** 実験版 / 未監査 / **未デプロイ**。ローカル（Anvil + Miniflare）と単体テストで確認済みです。

投稿には写真を4枚まで付けられます。使う人は「画像」を押して写真を選ぶだけです（投稿欄へのドラッグや貼り付けも可）。
CID を調べたり入力したりする必要はありません。写真は預ける前に、ブラウザーの中で自動的に小さくします。

## しくみ

```
ブラウザー
  1. 写真を選ぶ → 種類（PNG / JPEG / WebP、先頭バイトで判定）と大きさ（元の写真は 25MB まで）を確認
  2. 小さくする（web/src/media.mjs の shrinkImage）→ 10MB 以下になったことを確認
  3. POST /v1/media（小さくした写真のバイト列）
プロフィール Worker（profiles/src/media.mjs）
  4. もう一度、種類・大きさ（10MB まで）・回数を確認
  5. R2 バケット（MEDIA）に預ける。ローカルではメモリ内の R2
  6. { cid, mime, sizeBytes } を返す
ブラウザー
  7. その CID を投稿に入れて、ウォレットで署名 → チェーンに記録
  8. 表示は GET /v1/media/<cid>（Worker が R2 から返す）
```

### 写真を小さくする（ブラウザーの中）

- 長い辺を 2048 ピクセルまでにします（カメラが記録した向きに直してから）。それより小さい写真は大きさを変えません。
- WebP（画質 85%）で書き直します。WebP を書けないブラウザーでは JPEG、透明な部分がある画像は PNG にします。10MB を超えるときは画質を下げて書き直します。
- 1MB 以下で 2048 ピクセル以内の PNG（アイコンや絵）は、線がぼやけないよう劣化なしで書き直します。それより大きい PNG は、劣化なしの PNG と WebP の小さいほうにします。
- 書き直すので、写真の中の撮影場所（位置情報）やカメラの名前などは残りません。
- スマホの写真（数MB）は、だいたい数百KBになります（試験では 6.7MB → 約340KB）。
- 画像を描き直せないブラウザー（ほぼありません）では、元の写真のまま 10MB までを預けます。

- チェーンに載るのは **CID・種類・大きさだけ**です。写真そのものは載りません。
- CID は sha2-256 の CIDv1 です。R2 に預けた写真は、写真のハッシュそのまま（raw）の CID です。写真の中身から計算した番号なので、誰でも写真がこの番号と合っているかを確かめられます（いまの画面は、表示のときにはまだ確かめていません）。Pinata が返す形（dag-pb）も正しい投稿として扱います（Indexer `INVALID_BODY_SCHEMA` で他は拒否）。
- 預け先は、R2 バケット（`MEDIA`）があれば R2、なければ `PINATA_JWT` があるときだけ Pinata です。前に預けた写真は、預けた場所から表示し続けます。
- 同じ写真をもう一度送っても、保存は1回だけです（写真のハッシュで重複を見分けます）。
- 公開デモ（`index.html`）は外部と通信しないので、写真はそのブラウザーの中だけに保存します（`web/src/demo-media.mjs`）。

## 投稿を削除したとき

```
ブラウザー
  1. 削除宣言をチェーンに記録し、Indexer が確認するのを待つ
  2. POST /v1/media/release { cids: [その投稿の写真] }
プロフィール Worker
  3. Indexer に GET /v1/media/<CIDのバイト列> で「その写真を載せている投稿の数」を聞く
  4. 削除された投稿だけに載っていて、生きている投稿には1つも載っていなければ、
     R2 バケット（Pinata に預けた写真は Pinata）から消し、この Worker でも表示しない
```

- **ほかの投稿でも使っている写真は残します。** その投稿もすべて削除されたときに外れます。
- **プロフィールのアイコンに使っている写真も残します**（`in_use`）。アイコンを変えたあとで、削除された投稿の写真として外れます。
- **消すかどうか確かめている間、その写真は「確認中」になります。** 確認中の写真は、プロフィールのアイコンにできません（`AVATAR_IMAGE_NOT_FOUND`）。同じ画像をもう一度送ると `MEDIA_BUSY`（409）になるので、少し待ってから送り直してください。アイコンに使われている写真は「確認中」にならないので、アイコンと削除が同時に起きても、アイコンの写真が消えることはありません。確認が途中で止まったときの印は 10 分（`RELEASE_HOLD_SECONDS`）で効かなくなります。
- 判断の元は Worker の設定 `INDEXER_URL` の Indexer です。自分で運用する Indexer だけを指定してください。PC の Indexer（`/v1/media/...`）でも、Cloudflare の Indexer Worker（同じ `/v1/media/...`。Worker のアドレスをそのまま入れる）でも答えます。
- Indexer や Pinata が応答しないときは、何も消しません（画面は3秒おきに2回まで聞き直します）。
- 誰が頼んでも、外れるのは「削除された投稿にしか載っていない写真」だけです。頼めるのは同じ接続元から1時間に60回まで（`MEDIA_RELEASES_PER_HOUR`）。
- 投稿する直前に、新しく付けた写真がまだ預けられているかを確かめます。別の画面で同じ写真の投稿が削除されて外れていたら、知らせて付け直してもらいます。
- **できないこと:** 見た人が保存した写真や、ほかの場所に置かれた写真は消せません。公開ゲートウェイ（ipfs.io など）に残った一時的な写しも、しばらくは見えることがあります。チェーンには写真の番号（CID）が残りますが、番号だけでは写真は表示されません。
- いまは削除のときだけです。編集で外した写真は残ります。
- 付けたまま投稿しなかった写真も残ります。
- アイコンを別の画像やNFTに変えたときの、前のアイコンの画像も残ります（ほかの人が同じ画像を投稿の下書きに付けているかもしれないため。保存容量の上限 `MEDIA_MAX_TOTAL_MB` で守ります）。

## 安全のための制限

- 受け付けるのは PNG / JPEG / WebP だけ。SVG や HTML は中身で見分けて断ります（`UNSUPPORTED_IMAGE` 415）。
- 預けるのは1枚10MBまで（`IMAGE_TOO_LARGE` 413）。選べる元の写真は25MBまで（ブラウザーで小さくしてから送ります）。
- 同じ接続元から1時間に30枚まで（`MEDIA_UPLOADS_PER_HOUR` で変更、`TOO_MANY_UPLOADS` 429）。接続元はIPアドレスのハッシュで数え、1日たった記録は消します。
- 送れるのは `ALLOWED_ORIGINS` に書いた画面からだけ（`ORIGIN_DENIED` 403）。
- 表示するのは、この Worker が預かった CID だけです。表示時は `nosniff` と `Content-Security-Policy: default-src 'none'` を付け、スクリプトは動きません。
- 画面のアップロードボタンは、ウォレットをつないだ人にだけ使えます。
- **写真は公開されます。** 投稿を削除すると保存先からは外しますが、見た人が保存したものまでは消せません（上の「投稿を削除したとき」）。

## R2 を使えるようにする（本番）

Cloudflare R2 の無料枠は、毎月 保存 10GB・書き込み 100万回・読み出し 1,000万回までで、表示のための転送料はかかりません（料金は Cloudflare の R2 の料金ページで確認してください）。

1. `cd profiles && npx wrangler r2 bucket create idgram-media`（写真を置くバケットを作る。名前は `wrangler.toml` の `bucket_name` と同じにする）
2. `wrangler.toml` の `INDEXER_URL` を、自分の 42GRAM Indexer の公開 API（https）にする
3. `npx wrangler d1 execute idgram-profiles --remote --file=schema.sql`（写真用の表を追加。前から使っているデータベースなら、続けて `--file=migrations/0003_media_releasing.sql` を一度だけ）
4. `npx wrangler deploy`

- 保存する写真は合計 `MEDIA_MAX_TOTAL_MB`（初期値 8000MB）までです。超えると新しい写真は `STORAGE_FULL`（507）で断ります。無料枠を知らないうちに超えないためです。
- 42 Chain の試験（CAW NAME TEST）用には、`node profiles/scripts/deploy-trial.mjs` が、試験専用の名前（`idgram-trial-photos`）でバケット・データベース・Worker を作って置きます（`indexer/real-post-trial/README.md`）。
- 写真は Worker が R2 から返します。見るたびに Worker への1回の呼び出しになります（無料プランの Workers は1日10万回まで）。見る人が増えたら、R2 のバケットを自分のドメインで直接公開する方法に切り替えると、Worker を通さずに配れます。
- R2 は IPFS ではないので、42GRAM の外から IPFS で写真を取り出すことはできません。NFT にする画像など、IPFS に置きたいものだけを Pinata に置く形を考えています（まだ作っていません）。

## Pinata を使う場合（R2 のバケットをつながないとき）

R2 のバケット（`MEDIA`）を `wrangler.toml` から外したときだけ、新しい写真は Pinata に預けます。

1. [pinata.cloud](https://pinata.cloud) で無料アカウントを作る（無料枠: 1GB・500ファイル）
2. 「API Keys」で新しいキーを作る。権限は **Files の Write だけ**で十分です（写真の追加と削除）。表示された **JWT** を控える
3. `cd profiles && npx wrangler secret put PINATA_JWT` を実行して、JWT を貼り付ける
   - JWT はこの手順で Cloudflare の中にだけ保存されます。リポジトリやチャットには貼らないでください
4. `wrangler.toml` の `INDEXER_URL` を、自分の 42GRAM Indexer の公開 API（https）にする
5. `npx wrangler d1 execute idgram-profiles --remote --file=schema.sql`（写真用の表を追加。前から使っているデータベースなら、続けて `--file=migrations/0003_media_releasing.sql` を一度だけ）
6. `npx wrangler deploy`

表示用のゲートウェイは `wrangler.toml` の `IPFS_GATEWAY` で変えられます（初期値 `https://ipfs.io/ipfs/`）。
Pinata の専用ゲートウェイを使う場合は、そのURLを入れてください。

## ローカルで試す

[PROFILES.md](PROFILES.md) の「ローカルで試す」と同じ手順です。`npm run dev:local` の Worker は写真をメモリ内の R2 に預けます（本番と同じしくみ。Pinata には送りません）。

- `cd profiles && npm test` — 種類・大きさ・回数制限・重複・R2 と Pinata の選び方・Pinata の返事・削除時の片付けの確認（Pinata と Indexer は手元の偽サーバー）
- `cd web && npm test` — ブラウザー側の確認と、返ってきた CID の検査
