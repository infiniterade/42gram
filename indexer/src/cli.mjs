// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRpc, readSnapshot, saveSnapshotAtomic, scanNetwork, serveSnapshot } from './node.mjs';

async function main() {
  const command = process.argv[2];
  const dataPath = resolve(process.env.CAWDBP_SNAPSHOT || './data/snapshot.json');
  if (command === 'sync') {
    const configPath = resolve(process.env.CAWDBP_PROFILE || './network-profile.json');
    const profile = JSON.parse(await readFile(configPath, 'utf8'));
    const rpcUrl = process.env.CAWDBP_RPC_URL;
    if (!rpcUrl) throw new Error('Set CAWDBP_RPC_URL to your trusted EVM JSON-RPC endpoint.');
    const snapshot = await scanNetwork(profile, createRpc(rpcUrl));
    await saveSnapshotAtomic(dataPath, snapshot);
    console.log(JSON.stringify({
      path: dataPath, asOfBlockNumber: snapshot.asOfBlockNumber,
      anchorCount: snapshot.anchors.length, postCount: snapshot.posts.length,
      trustLevel: snapshot.trustLevel, finality: snapshot.finality
    }));
  } else if (command === 'serve') {
    const snapshot = await readSnapshot(dataPath);
    const port = Number(process.env.CAWDBP_PORT || '8787');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
    const host = process.env.CAWDBP_HOST || '127.0.0.1';
    serveSnapshot(snapshot, { host, port });
    console.log('CAWDBP read-only JSON API on http://' + host + ':' + port);
  } else {
    throw new Error('Usage: npm run sync | npm run serve');
  }
}
main().catch((error) => {
  console.error(error.code || 'ERROR', error.message);
  process.exitCode = 1;
});
