# 42GRAM CAW Social

caw.is のマニフェストに基づく、42 Chain（チェーン ID 421018）のオンチェーン SNS です。
CAW を焼いて作る名前の NFT（CAW NAME）がアカウントになり、投稿・返信・いいね・ReCAW・
フォローは、その持ち主の署名つきの記録として 42 Chain に残ります。掲示板の **42Channel**（`/bbs/`）も
同じ記録の上で動きます。

> **テストネットの段階です。** 有志のレビューとテスターの報告をもとに、コントラクトとソースコードを
> 修正しました。**監査会社の監査は受けていません。** コントラクトには管理者（owner／admin）がいないため、
> 置いたあとに直すことも、預けた CAW を救済することもできません。利用規約の下書きは
> [docs/TERMS.md](docs/TERMS.md) です。

- テストネット：https://42g-testnet.pages.dev/ （42Channel は https://42g-testnet.pages.dev/bbs/ ）。
  42 Chain Testnet（チェーン ID 421018001）で、価値のない testCAW を使います。
- 本番（42 Chain）：まだ置いていません。

*English summary below.*

## しくみ（かんたんに）

- **CAW NAME**（`src/CawNamesV2.sol`）：CAW を焼いて作る名前の NFT（1〜255 文字）。カードの絵はチェーン上に置かれます。
- **Deposit（Anchor V4 Bound）**（`src/CAWDBPAnchorV4Bound.sol`）：名前に CAW を預け、投稿などのたびに caw.is と同じ枚数が引かれ、
  相手と、Deposit しているほかの人に配られます。分配の計算は `src/RadixLedger.sol`。
- **投稿用の鍵**：持ち主が MetaMask で一度許可した鍵で、スマホなどからも書けます。引き出し・名前の移動はできず、
  1 日の上限・期限・取り消しがあります（[docs/DELEGATION.md](docs/DELEGATION.md)）。
- **送り役（バリデーター）**（`validator/`）：利用者の署名を受け取り、手数料（42）を立て替えてチェーンに送ります。
  チップを受け取ります。**誰でも送り役になれます**（[docs/VALIDATOR.md](docs/VALIDATOR.md)）。
- **Indexer**（`indexer/`）：チェーンの記録を読み、署名・順番・持ち主を確かめて、タイムラインにします。
- **画面**（`web/`）：42GRAM と 42Channel の画面。CAWGRAM の画面も入っています。
- **写真・プロフィール**（`profiles/`）：写真と表示名・アイコンを置く Cloudflare Worker（チェーンには載せません）。
- **翻訳**（`translator/`）：投稿を、読む人の言語に訳すためのサーバーです。置かなくても翻訳は使えます。ふだんは読む人のブラウザーの中で訳し（パソコンの Chrome の翻訳機能や、ブラウザーに読み込む翻訳データ）、このサーバーはそれができないときに使います。

## 42GRAM が使っているコントラクト

| ファイル | 役目 |
| --- | --- |
| `src/CAWDBPAnchorV4Bound.sol` | 投稿などの記録、Deposit、分配、投稿用の鍵 |
| `src/RadixLedger.sol` | Deposit の分配の計算（ライブラリ） |
| `src/CawNamesV2.sol` | CAW NAME（名前の NFT） |
| `src/CawNamePrice.sol` | CAW NAME の価格表（ライブラリ） |
| `src/CawNamesV2Launcher.sol` | CAW NAME を置くときの補助（最初の名前のミントと一緒に置く） |

## 古い版・試験用

開発の途中で作った版や試験用のものも、記録として残しています。**本番の 42GRAM はこれらを使いません**
（テストネットの testCAW だけは `src/trial/TestCAWFaucet.sol` です）。Indexer と送り役は、古い版の記録も
読める作りのままです。

| ファイル | 中身 |
| --- | --- |
| `src/CAWDBPAnchor.sol` | 最初の版（IIDP NFT の持ち主が文書のハッシュを記録する）。説明は [docs/ANCHOR_V1.md](docs/ANCHOR_V1.md) |
| `src/CAWDBPAnchorV2.sol`〜`V4.sol` | 途中の版の Anchor |
| `src/CawNames.sol` | 最初の版の名前 NFT |
| `src/trial/` | 試験用（価値のない testCAW、その蛇口、試験用の名前 NFT） |
| `indexer/auth-beta/`、`indexer/auth-trial/`、`indexer/cloudflare/` | IIDP NFT をアカウントにしていたころの試作 |
| `indexer/real-post-trial/` | 本物のチェーンで試したときの道具と、置くための画面 |

## フォルダー

| パス | 中身 |
| --- | --- |
| `src/` | Solidity のコントラクト |
| `test/` | Foundry のテスト（`test/bound/` は Anchor V4 Bound と分配） |
| `web/` | 42GRAM・42Channel・CAWGRAM の画面（Vite） |
| `indexer/` | Indexer（Node と Cloudflare Worker）。`indexer/ql1` は QL1 チェーンを読む道具 |
| `validator/` | 送り役（Node と Cloudflare Worker） |
| `profiles/` | 写真・プロフィールの Cloudflare Worker と D1 |
| `translator/` | 翻訳サーバー（Node.js だけで動く） |
| `names-airdrop/` | QL1 の名前を、同じ番号で持ち主に配るための名簿（Merkle）。本番では配りません |
| `shared/` | 画面と送り役で共通の部品 |
| `docs/` | 説明書と、これまでの見直しの記録（`AUDIT_*`） |
| `assets/` | CAW のロゴ画像（**このリポジトリのライセンスの対象外**。[NOTICE](NOTICE)） |

おもな説明書：[GUIDE](docs/GUIDE.md)（使い方）、[VALIDATOR](docs/VALIDATOR.md)（送り役）、
[CAW_NAMES](docs/CAW_NAMES.md)（名前 NFT）、[DELEGATION](docs/DELEGATION.md)（投稿用の鍵）、
[SOCIAL_ACTIONS](docs/SOCIAL_ACTIONS.md)（いいね・ReCAW・フォロー）、[BBS](docs/BBS.md)（42Channel）、
[PROFILES](docs/PROFILES.md)・[MEDIA](docs/MEDIA.md)（プロフィール・写真）、[TRANSLATION](docs/TRANSLATION.md)（翻訳）、
[CAWDBP-EXTENSIONS](docs/CAWDBP-EXTENSIONS.md)（ほかのアプリが同じ記録を使うときの約束）。

作業の記録（通し稽古・テストネット・本番の置き方のメモ）は公開していません。コードのコメントにある
`docs/TESTNET.md`・`docs/REHEARSAL.md`・`docs/PRODUCTION_PLACEMENT.md`・`docs/LAUNCH_TODO.md` は、その作業メモのことです。

## 動かす・確かめる

必要なもの：Git、Node.js 22 以上、npm、[Foundry](https://getfoundry.sh/)（`forge`・`anvil`）。

```sh
git clone --recurse-submodules <このリポジトリ>
cd <このリポジトリ>
npm ci                       # ルート（shared/ が使う）
forge build
# テストはファイルごとに回すと、メモリが少ない PC でも止まりません
for f in test/*.t.sol test/bound/*.t.sol; do FOUNDRY_GAS_LIMIT=10000000000 forge test --match-path "$f"; done

cd web && npm ci && npm run build && npm run check:public && npm run build:production && npm test && cd ..
cd indexer && npm install && npm test && cd ..
cd validator && npm ci && npm test && cd ..
cd profiles && npm ci && npm test && cd ..
cd translator && npm test && cd ..
cd names-airdrop && npm ci && npm test && cd ..
```

`test/bound/` のストレステストには、ガス上限の指定（`FOUNDRY_GAS_LIMIT`）が要ります（[test/bound/README.md](test/bound/README.md)）。

チェーンを使った通しテスト（どちらも、使い捨ての Anvil を先に起動します。開発用の公開鍵だけを使います）：

```sh
anvil --chain-id 421018 --port 18548 --gas-limit 30000000 &
CAWDBP_E2E_RPC=http://127.0.0.1:18548 node web/test/bound-web-anvil-e2e.mjs

anvil --chain-id 421018 --port 18547 --gas-limit 30000000 &
node web/test/names-mint-anvil-e2e.mjs
```

## 脆弱性・不具合の知らせ方

- **攻撃に使えるバグ**は、公開の Issue ではなく、このリポジトリの **Security → Report a vulnerability**
  から非公開で知らせてください。
- **ふつうの不具合・ご意見**は、テストネットの画面にあるフォームから送ってください。

くわしくは [SECURITY.md](SECURITY.md) です。

## ライセンス

- コントラクト（`src/`・`test/`）：[GPL-3.0-or-later](LICENSE)
- そのほかのコード（画面・Indexer・送り役・写真とプロフィール・翻訳・共通部品・名簿）：[AGPL-3.0-or-later](LICENSE-AGPL-3.0)

誰が使ってもかまいませんが、改良したものは公開してください（[LICENSING.md](LICENSING.md)）。
**CAW のロゴ画像は CAW コミュニティのもので、対象外** です（[NOTICE](NOTICE)）。`lib/` のサブモジュールと
npm のパッケージは、それぞれのライセンスに従います。

---

## English summary

42GRAM is an on-chain social network on 42 Chain (chain ID 421018), following the caw.is manifesto.
A CAW NAME (a name NFT made by burning CAW) is the account; posts, replies, likes, ReCAWs and follows are
records signed by its owner and kept on 42 Chain. The 42Channel board (`/bbs/`) runs on the same records.

**Testnet stage.** The contracts and code were fixed after volunteer reviews and testers' reports. **They have
not been audited by an audit firm.** The contracts have no owner or admin: they cannot be fixed after
placement, and deposited CAW cannot be rescued. Testnet: https://42g-testnet.pages.dev/ (42 Chain Testnet,
chain ID 421018001, testCAW with no value). Mainnet: not placed yet.

- Contracts used by 42GRAM: `CAWDBPAnchorV4Bound`, `RadixLedger`, `CawNamesV2`, `CawNamePrice`, `CawNamesV2Launcher`.
  The other contracts in `src/` and the trial folders are earlier versions and test helpers kept for the record;
  mainnet 42GRAM does not use them (the testnet's testCAW is `src/trial/TestCAWFaucet.sol`).
- Anyone can run a validator (`validator/`, [docs/VALIDATOR.md](docs/VALIDATOR.md)).
- Security issues: report privately via **Security → Report a vulnerability**, not in a public issue
  ([SECURITY.md](SECURITY.md)). Other bugs and feedback: the form linked from the testnet site.
- License: contracts GPL-3.0-or-later, everything else AGPL-3.0-or-later ([LICENSING.md](LICENSING.md)).
  The CAW logo images are not covered ([NOTICE](NOTICE)).
