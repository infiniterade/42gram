// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
const dir = await mkdtemp(join(process.env.TEMP, 'idgram-d1-restart-'));
const options = { modules: true, script: 'export default { fetch() { return new Response("ok"); } }', compatibilityDate: '2025-01-01', cf: false,
  d1Databases: { DB: '00000000-0000-0000-0000-0000000000d1' }, d1Persist: dir };
let mf = new Miniflare(options);
let db = await mf.getD1Database('DB');
await db.prepare('CREATE TABLE check_persist (name TEXT NOT NULL)').run();
await db.prepare('INSERT INTO check_persist(name) VALUES (?)').bind('test profile').run();
await mf.dispose();
mf = new Miniflare(options);
db = await mf.getD1Database('DB');
assert.equal((await db.prepare('SELECT name FROM check_persist').first()).name, 'test profile');
await mf.dispose();
console.log('D1_RESTART_PERSISTENCE_PASS');
