# 42Channel の最初のトピック（英語）

公開の日に、42Channel に最初から立てておくトピックです（2026-12-04、持ち主の希望）。デモの掲示板のタイトルを英語にして、
1番（トピックの本文）で掲示板の使い方が分かるようにしました。

- どれも「タイトル 60 文字以内」「タイトル＋改行＋本文で 420 文字以内」に収まっています（下の文字数）。
- 本文に `>>3` のような番号を書くと、まだないコメントを指すことになり、掲示板が送りません。なので「">>" and its number」のように書いています。
- 掲示板の「トピックを立てる」で、タイトルは「タイトル」の欄に、本文は本文の欄にそのまま貼ります（空けた行も本文のうちです）。

## 立てる順番

書き込みのないトピックは、新しく立てたものほど上に出ます。いちばん上に出したい「総合」を**最後**に立てます。

| 立てる順 | 一覧での位置 | タイトル | もとのデモのタイトル | 文字数 |
| --- | --- | --- | --- | --- |
| 1 | 7 番目 | What happens at 1000 comments? | 1000 まであと少しのトピック（→ 1000 で何が起きる？） | 319 / 420 |
| 2 | 6 番目 | Anyone running a 42 Chain validator? | 42 Chain の送り役（バリデーター）を立てた人いる？ | 237 / 420 |
| 3 | 5 番目 | How many letters is your CAW NAME? | CAW NAME 何文字で取った？ | 178 / 420 |
| 4 | 4 番目 | 👎 When to use Bad | 👎 Bad の使いどころ | 282 / 420 |
| 5 | 3 番目 | Write from your phone without MetaMask | （追加）MetaMask なしでスマホから書く | 414 / 420 |
| 6 | 2 番目 | Tips: photos, translation, sharing, deleting | （追加）42Channel の使い方のコツ | 388 / 420 |
| 7 | 1 番目 | [Chat] 42Channel General Part1 | 【雑談】42Channel 総合 Part1 | 413 / 420 |

## 費用

トピック 1 つは投稿 1 つです：料金 5,000 CAW ＋ 送り役へのチップ（MetaMask の前の確認に出る額）。
今の本番の設定（`MIN_TIP_42` 0.0012、`CAW_PER_42` 21,000,000）なら、チップは 1 つ 25,200 CAW なので、7 つでおよそ 211,400 CAW です。
どの CAW NAME で立てるか（持ち主の名前か、掲示板用の名前か）は、持ち主が決めます。

## 本文

### 1. What happens at 1000 comments?（一覧の 7 番目）

タイトル：

```text
What happens at 1000 comments?
```

本文：

```text
A topic holds 1000 comments, and the first post counts as #1.
When it is full, a closing notice shows as #1001 and nobody can write any more.
Then anyone can press "Start the next topic". It makes "... Part2" with a link back to the old one.

Let's see how long this one takes to fill up!
```

### 2. Anyone running a 42 Chain validator?（一覧の 6 番目）

タイトル：

```text
Anyone running a 42 Chain validator?
```

本文：

```text
Validators collect our posts and send them to 42 Chain, and they get the tip each post pays.
Anyone who holds a CAW NAME can run one.

Is anyone running one? How did you set it up, and is it worth it?
```

### 3. How many letters is your CAW NAME?（一覧の 5 番目）

タイトル：

```text
How many letters is your CAW NAME?
```

本文：

```text
Short names cost more, but they look cool.
Names use a-z and 0-9. 8 letters or more is the cheapest.

How many did you go for? Was it worth it?
```

### 4. 👎 When to use Bad（一覧の 4 番目）

タイトル：

```text
👎 When to use Bad
```

本文：

```text
42Channel has ❤ and 👎.
❤ costs 2,000 CAW, and 1,600 of it goes to the writer.
👎 gives the writer nothing. (Both also pay the sender a tip.)
You choose one of them per comment, and you can take it back.

So when do you press 👎? Spam? Rude replies? Just disagreeing?
```

### 5. Write from your phone without MetaMask（一覧の 3 番目）

タイトル：

```text
Write from your phone without MetaMask
```

本文：

```text
No MetaMask? Use a posting key:
1. On your phone, open 42GRAM Settings → "Post from this device" and make a key.
2. Permit it once from the wallet holding your CAW NAME. You set a daily limit and an expiry.
3. Here, press "Write without MetaMask".

Lost your phone? Press "Revoke all keys" with your wallet at once. Until then, a stolen key can use its daily limit every day.
```

### 6. Tips: photos, translation, sharing, deleting（一覧の 2 番目）

タイトル：

```text
Tips: photos, translation, sharing, deleting
```

本文：

```text
- Photos: up to 4 per topic or comment.
- Translation: turn on "Translate automatically" at the bottom of the page. Language and time zone are there too.
- Sharing: after you write, "Post to 42GRAM" puts a link on the 42GRAM timeline.
- Deleting: tap "Delete" on your comment twice. Its number stays.
- No editing, so read once before sending.
```

### 7. [Chat] 42Channel General Part1（一覧の 1 番目）

タイトル：

```text
[Chat] 42Channel General Part1
```

本文：

```text
Welcome! Talk about anything here.

- Every topic and comment is a CAW post on 42 Chain: 5,000 CAW plus the sender's tip. So choose your words.
- To reply, tap a comment's number, or type ">>" and its number. Two numbers with "-" between them point to a range.
- The more ❤ a comment gets, the bigger, bolder and redder it shows.
- A topic ends at 1000. Then anyone can start Part2.
```

## 確かめた事実（2026-12-04）

- 料金：投稿 5,000 CAW、❤ 2,000 CAW のうち 1,600 が書いた人へ。👎 は書いた人には何も行かず、送り役へのチップだけ（docs/BBS.md）。
- 写真は 1 つの書き込みに 4 枚まで（`MAX_IMAGES`）。削除は自分の書き込みの「Delete」を 2 回。番号は残る。編集はない。
- 1000 で終わり（1番を含む）、1001 に終了のお知らせ、「Start the next topic」で「… Part2」と前のトピックへのリンク（`nextPartTitle`・`continuationDraft`）。
- ❤ が多いほど大きく・太く・赤く（1・3・5・10・20）。
- 名前は a〜z と 0〜9（`isValidName`）、8 文字以上がいちばん安い（`CawNamePrice`）。
- 送り役は CAW NAME を持っていれば誰でもなれる（`publishEvents` は送り役の名前の持ち主だけを確かめる）。
- 投稿用の鍵：42GRAM の Settings →「Post from this device」、掲示板の「Write without MetaMask」、鍵の画面の「Revoke all keys」。盗まれた鍵は取り消すか期限が来るまで毎日上限まで使える（docs/DELEGATION.md 2 節）。
- 英語の画面の言葉は `web/src/i18n/en.mjs` のもの（Translate automatically・Post to 42GRAM・Delete・Start the next topic）。
