// SPDX-License-Identifier: AGPL-3.0-or-later
// The Indexer's store on Cloudflare D1 (the PC uses node:sqlite, database.mjs).
// sync-core.mjs reads the chain into it; the Worker serves the snapshot from it.
//
// D1 limits shape the layout: at most 100 bound values per statement, 2 MB per
// value or row, 1,000 statements per Worker invocation. So rows are inserted
// several at a time, and large JSON (an anchor transaction, its receipt, the
// published snapshot) is kept in `blobs`, split into parts. A transaction and
// its receipt are stored once, however many anchored events it carries.
import { profileFingerprint } from './profile.mjs';
import { VerificationError } from './core.mjs';

const fail = (code, message = '') => { throw new VerificationError(code, message); };
const PART = 1_000_000; // characters per blob part (well under D1's 2 MB per value)

// The accounts' CAW NAMEs, read once each (token-name-store.mjs, 2026-12-12 audit). Not part of the
// snapshot or the profile: kept across syncs, made again when missing.
export const TOKEN_NAMES_TABLE = 'CREATE TABLE IF NOT EXISTS token_names (account_ref TEXT PRIMARY KEY, name TEXT, read_at INTEGER NOT NULL)';
// When the Cron run last looked at every account's name, and how many it left to read (one row).
export const TOKEN_NAMES_SWEEP_TABLE = 'CREATE TABLE IF NOT EXISTS token_names_sweep (id INTEGER PRIMARY KEY CHECK(id=1), at INTEGER NOT NULL, left_count INTEGER NOT NULL)';

export const D1_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS metadata (id INTEGER PRIMARY KEY CHECK(id=1), fingerprint TEXT NOT NULL,
    status TEXT NOT NULL, checkpoint INTEGER, checkpoint_hash TEXT, published_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS headers (number INTEGER PRIMARY KEY, hash TEXT NOT NULL,
    parent_hash TEXT NOT NULL, timestamp INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS evidence (block_number INTEGER NOT NULL, transaction_index INTEGER NOT NULL,
    log_index INTEGER NOT NULL, tx_hash TEXT, record TEXT NOT NULL,
    PRIMARY KEY(block_number, transaction_index, log_index))`,
  'CREATE TABLE IF NOT EXISTS blobs (key TEXT NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(key, part))',
  'CREATE TABLE IF NOT EXISTS locks (name TEXT PRIMARY KEY, holder TEXT NOT NULL, until INTEGER NOT NULL)',
  TOKEN_NAMES_TABLE,
  TOKEN_NAMES_SWEEP_TABLE
];

/** Statements inserting `rows` (arrays of values) several per statement, within 100 bound values. */
function insertMany(db, head, columns, rows, conflict = '') {
  const per = Math.max(1, Math.floor(100 / columns));
  const out = [];
  for (let i = 0; i < rows.length; i += per) {
    const part = rows.slice(i, i + per);
    const marks = part.map(() => '(' + Array(columns).fill('?').join(',') + ')').join(',');
    out.push(db.prepare(head + ' VALUES ' + marks + conflict).bind(...part.flat()));
  }
  return out;
}
function blobRows(key, text, size = PART) {
  const rows = [];
  for (let i = 0, part = 0; i < text.length || part === 0; i += size, part++) rows.push([key, part, text.slice(i, i + size)]);
  return rows;
}
function joinBlobs(rows) {
  const byKey = new Map();
  for (const row of rows) {
    if (!byKey.has(row.key)) byKey.set(row.key, []);
    byKey.get(row.key)[row.part] = row.data;
  }
  return new Map([...byKey].map(([key, parts]) => {
    if (parts.some((p) => typeof p !== 'string')) fail('INVALID_DATABASE', 'blob parts missing: ' + key);
    return [key, parts.join('')];
  }));
}
const range = (prefix) => [prefix, prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)];
// Why the snapshot is not given out (readSnapshot), or null when it is.
function refusal(row, profile) {
  if (row && row.fingerprint !== profileFingerprint(profile)) return { error: 'DATABASE_PROFILE_MISMATCH' };
  if (row?.status === 'HALTED') return { error: 'HALTED' };
  if (!row || !['READY', 'SYNCING'].includes(row.status)) return { error: 'NOT_READY' };
  return null;
}

/**
 * A sync-core store on a D1 binding, for one network profile. ensure() creates
 * the tables and binds the database to the profile (a database made for another
 * profile is refused, as on the PC).
 */
export function d1Store(db, { part = PART } = {}) {
  const first = async (sql, ...values) => db.prepare(sql).bind(...values).first();
  async function status() {
    const row = await first('SELECT status, checkpoint, checkpoint_hash FROM metadata WHERE id=1');
    if (!row) fail('INVALID_DATABASE');
    return { status: row.status, checkpoint: row.checkpoint, checkpointHash: row.checkpoint_hash };
  }
  async function blobsWithPrefix(prefix) {
    const [low, high] = range(prefix);
    const { results } = await db.prepare('SELECT key, part, data FROM blobs WHERE key >= ? AND key < ? ORDER BY key, part')
      .bind(low, high).all();
    return joinBlobs(results);
  }
  return {
    async ensure(profile) {
      const fingerprint = profileFingerprint(profile);
      await db.batch(D1_SCHEMA.map((sql) => db.prepare(sql)));
      const existing = await first('SELECT fingerprint FROM metadata WHERE id=1');
      if (existing && existing.fingerprint !== fingerprint) fail('DATABASE_PROFILE_MISMATCH');
      if (!existing) await db.prepare("INSERT OR IGNORE INTO metadata (id,fingerprint,status) VALUES (1,?,'EMPTY')").bind(fingerprint).run();
    },
    async assertProfile(profile) {
      const row = await first('SELECT fingerprint FROM metadata WHERE id=1');
      if (!row || row.fingerprint !== profileFingerprint(profile)) fail('DATABASE_PROFILE_MISMATCH');
    },
    status,
    // HALTED stays until a sync publishes again: a sync that only starts does not clear it.
    async setSyncing() {
      await db.prepare("UPDATE metadata SET status='SYNCING' WHERE id=1 AND status != 'HALTED'").run();
    },
    async append(headers, records) {
      if (!headers.length) fail('INVALID_DATABASE_BATCH');
      const current = await status();
      if (current.checkpoint !== null && (headers[0].number !== current.checkpoint + 1 ||
        headers[0].parentHash.toLowerCase() !== current.checkpointHash.toLowerCase())) fail('DATABASE_CHECKPOINT_MISMATCH');
      const last = headers.at(-1);
      const blobs = [], stored = new Set();
      const evidence = records.map((r) => {
        const { tx, receipt, ...rest } = r;
        const hash = r.log?.transactionHash ? String(r.log.transactionHash).toLowerCase() : null;
        if (tx !== undefined || receipt !== undefined) {
          if (!hash) fail('INVALID_DATABASE_BATCH', 'record without a transaction hash');
          if (!stored.has(hash)) {
            stored.add(hash);
            blobs.push(...blobRows('tx:' + hash, JSON.stringify({ tx: tx ?? null, receipt: receipt ?? null }), part));
          }
        }
        return [r.blockNumber, r.transactionIndex, r.logIndex, tx !== undefined || receipt !== undefined ? hash : null, JSON.stringify(rest)];
      });
      // One transaction: the headers, the records, their transactions and the new
      // checkpoint all land, or none of them (a header stored twice fails the batch).
      await db.batch([
        ...insertMany(db, 'INSERT INTO headers (number,hash,parent_hash,timestamp)', 4,
          headers.map((h) => [h.number, h.hash, h.parentHash, h.timestamp])),
        ...insertMany(db, 'INSERT INTO evidence (block_number,transaction_index,log_index,tx_hash,record)', 5, evidence),
        ...insertMany(db, 'INSERT INTO blobs (key,part,data)', 3, blobs, ' ON CONFLICT(key, part) DO NOTHING'),
        db.prepare("UPDATE metadata SET status=CASE WHEN status='HALTED' THEN 'HALTED' ELSE 'SYNCING' END, checkpoint=?, checkpoint_hash=? WHERE id=1")
          .bind(last.number, last.hash)
      ]);
    },
    async loadRecords() {
      const { results } = await db.prepare(
        'SELECT tx_hash, record FROM evidence ORDER BY block_number, transaction_index, log_index').all();
      const txs = results.some((row) => row.tx_hash) ? await blobsWithPrefix('tx:') : new Map();
      return results.map((row) => {
        const record = JSON.parse(row.record);
        if (!row.tx_hash) return record;
        const text = txs.get('tx:' + row.tx_hash);
        if (text === undefined) fail('INVALID_DATABASE', 'transaction missing for a record');
        const { tx, receipt } = JSON.parse(text);
        if (tx !== null) record.tx = tx;
        if (receipt !== null) record.receipt = receipt;
        return record;
      });
    },
    async loadHeaders(numbers) {
      const rows = [];
      for (let i = 0; i < numbers.length; i += 100) {
        const part = numbers.slice(i, i + 100);
        const { results } = await db.prepare('SELECT number, hash, parent_hash AS parentHash, timestamp FROM headers WHERE number IN (' +
          part.map(() => '?').join(',') + ')').bind(...part).all();
        rows.push(...results);
      }
      return rows.sort((a, b) => a.number - b.number);
    },
    async storedSnapshot() {
      const text = (await blobsWithPrefix('snapshot')).get('snapshot');
      return text ? JSON.parse(text) : null;
    },
    async recordsAfter(blockNumber) {
      return (await first('SELECT COUNT(*) AS n FROM evidence WHERE block_number > ?', blockNumber)).n;
    },
    async publish(snapshot) {
      const checkpoint = await status();
      if (checkpoint.checkpoint !== snapshot.asOfBlockNumber ||
        checkpoint.checkpointHash?.toLowerCase() !== snapshot.asOfBlockHash.toLowerCase()) fail('DATABASE_CHECKPOINT_MISMATCH');
      const publishedAtMs = Date.now();
      await db.batch([
        db.prepare("DELETE FROM blobs WHERE key = 'snapshot'"),
        ...insertMany(db, 'INSERT INTO blobs (key,part,data)', 3, blobRows('snapshot', JSON.stringify({ ...snapshot, publishedAtMs }), part)),
        db.prepare("UPDATE metadata SET status='READY', published_at=? WHERE id=1 AND checkpoint=?").bind(publishedAtMs, snapshot.asOfBlockNumber)
      ]);
    },
    /**
     * The last published snapshot, read in one transaction with the status. It
     * is still given out while a sync is reading new blocks (status SYNCING):
     * the Cron run reads every minute, and a page should not find nothing in
     * those seconds. The snapshot says which block it is current at. HALTED (a
     * sync found the chain or the contracts not as stored) gives nothing.
     * Only from a database made for this profile: a database of another profile
     * (a trial's D1 bound to the production Worker by mistake) gives nothing
     * either, even when it holds a READY snapshot (audit 09).
     */
    async readSnapshot(profile) {
      if (!profile) fail('PROFILE_REQUIRED');
      const [meta, parts] = await db.batch([
        db.prepare('SELECT status, fingerprint, published_at FROM metadata WHERE id=1'),
        db.prepare("SELECT key, part, data FROM blobs WHERE key = 'snapshot' ORDER BY part")
      ]);
      const row = meta.results[0];
      const refused = refusal(row, profile);
      if (refused) return refused;
      if (!parts.results.length) return { error: 'NOT_READY' };
      // published: which publication this is (the pages' views keep their index of it while it is the same).
      return { text: joinBlobs(parts.results).get('snapshot'), published: row.published_at ?? null };
    },
    /**
     * Which snapshot readSnapshot would give now, without reading it: { published } (the time it
     * was published), or the same { error } readSnapshot would give.
     */
    async snapshotStamp(profile) {
      if (!profile) fail('PROFILE_REQUIRED');
      const row = await first('SELECT status, fingerprint, published_at FROM metadata WHERE id=1');
      return refusal(row, profile) || { published: row.published_at ?? null };
    },
    /**
     * Where the database stands for /health: EMPTY before the first sync (no
     * tables or no row yet), PROFILE_MISMATCH for another profile's database,
     * otherwise the stored status. Any other read error is thrown.
     */
    async health(profile) {
      let row;
      try { row = await first('SELECT status, checkpoint, checkpoint_hash, fingerprint FROM metadata WHERE id=1'); }
      catch (error) { if (/no such table/i.test(String(error?.message || error))) return { status: 'EMPTY' }; throw error; }
      if (!row) return { status: 'EMPTY' };
      if (row.fingerprint !== profileFingerprint(profile)) return { status: 'PROFILE_MISMATCH' };
      return { status: row.status, checkpoint: row.checkpoint, checkpointHash: row.checkpoint_hash };
    },
    /** Stop giving out the snapshot until a sync publishes again (see readSnapshot). */
    async halt() {
      await db.prepare("UPDATE metadata SET status='HALTED' WHERE id=1").run();
    },
    /** A lock for one sync at a time (the Cron run and a page asking to sync). */
    async lock(holder, ms = 120_000) {
      const now = Date.now();
      const result = await db.prepare(
        'INSERT INTO locks (name, holder, until) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET holder=excluded.holder, until=excluded.until WHERE locks.until < ?')
        .bind('sync', holder, now + ms, now).run();
      return result.meta.changes === 1;
    },
    async unlock(holder) {
      await db.prepare('DELETE FROM locks WHERE name = ? AND holder = ?').bind('sync', holder).run();
    }
  };
}
