// SPDX-License-Identifier: AGPL-3.0-or-later
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRpc } from './node.mjs';
import { openIndexDatabase, readDatabaseStatus } from './database.mjs';
import { makeDatabaseApiHandler } from './database-api.mjs';
import { syncDatabase } from './persistent-sync.mjs';
import { backupDatabase } from './backup.mjs';
import { exportPortableSql } from './export-sql.mjs';

const configPath = resolve(process.env.CAWDBP_PROFILE || './network-profile.json');
const databasePath = resolve(process.env.CAWDBP_DATABASE || './data/cawdbp.sqlite');
const profile = JSON.parse(await readFile(configPath, 'utf8'));
const command = process.argv[2];
if (['backup', 'export-sql'].includes(command) && !existsSync(databasePath)) throw new Error('Database does not exist; nothing was exported.');
const db = openIndexDatabase(databasePath, profile);
if (command === 'sync') {
  try {
    const rpcUrl = process.env.CAWDBP_RPC_URL || (process.env.CAWDBP_RPC_URL_FILE ? (await readFile(process.env.CAWDBP_RPC_URL_FILE, 'utf8')).trim() : '');
    if (!rpcUrl) throw new Error('Set CAWDBP_RPC_URL or CAWDBP_RPC_URL_FILE.');
    console.log(JSON.stringify(await syncDatabase(db, profile, createRpc(rpcUrl))));
  } catch (error) {
    // RPC responses and network errors may contain credentials or server text.
    const code = /^[A-Z][A-Z0-9_]{0,80}$/.test(error?.code || '') ? error.code : 'SYNC_FAILED';
    console.error('Database sync failed: ' + code);
    process.exitCode = 1;
  } finally { db.close(); }
} else if (command === 'status') {
  try { console.log(JSON.stringify(readDatabaseStatus(db))); } finally { db.close(); }
} else if (command === 'backup') {
  try { console.log(JSON.stringify(backupDatabase(db, profile, process.argv[3]))); } finally { db.close(); }
} else if (command === 'export-sql') {
  try { console.log(JSON.stringify(exportPortableSql(db, profile, process.argv[3]))); } finally { db.close(); }
} else if (command === 'serve') {
  const port = Number(process.env.CAWDBP_PORT || '8787');
  if (!Number.isInteger(port) || port < 1 || port > 65535) { db.close(); throw new Error('Invalid port'); }
  // This prototype is deliberately loopback-only; no public deployment or CORS.
  const server = createServer(makeDatabaseApiHandler(db));
  server.on('close', () => db.close());
  server.listen(port, '127.0.0.1', () => console.log('Local CAWDBP database API on http://127.0.0.1:' + port));
} else {
  db.close(); throw new Error('Usage: node src/db-cli.mjs sync | status | serve | backup <new-file> | export-sql <new-file>');
}
