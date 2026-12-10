# CAWDBP Anchor V4 Bound — RC3 (2026-12-07)

RC3 is RC2 plus one change, made after a volunteer review of RC2 (2026-12-07): **a posting key that was
revoked can never be set again for that name.** Everything else in the anchor is byte-for-byte RC2.

## What changed

| File | RC2 (`rc2-testnet`, da73408) SHA-256 | RC3 SHA-256 |
| --- | --- | --- |
| `src/CAWDBPAnchorV4Bound.sol` (+16 / −4) | `da86ed41…5cd41a` | `fd02cab9…3201b1` |
| `test/bound/BoundDelegation.t.sol` | | 3 tests added, 1 changed |

Full hashes: RC2 `da86ed412eeee7edb33b775aea64d7a64999bda649875022f75ec0077a5cd41a`,
RC3 `fd02cab93f12a5a5a19286f9c09f36d2425b4960dc3ecb3cacd9cf0cf03201b1`.

- `revokeDelegate` deletes the key's `Delegation` as before **and** sets `keyRevoked[collection][tokenId][key]`
  (a new public mapping; it stays with the name across transfers).
- `setDelegate` reverts with the new error `KeyWasRevoked()` when the key is marked, or when its stored
  `Delegation` has `expiresAt != 0` and an `epoch` other than the current `delegateEpoch` (it was set before a
  `revokeAllDelegates`).
- A key that is still live, or that only expired, can be set again as before (to change its cap, scope or expiry;
  the day count starts again).
- Unchanged: the signed format (EIP-712 types and domain), `BOUND_VERSION` (3), every event, `_check`,
  `_delegateLive`, `_withinCap` and the whole publish path (no extra gas per event). Off-chain code (the Indexer,
  the validator, the photo server) replays the same events, so it needs no change.
- Runtime size 15,899 → 16,125 bytes.

Why: in RC2, `setDelegate` for a key address that had been revoked wrote a fresh entry under the current epoch, so
the events that key signed **before** the revoke (still inside their 7-day window) were accepted again, and the
42GRAM page itself offered to permit the same key again after a revoke. Intended behaviour 3 therefore held only
until such a re-permit. Now it holds for good. (The page was also changed: after a revoke it makes a new key.)

## Intended behaviour (changes to RC2's list)

3. *(now final)* Liveness is checked at publish time: an event signed before `revokeDelegate`,
   `revokeAllDelegates`, a transfer of the name, or the expiry is skipped (5 after a one-by-one revoke, 16
   otherwise) when it is sent after. **A revoked key can never be set again for the name**, so those events stay
   skipped. After a transfer or an expiry, the same key may be set again (by the holder of the day); events it
   signed for an older revision still fail on the revision.
8. *(new)* **Shares follow balances at the moment of the batch,** with no holding time. A deposit made just
   before a batch and withdrawn just after takes its share of that batch's depositor part (review L-3: 990k CAW
   parked for one batch took 4,925 of a 5,000 CAW post share). Principal is never at risk; only the split of
   that batch changes. We document it (user guide and terms) rather than add a holding period, which would change
   the ledger.
9. *(new)* **The payer is excluded per name.** A user who also holds a funded second name receives that name's
   share of their own payment (review I-9). Inherent to per-name accounting; documented.

## Responses to the volunteer review (anchor and names)

| # | Finding | RC3 |
| --- | --- | --- |
| L-2 | A revoked key comes back if the holder sets the same key again | **Fixed** (above). The reviewer's `test_L1_revokedKeyEventsReviveOnRepermit` now stops at `KeyWasRevoked()` |
| L-3 | A deposit just before a batch takes most of that batch's depositor share | Documented (intended behaviour 8) |
| I-8 | `CawNamesV2` constructor accepts airdrop settings that can never complete | Not changed: unreachable with the production settings (no airdrop), and `CawNamesV2` stays as reviewed and placed |
| I-9 | The payer exclusion is per name | Documented (intended behaviour 9) |
| I-10 | `CawNamesV2.tokenURI` costs ~7.3M gas for the longest name | Not changed (fine for `eth_call`) |
| — | Gas table: `MAX_BATCH = 50` never fits one 10M block | As intended: the validator's per-batch estimate is the real limit |

## Tests

- `testRevokedKeyCannotBeSetAgain`: revoke one key; setting it again reverts `KeyWasRevoked`; its event, sent
  later in its window, is still skipped and the order does not move; a new key works.
- `testRevokeAllStopsEveryKey` (changed): after `revokeAllDelegates`, the same key cannot be set again; a new key
  can.
- `testLiveOrExpiredKeyCanBeSetAgain`: a live key can be replaced (cap, scope); an expired key can be renewed.
- `testRevokedMarkStaysWithTheName`: only the holder marks a key; after a transfer the new holder cannot set a key
  the old holder revoked (any other key works).
- `testFuzzRevokedKeyNeverComesBack`: after a revoke (one or all), random steps (other keys set, revoke-all,
  transfers away and back, time): the revoked key is never set again and its earlier event is never accepted.
  Against RC2 it fails at once (the same key is set again).
- The 42GRAM end-to-end run on Anvil (real validator and Indexer) passes with a new phone key after each revoke.
- All 225 tests of this repository pass (`FOUNDRY_GAS_LIMIT=10000000000 forge test`).

## Questions

1. Is there any path where a key that was revoked (one by one or by `revokeAllDelegates`) can sign an event that
   is anchored later?
2. Is refusing the same key address after a revoke too strict anywhere (we think a client should always make a new
   key)?

## How to build and test

```sh
FOUNDRY_GAS_LIMIT=10000000000 forge test
cd avatars && forge test
```
