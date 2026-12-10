# CIP-0003 実験: Reorg回復とローカル2ノード照合

**Scope:** AnvilローカルEVM、read-only、全履歴再スキャン。**本番の独立ノード同期実装やFinality保証ではありません。**

## 再現手順

1. リポジトリで `git submodule update --init --recursive && forge build`
2. `indexer` へ移動し、`npm install --ignore-scripts`
3. 別のターミナルで `anvil --host 127.0.0.1 --port 8545 --chain-id 31337 --hardfork cancun`
4. `indexer` から `npm run test:reorg`

**毎回、新しいAnvilプロセスで実施してください。** 標準公開開発用mnemonicとテストETHのみ利用します。外部RPCや実資産ウォレットは使用しないでください。

GitHub Actionsは `.github/workflows/reorg-peers.yml` が環境を準備・検証します。

## 実際に検証したもの

- ERC-721 mintとAnchor V2への署名付き`post.create`をAnvil上の成功txとして作成。
- `evm_snapshot`の後、分岐AでNFTをAlice→Bobへ移転し、Bobが`post.update`。
- 分岐Aを独立したローカルIndexerプロセス1でHTTP公開し、RPCからの別の全履歴再計算と照合。
- `evm_revert`で分岐AのNFT移転・投稿を巻き戻し、分岐BでAliceが`post.delete`。必要なら`evm_mine`して**同じ高さ・異なるブロックハッシュ**を作る。
- Indexerは新しい正規チェーンからNFT Transfer、Anchor receipt、ABI calldata、署名、投稿を全て再検証して状態を再構築。Bob移転と編集は結果から消え、Aliceの削除が反映。
- 過去のPeerは`PEER_FORK`、改ざんされた投稿レスポンスは`PEER_DIVERGENCE`。古い分岐のcursorを新しいPeerに送るとHTTP 409 `CURSOR_REORGED`。
- 別のローカルIndexerプロセス2が分岐Bの候補をHTTPで提供し、独立したRPC再計算のイベント列・投稿状態と一致。
- **もし最終確定済みと宣言したチェックポイントが変更された場合**は`FINALITY_VIOLATION`として処理停止（回復を黙って許さない）。

## アーキテクチャと限界

`indexer/src/recovery.mjs` は`reconcileWithCanonicalChain(profile, rpc, previous)`を提供し、過去のチェックポイントと現行チェーンの同一高さのhashを比較します。相違があれば`scanNetwork()`でNFT発行起点から**完全再スキャン**し、古いスナップショットの投稿・nonce・revisionを引き継ぎません。完全に検証された次スナップショットのみ呼び出し側で原子的に保存可能です（現E2Eは保存前の状態も検証）。

`fetchUntrustedPeerView()`はローカル`127.0.0.1` / `localhost`の同期ページを受信し、`comparePeerWithLocal()`で**自分のRPCから検証済みのローカル結果**と一致するか照合します。HTTP応答だけで確定履歴とはしません。テスト用のJSON paginationはCIP-0003の規範的DAG-CBOR同期形式とは異なります。現在はPeerのデータを使って不足部分を補完する本格的なP2P転送や、複数ソースからの最終性証明を実装していません。

現状の信頼状態は`UNVERIFIED_RPC`、確定性は`FINALITY_UNKNOWN`です。Anvilの`evm_snapshot/evm_revert`はテスト用の人工的な分岐であり、42 Chainのコンセンサス上のReorgを実測したものではありません。不可逆確定の定義、永続DBの増分再生、過去Transfer履歴の完全性証明、複数RPCの独立照合、P2P同期の規範CBOR互換性は、本番公開前の未完了事項です。

## 成功条件

同じブロック高さで分岐AとBのハッシュが異なる／分岐Aの更新履歴・BobのTransferは正規投影に存在しない／分岐Bの削除が正規投影にある／別々のローカルプロセスの結果が一致／旧カーソルは409／故意に改ざんしたPeer投稿は拒否／`FINALITY_VIOLATION`は安全側停止、のすべてをアサートします。

**Draft PRのままです。mainへの自動マージ、外部チェーンへのデプロイ、公開ノード運用は行っていません。**
