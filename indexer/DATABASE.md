# CAWDBP persistent Indexer prototype

This is an **experimental local database**, not a public service or production-ready chain verifier. Existing Anchor contracts, cold sync, and the public browser-local IIDAM demo remain separate.

## Data and trust

- A SQLite file retains a chain/profile fingerprint, verified RPC headers, receipt-backed Transfer/Anchor evidence, a checkpoint, and a materialized snapshot containing NFT accounts and posts. Anchor calldata and the existing replay validator remain the source for post content and validity.
- Each bounded batch is committed atomically; rerunning sync resumes at the next block. `maxBlockCount` limits **new blocks per invocation**, and `chunkSize` limits each batch. `READY` means caught up to the head observed by that invocation minus configured confirmations, not real finality.
- If the saved checkpoint no longer matches the RPC, the database stops serving snapshots (`DATABASE_NOT_READY`). Automatic reorg rollback is **not implemented**. Preserve the existing file, investigate, and build a new database at a different path after review.
- The database and its filesystem are trusted local state. A single RPC can omit logs or misrepresent chain history; its output remains `UNVERIFIED_RPC` / `FINALITY_UNKNOWN`. It is not an independent proof, a backup, or a consensus guarantee.
- EIP-1967 proxies with a nonzero implementation or beacon slot are rejected. This includes the supplied IIDP contract. Checking these slots at the current head does not identify all proxy designs or prove historical immutability. Detecting historical upgrades, auditing implementations and their permissions, and any safe IIDP policy are **not implemented**; do not bypass the guard.
- Initial synchronization still retrieves each block header and can require substantial time, RPC capacity, memory, and storage. After a bounded batch, synchronization can resume without requesting already saved block ranges; materialization currently replays all retained evidence.
- Posts are public chain data. `post.update` and `post.delete` change the reconstructed view; old chain transaction data remain. Users who can access the database file can inspect stored history, including hidden/deleted posts.

## Local usage

Requires Node.js 22.13+ (or 23.4+) with `node:sqlite`; SQLite remains experimental in Node 22. Use a **disposable local Anvil network** and the existing local setup instructions; no private keys are needed by this indexer.

From `indexer/`, point `CAWDBP_PROFILE` at the verified local network profile, and set `CAWDBP_RPC_URL` to its local RPC. An optional `CAWDBP_DATABASE` selects the SQLite file; the default is `./data/cawdbp.sqlite`.

```powershell
$env:CAWDBP_PROFILE = "./dev/network-profile.json"
$env:CAWDBP_RPC_URL = "http://127.0.0.1:8545"
npm run db:sync
npm run db:status
```

If sync returns `SYNCING`, run `npm run db:sync` again until it returns `READY`. It processes at most the profile's `maxBlockCount` blocks per invocation. Changing chain identity, deployment points, collection identities/code hashes, or confirmation policy requires a separate database file; mismatch is rejected.

```powershell
npm run db:serve
```

The development server binds only `127.0.0.1` and returns 503 while no verified view is ready or the last publication is more than 120 seconds old. `/health` reports the publication time and checkpoint or returns 503. This check does not establish RPC head progress or finality; the host clock must be accurate. Old snapshots without a timestamp remain unavailable until resynchronized. Existing read-only `/v1/posts`, `/v1/sync/status`, `/v1/sync/anchors` and `/v1/sync/transfers` endpoints remain available. To retrieve one NFT account's currently visible posts:

```text
GET /v1/accounts/{chainId}/{nftContract}/{tokenId}/posts?limit=100
```

Account identity uses all three values. Pagination cursors are tied to both the account and snapshot block hash; a mismatch is rejected. Deletion records and evidence are accessible through the sync endpoints; this API does not grant permission to edit or write.

## Experimental portable SQL export

From `indexer/`, with the same profile and database environment, run:

```sh
npm run db:export-sql -- /secure/new-cawdbp-export.sql
```

The output contains **all indexed history**, including deleted or hidden posts;
it is not an anonymized export. Protect it like the original database. The
command exports one SQLite read snapshot to an exclusively created file, prints
its SHA-256 and table counts, and rejects unknown schema objects or column
changes. It uses SQLite-compatible text and blob literals, including for large
token identifiers. The destination must not exist. An interrupted process can
leave a partial file; use an output only after a successful command and compare
the checksum before using it.

Import only into a new, empty database. The file contains no transaction
wrappers for D1 compatibility. During import its status is `IMPORTING`, and
the sync process refuses to operate on that state. Only the final SQL statement
sets `SYNCING`; an interrupted import must be discarded and restarted on a new
destination. A completed import must still be checked against table counts,
the matching network profile, a verified RPC and chain checkpoint, and then
resynchronized before it can serve as `READY`. Never manually set `READY`.

The SQL dump round-trips with local SQLite. A small synthetic fixture was also
loaded and read via Cloudflare D1's dashboard. This is not a D1 implementation
of the Indexer: the existing server uses Node's synchronous SQLite API and
cannot run unchanged in Cloudflare Workers. D1's export back to SQLite, large
datasets, memory and request limits, automatic synchronization, and the
eventual decentralized storage target remain untested. Maintain an independent
backup; on-chain reconstruction additionally requires complete historical RPC
data and all necessary off-chain content.

## Before public service or 42 Chain use

This local prototype needs persistent hosting and backup/recovery, reorg rollback, ongoing sync scheduling, suitable indexes and performance tests, API size/rate limits and origin policy, independent RPC/consensus verification, a chain-specific finality policy, IIDP proxy-history verification, security review, and an actually deployed and verified Anchor. None are provided by serving the static IIDAM page. Do not expose the prototype directly on the internet or place wallet secrets in the database.
