# 42GRAM — Webテスト版（旧称 IIDAM）

このブランチのデフォルト画面は、ウォレット不要の**ブラウザー内デモ**です。
投稿はこのブラウザーのlocalStorageだけに保存され、他の利用者と共有されません。
実チェーンへの署名・送信、公開Indexerへの接続は行いません。

- デモ: `npm ci && npm run dev` → http://127.0.0.1:5173/
- 公開ビルド: `npm run build && npm run check:public` → `dist/` だけを配信
- 実チェーン実験: 以下のセットアップ後 http://127.0.0.1:5173/local.html
- 公開と検証の詳細: [PUBLIC_TESTING.md](../docs/PUBLIC_TESTING.md)

名前の整理：**42GRAM** はIDチェーン（42 Chain）のCAW SNS、**CAWGRAM** はIDとQL1の両方のCAWの投稿を見られるSNS（構想）、**CAWDBProtocol / CAWDBP** はオンチェーンのAnchor・Indexer・署名プロトコルです。旧称のIIDAMから名前を変えましたが、公開デモのブラウザー保存キーは保存済みのデータを残すため `iidam.` で始まるまま使っています。

以下は維持しているローカルチェーン版の説明です。

**状態: 実験用Webアプリ。AnvilローカルEVMのみ。未監査・未本番対応。**

**ブランドと実装の区別:** 42GRAM（旧称IIDAM）はユーザー向けSNSの名称、IIDPはNFTアカウント、CAWDBProtocol / CAWDBPはオンチェーンAnchor・Indexer・署名プロトコルの名称です。GitHubリポジトリ名、EIP-712の`CAWDBProtocol`ドメイン、SolidityのABIは変更しません。

現在のWebアプリはNFT #123の所有者がMetaMaskでEIP-712署名し、Anchor V2に厳密なDAG-CBOR Envelopeを載せて投稿・編集・削除宣言を送信します。Indexerがチェーンのtx input/receipt/NFT Transfer履歴を照合した結果をタイムラインに表示します。

**重要:** この版は`FINALITY_UNKNOWN` /`UNVERIFIED_RPC`です。投稿データは公開オンチェーン記録で、削除宣言後も原文が完全消去されるわけではありません。外部の本番チェーン・実NFT・実資産保有ウォレットでは使用しないでください。

## 準備

必要: Git、Node.js 22以上、npm、Foundry (`forge` /`anvil`)、MetaMask（ブラウザ拡張）。

1. リポジトリの新ブランチ `feature/local-sns-metamask-ui` をチェックアウト。
2. `git submodule update --init --recursive` と `forge build` を実行。
3. 別ターミナルで**新しい**Anvilを起動（開発テスト用の公開鍵のみ使います）。

```sh
anvil --host 127.0.0.1 --port 8545 --chain-id 31337 --hardfork cancun
```

4. 2つ目のターミナルからテストコントラクトをデプロイし、NFT #123をmint。

```sh
cd indexer
npm install --ignore-scripts
npm run deploy:local
npm run serve:local
```

`indexer/dev/network-profile.json` が生成され、Gitにコミットされない設定になっています。コンソールにはNFTとAnchorのアドレスが表示されます。ローカルIndexerは `127.0.0.1:8787` で読み取り専用の `GET /v1/local/state` を提供します。リクエストごとにAnvilチェーンを再検証・再構築します。秘密鍵やトランザクションを扱いません。

5. 3つ目のターミナルでWeb画面を起動。

```sh
cd web
npm install --ignore-scripts
npm run dev
```

ブラウザで **http://127.0.0.1:5173/local.html** を開きます。ViteはlocalhostのIndexerに`/api`でプロキシします。この実チェーン画面はローカル開発専用であり、公開ビルドには含まれません。

## MetaMaskの接続

- Web画面の「テスト用チェーンを追加」からAnvil `31337` を登録。RPCは `http://127.0.0.1:8545`、テストETHのみ。
- Anvilコンソールに記載される **Account (0)** の開発用プライベートキーを、**テスト用MetaMaskプロファイル**だけにインポートしてください。Anvilの標準公開テスト鍵を本番や実資産に**絶対使用しない**でください。
- 「ウォレットをつなぐ」を押し、IIDP MOCK NFT #123の所有者であることを確認します。
- 投稿欄に420 Unicodeスカラー以内の文章を入力し、「投稿する」 → EIP-712署名 → Anvilトランザクションを承認。
- 成功後はIndexerが直近のチェーンを再スキャンし、投稿はタイムラインに表示されます。自分の投稿の「編集」「削除宣言」も同じく署名付きで追記できます。

## 状態の保証と制限

この画面は読み取り専用で表示する場合もIndexerへアクセスできればウォレット不要です。**書き込みは、MetaMaskのEOA保有NFTと最新の完全な所有履歴を確認した場合のみ許可**します。

署名時の`transferRevision`と`sequence`は、RPCから再構築したNFT Transferと有効Anchor列に基づきます。現在の`ownerOf()`だけから改ざん・移転後の古い署名を有効とは判断しません。無効なAnchorも`commitIndex`を消費する一方、`sequence`は進みません。NFT移転後はページ更新して新所有者が投稿できます。

投稿は本文・返信（replyTo）・メディア（sha2-256 の CIDv1 の画像参照、raw か dag-pb、最大4件）に対応。ローカル版も「画像」から写真を選ぶだけで、プロフィール Worker が預かって CID を返します（`src/media-upload.mjs`、[MEDIA.md](../docs/MEDIA.md)）。公開デモでは「画像」から写真を選ぶ（投稿欄へのドラッグや貼り付けも可）だけで、種類（PNG / JPEG / WebP、ファイルの先頭バイトで判定）と大きさ（10MB まで）を確かめ、CID を自動で計算します（`src/media.mjs`）。画像そのものはそのブラウザーの IndexedDB に CID をキーとして保存します（`src/demo-media.mjs`）。画像だけの投稿もできます。返信は各投稿の「返信」を押すと、その投稿のすぐ下に入力欄が開きます（もう一度押すか Esc で閉じる、Ctrl+Enter / ⌘+Enter で送信）。返信にも写真を4枚まで付けられます（「画像」・ドラッグ・貼り付け、写真だけの返信も可）。ホームのタイムラインでは、返信は返信先の投稿のすぐ下にツリーで並びます（字下げと線、3段まで。それより深い返信は3段目に並べる。返信同士は古い順。アカウントページなどは平らな一覧のまま。`src/threads.mjs`）。返信がある投稿には「▾ 返信を隠す（N件）」が付き、押すとその下の返信をまとめて閉じます（「▸ 返信を表示」で開く。閉じた状態はこのブラウザーが覚え、閉じた投稿に返信すると自動で開く）。caw.is仕様のいいね・リコー・フォローも署名イベントとして送れます（[SOCIAL_ACTIONS.md](../docs/SOCIAL_ACTIONS.md)）。フォローは投稿の「フォロー」か、右欄の「トークンIDでフォロー」から行います。ほかのアカウントを試すには、Anvilで2つ目のテストNFTを発行してください（例：`cast send <NFTアドレス> "mint(address,uint256)" 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 124 --private-key <Anvil Account (0) の鍵>`）。プロフィール（表示名・自己紹介・NFTアイコン）はSNS側の情報で、オンチェーンのCAWDBProtocolには含めません（プロトコルはcaw.is仕様の実現であり、プロフィールは各SNSが保持します）。ローカル版は共有プロフィールWorkerに署名して保存し、公開デモはこのブラウザーだけに保存します。公開チェーンデプロイ、ウォレットの高度な権限、ガスレス送信、P2Pノード自動同期は未実装です。正式な42 ChainのchainId 421018には**対応しません**。MetaMaskのブラウザクリック操作の完全自動UIテストは行っておらず、Foundry/Indexer上の本物のAnvil取引・EIP712署名・Webビルドの自動検証が中心です。

CAWを焼いて作る名前NFT（CawNames）をアカウントにする構成も試せます。`npm run deploy:local` の代わりに `npm run deploy:local:names` を実行すると、`@idgramtest@ID` として書き込み、タイムラインに `@名前@ID` が表示されます（[CAW_NAMES.md](../docs/CAW_NAMES.md)）。

この構成では、プロフィール（表示名・自己紹介・NFTアイコン）を共有サービス（`profiles/` の Worker）に署名して保存し、ほかの人にも表示します。`cd profiles && npm run dev:local` で Worker を起動してください（[PROFILES.md](../docs/PROFILES.md)）。

## 開発用自動テスト

```sh
# indexer/
npm test
# web/
npm test
npm run build
```

GitHub Actions `.github/workflows/local-sns.yml` はこれらと、AnvilでのWeb SDK→Anchor V2→Indexerタイムラインのpost.create/update/deleteと、2つのNFTアカウント間のいいね・リコー・フォロー実トランザクションを検証します。ローカルでは`forge build`とAnvil、`npm run deploy:local`、`npm run serve:local`の後、リポジトリルートで`node indexer/e2e/local-ui-protocol.mjs`を実行できます（まだ投稿していない新規環境で行ってください）。

既存`main`および従来のDraft PRは変更せず、別のDraft PRでレビューする構成です。

## 公開（Cloudflare Pages への自動デプロイ）

公開デモは https://idgram.pages.dev （Cloudflare Pages のプロジェクト `idgram`）です。
42GRAM CAW Social の本番の画面は、別の住所 https://42g.pages.dev （プロジェクト `42g`）に置きます（2026-11-22 決定）。
`main` の `web/` が変わると、GitHub Actions の「Deploy 42GRAM to Cloudflare Pages」（`.github/workflows/deploy-pages.yml`）が
テスト → ビルド → 公開用チェック（`check:public`）を通したうえで、自動でアップロードします。手動の zip アップロードは不要です。

必要な設定は1つだけです（リポジトリの Settings → Secrets and variables → Actions）：

- Secret `CLOUDFLARE_API_TOKEN`：Cloudflare で作る API トークン。権限は「Account → Cloudflare Pages → Edit」だけにします

Cloudflare のアカウント ID は秘密ではない（ダッシュボードの URL にも出る）ため、ワークフローに直接書いてあります。
別のアカウントに出すときは、Variable `CLOUDFLARE_ACCOUNT_ID` で上書きできます。

トークンが未設定のときは、チェックだけ行ってアップロードは飛ばします（警告が出ます）。
Actions の画面から「Run workflow」で手動実行もできます。

## デザイン

公開デモ（`index.html`）とローカル版（`local.html`）は同じデザインです。共通のスタイルは `src/public.css`、ローカル版だけの部品は `src/local.css` にあります。

- 色は CAW のロゴと同じ、からし色 `#fac237` と濃紺 `#151426`。配色は左の「からし／青／夜」で選べ、このブラウザーに覚えます（`src/theme.mjs`）。からし（白地、初期設定）、青（白地に Twitter や Telegram のような青 `#1d9bf0`）、夜（左の欄も含めて全体が暗い）
- 左のからし色の帯が 42GRAM の目印です。アカウントのアイコンは CAW NAME のカードと同じく、濃紺の角丸四角にからし色の文字（NFT アイコンを設定するとその画像）
- ロゴ・ハンドル（`@名前@ID`）・数字は Space Mono（`@fontsource/space-mono`、SIL OFL）。本文は端末の日本語フォント
- いいね・リコー・返信・フォローのアイコンは `src/icons.mjs`（SVG を DOM で組み立て、CSP の範囲内）
- スマホ幅では、上の帯にロゴとメニュー、投稿の操作はアイコンと数字だけ（読み上げ用の名前は残す）

## ページ（ホーム・アカウント・フォロー一覧・検索・通知・CAW NAME）

左のメニューの「投稿」を押すと、X のように、いまのページの上に投稿窓（モーダル）が開きます（`src/compose-dialog.mjs`）。写真4枚まで・写真だけも可、Ctrl+Enter / ⌘+Enter で投稿、Esc・×・外側を押すと閉じます（書きかけは残り、投稿すると消えます）。投稿してもページは移りません。スマホでは右下の丸いボタンから、全画面の投稿窓が開きます。

画面はハッシュ（`#/…`）で切り替えるので、静的サイトのままで動きます（`src/router.mjs`）。

| URL | ページ |
| --- | --- |
| `#/` | ホーム（タイムライン、投稿欄） |
| `#/u/<アカウント>` | アカウントのページ。投稿のアイコンか名前を押すと開きます。公開デモは `me`（自分）か見本の ID、ローカル版は accountRef |
| `#/u/<アカウント>/following`・`/followers` | フォロー中・フォロワーの一覧（新しいフォローが上）。「N フォロー中」「N フォロワー」を押すと開きます。各行からフォロー・解除でき、相手が自分をフォローしていれば「フォローされています」と出ます（`src/follow-list.mjs`、`followLists` は `src/social.mjs`） |
| `#/search?q=…` | 検索。投稿の文章と、名前・@ハンドルを探します（全角半角・大文字小文字・ひらがなカタカナの違いを無視、`src/search.mjs`） |
| `#/notifications` | 通知。自分の投稿へのいいね・ReCAW・返信と、新しいフォロワー（`src/notifications.mjs`） |
| `#/post/<投稿ID>` | 投稿のページ（X と同じ）。返信先の投稿が線でつながって上に並び、その投稿を大きく表示、下に返信のツリー。タイムラインの投稿をタップ（ボタン・リンク・写真以外の場所）するか、時刻を押すと開きます。キーボードでは投稿にフォーカスして Enter。「← 戻る」で元のページへ（`src/conversation.mjs`） |
| `#/mint` | CAW NAME をミントする。名前のルール（a〜z・0〜9、32文字まで）、空き、文字数ごとの値段（caw.is の表）、持っている CAW を確かめ、CAW の使用許可→ミントの2回の確認で発行。テスト用チェーンでは「テスト用の CAW を受け取る」も使えます。公開デモは見本（ミントはしない）（`src/name-views.mjs`、`src/caw-names.mjs`） |
| `#/login` | 使う CAW NAME を選ぶ（ログイン）。ウォレットが持っている名前が並び、選んだ名前で投稿・いいね・フォローします。選んだ名前はこのブラウザーが覚え、持っていない名前が選ばれていたら、ウォレットをつないだときに選び直しを案内します。公開デモは説明だけ |

- アカウントのページには、アイコン・名前・ハンドル・自己紹介・フォロー数と、フォローボタン（自分なら「プロフィールを編集」）が出ます。
- 通知はインデクサーの記録から作ります。最後に通知ページを開いた位置をこのブラウザーに覚え、それより新しいものの数を左のメニューに出します。
- 公開デモは自分しか使わない見本なので、通知は届きません（説明だけ表示）。
- スマホ幅では、メニューは画面下のタブ（ホーム・検索・通知・プロフィール）になります。

