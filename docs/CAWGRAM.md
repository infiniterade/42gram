# CAWGRAM（42 と QL1 を見るだけ）

CAWGRAM は、42GRAM と QL1 にある CAW の投稿を、1つのタイムラインで見る画面です。
見るだけで、ウォレットの接続も署名もしません。公開の住所は https://cawgram.pages.dev です（2026-11-15 決定）。

42 側は、本番までは **42 Chain Testnet（421018001）の 42GRAM** を出します（2026-12-12。それまでは
古い試験の CAW NAME TEST／testCAW、names-v4 を出していました）。42Channel（掲示板）の書き込みも
出します（2026-12-12。それまでは出していませんでした）。トピックとそのコメントには「42Channel」の印と、トピックの名前を付け、
右下のリンクは 42Channel のページ（`<サイト>bbs/#/t/<短い ID>`・`#/r/<短い ID>`）を開きます。タブは分けず、「すべて」「42 Testnet」に 42GRAM の投稿と一緒に並びます。どのネットワークを読むかは、画面の HTML の
`data-id-state`（Indexer の住所）と `data-id-chain`（チェーン ID）で決まり、画面の「42 Chain Testnet」
「42Testnet」などの言葉と「記録」のリンク先（testnet-scan）も、`data-id-chain` に合わせて変わります
（`web/src/cawgram-data.mjs` の `ID_NETWORKS`）。

アイコンは、その名前の **CAW NAME の NFT の絵**（tokenURI の中の SVG／PNG）です（2026-12-12）。
42 側は 42 Indexer の `GET /api/names-v4/cards?accounts=…`、QL1 側は QL1 Indexer の
`GET /api/ql1/cards?ids=…` から、画面に出ている名前の分だけ（1 回 50 件まで）読みます。
どちらも、Indexer が知っている名前（42 はスナップショットの持ち主、QL1 は記録に出てきた名前）しか
チェーンに問い合わせません。QL1 の絵は一度読んだら D1（`ql1_cards`）に残します（名前の絵は変わらないため）。
受け取るのは data: の SVG／PNG だけで、`<img>` で出します（SVG の中のスクリプトは動きません）。
読めるまで・読めないときは、これまでどおり頭文字のアイコンです。
チェーンのノードが遅い・止まっていて読めなかった名前は、返事の `pending` に入り、画面は次に描くときにもう一度たずねます
（「絵がない」とは扱いません。QL1 の返事は、全部読めたときだけブラウザーに 1 日残し、読めなかった名前があるときは残しません。監査、2026-12-12）。

## 削除・編集された投稿（2026-12-12）

CAWGRAM は CAWDBP の記録を見るための画面なので、42GRAM で削除・編集された投稿も記録のとおりに見せます。
画面の「説明」にもそう書いてあります（2026-12-13。42GRAM の利用規約・使い方の「ほかの画面では表示されることがあります」の「ほかの画面」が CAWGRAM）。

- **削除された投稿**：タイムラインに「この投稿は削除されました。」と出し、「内容を表示」を押したときだけ、記録に残っている本文（最後の版）と、削除した日時・記録へのリンクを出します。
  件数（投稿数・返信数）と検索には入れません（本文は、その投稿で押したときだけ出します）。
- **編集された投稿**：時刻の横の「編集済み」を押すと「編集の記録」が開き、最初の投稿から編集のたびの本文を、日時と記録へのリンクつきで古い順に、何回分でもすべて出します。
- 版ごとの本文は、42 Indexer の `GET /api/names-v4/post-history?id=<postId>`（`indexer/src/post-history.mjs`）が、その投稿の署名つきの記録（post.create・post.update・post.delete の envelope）から読み出します。
  スナップショットには最後の本文しか残らないためです。Indexer が受け付けた記録だけを使います。
- QL1 の CAW には編集・削除の操作がないので、QL1 側は今までどおりです。
- 写真は、削除された投稿のものは写真サーバーから消えます（CAWGRAM はもともと写真を出しません）。
- **削除された 42Channel のトピック**（2026-12-12、持ち主が決めた）：タイトルはトピックの本文の 1 行目なので、ほかの文と同じく出しません。
  トピックには「42Channel の削除されたトピック」、そのコメントには「42Channel の削除されたトピックへのコメント」と出し、
  タイトルはトピックで「内容を表示」を押したときに本文と一緒に出ます。検索にも当たりません。42Channel 本体は今までどおり（トピックのページでタイトルを出す）。

## 一覧・リンク・ブックマーク（2026-12-12）

- **NFT のリンク**：名前のページの「エクスプローラーで見る」で、その名前の NFT をエクスプローラーで開きます（42GRAM と同じ）。
  42 は CAW NAME（`<explorer>/token/<コントラクト>/instance/<番号>`）、QL1 は CawName（`scan.qom.network/token/0x864f…393f/instance/<番号>`）。
- **フォロー中・フォロワー**：名前のページの数を押すと一覧（`#/u/<名前>@<チェーン>/following`・`/followers`）。
  42 はスナップショットのフォロー、QL1 は QL1 Indexer の `GET /api/ql1/follows/<番号>?list=following|followers`（最後のフォロー／解除で決まる、契約と同じ数え方）。
  件数の上限はなく、一覧の人数は名前のページの数と同じです（監査、2026-12-12）。
- **いいね・ReCAW した人**：投稿のいいね・ReCAW の数を押すと一覧（`#/post/<チェーン>/<ID>/likes`・`/recaws`）。
  42 はスナップショットのいいね・ReCAW、QL1 は `GET /api/ql1/actors/<seq>?kind=like|recaw`。こちらも上限はなく、投稿の数と同じ人数です。
- **元のアプリで開く**：投稿の右下に、42 の投稿は「42GRAM」（`<42GRAM のサイト>#/post/<投稿 ID>`）、
  QL1 の投稿は「CAW SocialFi」（`…/caw-social-ql1/ja.html?post=<cawId>`。英語の表示では `en.html`）。
  QL1 の最初のアプリの投稿は、どれも同じ cawId なので、リンクを出しません。
  スマホ（幅 760px 以下）では、「記録」とこのリンクは「共有」のメニューの中（「チェーンの記録を開く」「42GRAM で開く」など）に移り、
  投稿の下の列は 42GRAM と同じ 5 つのアイコンだけになります。列がはみ出して、ページが横に広がっていたためです（2026-12-13）。
- **ブックマーク**：投稿の右下のしおり。このブラウザーにだけ保存します（`bookmarks.mjs`、42GRAM と同じ部品。42GRAM とは別のサイトなので別の一覧）。
  左の「ブックマーク」（`#/bookmarks`）に、新しく入れた順に出します。QL1 の投稿は `GET /api/ql1/posts?seqs=…`（1 回 50 件ずつ、全部）でまとめて読みます。
  42 の投稿は、どのネットワークの投稿かも一緒に保存します（`ID@<チェーン ID>:<投稿 ID>`。監査、2026-12-12）。
  本番に切り替えたあとも、テストネットの投稿は「42 Chain Testnet の投稿です」と出て、テストネットの 42GRAM で開けます（外すこともできます）。
  それより前に `ID:<投稿 ID>` で保存したブックマークは、そのころ CAWGRAM がテストネットだけを出していたので、テストネットの投稿として、同じ場所・同じ日時のまま書き換えます。

## 続きの読み込み・本文のリンク（2026-12-13）

- **続きの読み込み**：ホームは「もっと見る」ボタンではなく、一覧の終わりが近づくと（画面 1.5 枚分の手前）、QL1 の次の 30 件を自動で読みます。
  読んでいるあいだは一覧の下に「読み込んでいます…」と出ます。一覧の下の部分は、ブラウザーがスクロールの位置を合わせる目印にしない
  （`overflow-anchor: none`）ようにしています。目印になると、一覧が伸びるたびにページがそこへついて行き、次々に読み続けてしまうためです。
- **本文のリンク**：`https://` のついた住所に加えて、`42g-testnet.pages.dev/#/q/…` のように `https://` なしで書かれた住所もリンクにします
  （42GRAM の引用のリンクがこの形です）。点で区切った名前（最後が英字）と `/` があるものだけで、`https://` をつけて開き、表示は書かれたとおりです。
  `v1.2` や `caw.is`（`/` なし）、メールアドレスはリンクにしません。住所に使える英数字と記号で終わるので、後ろに続く日本語は入りません。

## 共有（2026-12-12）

投稿の右下の共有ボタン（上向きの矢印）から「リンクをコピー」で、その投稿の CAWGRAM の住所をコピーします。
スマホなど、端末に共有の機能があるときは「ほかのアプリで共有」も出ます（`navigator.share`）。

- 42 の投稿の住所には、どの 42 のネットワークの投稿かが入ります（`#/post/ID/<投稿 ID>?net=421018001`。監査、2026-12-12）。
  本番に切り替えたあとにテストネットの投稿のリンクを開くと、ブックマークと同じく「42 Chain Testnet の投稿です」と出て、テストネットの 42GRAM で開けます。
  QL1 の投稿は `#/post/QL1/<seq>`。`?net=` のない前のリンクは、今までどおり今のネットワークで探します。
- ブラウザーがコピーさせないとき（アプリの中のブラウザーなど）は、住所を選んだ状態の欄を画面の下に出します（Esc か「閉じる」で消える）。
- メニューは、ほかの所を押すか Esc で閉じます（42GRAM の「…」と同じ）。
- リンクを X・LINE・Discord などに貼ったときのカード（OGP：og:title・og:description・og:url、twitter:card は summary）を `cawgram.html` に入れました（監査、2026-12-12）。
  住所が `#/…` の形なので、どの投稿のリンクでも同じサイトのカードになります（投稿の中身は出ません）。
  カードの画像は CAWGRAM のファビコンと同じ丸い CAW のロゴ（`/favicon.png`、180×180。2026-12-13、持ち主が決めた。CAW コミュニティのもの：NOTICE）。
  Facebook は 200×200 より小さい画像を出さないことがあります。
- QL1 のアイコン（cards）は、QL1 Indexer が全部読めたときだけ 1 日ブラウザーに残せる答えを返します（読めなかったものがあると残さない）。
  CAWGRAM はこの読み込みだけブラウザーの保存に従います（2026-12-13。ほかの読み込みは毎回読み直す。42 Indexer の cards は残さない）。

## 名前（42 側、2026-12-12 監査）

42 Indexer は、アカウントの CAW NAME を D1 の `token_names` に一度だけ読んで残します（`indexer/src/token-name-store.mjs`）。
名前はミントのときに決まり、あとから変わらないためです。Cron の同期のあとに、まだ読んでいない名前を 1 回 500 件まで、
ページが idgram-state・idgram-view を読むときは、その後にミントされた名前を 100 件まで読みます。どちらも JSON-RPC の batch（100 件で 1 回の問い合わせ）です。
tokenURI が答えても名前として使えないものは 1 日たってから読み直し、ノードが答えなかったものは残さずに次に読み直します。
D1 は読んだ行の数で数えるので（2026-12-13 監査）、Worker のインスタンスは表を一度だけ全部読んで覚え、そのあとページの読み込みでは知らないアカウントの行だけを読みます。
Cron は、読み残しがあるあいだは毎分、全部読めたあとは 10 分ごとに全部を見直します（そのあいだは 1 行だけ読む。`token_names_sweep`）。
前は Worker のインスタンスごとに、最初の 200 アカウントの名前だけを 10 分ごとに読み直していたので、ローンチで配る 3,927 個の名前の大半と、
そのあとにミントした人の名前が出ないところでした。アイコン（cards）も同じ batch で読みます（1 回 50 件まで。Worker の中に 1,000 件まで残す）。
表は Cron の `ensure` か、その前にページが読みに来たときに作られます。D1 を作り直す必要はありません。

## 設定（2026-12-12）

42GRAM の設定と同じ項目を、CAWGRAM の「設定」（`#/settings`）に置きました。

| 項目 | 中身 |
| --- | --- |
| 表示言語 | 日本語・English。画面の文は `T()`（`web/src/i18n/`、42GRAM と同じ英語の辞書）。選ぶとページを読み直す |
| タイムゾーン | 投稿の日付（1 日より前）と、時刻の吹き出しをその地域の時刻で出す |
| 文字の大きさ・配色 | `theme.mjs`（42GRAM と同じ）。左の「からし／青／夜」とつながっている |
| 翻訳する言語・自動で翻訳する | `post-translation.mjs`（42GRAM と同じ）。投稿の下に「翻訳する」。パソコンの Chrome の翻訳か、Bergamot（ブラウザーの中の翻訳）で訳す。翻訳サーバーは使わない |

- 保存先は、このブラウザーの CAWGRAM の場所だけです（`idgram.preferences.v1` など。42GRAM とは別のサイトなので、42GRAM の設定とは別）。
- 何も選んでいないときの表示言語は、ブラウザーの言語です（42GRAM と同じ）。
- Bergamot：`web/bergamot/` がそろっていれば（`npm run bergamot:fetch`）、`npm run build:cawgram` が `dist-cawgram/bergamot/` に写し、
  ページに `data-bergamot="/bergamot/"`、CSP に `'wasm-unsafe-eval'` を足します。ないときは、Chrome の翻訳がある所だけで訳せます。
  初めて置くときは、翻訳データ（約 350MB）の分だけアップロードに時間がかかります。

## 部品

| 部品 | 場所 | 役目 |
| --- | --- | --- |
| 画面 | `web/cawgram.html`、`web/src/cawgram*.mjs` | 2つの Indexer から読み、新しい順に並べる。`npm run build:cawgram` で `web/dist-cawgram/` |
| 42 Indexer | `indexer/worker/`（いまは `wrangler.testnet.toml` の Worker） | `READ_ORIGINS` の CAWGRAM には読み取り（GET）だけを許す。ReCAW の時刻（`blockTimes`）も渡す |
| QL1 Indexer | `indexer/ql1/`（新しい） | QL1 の CawActions を D1 に読み、タイムライン・投稿・名前・検索を答える Worker（`cawgram-ql1`） |
| ETH | まだない | 公式の CAW プロトコル（名前は Ethereum、投稿の記録は Base）の本番が始まったら足す |

## QL1 で分かったこと（2026-11-15、記録した全履歴で確認）

- CawActions（`0x95c2…E496`）はソース非公開。操作はまとめ送り（`0x84e33f2f`）で、契約が受け付けた操作ごとに
  `ActionProcessed(uint64,uint8,bytes32,bytes32)`、はじいた操作に `ActionRejected(…,string)` が出る。
  全履歴：取引 5,282、操作 5,358（受け付け 4,975・はじき 383）。投稿 859・いいね 2,392・ReCAW 198・フォロー 1,503・解除 23。
- 2026-02 までは 1 つのアドレス（送り役）がまとめて送り、2026-11 からは使う人が自分で送っている。
- RPC：`evm-rpc-ql1.mschihuahua.org` は約 1 週間分しか持たず、古い範囲に「何もない」と答える（エラーにならない）。
  全履歴を持つ `evm-rpc-ql1.foxxone.one` を使い、読むたびに最初の取引が読めることを確かめる。どちらも 1 回 10,000 ブロックまで。
- 最初のアプリは、すべての投稿に同じ cawId（何もない文字列の keccak256）を、いいねには毎回ちがう cawId を使っていた。
  そのため投稿は cawId ではなく記録の位置（`seq`）で区別し、いいね・ReCAW は契約と同じく「相手（作者）＋cawId」で投稿に結びつける。
  昔のいいね・ReCAW の多くはどの投稿も指さない（チェーン上の数え方でも 0）。
- 返信・引用は CAW Social アプリの決まり（本文の最後の行の `[caw:reply:…]`／`[caw:quote:…]`）。

読み方はコミュニティの「CAW SocialFi（QL1）」（MIT、github.com/QL1-Infinite42-Guppy-Histoire/caw-social-ql1）の解析を参考にしました。

## 試す

```sh
cd indexer && npm run test:ql1                     # 記録した QL1 の履歴で
cd indexer/ql1/worker && npm ci && npm test        # Worker（Miniflare）
cd web && npm test && npm run build:cawgram        # 画面
```

QL1 の全履歴は `.github/workflows/ql1-dump.yml`（手で動かす）で取り直せます。テスト用の一部は
`node indexer/ql1/scripts/make-fixture.mjs <dump>` で `indexer/ql1/test/fixtures/` に作ります。

## 本番切替（42GRAM 本番 Indexer を読む）

今の公開 CAWGRAM の 42 側は、テストネットの Indexer の
状態 `https://idgram-indexer-testnet.infiniterade42.workers.dev/api/names-v4/idgram-state` を読んでいます。
本番（42 Chain の本番 CAW NAME／本物の CAW、bound-v1）への切替は、設定だけの作業として
用意してあります。本番コントラクトの住所が決まるまでは切り替えません
（`web/src/production-contracts.mjs` のロックとは独立に、こちらも住所を書きません）。

1. 本番 Indexer Worker を置く：`indexer/worker/wrangler.production.toml` の
   プレースホルダー（本番 AnchorV4Bound／CawNamesV2 の住所・コードハッシュ・
   デプロイブロック、本番 D1 の ID）を実値にし、`npx wrangler deploy -c wrangler.production.toml`。
   プロファイルは bound-v1（421018）で、`READ_ORIGINS` に `https://cawgram.pages.dev` が
   入っているため、CAWGRAM からは読み取り（GET）だけができます。
2. 画面を本番向けにビルドする：`web` で
   `CAWGRAM_ID_STATE=https://<本番 Indexer のホスト>/api/names-v4/idgram-state npm run build:cawgram:production`。
   この URL が無い（未デプロイの）うちは、スクリプトが理由を表示して何もビルドしません。
   このビルドでは `data-id-chain` が `421018` になり、画面の言葉も「42 Chain」に変わります。
   ページの説明（meta description）とリンクのカード（OGP）の「42 Chain Testnet」も、ビルドが「42 Chain」に書き換えます（`web/scripts/cawgram-head.mjs`）。
   QL1 側の読み先はテストネット・本番で同じです。
3. `web/dist-cawgram/` を今まで通り `cawgram` プロジェクトへ置く。

## テストネットの 42GRAM と CAW NAME のアイコンを出す（2026-12-12）

（削除・編集の記録を出すには、手順 1 のテストネットの Indexer の置き直しと、手順 3 の画面の置き直しが要ります。）

1. テストネットの Indexer を置き直す：`indexer\worker` で `npm run build` → `npx wrangler@4.158.0 deploy -c wrangler.testnet.toml`。
   `READ_ORIGINS`（CAWGRAM の読み取りだけを許す）と `cards` の読み取りが入ります。プロファイルは同じなので D1 はそのままです。
2. QL1 Indexer を置き直す：`indexer\ql1\worker` で `npm run build` → `npx wrangler@4.158.0 deploy`。
   `cards` の読み取りが入ります。D1 には `ql1_cards` の表が足されるだけで、今の記録はそのままです。
3. 画面：`web` で `npm run build:cawgram` → `npx wrangler@4.158.0 pages deploy dist-cawgram --project-name cawgram`。
   1 を先にしないと、公開の CAWGRAM は 42 側を読めません（「42 Chain Testnet の記録を読み込めませんでした」）。
   2 がまだのうちは、QL1 のアイコンが頭文字のままになるだけです。

## 置き方（本人の PowerShell）

1. 42 Indexer を置き直す（`indexer\worker` で `npx wrangler@4.158.0 deploy`。いまのテストネットは上の手順）。
2. QL1 Indexer：`indexer\ql1\worker` で `npx wrangler@4.158.0 d1 create cawgram-ql1` → `wrangler.toml` の `database_id` に書く →
   `npx wrangler@4.158.0 deploy`。最初の数分で 2025-04-30 からの記録に追いつく。
3. 画面：`web` で `npx wrangler@4.158.0 pages project create cawgram` → `npx wrangler@4.158.0 pages deploy dist-cawgram --project-name cawgram`。
