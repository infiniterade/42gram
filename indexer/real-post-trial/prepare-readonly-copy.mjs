// SPDX-License-Identifier: AGPL-3.0-or-later
// Make an isolated, consistent backup; do not modify the previous index database.
import { DatabaseSync } from 'node:sqlite';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { backupDatabase } from '../src/backup.mjs';
const source = new URL('../../../cawid-live-observation/', import.meta.url);
const output = new URL('./mainnet-readonly-data/', import.meta.url);
const profile = JSON.parse(await readFile(new URL('profile.json', source), 'utf8'));
await mkdir(output, { recursive: true });
const db = new DatabaseSync(fileURLToPath(new URL('observation.sqlite', source)), { readOnly: true });
try {
  const backup = backupDatabase(db, profile, fileURLToPath(new URL('observation.sqlite', output)));
  await writeFile(new URL('profile.json', output), JSON.stringify({ ...profile, chunkSize: 400, maxBlockCount: 4000 }, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ result: 'BACKUP_READY', checkpoint: backup.checkpoint, status: backup.status, path: backup.path }));
} finally { db.close(); }
