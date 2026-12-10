# セキュリティ / Security

## 脆弱性（攻撃に使えるバグ）の知らせ方

コントラクト・送り役・Indexer・画面などに、攻撃に使えるバグ（預けた CAW を取られる、他人の名前で書ける、
サーバーを止められる、など）を見つけたときは、**公開の Issue には書かず**、このリポジトリの
**Security → Report a vulnerability**（GitHub の非公開の報告）から知らせてください。報告は、
このリポジトリの持ち主にだけ見えます。

書いてほしいこと：
- どこで（ファイル・関数・画面・サーバー）
- 何が起きるか、どうすれば起きるか（手順や、テストのコード）
- 本番（42 Chain）で起きるか、テストネットで確かめたか

お願い：
- 確かめるときは、テストネット（42 Chain Testnet）や手元の Anvil を使ってください。本番で、ほかの人の
  CAW や記録に触らないでください。
- 直るまでは、内容を公開しないでください。

バグ報奨金の条件は、[docs/TERMS.md](docs/TERMS.md) と公開のときの案内に従います。

## ふつうの不具合・ご意見

攻撃に使えない不具合（表示が崩れる、動きがおかしい、など）やご意見は、テストネットの画面にある
[不具合・ご意見のフォーム](https://docs.google.com/forms/d/e/1FAIpQLSe7JrC9M7hobbibNu6I_i6oYHg04DTUgWDlF6b4nMdL3W0fOA/viewform)
から送ってください。

## 監査について

コントラクトとソースコードは、有志のレビューとテスターの報告をもとに修正しました。**監査会社の監査は
受けていません。** これまでの見直しの記録は `docs/AUDIT_*.md` にあります。コントラクトには管理者
（owner／admin）がいないため、置いたあとに直すことも、預けた CAW を救済することもできません。

---

## Reporting a vulnerability

If you find a bug that can be used in an attack (taking deposited CAW, writing as someone else's name,
stopping a server, …) in the contracts, the validator, the Indexer or the pages, **do not open a public
issue**. Report it privately through this repository's **Security → Report a vulnerability** (GitHub
private vulnerability reporting). Only the owner of this repository can see it.

Please include where it is, what happens and how to make it happen (steps or a test), and whether it
affects 42 Chain mainnet or you checked it on the testnet. Test on 42 Chain Testnet or a local Anvil,
never with other people's CAW or records on mainnet, and keep it private until it is fixed.

Other bugs and feedback: the [bug report and feedback form](https://docs.google.com/forms/d/e/1FAIpQLSe7JrC9M7hobbibNu6I_i6oYHg04DTUgWDlF6b4nMdL3W0fOA/viewform)
linked from the testnet site.

The contracts and code were fixed after volunteer reviews and testers' reports. **They have not been
audited by an audit firm.** The contracts have no owner or admin: they cannot be fixed after placement,
and deposited CAW cannot be rescued.
