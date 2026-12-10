# AnchorV4Bound（bound-v1）のテスト

このフォルダの7スイート（40テスト）は、`src/CAWDBPAnchorV4Bound.sol` と
`src/RadixLedger.sol` のためのテストです。通常の `test/` 直下のスイートとは
実行条件が違うため、分けて置いてあります。

## 実行方法

```sh
FOUNDRY_GAS_LIMIT=10000000000 forge test --match-path "test/bound/*"
```

PowerShell では `$env:FOUNDRY_GAS_LIMIT = '10000000000'` を設定してから
`forge test --match-path "test/bound/*"` を実行します。

## なぜガス上限の指定が要るのか

3件のストレステストが、1テストの中で数千回のアカウント操作や投稿を回します
（4,096アカウントの登録順の検証、1,200投稿の長期ラン、容量限界付近の残余の検証）。
リポジトリ既定のガス上限（`foundry.toml` の既定値、2^30）のままだと、この3件は
上限超過で落ちます。

- `test4096AccountsAnd512BitProducts`（RadixLedger.t.sol）
- `testLongRun_1200PostsDormantWeiAndExactSmallTransfers`（LedgerMixed.t.sol）
- `testNearCapacityResidualCannotRegrowInAnyRegistrationOrder`（RewardDistribution.t.sol）

これはテスト設定の問題で、本番コードの問題ではありません。既定設定の
`forge test` では全体が「183 passed / 3 failed」になり、落ちるのは上記3件だけです
（既存スイートは 146/146 合格）。`FOUNDRY_GAS_LIMIT=10000000000` を付けると
40/40 合格します。

このガス上限はローカルのストレステスト専用の値で、デプロイ先チェーン
（42 Chain、chainId 421018）のブロックガス上限 10,000,000 とは別物です。
実操作のガス実測は統合レポート（社内記録）を参照してください。
