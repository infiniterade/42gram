# Private VPS staging (experimental)

These examples prepare a single Linux VPS for a **private, loopback-only**
test of the persistent indexer. They do not make IIDAM chain posting work,
and do not make the API safe for Internet exposure. Do not add a reverse proxy
or open port 8787 to the Internet based on these examples. The public demo is
independent and remains browser-local.

## Prerequisites and boundaries

- A VPS on which you administer Linux, systemd, SSH access, firewall, updates,
  monitoring and backups. Ordinary shared web hosting is insufficient.
- Node.js matching `indexer/package.json` and dependencies installed in the
  release tree. `node:sqlite` is experimental in Node 22. The repository does
  not currently ship a dependency lockfile; resolve that before production.
- A separately verified network profile and RPC; the example accepts a
  private local RPC URL file so URLs containing API credentials need not be
  placed in unit files. Keep the file readable only by the service account.
  Treat system logs as sensitive. Never put wallet private keys on this host.
- The profile must describe a deployed compatible Anchor and supported NFT
  contracts. Proxy collections, including IIDP, are currently rejected; this
  guard must remain until historical proxy verification is implemented.
- Network profile, chain data, and independent RPC/finality verification still
  need review. The database is a reconstructible index, not a substitute for
  preserving the authoritative on-chain data or private off-chain content.

## Installation outline

1. Create a dedicated unprivileged `cawdbp` user and group. Install a reviewed
   checkout in `/opt/cawdbp`, writable only by the administrator. Install the
   indexer dependencies before starting services. The unit examples resolve
   `node` using systemd's service PATH; ensure it selects the verified Node
   executable, or set an explicit safe PATH in the unit files.
2. Create `/var/lib/cawdbp` owned by the service account. Put the verified
   profile at `/etc/cawdbp/network-profile.json`; put the RPC URL on one line
   in `/etc/cawdbp/rpc-url`, owned by `cawdbp` and mode `0600`. Copy
   `systemd/indexer.env.example` to `/etc/cawdbp/indexer.env` and review every
   path. Keep secrets out of the environment file and source tree.
3. Run one `db:status` as the service user with that environment to initialize
   the database before starting either unit. Install the two `.service` files
   and the `.timer` under `/etc/systemd/system/`, run `systemctl daemon-reload`,
   then start `cawdbp-api.service` and `cawdbp-sync.timer`. Only one timer should
   run for a database. Do not also run manual or second-instance syncs against
   the same database. The timer schedules a new bounded sync 30 seconds after
   the previous run ends; an initial catch-up may need many runs.
4. Check service and timer status, logs, disk space, database status, and the
   API via `127.0.0.1:8787` from the server. It is normal for the API to return
   unavailable while syncing. A failed sync or a reorganization needs operator
   attention; automatic reorg recovery is not yet implemented. The API returns
   503 if its most recent successful publication is over 120 seconds old,
   lacks a timestamp, or is in the future. Old backups must be resynced before
   serving. A slow sync also makes the API unavailable. This uses the host
   clock, which must be synchronized, and only checks time since publication:
   it does not prove that the RPC head is advancing, independent or finalized.

5. Install and enable `cawdbp-health.service` and `cawdbp-health.timer` to run
   the local `/health` check approximately once a minute. Review failures with
   `systemctl status cawdbp-health.service` and `journalctl -u cawdbp-health.service`.
   **These examples do not send notifications.** Configure an independent
   alerting service, including checks for a stopped timer and host outage,
   before relying on monitoring. Check disk space, RPC head progress, network
   finality and backups separately. The health endpoint is loopback-only.

## Backup and migration

Create a backup directory with restricted access and enough space for a full
copy. From `indexer`, run the following as the service user with the same
profile/database environment (replace the destination with a **new** filename):

```sh
npm run db:backup -- /secure/backup/cawdbp-2026-10-31.sqlite
```

The command uses SQLite `VACUUM INTO` to capture a consistent copy including
committed WAL data, checks `quick_check` and the profile fingerprint, and
refuses to overwrite an existing destination. Wait for a successful JSON result
before using the file. On filesystems that do not allow hard links the result
has `atomic: false`: an interrupted copy may leave an incomplete destination;
discard that incomplete file and use a new filename. A backup may capture a
`SYNCING` checkpoint; restore it privately and finish syncing before serving.
The check is not a complete recovery test. Encrypt and copy successful backups
to a separate machine or provider, control access and retention, and regularly
test restoration. The example services do **not** schedule or transfer backups.

To migrate, stop the old timer/API, create a fresh private data directory on
the new host, copy a successful backup and the exact matching profile there,
then run `db:status` and bounded sync against a verified RPC. Confirm a READY
status, checkpoint/hash and expected posts before switching clients. Keep the
old copy until the new environment is independently checked. Never replace an
existing database or run two synchronizers against the same file. This SQLite
file is portable to another supported SQLite host; moving to a future
decentralized storage system may require an adapter or reindexing and is not
implemented here.
