// SPDX-License-Identifier: AGPL-3.0-or-later
// Synchronize only the isolated trial copy, using read-only chain requests.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRpc } from '../src/node.mjs';
import { openIndexDatabase } from '../src/database.mjs';
import { syncDatabase } from '../src/persistent-sync.mjs';
import { makeHeaderReader } from './batch-headers.mjs';

const directory = new URL('./mainnet-readonly-data/', import.meta.url);
const profile = JSON.parse(await readFile(new URL('profile.json', directory), 'utf8'));
if (profile.chainId !== 421018 || profile.anchorAddress.toLowerCase() !== '0x6ae18c4ed1672c52d3c3140a4288dbc752c0bf4d') throw new Error('UNEXPECTED_TRIAL_PROFILE');
const db = openIndexDatabase(fileURLToPath(new URL('observation.sqlite', directory)), profile);
const endpoint = 'https://evm-rpc.infinitedrive.xyz';
const rpc = createRpc(endpoint);
rpc.readHeaders = makeHeaderReader(endpoint);
try {
  for (let attempt = 0; attempt < 80; attempt++) {
    const state = await syncDatabase(db, profile, rpc);
    console.log(JSON.stringify(state));
    if (state.status === 'READY') break;
    if (attempt === 79) throw new Error('SYNC_LIMIT_REACHED');
  }
} catch (error) {
  console.error('SYNC_STOPPED:', error.code ?? error.message);
  process.exitCode = 1;
} finally { db.close(); }
