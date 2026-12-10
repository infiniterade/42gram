// SPDX-License-Identifier: AGPL-3.0-or-later
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, openSync, closeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { profileFingerprint } from './profile.mjs';
import { VerificationError } from './core.mjs';

const fail = (code, message = '') => { throw new VerificationError(code, message); };

// profileFingerprint lives in profile.mjs (the Cloudflare Indexer uses it too).
export { profileFingerprint };

export function openIndexDatabase(filePath, profile) {
  const fingerprint = profileFingerprint(profile);
  if (!filePath || typeof filePath !== 'string') fail('INVALID_DATABASE_PATH');
  if (filePath !== ':memory:') {
    const path = resolve(filePath);
    mkdirSync(dirname(path), { recursive: true });
    // Preserve existing databases; create new files with owner-only permissions.
    try { closeSync(openSync(path, 'wx', 0o600)); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    filePath = path;
  }
  const db = new DatabaseSync(filePath);
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    if (tables.length && !tables.some(table => table.name === 'metadata')) fail('DATABASE_NOT_EMPTY', 'Refusing to alter another database');
    if (tables.length) {
      let existing;
      try { existing = db.prepare('SELECT fingerprint FROM metadata WHERE id=1').get(); }
      catch { fail('INVALID_DATABASE', 'Existing metadata is not CAWDBP format'); }
      if (!existing || existing.fingerprint !== fingerprint) fail('DATABASE_PROFILE_MISMATCH');
    }
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS metadata (id INTEGER PRIMARY KEY CHECK(id=1), fingerprint TEXT NOT NULL,
        status TEXT NOT NULL, checkpoint INTEGER, checkpoint_hash TEXT, snapshot TEXT);
      CREATE TABLE IF NOT EXISTS headers (number INTEGER PRIMARY KEY, hash TEXT NOT NULL,
        parent_hash TEXT NOT NULL, timestamp INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS evidence (block_number INTEGER NOT NULL, transaction_index INTEGER NOT NULL,
        log_index INTEGER NOT NULL, record TEXT NOT NULL,
        PRIMARY KEY(block_number, transaction_index, log_index));
      CREATE TABLE IF NOT EXISTS posts (account_ref TEXT NOT NULL, post_id TEXT NOT NULL,
        text TEXT NOT NULL, deleted INTEGER NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(account_ref, post_id));
      CREATE INDEX IF NOT EXISTS posts_by_account ON posts(account_ref, deleted);
      CREATE TABLE IF NOT EXISTS anchors (position INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS transfers (position INTEGER PRIMARY KEY, data TEXT NOT NULL);`);
    const existing = db.prepare('SELECT fingerprint FROM metadata WHERE id=1').get();
    if (existing && existing.fingerprint !== fingerprint) fail('DATABASE_PROFILE_MISMATCH');
    if (!existing) db.prepare("INSERT INTO metadata (id,fingerprint,status) VALUES (1,?,'EMPTY')").run(fingerprint);
  } catch (error) { db.close(); throw error; }
  return db;
}

export function assertDatabaseProfile(db, profile) {
  const existing = db.prepare('SELECT fingerprint FROM metadata WHERE id=1').get();
  if (!existing || existing.fingerprint !== profileFingerprint(profile)) fail('DATABASE_PROFILE_MISMATCH');
}

export function readDatabaseStatus(db) {
  const row = db.prepare('SELECT status, checkpoint, checkpoint_hash FROM metadata WHERE id=1').get();
  if (!row) fail('INVALID_DATABASE');
  return { status: row.status, checkpoint: row.checkpoint, checkpointHash: row.checkpoint_hash };
}

export function readDatabaseSnapshot(db) {
  const row = db.prepare('SELECT status, snapshot FROM metadata WHERE id=1').get();
  if (!row || row.status !== 'READY' || !row.snapshot) fail('DATABASE_NOT_READY', 'Sync is incomplete or needs recovery');
  return JSON.parse(row.snapshot);
}

export function setDatabaseSyncing(db) {
  db.prepare("UPDATE metadata SET status='SYNCING' WHERE id=1").run();
}

export function appendEvidenceBatch(db, headers, records) {
  if (!headers.length) fail('INVALID_DATABASE_BATCH');
  const addHeader = db.prepare('INSERT INTO headers (number,hash,parent_hash,timestamp) VALUES (?,?,?,?)');
  const addRecord = db.prepare('INSERT INTO evidence (block_number,transaction_index,log_index,record) VALUES (?,?,?,?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = readDatabaseStatus(db);
    if (current.checkpoint !== null && (headers[0].number !== current.checkpoint + 1 ||
      headers[0].parentHash.toLowerCase() !== current.checkpointHash.toLowerCase())) fail('DATABASE_CHECKPOINT_MISMATCH');
    for (const h of headers) addHeader.run(h.number, h.hash, h.parentHash, h.timestamp);
    for (const r of records) addRecord.run(r.blockNumber, r.transactionIndex, r.logIndex, JSON.stringify(r));
    const last = headers.at(-1);
    db.prepare("UPDATE metadata SET status='SYNCING', checkpoint=?, checkpoint_hash=? WHERE id=1").run(last.number, last.hash);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

/** Every stored record (raw evidence), in chain order. */
export function loadRecords(db) {
  return db.prepare('SELECT record FROM evidence ORDER BY block_number,transaction_index,log_index').all().map(row => JSON.parse(row.record));
}

/** The stored headers with these block numbers (missing ones are simply absent). */
export function loadHeaders(db, numbers) {
  const rows = [];
  for (let i = 0; i < numbers.length; i += 100) {
    const part = numbers.slice(i, i + 100);
    rows.push(...db.prepare('SELECT number,hash,parent_hash AS parentHash,timestamp FROM headers WHERE number IN (' +
      part.map(() => '?').join(',') + ') ORDER BY number').all(...part).map(row => ({ ...row })));
  }
  return rows.sort((a, b) => a.number - b.number);
}

/** The last published snapshot, whatever the status now (null if none). */
export function readStoredSnapshot(db) {
  const row = db.prepare('SELECT snapshot FROM metadata WHERE id=1').get();
  return row?.snapshot ? JSON.parse(row.snapshot) : null;
}

/** How many records are stored after this block. */
export function countRecordsAfter(db, blockNumber) {
  return db.prepare('SELECT COUNT(*) AS n FROM evidence WHERE block_number > ?').get(blockNumber).n;
}

export function loadEvidence(db) {
  const headers = db.prepare('SELECT number,hash,parent_hash AS parentHash,timestamp FROM headers ORDER BY number').all().map(row => ({ ...row }));
  const records = db.prepare('SELECT record FROM evidence ORDER BY block_number,transaction_index,log_index').all().map(row => JSON.parse(row.record));
  return { headers, records };
}

export function publishDatabaseSnapshot(db, snapshot) {
  const post = db.prepare('INSERT INTO posts (account_ref,post_id,text,deleted,data) VALUES (?,?,?,?,?)');
  const anchor = db.prepare('INSERT INTO anchors (position,data) VALUES (?,?)');
  const transfer = db.prepare('INSERT INTO transfers (position,data) VALUES (?,?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    const checkpoint = readDatabaseStatus(db);
    if (checkpoint.checkpoint !== snapshot.asOfBlockNumber || checkpoint.checkpointHash?.toLowerCase() !== snapshot.asOfBlockHash.toLowerCase()) {
      fail('DATABASE_CHECKPOINT_MISMATCH');
    }
    db.exec('DELETE FROM posts; DELETE FROM anchors; DELETE FROM transfers;');
    for (const p of snapshot.posts) post.run(p.accountRef, p.postId, p.text, p.deleted ? 1 : 0, JSON.stringify(p));
    snapshot.anchors.forEach((a, i) => anchor.run(i, JSON.stringify(a)));
    snapshot.transfers.forEach((t, i) => transfer.run(i, JSON.stringify(t)));
    // Assigned here, not accepted from an RPC or imported snapshot. Older
    // backups without this field remain unavailable until a successful sync.
    db.prepare("UPDATE metadata SET status='READY', snapshot=? WHERE id=1").run(
      JSON.stringify({ ...snapshot, publishedAtMs: Date.now() }));
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
