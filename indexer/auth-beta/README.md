# IIDP real-chain login work in progress

This directory contains an **unpublished authentication core and HTTP
adapter** for IIDP on 42 Chain chain 421018. It does not modify the
existing Indexer or its proxy guard. No public deployment, SNS profile or post
storage is included. Do not deploy this code as a public service yet.

`iidp-owner.mjs` reads the *real* IIDP contract using two fixed RPC endpoints.
It requires matching chain, genesis, head checkpoint, `ownerOf` response,
proxy implementation, and pinned runtime hashes; a changed implementation,
unsupported contract wallet, stale chain or disagreement fails closed.
`observe-iidp8.mjs` is a read-only live preflight and never asks a user to sign.
The pinned profile and bytecode fixtures are observations, **not audited or
independently verified source code**. Two matching providers may share a
backend; neither agreement nor block-hash checks establish finality. Contract
code can also change by mechanisms not covered by the observed proxy slot.

`auth-core.mjs` binds a wallet signature, token ID, origin, chain, nonce and
expiry. It consumes each challenge atomically with D1 `DELETE ... RETURNING`,
checks current IIDP ownership, and creates a short-lived session whose token
is stored only as a hash. On authorization it rechecks ownership, checkpoint
and observed transfers. It uses D1 `withSession('first-primary')` because
stale replica reads can otherwise resurrect revoked sessions. Tests use fake
RPC data and local Miniflare, not the user's D1. Log completeness, proxy
history, provider independence and canonical chain finality are not proven;
an A→B→A transfer omitted by both RPCs can evade revocation. A transfer can
occur after an authorization read and before a separate action.

## Local real-IIDP preview

`node auth-beta/local-preview.mjs` starts a disposable in-memory SQLite server
on **127.0.0.1:8788 only**. Open `http://127.0.0.1:8788/` in a browser with
an EOA wallet holding IIDP #8. The user chooses whether to connect and sign an
explicit, origin-bound SIWE-style message. This is an off-chain signature:
no transfer, gas payment, private-key entry, public profile or permanent
registration is requested. The user's wallet address and token number are
sent to the two public RPC providers. All preview state is in memory and is
lost when the local server stops. Do not use a production wallet on a device
you do not trust. Smart-contract wallets are currently rejected.

`preview-negative-test.mjs` creates a throwaway signer and demonstrates that a
non-owner, a reused challenge and a cross-origin request are rejected while
reading the real chain. It does not authenticate the user's wallet.
`../cloudflare/e2e/live-negative-worker.mjs` manually runs the bundled Worker
in local Miniflare against the real read-only RPCs and checks that a generated
non-owner is rejected. It does not measure the live Cloudflare free tier.

`worker.mjs` is an unpublished HTTP adapter for the public Site origin. It
requires D1 and a Cloudflare rate-limit binding, rejects oversized requests,
and fails closed if its binding or client-IP header is unavailable. The
rate-limiter is approximate and per Cloudflare location, not a strict global
spend limit. Issuing a challenge prunes up to 100 expired challenge and session
rows each. A Miniflare test bundles and executes the actual Worker with fake
RPC responses, D1 and a test rate-limit binding. This is not a measurement of
Cloudflare's real free-tier CPU, subrequests, storage or billing.

Before any public beta, review the HTTP adapter, ensure sufficient abuse and
spend controls, implement secure frontend session handling,
deployment configuration and secrets, monitoring,
recovery, RPC independence/finality assumptions, audited proxy behaviour,
contract-wallet support or clear exclusion, and external security review.
The beta also needs durable profiles, posting, and a publicly available Indexer.

Reference: [ERC-4361](https://eips.ethereum.org/EIPS/eip-4361/),
[Cloudflare D1 read consistency](https://developers.cloudflare.com/d1/best-practices/read-replication/).

