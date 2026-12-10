# CAWDBP Anchor（最初の版）

> **古い版の説明です。** 42GRAM はこの版を使っていません。いまの 42GRAM が使うコントラクトは、
> リポジトリの [README](../README.md) を見てください。この文書は、このリポジトリの最初の README です。

IIDP NFT の所有者が文書ハッシュを追記する、最小構成の Solidity レジストリです。

## 仕様

- デプロイ時に IIDP ERC-721 コントラクトを指定し、そのアドレスを固定します。
- `anchor(tokenId, documentHash)` を呼べるのは、その NFT の現在の所有者だけです。NFT の移転承認を受けた代理人・オペレーターには登録権限を与えません。
- 文書ハッシュ、登録者のアドレス、ブロック時刻を保存します。履歴は NFT ごとに 0 始まりのインデックスで追記され、変更・削除する機能はありません。
- ゼロハッシュと同じ NFT 内での重複ハッシュを拒否します。異なる NFT では同じハッシュを登録できます。
- NFT を譲渡すると、新しい所有者が以後の登録権限を持ちます。過去の登録者・時刻は変わりません。
- NFT の焼却後も履歴は読めます。同じトークン ID が再発行された場合も、既存履歴と重複判定を引き継ぎます。

`documentHash` は任意の非ゼロ `bytes32` です。文書本体や個人情報を保存しません。利用側でハッシュ方式と対象バイト列を統一してください（例：文書の生バイト列の Keccak-256）。記録するのは所有者によるハッシュの登録であり、文書の内容・著作者・本人性を検証するものではありません。

## ファイル

| パス | 内容 |
| --- | --- |
| `src/CAWDBPAnchor.sol` | 追記専用レジストリ |
| `src/CawNames.sol` | CAWを焼いて発行するユーザー名NFT（caw.is仕様、未デプロイ。[docs/CAW_NAMES.md](CAW_NAMES.md)） |
| `test/mocks/MockCAW.sol` | テスト専用のCAW（誰でも発行できる） |
| `test/mocks/MockArtNFT.sol` | テスト専用のアートNFT（NFTアイコンの確認用） |
| `profiles/` | 共有プロフィールとNFTアイコンの Cloudflare Worker + D1（SNS側、未デプロイ。[docs/PROFILES.md](PROFILES.md)） |
| `translator/` | 投稿を読む人の言語に訳すサーバー（42GRAM と 42Channel。Node.js だけで動き、Cloudflare の機能は使わない。未デプロイ。なくても、読む人のブラウザーの中で訳せる（Bergamot、`web/scripts/fetch-bergamot.mjs`）。[docs/TRANSLATION.md](TRANSLATION.md)） |
| `docs/DELEGATION.md` | 投稿用の鍵（委任）の仕様案（2026-12-02、未実装）：持ち主が MetaMask で一度許可した鍵が、決めた範囲の記録に署名できる（引き出し・名前の移動はできない）。1 日の上限・期限・取り消し、コントラクト（RC2）・Indexer・送り役・画面の変更 |
| `docs/CAWDBP-EXTENSIONS.md` | CAWDBP の拡張の決まり（案）。ほかの UI が CAWDBP を使うときの約束：本文に意味を書かない、新しい機能は新しい記録の種類で、投稿の場所は `space`（42Channel は `42gram.bbs`）、書いたアプリは `client`（42GRAM は `42gram`、42Channel は `42channel`。表示・集計用で出し分けには使わない）、知らないものは読み飛ばす |
| `test/CawNames.t.sol` | 価格表、名前の規則、焼却、重複、譲渡、tokenURI、Anchor V2 との組み合わせ、ファズテスト |
| `test/mocks/MockIIDPNFT.sol` | OpenZeppelin ERC-721 を用いた模擬 IIDP NFT |
| `test/CAWDBPAnchor.t.sol` | 権限、重複、履歴、譲渡・焼却、イベント、ファズテスト |
| `test/MockIIDPNFT.t.sol` | 模擬 NFT の発行・焼却テスト |
| `foundry.toml` | コンパイラー、依存関係、テスト設定 |
| `.github/workflows/foundry.yml` | push / pull request / 手動実行での自動検証 |

## 実行方法

[Foundry](https://getfoundry.sh/introduction/installation/) をインストールし、CI と同じバージョンを選択します。

```sh
foundryup --install v1.8.7
git clone --recurse-submodules <このリポジトリ>
cd <このリポジトリ>
forge fmt --check
forge build --sizes
forge test -vvv
```

既存のチェックアウトでは `git submodule update --init --recursive` で依存関係を取得します。

CI と同じファズ回数で実行する場合：

```sh
FOUNDRY_PROFILE=ci forge test -vvv
```

PowerShell では `$env:FOUNDRY_PROFILE = 'ci'` を設定してから `forge test -vvv` を実行します。

AnchorV4Bound（bound-v1）のテストは `test/bound/` に分けてあります。ストレステストを含むため、
実行にはガス上限の指定が要ります（既定設定では該当の3件だけが上限超過で落ちます）。
詳しくは `test/bound/README.md` を見てください。

## API

| 関数 | 内容 |
| --- | --- |
| `iidp()` | 固定された IIDP NFT アドレス |
| `anchor(tokenId, documentHash)` | 履歴を追記し、そのインデックスを返す |
| `anchorCount(tokenId)` | 登録件数。履歴がなければ 0 |
| `getAnchor(tokenId, index)` | `documentHash`、`submitter`、`timestamp` を返す。範囲外はエラー |
| `isAnchored(tokenId, documentHash)` | その NFT の履歴にハッシュが存在するか |

登録時に `DocumentAnchored(tokenId, index, submitter, documentHash, timestamp)` を発行します。存在しない・焼却済み NFT の登録では IIDP 側の `ownerOf` エラーをそのまま返します。

## 固定バージョン

- Foundry: `v1.8.7`
- Solidity: `0.8.30` / EVM: `cancun`
- forge-std: `v1.17.0` (`f3dae6e6ee381f25eb6a246f7da9b85c91a68219`)
- OpenZeppelin Contracts: `v5.7.0` (`cab19933c33c2ad1d4c7a84864a3601dddfd16f3`)

ライブラリは Git submodule のコミットで固定し、GitHub Actions もコミット SHA で固定しています。CI は読み取り権限だけを使用し、整形確認、ビルド、各ファズテスト 1,000 回を含むテストを実行します。秘密鍵や RPC 接続は不要です。

## 利用範囲

`MockIIDPNFT` は誰でも発行できるテスト専用 NFT です。本番の本人確認には利用しません。Anchor は指定された IIDP の `ownerOf` を信頼し、コンストラクターではアドレスにコードがあることだけを確認します。IIDP のアップグレード、移転、トークン ID の再利用方針は、利用する IIDP 側で管理してください。Anchor 自体に管理者、アップグレード、課金、送金の機能はありません。

このリポジトリは実装とテストを提供します。チェーンへのデプロイや第三者によるセキュリティ監査は含みません。
