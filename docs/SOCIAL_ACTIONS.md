# ソーシャル操作（caw.is 仕様：いいね・ReCAW・フォロー）

**状態:** 実験版 / 未監査。Anchor V2 と署名 Envelope の形式は変わりません。Body の種類（`kind`）が増えるだけです。

caw.is のマニフェストと参照実装（`ActionType { CAW, LIKE, UNLIKE, RECAW, FOLLOW, UNFOLLOW, ... }`）にある
ソーシャル操作を、CAWDBProtocol の署名イベントとして追加します。投稿（CAW）と同じく、NFTアカウントの所有者が
EIP-712 で署名し、`publishEvent` で Anchor に載せます。Indexer が検証して状態を再構築します。

## Body の形式

| kind | フィールド | 内容 |
| --- | --- | --- |
| `post.like` | `kind`, `createdAt`, `target` | 投稿（`target` = 32バイトの投稿ID）にいいね |
| `post.unlike` | `kind`, `createdAt`, `target` | いいねを取り消す |
| `post.recaw` | `kind`, `createdAt`, `target` | 投稿を ReCAW（リポスト相当） |
| `post.unrecaw` | `kind`, `createdAt`, `target` | ReCAW を取り消す（**42GRAM 独自の拡張**） |
| `account.follow` | `kind`, `createdAt`, `targetContract`, `targetTokenId` | NFTアカウントをフォロー |
| `account.unfollow` | `kind`, `createdAt`, `targetContract`, `targetTokenId` | フォローを解除 |
| `post.bad` | `kind`, `createdAt`, `target` | 投稿に 👎（**42GRAM BBS 独自の拡張**、[BBS.md](BBS.md)） |
| `post.unbad` | `kind`, `createdAt`, `target` | 👎 を取り消す（同上） |

- `targetContract` は20バイト、`targetTokenId` は32バイト（ビッグエンディアン）。チェーンIDは署名チェーンと同じです。
- 余分・不足のキーは `INVALID_SCHEMA`、未知の kind は `UNSUPPORTED_BODY_KIND` で無効になります。
- 本文・メディアは持ちません。引用ReCAW（本文付き）は未対応です。

## Indexer の判定（チェーン上の順序で再生）

| 状況 | 結果 |
| --- | --- |
| 存在しない投稿・削除宣言済みの投稿へのいいね／ReCAW | `INVALID_POST_TARGET` |
| 同じアカウントから同じ投稿への2回目のいいね／ReCAW | `DUPLICATE_ACTION` |
| いいねしていない投稿の `post.unlike`、ReCAW していない投稿の `post.unrecaw` | `ACTION_NOT_ACTIVE` |
| 自分のNFTアカウントをフォロー | `SELF_FOLLOW` |
| 許可コレクション外・未発行・焼却済みのNFTをフォロー | `INVALID_FOLLOW_TARGET` |
| フォロー済みのアカウントを再フォロー | `DUPLICATE_ACTION` |
| フォローしていないアカウントの `account.unfollow` | `ACTION_NOT_ACTIVE` |

- 無効なイベントは他の無効イベントと同じく commitIndex を消費し、sequence は進みません。
- 自分の投稿へのいいね・ReCAWは有効です（参照実装もチェーン上では許可しています）。
- いいね・フォローは NFT アカウントに属します。NFT が移転しても残り、新しい所有者が取り消せます。
- 投稿が後から削除宣言されても、過去のいいね・ReCAWの記録は残ります（タイムラインには表示しません）。
- caw.is に UNRECAW はないため、ReCAWの取り消しはありません。

## スナップショットと API

スナップショットに `likes` / `recaws` / `follows` を追加しました（チェーン上の位置順）。

```json
{ "likes":   [{ "accountRef": "...", "postId": "0x...", "eventCommitment": "0x...", "position": [5, 0, 0] }],
  "recaws":  [{ "accountRef": "...", "postId": "0x...", "eventCommitment": "0x...", "position": [6, 0, 0] }],
  "follows": [{ "accountRef": "...", "target": "cawdbp:eip155:...", "eventCommitment": "0x...", "position": [7, 0, 0] }] }
```

読み取り API に `GET /v1/likes`・`/v1/recaws`・`/v1/follows` を追加しました（ページングは `/v1/posts` と同じ）。
これらの項目がない古いスナップショットでは空配列を返します。ピア比較（CIP-0003 の収束確認）もこの3つを比較します。
SQLite の `posts` テーブルと D1 試作は変更していません（ソーシャル状態はスナップショット JSON に含まれます）。

## 含まないもの

- **CAW トークンの支払い**（いいね・ReCAW・フォローで投稿者やステーカーへ CAW を送る仕組み）。Anchor に課金・送金の機能がないため扱いません。
- DM、ガスレス送信、セッションキー。
- 公開テストネット・本番チェーンへのデプロイ。

## ReCAW の取り消し（`post.unrecaw`、42GRAM 独自）

caw.is のマニフェストにも参照実装（`ActionType`）にも、ReCAW を取り消す操作はありません。42GRAM では使い勝手のために
`post.unrecaw` を加えました。

- 自分の有効な ReCAW を取り消します。取り消したあと、同じ投稿をもう一度 ReCAW できます（新しいイベントとして記録）。
- 元の投稿が削除宣言されたあとでも取り消せます（`post.unlike` と同じ）。
- 取り消しは「ReCAW をやめた」という新しい記録の追加です。ReCAW した記録そのものはチェーンに残ります。
- 将来、ReCAW に CAW の支払い（元の投稿者とステークプールに半分ずつ）を実装しても、**取り消しで CAW は戻りません**。
- caw.is の参照実装だけを読む他の SNS では、取り消しは反映されません（ReCAW したままに見えます）。

