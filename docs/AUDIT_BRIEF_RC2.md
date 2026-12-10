# 42GRAM CAW Social — RC2 review brief (posting keys)

> 日本語のまとめ：RC1（監査をお願いしている版）に「投稿用の鍵（委任）」を足した RC2 の、差分の説明です。
> 変わったのは `src/CAWDBPAnchorV4Bound.sol` だけで、ほかの 4 ファイルは RC1 と同じです。
> CAW NAME の持ち主が、別の鍵に「決めた種類の記録だけ・1 日に決めた CAW まで・決めた期限まで」署名を任せられます。
> 鍵は引き出し・名前の移動・鍵の設定ができません。持ち主はいつでも 1 本ずつ、またはまとめて取り消せます。
> 「鍵が任された範囲を超えられないか」「上限を超えて使えないか」「取り消した鍵や前の持ち主の鍵が使えないか」を
> 中心に見てもらうようお願いしています。指摘の書き方は RC1 の資料（`AUDIT_BRIEF.md`）と同じです。

**Status:** RC2 draft, not audited, not deployed. It replaces RC1 for production (nothing is deployed
to production yet). Please review the **difference from RC1**; everything in `AUDIT_BRIEF.md`
(RC1) still applies unless this brief says otherwise.

## Why

Today only the wallet that holds a CAW NAME can sign the name's events, so on a phone people must
open the page inside the MetaMask app; LINE's own browser and Chrome cannot write. RC2 lets the
holder permit a **posting key** once (one `setDelegate` transaction from MetaMask). A browser keeps
that key and signs events itself; the validator sends them as before. The key cannot withdraw,
move the name, or set keys. The holder can take it back at any time. Design and reasoning:
`docs/DELEGATION.ja.md` (Japanese; the contract's comments call it `docs/DELEGATION.md`).

## What changed (files and hashes)

| File | RC1 SHA-256 | RC2 SHA-256 |
| --- | --- | --- |
| `src/CAWDBPAnchorV4Bound.sol` | `24428955299a2b4ac9792289f024e2071993cc64f22aaa7b41fe4301627f7a59` | `da86ed412eeee7edb33b775aea64d7a64999bda649875022f75ec0077a5cd41a` |
| `src/RadixLedger.sol`, `src/CawNamePrice.sol`, `src/CawNamesV2Launcher.sol` | unchanged | unchanged |
| `src/CawNamesV2.sol` | `04f2da91dccde081845b02d7fa4927e2ed1aa40aa6e64ad1cea6292aed8708d3` (the review repository's `main`, 2026-11-26: NFT description only) | unchanged from that |
| `test/bound/BoundDelegation.t.sol` | — | new (19 tests) |

In the private review repository, branch `rc2` against `main` shows the whole change: `src/CAWDBPAnchorV4Bound.sol`
(+201 −39 lines), `test/bound/BoundDelegation.t.sol` (new), this brief and the design note `docs/DELEGATION.ja.md`.
Runtime size 15,899 bytes (EIP-170 limit 24,576). Tests: **215 pass** (`FOUNDRY_GAS_LIMIT=10000000000
forge test`, forge 1.5.1, solc 0.8.30, offline), including all of RC1's. The measurements in `audit/` were
not run again for RC2: they use cheatcodes (`vm.lastFrameGas`, `vm.eip`) newer than the forge used here.
An event signed by a key adds reads and one write of its `Delegation` (two slots); an owner-signed event
takes RC1's path, apart from the loop body moved into `_publishOne`. Gas has not been measured again.

## The change in the contract

- `BOUND_VERSION` is now **3**. The EIP-712 domain is unchanged (`"CAWDBProtocol"`, version `"3"`):
  the domain includes the contract address, so no RC1 signature is valid here, and the signed
  `Auth` and envelope are byte-for-byte the same format.
- **Storage:** `delegationOf[collection][tokenId][key]` =
  `Delegation { transferRevision, expiresAt, dailyCap, epoch, scope, day, spent }` and
  `delegateEpoch[collection][tokenId]`.
- **`setDelegate(collection, tokenId, key, expiresAt, dailyCap, scope)`** — the name's current holder
  only (`_holder`, the same as RC1's owner check). `key ≠ 0`, `key ≠ msg.sender`,
  `now < expiresAt ≤ now + 365 days` (`MAX_DELEGATION`), `dailyCap ≥ 1`, and `scope & 0xFF` non-zero and a
  subset of `DELEGATE_ACTION_BITS` (0xBF: actions 0-5 and 7; 6 is not an event). Stores the name's
  current `transferRevision` and `delegateEpoch`. Setting the same key again replaces it, **including
  today's count** (`day`, `spent` back to 0).
- **`revokeDelegate(collection, tokenId, key)`** deletes the entry; **`revokeAllDelegates`** increments
  the epoch, so every key set before is dead. Holder only.
- Events `DelegateSet`, `DelegateRevoked`, `DelegatesRevokedAll`; errors `InvalidDelegate`,
  `InvalidDelegation`.
- **`_check` now returns `(reason, key)`.** For an event whose recovered signer is not `a.owner`:
  - no entry for that signer → `SKIP_SIGNATURE` (5), as in RC1;
  - the envelope seal must be signed by **the same signer** (RC1: by the owner) → else
    `SKIP_ENVELOPE_SEAL` (11);
  - after the transfer-revision check: the entry's revision and epoch must be the current ones, not
    expired, `a.action < 8` and the action's bit in `scope` → else **`SKIP_DELEGATE` (16)**;
  - after the balance check: today's `spent` (0 if `day` is not today, UTC) plus this event's
    `cost + toValidator` in whole CAW must be ≤ `dailyCap` → else **`SKIP_DELEGATE_LIMIT` (17)**;
  - the validator check stays last, so the reasons of RC1 keep their meaning.
  An event signed by the owner goes exactly the RC1 way (`key == address(0)`).
- `publishEvents`' loop body moved to `_publishOne` (stack depth); after a key's event is committed
  it adds its spend (`_recordSpend`) **before the next item of the same batch is checked**.
  `checkEvent` returns the reason only, as before.
- `Auth.owner` is still the holder. A **contract wallet** that holds a name can now post through a
  key it sets (it cannot sign itself); RC1's intended behaviour 4 ("contract wallets are not
  supported") becomes "contract wallets post through a posting key".

## Intended behaviour (new; please tell us if any is exploitable)

1. **Bits 8-31 of `scope` are not enforced on chain.** Inside OTHER (7) the contract cannot see the
   kind (edit, delete, ReCAW withdrawn, 👎); the Indexer checks bits 8-11 and marks an event outside
   them invalid (`DELEGATE_SCOPE`). Such an event is still anchored and **still pays** its cost and
   tip, like any event whose body the Indexer rejects in RC1.
2. The cap counts **whole CAW per UTC day** (`block.timestamp / 1 days`), cost plus tip, at
   **publish** time (not at signing). The holder's own events are never counted. Prices and tips are
   whole CAW, so `spendWei / ONE` is exact. A key can use a full cap just before 00:00 UTC and
   another just after.
3. Liveness is checked at publish time: an event signed before `revokeDelegate`, `revokeAllDelegates`,
   a transfer of the name, or the expiry is skipped (16) when it is sent after.
4. A new holder is never bound by the previous holder's keys (revision); moving the name away and
   back does not revive them (the revision only grows).
5. The key can only make the anchor accept events: it has no role in `deposit`, `withdraw`,
   `withdrawAll`, `setDelegate`, `revoke*`, or the names contract.
6. **Within its cap, a key chooses where the money goes,** as the holder does: the tip goes to the
   validator name the key signs for (any name the publisher holds), and LIKE, RECAW and FOLLOW pay
   the receiver name it signs. So a stolen key can move up to `dailyCap` CAW a day to names the thief
   holds, until the holder revokes it or it expires. The cap and the expiry are the limit; the
   holder's deposit is the other.
7. **Events that cost nothing are not limited by the cap.** UNLIKE and UNFOLLOW with tip 0 count 0,
   so a key with those kinds in its scope can anchor any number of them (each takes the next
   sequence number, so events the holder signed earlier for those numbers skip with
   `SKIP_SEQUENCE`). The 42GRAM validator asks for a tip, but anyone holding a name can publish
   directly. We think this is acceptable (it moves no CAW and stops at revocation); please say if
   you disagree.

## Questions we especially want answered

1. **Beyond its scope:** can a key cause anything but events with actions in bits 0-7 of its scope —
   withdraw, move or burn the name, set or revoke keys, pay anything other than an event's own cost,
   tip and receiver (intended behaviour 6), or act for another name (another `tokenId`, another
   collection)?
2. **Beyond its cap:** can a key spend more than `dailyCap` in a UTC day — inside one batch, across
   batches in one block, around the day boundary, through rounding (`spendWei / ONE`), through the tip
   (`toValidator`), or by mixing holder-signed and key-signed events?
3. **Dead keys:** can a key that was revoked, revoked-all, expired, or set by a previous holder get an
   event anchored? Can a key's signature be combined with another signer's seal, or a holder's
   signature with a key's seal?
4. **Griefing the holder:** can anyone else call `setDelegate`/`revoke*` for a name, block the holder
   from revoking, or make the holder's own events skip? Can a key freeze the name's sequence (for
   example by flooding events that are anchored and then skipped)?
5. **Unchanged paths:** does anything in RC2 change what RC1 did for owner-signed events, deposits,
   withdrawals or distribution (the new `key` return value, the moved loop body, the order of the new
   checks)?
6. **Gas:** does the extra storage read/write per key event (one `Delegation` slot pair) change the
   batch-size estimates in a way that matters at the 10,000,000 block gas limit?

## Tests added (`test/bound/BoundDelegation.t.sol`)

`testVersionAndConstants`, `testKeyPostsAndCountsItsDay`, `testHolderStillSignsAndIsNotCounted`,
`testKeyCannotWithdrawMoveOrSetKeys`, `testUnsetKeyIsASignatureSkip`, `testKeyOfOneNameCannotSignForAnother`,
`testSealMustBeTheSameSigner`, `testScope`, `testDailyCap`, `testDailyCapInsideOneBatch`,
`testTipCountsTowardTheCap`, `testRevokeStopsEventsSignedBefore`, `testRevokeAllStopsEveryKey`,
`testMovingTheNameStopsItsKeys`, `testNewHolderIsNotBoundByOldKeys`, `testExpiry`,
`testCheckEventMatchesPublish`, `testSetDelegateChecks`, `testContractWalletHolderPostsThroughAKey`.

Off-chain (not in scope, for context; these files are in the app's repository, not in this one): the Indexer replays the same rules from the chain's logs
(`indexer/test/anchor-bound-delegation.test.mjs`), the validator refuses skip reasons 16/17 before
sending, and `web/test/posting-key-anvil-e2e.mjs` runs the 42GRAM screen's own modules, a real validator
and the Indexer against RC2 on Anvil (permit, post with no wallet, scope, cap, revoke, revoke-all, expiry).

## How to build and test

```sh
FOUNDRY_GAS_LIMIT=10000000000 forge build && FOUNDRY_GAS_LIMIT=10000000000 forge test   # 215 tests
```

Please report findings as in `AUDIT_BRIEF.md` (severity table, the areas you checked, and a short
summary in Japanese at the end).
