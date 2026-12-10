# Experimental Cloudflare D1 reader

This directory contains **isolated library experiments**, not a deployable
Worker, Internet API or Indexer. They do not connect to or modify the user's
Cloudflare account. They must not be exposed publicly without separate
security, rate limiting, origin-policy and operational review.

`readAccountPosts` uses D1's transaction-batched queries to read one NFT
account's rows and their checkpoint consistently. The caller must obtain the
expected fingerprint from a **trusted, fixed network profile**, never from an
untrusted request. The reader rejects EMPTY, SYNCING and IMPORTING states,
profile mismatches, mixed checkpoints, changed cursors, malformed identities,
and records that do not match the requested account. All returned data retain
`UNVERIFIED_RPC` and `FINALITY_UNKNOWN`: a READY status is not an independent
proof of chain contents, ownership history, finality, or data freshness.

For local-only validation:

```sh
cd indexer/cloudflare
npm ci --ignore-scripts
npm test
```

The tests use Miniflare's local D1 and Workers runtime, with synthetic data.
They cover isolation, deleted posts, pagination, fail-closed states, profile and
checkpoint mismatch, concurrent writes, and actual Worker-runtime execution.
They do not measure Cloudflare's real free-tier CPU or storage limits.

## Isolated normalized-schema experiment

`trial-schema-v2.sql` and `src/d1-trial-v2.mjs` are a separate, disposable
synthetic-data experiment. The metadata row has fixed-size checkpoint fields;
each post is stored separately. An atomic D1 batch replaces the synthetic
snapshot, so a failed batch leaves its previous posts and checkpoint intact.
The reader batches the metadata and account queries in the same transaction.
The test runs in local Miniflare and Worker runtimes, including a synthetic
stress case exceeding two million bytes in aggregate, with each row much
smaller. That stress case is not a valid signed protocol workload or a
Cloudflare free-tier benchmark.

This is **not** the production writer, a migration of the existing tables, a
live-chain import, or a sync process. It only accepts chain ID `31337`, returns
`SIMULATED`, and caps each replacement at 25 records of at most 128 KiB each.
It has no pagination, history, backup, source authentication, verification of
signatures, reorg handling, or stale-checkpoint protection. It is intended for
disposable local data only. Never point it at real posts or rely on it for
durability. The library does not create tables, publish an HTTP endpoint, or
connect to the separately created Cloudflare database.

## Staged synthetic snapshots

`trial-schema-v3.sql` and `src/d1-staged-trial.mjs` explore a different
local-only format: create a generation, write up to 20 posts per atomic chunk,
then switch the active generation in a single transaction once its declared
chunk and row counts are complete. A failed, repeated, or out-of-order chunk
leaves the progress marker unchanged. Until publication, readers see only the
previous generation. The trial rejects an older or equal checkpoint and a
different profile; a cursor is bound to its account and generation. The maximum
is 100,000 rows per generation and 128 KiB per row. Those are experimental
guardrails, not evidence of Cloudflare free-tier capacity or runtime speed.

`CAWDBP_TEST_D1=1` adds a local test harness to the existing Anvil E2E: the
browser signing SDK creates, edits and deletes a post using a **mock** NFT,
the existing Indexer builds SQLite snapshots, and the harness copies each
snapshot into a disposable Miniflare D1 to check the account view. This is
entirely local and does not access the user's D1 or 42 Chain.

The declared counts prove only that the writer supplied all of its declared
chunks, not that they are complete or correct chain data. The v3 prototype
does not validate signatures, proxy history, independent RPCs, finality, or
reorganizations; a higher block number is not proof of a canonical chain. It
does not resolve reorgs, retry automatically, provide a production data bridge,
or clean up old generations. Staging and old generations consume extra
storage. There is no source authentication, endpoint, public deployment, or
integration with the actual IIDAM site. Like v2, it accepts only chain 31337
and all results are marked `SIMULATED`.

## Remaining work

- There is no real-chain D1 writer, sync scheduling, deployed Worker, wallet support,
  public endpoint or integration with IIDAM. The existing Indexer uses Node
  SQLite and does not run unchanged as a Worker.
- IIDP is an EIP-1967 proxy and the existing Indexer continues to reject it;
  historical implementation and ownership validation remain unresolved.
- The current schema stores the whole materialized snapshot in one JSON row.
  D1 limits each row to 2,000,000 bytes and a free database to 500 MB; a real
  workload may exceed those limits. Redesign the data layout and benchmark the
  CPU, memory, RPC and storage usage before choosing a production approach.
- There is no stale-data watchdog, reorg rollback, independent chain consensus
  verification or automatic offsite backup. Public data must be separated from
  any private credentials and guarded with an explicit abuse and CORS policy.
- The D1 test instance created separately contains only synthetic data and is
  not connected to this library. Do not insert real posts into it or treat its
  synthetic metadata as a verified checkpoint.

D1 batch and limits are described in the [Cloudflare D1 documentation](https://developers.cloudflare.com/d1/worker-api/d1-database/) and [limits documentation](https://developers.cloudflare.com/d1/platform/limits/).

