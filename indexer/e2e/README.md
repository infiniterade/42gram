# Anchor V2 × Indexer — Anvil End-to-End (E2E)

**Experimental and local-only.** This executes `MockIIDPNFT` and `CAWDBPAnchorV2` transactions on a disposable Anvil chain. No 42 Chain deployment, production key, external wallet connection, or mainnet tokens are involved.

## Reproduce locally

Prerequisites: Foundry v1.8.7 (`forge`, `anvil`), Node.js 22+, npm.

From repository root:

```sh
git submodule update --init --recursive
forge build
cd indexer
npm install --ignore-scripts
npm test
```

In another terminal start Anvil (make sure port 8545 is free):

```sh
anvil --host 127.0.0.1 --port 8545 --chain-id 31337 --hardfork cancun
```

With Anvil running, from `indexer/`:

```sh
npm run test:e2e
```

Do not run on any endpoint except a **fresh, disposable Anvil chain**. The test uses Anvil's standard publicly documented mnemonic and expects the first two development accounts to have test Ether. Other chains must not use these keys. Use a new Anvil instance for each run.

## Actual transaction sequence

1. Deploy `MockIIDPNFT`, deploy `CAWDBPAnchorV2` with that ERC-721 allowlisted, mint NFT #123 to Alice.
2. Alice signs an EIP-712 + strict DAG-CBOR `post.create` envelope; submit the real `publishEvent` transaction.
3. Transfer NFT to Bob; Alice attempts a **real reverted transaction**, which must have receipt status 0 and consume no Anchor counter.
4. Bob signs and submits `post.update` to Alice's old post.
5. Alice prepares a signed old-revision payload. Transfer NFT Bob→Alice; `AnchorV2` accepts Alice's direct call containing the obsolete signature because ownerOf succeeds. The Indexer must reject that Anchor's **envelope** as `STALE_TRANSFER_REVISION`.
6. Alice signs revision 2 and submits `post.delete`. The `commitIndex` is 3 but the valid-event `sequence` is 2.
7. Indexer cold-scans **real Anvil** `eth_getBlockByNumber`, `eth_getLogs`, `eth_getTransactionByHash`, receipts and tx calldata from NFT + Anchor deployment block.
8. Verify the 3 NFT `Transfer` records (mint + A→B + B→A), 4 successful Anchor logs, 3 accepted signed events, 1 rejected stale signature, one deleted post whose ID remains the original event commitment, and replay determinism.

If these checks fail, the GitHub Actions E2E job fails. The test also runs the inherited Foundry and Indexer unit suites in separate CI jobs.

## Security/finality limits

Indexer statuses remain **`VALID_PENDING_FINALITY`**, **`FINALITY_UNKNOWN`**, and **`UNVERIFIED_RPC`**. Anvil is a **test blockchain**, not an independent proof of 42 Chain finality. This verifies the contract↔Indexer integration, **not** a production distributed Indexer, peer-to-peer replication, reorg rollback, or external NFT collection historical compatibility.

This E2E is intentionally checked into its own feature branch and Draft PR, stacked on top of the Indexer Draft PR; `main` remains unchanged.

## Login before posting with a disposable NFT

`local-ui-protocol.mjs` can also run the following chain with
`CAWDBP_TEST_D1=1`: sign a mock NFT login challenge, create a short-lived
session in a local D1 emulator, check it before the harness requests a post,
publish/edit/delete via the browser signing SDK on Anvil, and sync the results
through the local SQLite index into the D1 emulator. It transfers the mock NFT,
rejects a posting attempt using the former owner's session, and checks that the
new owner's session can publish and that the new post appears in D1. Finally it
tests that transferring away and back revokes a previously unused session.

Start a fresh disposable Anvil on `127.0.0.1:8545`, run `npm run deploy:local`
from `indexer`, then start `npm run serve:local` in a second terminal. In a third
terminal run `CAWDBP_TEST_D1=1 node e2e/local-ui-protocol.mjs` (on PowerShell,
set `$env:CAWDBP_TEST_D1='1'` first). The D1 emulator and SQLite database are
disposable. This is a **test-harness gate**, not a public HTTP authorization
endpoint, real IIDP login, browser UI test, or an atomic guarantee between an
off-chain session check and a later transaction. The actual Anchor performs
its own owner check at transaction execution. It does not resolve the observed
MetaMask alert, IIDP proxy history, 42 Chain finality or public posting.
