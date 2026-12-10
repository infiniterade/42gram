// SPDX-License-Identifier: AGPL-3.0-or-later
import { closeSync, fsyncSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { assertDatabaseProfile, readDatabaseStatus } from './database.mjs';
import { VerificationError } from './core.mjs';

// Explicit column lists prevent a future schema change from silently losing data.
const tables = {
  metadata: ['id', 'fingerprint', 'status', 'checkpoint', 'checkpoint_hash', 'snapshot'],
  headers: ['number', 'hash', 'parent_hash', 'timestamp'],
  evidence: ['block_number', 'transaction_index', 'log_index', 'record'],
  posts: ['account_ref', 'post_id', 'text', 'deleted', 'data'],
  anchors: ['position', 'data'],
  transfers: ['position', 'data']
};

/** Export a consistent, non-overwriting SQL dump for an EMPTY destination. */
export function exportPortableSql(db, profile, destination) {
  if (typeof destination !== 'string' || !destination.trim() || destination === ':memory:') {
    throw new VerificationError('INVALID_EXPORT_PATH');
  }
  const target = resolve(destination), hash = createHash('sha256'), counts = {};
  let fd, created = false, committed = false;
  db.exec('BEGIN');
  try {
    assertDatabaseProfile(db, profile); // Establishes a single read snapshot.
    const status = readDatabaseStatus(db);
    if (status.status === 'IMPORTING') throw new VerificationError('IMPORT_INCOMPLETE');
    const objects = db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    const expected = new Set([...Object.keys(tables).map(n => `table:${n}`), 'index:posts_by_account']);
    if (objects.length !== expected.size || objects.some(o => !expected.has(`${o.type}:${o.name}`) || !o.sql)) {
      throw new VerificationError('UNSUPPORTED_EXPORT_SCHEMA');
    }
    for (const [table, columns] of Object.entries(tables)) {
      const actual = db.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name);
      if (JSON.stringify(actual) !== JSON.stringify(columns)) throw new VerificationError('UNSUPPORTED_EXPORT_SCHEMA');
    }
    fd = openSync(target, 'wx', 0o600); created = true;
    const write = line => { hash.update(line, 'utf8'); writeFileSync(fd, line, 'utf8'); };
    write('-- CAWDBP portable export. Import only into a new, empty database.\n');
    write('-- Imports stay IMPORTING until the final statement; then SYNCING until revalidated.\n');
    for (const table of Object.keys(tables)) {
      const definition = objects.find(o => o.type === 'table' && o.name === table);
      write(definition.sql + ';\n');
    }
    for (const [table, columns] of Object.entries(tables)) {
      const expressions = columns.map((column, i) =>
        `typeof("${column}") AS t${i}, hex("${column}") AS h${i}, quote("${column}") AS q${i}`).join(',');
      const rows = db.prepare(`SELECT ${expressions} FROM "${table}"`).iterate();
      counts[table] = 0;
      for (const row of rows) {
        const values = columns.map((column, i) => {
          // A partial import must not be eligible for a subsequent sync.
          if (table === 'metadata' && column === 'status') return "'IMPORTING'";
          if (row[`t${i}`] === 'text') return `CAST(X'${row[`h${i}`]}' AS TEXT)`;
          if (row[`t${i}`] === 'blob') return `X'${row[`h${i}`]}'`;
          if (['null', 'integer'].includes(row[`t${i}`])) return row[`q${i}`];
          throw new VerificationError('UNSUPPORTED_EXPORT_VALUE');
        });
        write(`INSERT INTO "${table}" VALUES (${values.join(',')});\n`);
        counts[table]++;
      }
    }
    const index = objects.find(o => o.type === 'index' && o.name === 'posts_by_account');
    write(index.sql + ';\n');
    // This marker is deliberately last: incomplete imports cannot be synced.
    write("UPDATE metadata SET status='SYNCING' WHERE id=1;\n");
    fsyncSync(fd); closeSync(fd); fd = undefined;
    db.exec('COMMIT'); committed = true;
    return { path: target, sha256: hash.digest('hex'), sourceStatus: status.status, checkpoint: status.checkpoint, counts };
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    if (created) rmSync(target, { force: true });
    throw error;
  } finally {
    if (!committed) db.exec('ROLLBACK');
  }
}
