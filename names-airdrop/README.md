# QL1 の名前を ID で配る（CawNamesV2 の配る名簿）

本番の名前コントラクト `src/CawNamesV2.sol` は、ローンチのときに QL1 の CAW NAME を、写し取りの時点の持ち主へ無料で配ります（同じ番号のまま）。
ここには、その名簿を作る道具と、配るリハーサルがあります。決めたことは設計書（Claude Docs「本番の CAW NAME 設計書」）にあります。

## 決まり（2026-11-15 決定）

- 写し取りの時点で QL1 にある名前を、その時点の持ち主に、同じ番号で配る。CAW は焼かない。
- 名前は caw.is と同じ a-z と 0-9 の 1〜255 文字（#1983 の 51 桁も配る）。
- 写し取りの時点で持ち主がコントラクト（マーケットに預けた名前、Safe など）の名前は配らない。ID では空いた名前になり、誰でもミントできる。
  EIP-7702 で委任した普通のウォレット（コードが `0xef0100…`）はウォレットとして扱う。
- `exclude.json` に書いた名前は配らない。今は elonmusk（#1）と donaldtrump（#2）：QL1 では前の開発者のウォレットにあるので複製しない。
  番号と名前の両方を書き、写し取りと合わなければ名簿づくりは止まる。外した理由は名簿にも残る。
- `"mintAtLaunch": true` の名前（elonmusk・donaldtrump）は、**名前コントラクトを置く取引の中で**運営にミントする（2026-11-15 決定）。
  普通の値段（1 個 100 万 CAW）を焼き、番号は QL1 と同じ（elonmusk #1、donaldtrump #2）。ミントで新しく作る名前は、今までどおり QL1 の最大番号 + 1 から。
  配る前、ほかの誰もミントできないうちに済むので、横から取られることはない。名簿に載っている名前や番号はここに入れられない（名簿づくりが止まる）。
  置くときは `src/CawNamesV2Launcher.sol` を使う：運営がこの補助に CAW を承認し、`launch(設定)` を 1 回送るだけ。

## 使い方

```sh
cd names-airdrop && npm ci
# 1. 写し取り（QL1 の全履歴ノードから、決めたブロックで読む。読むだけ）
node scripts/snapshot-ql1.mjs --block <ブロック番号> --out snapshot.json
# 2. 名簿を作る（公開するファイル。exclude.json の名前は外す）。デプロイに使う root / total / firstMintId が表示される
node scripts/build-list.mjs snapshot.json list.json
# 3. リハーサル（forge build と anvil --chain-id 31337 が必要）
node e2e/rehearsal.mjs --list list.json
```

GitHub Actions の「CAW NAME V2 delivery list」を手動で動かすと、1 と 2 をブロック番号を指定して行い、結果をダウンロードできます。

`list.json` の木は OpenZeppelin の StandardMerkleTree（`["uint256","address","string"]`）の形式です。
誰でも `@openzeppelin/merkle-tree` で読み込み、root と各証明を作り直して確かめられます。

## リハーサルの結果（2026-11-15、手元の Anvil）

QL1 の実際の名前 3,927 個（持ち主は仮のアドレス）を、100 個ずつ 40 回で配りました。
**42 Chainの 1 ブロックの上限は 10,000,000 gas**（2026-11-15 の試験で確認）なので、100 個の束（約 1,100 万 gas）は送れません。
本番は **60 個ずつ**（1 回 約 650 万 gas）、約 66 回に分けて送ります（`e2e/rehearsal.mjs` の初期値も 60）。

| 項目 | gas |
| --- | --- |
| 配る合計 | 約 3 億 8,854 万 |
| 1 個あたり | 約 98,900 |
| いちばん大きい束（100 個） | 約 1,103 万 |

名前コントラクトを置き、同じ取引で elonmusk（#1）と donaldtrump（#2）をミントする取引は、カードの丸いロゴ（`assets/caw-round-mark.png`）込みで約 724 万 gas でした。
42 Chainでの手数料は、この gas に ID の gas 価格をかけた額です。1 回の束が ID のブロックの上限に収まるかは、ID の試験版で確かめます。
