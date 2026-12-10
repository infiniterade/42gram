# 42GRAM CAW Social — contract review brief

> 日本語のまとめ：42GRAM の本番コントラクト（CAW NAME と Deposit／記録の Anchor）を、
> 本番に置く前に見てもらうための説明です。管理者がいないため、置いたあとは直せません。
> 「預けた CAW を他人が抜けないか」「署名の使い回しができないか」「名前の配布が止まったまま
> にならないか」などを、重大度つきで指摘してもらうようお願いしています。いちばん下に、
> 指摘の書き方の指定があります。

**Status:** experimental, not audited, not yet deployed to production. Please treat this as a
pre-deployment security review. There is **no owner, admin, pause or upgrade** in any of these
contracts: whatever is deployed stays as it is forever, and nobody can fix a bug or rescue
deposited CAW afterwards. That is intentional, so findings that "need an admin to fix" are
exactly what we need to know before deployment.

> **Revision 2026-11-23 (bound-v2).** This package was revised after two independent
> reviews of the previous version (bound-v1, EIP-712 domain version `2`). The Anchor's
> signature format changed: the signed `Auth` now also binds the **validator name that
> may receive the tip** and an **`issuedAt`** timestamp, the validity rule is a signed
> window of at most 7 days, and the EIP-712 domain version is now `3`
> (`BOUND_VERSION` 2). New skip reasons: 13 `SKIP_VALIDATOR`, 14 `SKIP_TTL`,
> 15 `SKIP_NOT_YET_VALID`. The validator service now estimates each batch's gas with
> its exact arguments and splits batches to fit the block limit (see the gas note
> under "How it works"). Everything else is unchanged. Earlier findings about the
> sender-chosen tip and the uncapped signature lifetime are **fixed by this
> revision**; please verify the fix and look for new issues it may introduce.

Chain: **42 Chain** (Infinite Drive, EVM, chain ID 421018, block gas limit 10,000,000).
Token: **CAW**, a bridged xERC20 with 18 decimals; only registered bridges may call `burn()`,
so "burning" here means transferring to `0x000000000000000000000000000000000000dEaD`.
Compiler: solc 0.8.30, EVM cancun, optimizer 200 runs. Library: OpenZeppelin Contracts (pinned).

> **Package note (2026-11-24).** The only change since the 2026-11-23 RC1 package is the
> license: every Solidity file in `src/`, `test/` and `audit/` now carries
> `SPDX-License-Identifier: GPL-3.0-or-later` instead of `MIT`, and `LICENSE` is the GPL v3 text.
> No code changed (only the first line of each file), so test results are the same.
>
> **Production settings.** CawNamesV2 is deployed **without an airdrop** (`airdropRoot = 0`,
> `airdropTotal = 0`, `firstMintId = 4`), so minting is open from deployment; #1 `elonmusk`,
> #2 `donaldtrump` and #3 `42gramsender` are minted to the deployer by `CawNamesV2Launcher` in the
> deployment transaction (3,000,000 CAW to 0x…dEaD). #3 is the official validator's name: it is
> reserved at launch so nobody else can mint it first, and is then transferred to the validator's
> wallet. The airdrop parts of question 5 below therefore matter less. CAW =
> `0xce8aEE7148DaA8943453239C42B7b93f984A49F0`. A Japanese version of this brief is in
> `AUDIT_BRIEF.ja.md`.

> **Docs and measurements.** In `docs/`, only `PRODUCTION_PLACEMENT.md` describes the current
> deployment; older background notes for Anchor V3/V4 (`VALIDATOR.md`, `SOCIAL_ACTIONS.md`,
> `CAW_NAMES.md`) were removed from this package because they predate bound-v2. This brief is
> authoritative. `audit/Measurement.t.sol` now launches with the production settings (three
> launch names, `firstMintId = 4`); the gas figures quoted below were measured with two launch
> names and will be re-measured.

SHA-256 of the files in scope (this package):

| File | SHA-256 |
| --- | --- |
| `src/CAWDBPAnchorV4Bound.sol` | `24428955299a2b4ac9792289f024e2071993cc64f22aaa7b41fe4301627f7a59` |
| `src/RadixLedger.sol` | `7cd9ce62016d3921ce291327de55d8d44d0fe34261db1ca978b6783d1e4d1ea8` |
| `src/CawNamesV2.sol` | `ebad6f5cc422200b415c47757f3a53e904de6ced612741ed39be308345ce8e11` |
| `src/CawNamePrice.sol` | `29cd2df0a996fef2aa5d455c9cdf8d0cc329fc32f44beed13ff87bdbd7910bee` |
| `src/CawNamesV2Launcher.sol` | `6618b42ebd51a393860fa3efffc73b813770a2c7d65d5eaddf538f82c0780ddf` |

## In scope (about 1,220 lines)

| File | Lines | What it is |
| --- | --- | --- |
| `src/CAWDBPAnchorV4Bound.sol` | 575 | Deposits CAW into names; anchors owner-signed social events; pays caw.is costs, receiver shares, validator tips; distributes to other depositors |
| `src/RadixLedger.sol` | 126 | Library: a radix tree of Q128 fixed-point balances used for proportional distribution |
| `src/CawNamesV2.sol` | 420 | CAW NAME: ERC-721 usernames (a-z0-9, 1-255 chars), minted by burning CAW; QL1 names delivered first by Merkle list; on-chain SVG metadata |
| `src/CawNamePrice.sol` | 25 | Price table by name length |
| `src/CawNamesV2Launcher.sol` | 72 | Deploys CawNamesV2 and mints a few launch names in one transaction |

Out of scope: older anchors (V1–V4 non-bound), `src/trial/*`, the web app, Indexer, validator
service and photo Worker (they never hold funds; the contracts re-check everything).

## How it works

### CawNamesV2 (names)
- `mint(name)`: burns `CawNamePrice.forLength(len)` CAW from the caller (to 0x…dEaD) and mints the
  name to the caller with the next ID from `firstMintId`. Names: lowercase a-z and 0-9 only, 1–255 bytes.
- Launch: names already existing on QL1 are delivered free with their QL1 token IDs via
  `airdrop(Drop[])`. Leaves are OpenZeppelin StandardMerkleTree leaves for
  `["uint256","address","string"] = (tokenId, owner, name)`. Anyone may submit delivery batches.
  `mint` stays closed until `airdropped == airdropTotal`.
- Constructor `launchNames`: a few QL1 names not on the list (IDs below `firstMintId`), minted to
  `launchOwner` at the normal price, paid by the deployer. `CawNamesV2Launcher` does the approval
  dance (predicts the CREATE address) in one transaction; only the launcher's deployer may call it, once.
- `transferRevision[tokenId]` increments on every transfer after mint (used by the Anchor to kill
  signatures made by a previous owner).
- `tokenURI`: on-chain JSON + SVG card; `mark` is a base64 SVG/PNG data URI fixed at deployment.

### CAWDBPAnchorV4Bound (deposits and records)
- `deposit(collection, tokenId, amount)`: anyone may deposit into any existing name of an allowed
  collection. `withdraw` / `withdrawAll`: only the name's current owner, to themselves.
- `publishEvents(validatorContract, validatorTokenId, items)`: anyone holding a name (the
  "validator name") may submit up to 50 signed events. Each event carries an EIP-712 `CAWDBEvent`
  signature by the name's owner (domain `CAWDBProtocol`, version `3`, chainId, this contract) and a
  second signature `EnvelopeSeal(eventDigest, keccak256(envelope))` binding the exact envelope bytes.
- The signed `Auth` also binds `validatorContract` / `validatorTokenId` (the validator name the
  author chose) and `issuedAt`. An event is only valid inside its signed window
  `[issuedAt, expiresAt]`, whose length must be at most 7 days (`MAX_EVENT_TTL`); before the
  window it is skipped with reason 15, with an over-long window with reason 14. An event whose
  signed validator differs from the `publishEvents` validator arguments is skipped with
  reason 13 and does **not** consume the author's sequence, so the signed validator can still
  submit the same event afterwards.
- Per event, `_check` requires: allowed collection; `chainId == block.chainid`; inside the signed window;
  envelope 1–8192 bytes; canonical low-s signature by `auth.owner`; `auth.owner` is the current NFT
  holder; valid envelope seal; `transferRevision` matches; `sequence == nextCommitIndex` and
  `previousEventDigest == lastCommitment` (strict per-account order, so each signed event can be
  paid at most once, by whoever sends it); a known action with a valid receiver; enough balance.
  Failing items are skipped (reason code), not reverted.
- Payment (`priceOf`, caw.is baselines, whole CAW): post 5,000 (all to other depositors);
  LIKE 2,000 (80% receiver / 20% depositors); RECAW 4,000 (50/50); FOLLOW 30,000 (80/20, not
  oneself); UNLIKE / UNFOLLOW 0; OTHER 0 but 1,000 to the validator when the tip is 0. The signed
  `tip` (whole CAW) goes to the **validator name signed by the author** in the event itself;
  the `publishEvents` arguments must name that same validator or the item is skipped (reason 13).
- Gas note: `MAX_BATCH` (50) is only an upper bound, not a fit guarantee. Measured on
  2026-11-23 for valid paying posts (50 distinct owners' first posts, 192-byte envelopes,
  1 CAW tip each), a 50-event batch used 19,148,505 gas with 128 funded names and 28,616,571
  with 4,096 — above the 10,000,000 block limit. The validator therefore estimates each
  candidate batch with its exact arguments from its own account and splits at a safety
  target (default 9,000,000, or 90% of the chain-reported block limit when lower).
- Distribution: `_spendAndDistribute` excludes the payer completely, then distributes the
  depositor share proportionally over all other funded names via `RadixLedger` (Q128 subunits,
  floor-left / remainder-right at each split). If nobody else is funded, the share is refunded to
  the payer. Sub-wei residues are closed and redistributed (`_closeSmallRemainder`, `withdrawAll`).
  `_assertAccounting()` requires `ledger.total() == totalCaw * 2^128` after every state change.
  `totalCaw` is capped at `type(uint128).max`.

## Intended behaviour (please don't report these as bugs, but do tell us if they are exploitable)
1. No owner/admin/pause/upgrade anywhere; parameters are immutable.
2. Burn = transfer to 0x…dEaD.
3. The payer never receives a share of its own depositor distribution (caw.is rule).
4. Contract wallets are not supported (ECDSA signatures from EOAs only).
5. Deposit soft caps (100,000 CAW per name, 10,000,000 total) exist only in the web app, not on chain.
6. Body/content rules (post text, etc.) are checked by the Indexer, not by the contract.
7. The tip is paid to the validator name the **author signed into the event**. The sender
   cannot redirect it: submitting under a different validator name skips the event
   (reason 13) without consuming the author's sequence. To change validator, the author
   re-signs. When authors send their own events, they sign their own name as validator.
8. A signature is valid only inside its signed window `[issuedAt, expiresAt]` of at most
   7 days. `issuedAt` is declared by the signer: a signer may choose a future window for
   their own signature, but no one can extend or move a window after signing, so a stored
   or leaked signature is confined to its declared window of at most 7 days.

## Questions we especially want answered
1. **Funds:** Can anyone take, freeze or inflate CAW that belongs to other names (deposit, withdraw,
   withdrawAll, publishEvents, reentrancy through the token or an NFT contract, rounding, the
   `uint128` cap)? Can `_assertAccounting` be made to revert permanently (bricking withdrawals)?
2. **Signatures:** Replay across chains, contracts, NFT transfers, sequence positions; malleability;
   anything the envelope seal fails to bind; mixing `auth` fields from different events. For the
   new fields: can `validatorContract`/`validatorTokenId` or the `[issuedAt, expiresAt]` window
   be abused — by the signer, by a submitter, or by mixing fields across events — to pay a tip
   to the wrong name, revive an old signature, or freeze an account's sequence?
3. **Front-running / griefing:** A signed event is visible in the mempool once a validator submits it.
   In bound-v1 someone could copy it and submit it first naming their own validator name, taking
   the tip. Bound-v2 signs the validator into the event (reason 13 for a mismatch). Verify this
   actually closes the copy attack — including mixed batches and the envelope seal — and look
   for any remaining way to make a validator's batch waste gas, or to block an account's sequence.
4. **RadixLedger:** correctness and fairness of proportional distribution and rounding; can someone
   gain by splitting into many small names or by tiny deposits/withdrawals around distributions;
   gas growth (depth up to 256) — can the tree be pushed to make `publishEvents`/`withdraw` exceed the
   10M block gas limit?
5. **Names:** Merkle leaf misuse (second preimage, different tuples), delivering a wrong owner/ID,
   or any way that `mint` stays closed forever (e.g. a listed entry that can never be delivered,
   a wrong `airdropTotal`, an ID collision with `launchNames`). Name validation bypass. SVG/JSON
   injection through `name` or `mark`.
6. **Launcher:** can the predicted address, the approval or the one-shot `launch` be abused?
7. Anything that can get permanently stuck, since nothing can be fixed after deployment.

## How to build and test (human reviewers)
```sh
FOUNDRY_GAS_LIMIT=10000000000 forge build && FOUNDRY_GAS_LIMIT=10000000000 forge test   # 193 tests, incl. fuzz, invariant, ledger stress
```

## Please report like this
For each finding:

| Severity | Title | Location (file:function) | What is wrong | How to exploit (step by step) | Suggested fix |
| --- | --- | --- | --- | --- | --- |

Severity: **Critical** (funds can be stolen or permanently frozen) / **High** (serious loss or
permanent breakage under realistic conditions) / **Medium** / **Low** / **Info**.
Then list the areas you checked and found no issue. Please do not guess: if you are unsure, say
so and explain what would need to be true for it to be a problem.
At the end, add a short summary in Japanese (日本語のまとめを最後に付けてください).
