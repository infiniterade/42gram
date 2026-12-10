# CAWDBP Indexer — CIP-0003 読み取り専用 MVP

**状態:** 実験版 / test-only / 未監査 / 未デプロイ / **CIP-0001〜0003完全準拠ではない**。

既存 Anchor V1 は変更せず、Anchor V2 開発ブランチを元にした
`feature/cip0003-indexer-mvp` に収録した独立 Node.js サブプロジェクトです。

## 何をするか

- AWP-0001 の `EventCommitted` と ERC-721 `Transfer` の **全履歴**を設定した起点から取得。
- RPC の `eth_chainId`・genesis hash・Anchor/NFT runtime code hash をネットワーク設定と照合。
- ブロック番号・親 hash 連続性を確認し、トランザクション・receipt・log を突合。
- `publishEvent(..., envelopeBytes)` を厳密 ABI 再エンコードし、commitment を Keccak-256 で検証。
- NFT の mint からの所有履歴、**self-transfer を含む transferRevision**、A→B→A の旧署名失効を再生。
- Strict DAG-CBOR、body schema、bodyDigest、EIP-712署名、期限、nonce、valid sequence、previous digest を検査。
- `post.create` / `post.update` / `post.delete` による公開投稿の表示用状態を再構築。
- caw.is のソーシャル操作 `post.like` / `post.unlike` / `post.recaw` / `post.unrecaw`（42GRAM 独自）/ `account.follow` / `account.unfollow` を検証し、いいね・リコー・フォローの状態を再構築（[SOCIAL_ACTIONS.md](../docs/SOCIAL_ACTIONS.md)）。
- 成功 Anchor の commitIndex と有効イベントの sequence を**別々**に扱う。
- 未知・欠損を勝手に有効化しない。INVALID / PENDING_DEPENDENCY を記録。
- 読み取り専用 JSON API で検証結果、全Anchor、NFT Transfer、投稿一覧を閲覧。

**重要:** `VALID_PENDING_FINALITY` はオフチェーン署名・スキーマ等の検査に合格した**単一 RPC に基づく暫定状態**です。
`FINALITY_UNKNOWN` / `UNVERIFIED_RPC` のままです。42 Chain の FINALIZED 認定ではありません。
チェーンソースの完全性・正規性について、信頼できる複数RPCや自立検証はまだありません。

## 実行準備

再開可能なローカルSQLite試作とNFTアカウント別の読み取りAPIは
[DATABASE.md](./DATABASE.md) を参照してください。公開DBや実IIDP接続ではありません。

Node.js 22以上を用意します。作業ディレクトリは `indexer/` です。

```sh
cd indexer
npm install --ignore-scripts
npm test
cp network-profile.example.json network-profile.json
```

本番（42GRAM CAW Social、AnchorV4Bound／bound-v1）用のひな形は
`network-profile.production.example.json` です。本番のコントラクトを置いたら、
`__PRODUCTION_...__` の値（アドレス、コードハッシュ、デプロイブロック）を
チェーンから読み直した実値に置き換えて使います。Cloudflare の Indexer Worker
（`indexer/worker/wrangler.toml` の `[vars.PROFILE]`）にも同じ値を入れます。

`network-profile.json` の以下を、**実際にデプロイ・確認したチェーンの値**へ置き換えます。

| キー | 意味 |
|---|---|
| `chainId` | RPCのchainIdと完全一致 |
| `genesisBlockHash` | block 0 のhash |
| `anchorAddress` / `anchorRuntimeCodeHash` | 実デプロイAnchor V2のアドレスと`keccak256(runtimeCode)` |
| `anchorDeploymentBlock` | Anchorデプロイブロック |
| `collections[].address` | 対象ERC-721 NFT |
| `collections[].runtimeCodeHash` | NFTの`keccak256(runtimeCode)` |
| `collections[].deploymentBlock` | **mint含む全Transferを取得できる正確な起点** |
| `chunkSize` | RPCのeth_getLogsに依存、最大1000 |
| `maxBlockCount` | 初回実装の処理ブロック数の上限 |
| `confirmations` | 先端から除外するブロック数。**確定性の証明ではない** |

例の `0x000...` ハッシュはダミー値です。**そのまま本番に使わないでください。**
先行するERC-721の作成・mint履歴が欠ければ、有効な所有権として判定しません。
実IIDPがERC-721か、42 Chainに履歴RPCがあるかは現時点で未確認です。
秘密鍵・ウォレット接続は不要です。

### 同期（同期ごとに完全再生）

```sh
CAWDBP_RPC_URL=https://YOUR_EVM_RPC npm run sync
```

Windows PowerShellでは以下のように実行します。

```powershell
$env:CAWDBP_RPC_URL = "https://YOUR_EVM_RPC"
npm run sync
```

`CAWDBP_PROFILE` で設定ファイルパス、`CAWDBP_SNAPSHOT` で出力先を変更できます。
実装はスキャン完了後、結果を一時ファイルから**原子的に置換**します。
途中でRPCやヘッダの整合が壊れた場合はエラーで停止し、古いsnapshotを残します。
増分同期・reorg共通祖先からの巻き戻しは未実装で、再同期時は全履歴を読み直します。

### API（デフォルトはlocalhostのみ）

```sh
npm run serve
```

- `GET http://127.0.0.1:8787/v1/sync/status`
- `GET http://127.0.0.1:8787/v1/sync/anchors?limit=100&cursor=...`
- `GET http://127.0.0.1:8787/v1/sync/transfers?limit=100&cursor=...`
- `GET http://127.0.0.1:8787/v1/posts?limit=100&cursor=...`
- `GET http://127.0.0.1:8787/v1/likes` / `/v1/recaws` / `/v1/follows`（同じページング）
- `GET http://127.0.0.1:8787/v1/media/<CIDのバイト列（0x…72桁）>` — その写真を載せている投稿の数 `{ livePosts, deletedPosts }`（42GRAMのプロフィールWorkerが、削除された投稿の写真を片付ける前に確認します。[MEDIA.md](../docs/MEDIA.md)）

APIの`cursor`はこの実験版だけの不透明なbase64url JSONです。同期CIPで提案されている
**規範的なDAG-CBORカーソルや`application/vnd.cawdbp.sync+cbor`には未対応**であり、
完全なノード間相互運用を名乗れません。
カーソルの snapshot hash が変わればHTTP 409 `CURSOR_REORGED` を返します。
サーバーはデフォルトで `127.0.0.1` にのみバインドします。公開インターネットへ直接露出しないでください。

## 現状の未実装・セキュリティ上のゲート

このブランチでは、コレクションのEIP-1967実装スロットが非ゼロのとき、
実装履歴を検証できないため同期を拒否します。これはIIDPを含むプロキシへの
対応完了ではなく、未検証のまま実運用することを防ぐ暫定措置です。
ローカル書き込み画面は確認済み表示とは別に先端まで再走査してから署名します。
先端のビューは未確定であり、チェーンの最終確定を意味しません。

1. **2系統以上の独立RPC/headers・receipt・Transfer完全性の照合**、または独立チェーン検証。
2. 42 Chainに適合する**確定性ポリシー**の実測・採択（confirmations数だけでは不十分）。
3. Incremental DB、復旧可能なスナップショット、reorg時の差分ロールバック、RPCのバックオフと冗長化。
4. 各メディアCIDの内容取得・検証・保存、IPFS/P2P複製。現在はCIDの基本バイト形式だけ検査。
5. peer-to-peer相互運用（CIP-0003 CBOR sync wire / cursor / snapshot署名・検証）。
6. CIP全仕様の確定版と署名済みバイトベクトルを使った独立実装の照合、実チェーンE2Eテスト、監査。
7. 既存チェーンへのデプロイは行わない。外部提供前にRPC制限・APIレート制限・秘密情報管理が必要。

**PRを`main`へマージしても本番運用可能という意味にはなりません。**
まずMock ERC-721とAnchor V2をローカルチェーンにデプロイしてE2Eを行い、その後検証済みの開発ネットワークで動作確認する順番を推奨します。
