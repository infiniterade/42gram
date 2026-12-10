// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * LOCAL DEVELOPMENT ONLY: run the profile Worker in Miniflare on 127.0.0.1:8788
 * against the disposable Anvil chain described by indexer/dev/network-profile.json
 * (written by `npm run deploy:local:names`). Test data persists locally.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { buildWorker } from './build.mjs';

const profilePath = process.env.CAWDBP_PROFILE ||
  fileURLToPath(new URL('../../indexer/dev/network-profile.json', import.meta.url));
const network = JSON.parse(await readFile(profilePath, 'utf8'));
if (network.chainId !== 31337) throw new Error('The local profile Worker only runs against Anvil 31337.');
const localData = fileURLToPath(new URL('../dev-data/', import.meta.url));
await mkdir(localData, { recursive: true });
const mf = new Miniflare({
  modules: true, scriptPath: await buildWorker(), compatibilityDate: '2025-01-01', cf: false,
  host: '127.0.0.1', port: Number(process.env.PROFILES_PORT || 8788),
  d1Databases: { DB: '00000000-0000-0000-0000-0000000000d1' },
  d1Persist: join(localData, 'd1'),
  // Post images in an in-memory R2 bucket (production uploads to Pinata instead).
  r2Buckets: ['MEDIA'],
  r2Persist: join(localData, 'r2'),
  bindings: {
    CHAIN_ID: '31337', RPC_URL: process.env.CAWDBP_RPC_URL || 'http://127.0.0.1:8545',
    ACCOUNT_COLLECTIONS: network.collections.map((c) => c.address).join(','),
    ALLOWED_ORIGINS: 'http://127.0.0.1:5173,http://localhost:5173',
    // The local Indexer bridge: tells which posts carry a photo before one is removed.
    INDEXER_URL: process.env.CAWDBP_INDEXER_URL || 'http://127.0.0.1:8787'
  }
});
const url = await mf.ready;
const db = await mf.getD1Database('DB');
const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
for (const statement of schema.split(';').map((s) => s.replace(/--[^\n]*/g, '').trim()).filter(Boolean)) {
  await db.prepare(statement).run();
}
console.log('Local IDGRAM profile Worker: ' + url + 'v1/profiles and v1/media (Anvil 31337, locally persisted D1 and R2)');
