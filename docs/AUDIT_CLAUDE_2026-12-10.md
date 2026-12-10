# Claude による公開前の全体見直し（2026-12-10）

オープンソースにする前に、42GRAM・42Channel（このリポジトリ）と 42gAvatarMaker（アバターのメーカー、別のリポジトリ）の全体を見直した。

対象：
- このリポジトリ：ブランチ `feature/42gram-bbs`、コミット 786cb73（＋この見直しで直した2ファイル）
- 42gAvatarMaker（アバターのメーカー。別のリポジトリで、公開はしない）：ブランチ `feature/testnet`、コミット 787e72f（結果はそのリポジトリの `AUDIT.md` 7回目にも書いた）

**やり方と限界**
- 秘密の情報：gitleaks 8.21.2 で、両方のリポジトリの全ブランチ・全履歴（このリポジトリ 714 コミット、42gAvatarMaker 83 コミット）を調べた。
- コントラクト：Slither（via-ir）と、1行ずつ読む見直し。対象は `CAWDBPAnchorV4Bound`、`CawNamesV2`、`CawNamesV2Launcher`、`CawNamePrice`、`RadixLedger`、42gAvatarMaker の `IIDPunksRenderer`・`IIDPunksItems`・`IIDPunksAvatars`。
- サーバー：送り役（validator）、プロフィールと写真のサーバー（profiles）、Indexer の Worker、翻訳サーバー、42gAvatarMaker の署名サーバー（signer）。受け付ける入力・認証・回数制限・CORS・秘密鍵の扱いを読んだ。
- 画面：42GRAM・42Channel・購入ガイド・42gAvatarMaker・配置画面。HTML として入れている場所（innerHTML など）、CSP、投稿のリンク、署名を求める場所を読んだ。
- 依存パッケージ：`npm audit`。
- AI による見直しで、監査会社の監査の代わりにはならない。

## 結果

**Critical 0 / High 0 / Medium 0 / Low 3 / Info 4**。コードには、公開を止める指摘はない。

ただし、コードのバグではない「公開の前にすること」（個人情報・内部の資料・ライセンス）がある。下の「公開の前にすること」を先に済ませる。

| # | 重さ | 題 | 場所 | 内容 | 直し方の案 |
| --- | --- | --- | --- | --- | --- |
| 1 | Low | 依存パッケージに注意が出ている | `web`・`validator`・`profiles`・`indexer/worker`・`names-airdrop` | `ethers` が使う `ws`（WebSocket の DoS）、テスト用の `miniflare` が使う `sharp`・`undici`・`ws`、`names-airdrop` の `uuid`（開発用）。WebSocket はどこでも使っていない（`WebSocketProvider` なし）、`miniflare` は手元のテストだけなので、いま攻撃に使える道はない | 公開すると Dependabot などに必ず出るので、公開の前に `wrangler`・`miniflare` を上げ、`ws` を直った版に `overrides` で固定して、テストを回し直す |
| 2 | Low | 42gAvatarMaker の署名サーバーに回数の制限がない | 42gAvatarMaker の `signer/src/core.mjs` | 本人確認の署名は 10 分間使い回せるので、同じ署名で何度も申し込める。1回ごとに RPC の読み出し 9 回と D1 の書き込みがある。お金やミントに関わる害はなく、費用と負荷だけ。42gAvatarMaker の `AUDIT.md` #18 で挙げたまま残っているもの | Cloudflare の回数制限ルールを付けるか、profiles と同じように D1 で「1 アドレス 1 時間あたり」を数える |
| 3 | Low | 「自分たちのサイト」の中に、前に使っていた住所がある | `web/src/site-config.mjs` の `formerHosts`（`idgram-rehearsal.pages.dev`）、`post-links.mjs` | 投稿の中のリンクは、自分たちのサイトなら確認なしで開く。Pages のプロジェクトを消すと、同じ名前をほかの人が取れるので、そのリンクが確認なしで他人のサイトを開くようになる | 一覧にあるプロジェクトは消さない。消すときは、先に `formerHosts` から外して置き直す |
| 4 | Info | 購入ガイドが、残高を HTML として入れていた | `web/src/buy/buy-guide.mjs` | 入る値は数字と決まった単位だけで、害はなかった | **直した**：文字として入れる。テスト（`buy-page.test.mjs`）に「innerHTML を使わない」を追加 |
| 5 | Info | 投稿用の鍵が盗まれると、1日の上限まで CAW を使われる | Anchor のパーミッション（投稿用の鍵）、画面の鍵の保管 | 鍵はパスワードなしでブラウザに入っている。「上限なし」を選ぶと、預けた CAW すべてが使われうる | すでに分かっていて、画面と `DELEGATION.md` に書いてある。42GRAM の CSP は `script-src 'self'` で、外のスクリプトは動かない。変えない |
| 6 | Info | 42gAvatarMaker のページは、インラインのスクリプトを許している | 42gAvatarMaker の `maker/_headers`（`script-src 'unsafe-inline'`） | 1つのファイルにまとめたページなので必要。そのぶん、文字の逃がし（エスケープ）が守りになる。チェーンから来る文字（CAW NAME の名前など）はすべて `esc` を通っていた。ページは鍵を持たない | これから足す画面でも、チェーンや外から来る文字は必ず `esc` を通す |
| 7 | Info | Slither の指摘は、どれも問題のないもの | コントラクト全体 | `incorrect-equality`（受け取り量が 0 か、日付の比較）、`calls-loop`（`transferRevision`・アイテムのコントラクトの呼び出し）、`encode-packed-collision`（JSON の文字をつなぐだけで、ハッシュにしていない）、`reentrancy-no-eth`（呼び先は変えられない自分たちのアイテムのコントラクトで、受け取り確認の呼び出しがない）、初期化していないローカル変数（0 から始めるつもりのもの）など | 対応は不要 |

## 確かめて、問題がなかったところ

- **秘密の情報**：両方の全履歴で、本物の秘密鍵・トークン・`.env`・`.dev.vars` は見つからなかった（CAWDBP の 28 件は、公開しているコントラクトの住所・コードのハッシュ・ストレージの位置で、誤検知）。鍵は `wrangler secret put` で Cloudflare に入れていて、ファイルにはない。送り役の PC 版は、設定ファイルに `PRIVATE`・`SECRET` があると止まる。
- **CawNamesV2**：配る名前の行は二重にハッシュしていて、なりすましの行は作れない。配れない行があるとミントが開かないが、`names-airdrop/src/list.mjs` が「ローンチの名前とかぶる行」「0 の住所」「使えない名前」を事前に拒否する。本番は配らない（総数 0）。`mint` は先に記録してから CAW を燃やし、`_mint`（受け取り確認なし）なので再入がない。名前を移すと `transferRevision` が増える。
- **CawNamesV2Launcher**：置いた人だけが1回だけ呼べる。できるコントラクトの住所を先に計算して確かめる。
- **CawNamePrice**：価格表は固定。
- **RadixLedger**：分けるときの端数は右側に行き、合計は変わらない。0 の名前には配られない。
- **CAWDBPAnchorV4Bound**：11/24 と 12/09 の見直しのとおり。新しい問題はない。
- **42gAvatarMaker のコントラクト**：付け外しの移動は受け取り確認のない `_update` で、外を呼ばない。`buy`・`claimLaunch` は先に記録してから渡す。ミントの署名は EIP-712 で、チェーン ID・コントラクト・送る人・CAW NAME・記録のハッシュ・期限が入り、CAW NAME 1つで1回だけ。パーツは1回だけ書け、アイテムの図案は変えられない。`setCawNames` のあとはオーナーがいない。
- **送り役**：12/09 の直し（「自分で送る」の許可は commitment を知っていること、まだ有効でない記録は並べない、エラーで待っている記録を名指ししない）が入っている。POST は許したサイトからだけ、大きさの上限、1日の上限、1名前あたりの上限がある。
- **プロフィールと写真のサーバー**：写真はファイルの先頭のバイトで PNG・JPEG・GIF・WebP だけを受け付ける（SVG は受け付けない）。中継する NFT の SVG は、スクリプトを止める CSP（`sandbox`）と `nosniff` 付き。書き込みは EIP-712 の署名と、チェーン上の持ち主の確認、1時間あたりの回数制限がある。鍵を持たない。
- **翻訳サーバー**：許していないサイトからは断る。回数の制限は、プロキシの後ろでは最後の `X-Forwarded-For` で数える。
- **Indexer の Worker**：読み出しだけの API。書き込みは許したサイトからだけ。
- **署名サーバー（42gAvatarMaker）**：申し込みにはウォレット本人の署名が要る。デザインはサーバーで作り直し、送られた記録は使わない。署名する前に、持ち主・ミント済みか・見た目が使われているかをチェーンで確かめる。
- **42GRAM・42Channel の画面**：CSP は `script-src 'self'`、インラインのスクリプトなし。HTML として入れていたのは購入ガイドだけ（直した）。`check:public` が、できあがったファイルに危ない書き方がないことを確かめる。投稿のリンクは `textContent` で作り、`http`・`https` だけ、ユーザー名やパスワード入りの住所はリンクにしない。ほかのサイトは開く前に聞き、住所は xn-- の形で見せ、`noopener noreferrer` で開く。

## 公開の準備（2026-12-10 に決めたこと）

コードのバグではないが、公開の前に片づけたもの。

| 何 | 決めたこと・したこと |
| --- | --- |
| 作業メモ（やることリスト・通し稽古・テストネット・本番の置き方・引き継ぎ） | 公開しない。手順の中に、人の名前・PC のパス・個人のメールアドレスが入っているため |
| 仕組みの説明と見直しの記録（`docs/`） | 人の名前・PC のパス・メールアドレスを消して公開する |
| コミットの履歴 | 作者欄に個人のメールアドレスが入っているので、履歴なしで公開する |
| レビューしてくれた人の名前 | どこにも出さない（「有志のレビュー」とだけ書く）。画面の文言にあった内部の呼び名も、ふつうの言い方に変えた |
| ライセンス | コントラクトは GPL-3.0-or-later、それ以外は AGPL-3.0-or-later。ソースの各ファイルに SPDX の行を入れ、AGPL の全文（`LICENSE-AGPL-3.0`）、`LICENSING.md`、`NOTICE` をそろえた |
| CAW のロゴ | ライセンスの対象外（`NOTICE`） |
| 脆弱性の知らせ方 | `SECURITY.md`：攻撃に使えるバグは GitHub の非公開の報告、ふつうの不具合とご意見はテストネットのフォーム。個人のメールは書かない |
| 古い版のコード | 残して、`README.md` に「42GRAM が使っているコントラクト」と「古い版・試験用」を書いた |
| 42gAvatarMaker | 公開しない（別のリポジトリのまま） |

## 公開のときの文言（案）

「有志のレビューとテスターの報告をもとに、コントラクトとソースコードを修正しました。テストネットの段階でオープンソースにします。監査会社の監査は受けていません。」

「監査」ではなく「レビュー」と書く（監査会社の監査と取り違えられないように）。

## テスト

この見直しのあとに回したもの：
- `forge test`（1ファイルずつ）：225 件（`test/` 157、`test/bound/` 68）すべて成功
- `web`：400 件成功。`build:testnet`・`build:production`・`build:rehearsal`・`check:public` 成功
- `indexer` 90、`validator` 37、`profiles` 48、`translator` 12、`names-airdrop` 18、すべて成功
- 42gAvatarMaker：`forge test` 85、`npm run check`、署名サーバー 9 件（今日の最後の変更のあとに回した。そのあとコードは変えていない）

公開の準備（ライセンスの行・文書の手直し）のあと、公開用の写し（作業メモを除き、履歴なし）を、何も入っていない
状態から `npm ci` して回したもの：
- `forge build`、`forge test`（1ファイルずつ）225 件すべて成功。`forge fmt --check`（CI と同じ Foundry 1.8.7）成功
  （`test/bound/BoundDelegation.t.sol` の書式だけ CI に合わせた）
- `web`：ビルド前は 399 件成功・1 件スキップ（通し稽古のビルドを読むテスト）、ビルド後は 400 件成功。
  `build`・`check:public`・`build:testnet`・`build:production`・`build:rehearsal` 成功
- `indexer` 90、`indexer/worker` 7、`validator` 37、`profiles` 48、`translator` 12、`names-airdrop` 18、すべて成功
- 秘密の情報（gitleaks）：本物の鍵・トークンはなし（公開しているコントラクトの住所などの誤検知だけ）。人の名前・
  PC のパス・個人のメールアドレスもなし
- 残っているもの：CI の「試し用の画面の部品が最新か」の確認（`web/scripts/names-trial-artifacts.mjs --check`）は
  通らない。部品は、すでにチェーンに置いた試し用のコントラクトの記録で（テストがコードのハッシュで確かめている）、
  あとでライセンスの行を変えたため、いまビルドするとメタデータが違うため。42GRAM の動きには関係しない
