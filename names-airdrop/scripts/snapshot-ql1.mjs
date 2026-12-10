// SPDX-License-Identifier: AGPL-3.0-or-later
// Reads every QL1 CAW NAME at one block and writes the snapshot file.
//   node scripts/snapshot-ql1.mjs --block 13600000 --out snapshot.json
//   node scripts/snapshot-ql1.mjs --out snapshot.json        (the latest block)
// Options: --rpc URL (default FoxxOne, an archive node), --block N, --out FILE.
import { writeFile } from 'node:fs/promises';
import { jsonRpc } from '../../indexer/ql1/src/rpc.mjs';
import { snapshotQl1 } from '../src/snapshot.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
};
const rpcUrl = option('rpc', 'https://evm-rpc-ql1.foxxone.one');
const block = option('block') === undefined ? undefined : Number(option('block'));
const out = option('out', 'snapshot.json');
if (block !== undefined && !(Number.isSafeInteger(block) && block > 0)) {
  console.error('--block must be a block number');
  process.exit(2);
}

const rpc = jsonRpc(rpcUrl, { timeoutMs: 60000 });
const snapshot = await snapshotQl1(rpc, {
  block,
  onProgress: ({ step, done, total }) => process.stderr.write(step + ' ' + done + '/' + total + '\n')
});
await writeFile(out, JSON.stringify(snapshot, null, 1) + '\n');
const contractOwned = snapshot.entries.filter((e) => e.ownerIsContract);
const holders = new Set(snapshot.entries.map((e) => e.owner));
console.log(JSON.stringify({
  out,
  block: snapshot.block,
  blockHash: snapshot.blockHash,
  blockTime: new Date(snapshot.blockTime * 1000).toISOString(),
  names: snapshot.entries.length,
  holders: holders.size,
  contractOwnedNames: contractOwned.length,
  contractOwners: [...new Set(contractOwned.map((e) => e.owner))],
  httpRequests: rpc.requests
}, null, 1));
