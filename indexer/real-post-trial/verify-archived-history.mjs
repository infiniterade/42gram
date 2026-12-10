// SPDX-License-Identifier: AGPL-3.0-or-later
// Read-only: compare the saved CAWID archive with the current GitHub replay.
// This never writes to the source database, requests wallet signatures or submits transactions.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { JsonRpcProvider } from 'ethers';
import { loadEvidence } from '../src/database.mjs';
import { replay } from '../src/core.mjs';
const root = new URL('../../../cawid-live-observation/', import.meta.url);
const profile = JSON.parse(await readFile(new URL('profile.json', root), 'utf8'));
const db = new DatabaseSync(fileURLToPath(new URL('observation.sqlite', root)), { readOnly: true });
try {
  db.exec('BEGIN');
  const metadata = db.prepare('SELECT status, checkpoint, checkpoint_hash, snapshot FROM metadata WHERE id=1').get();
  assert.equal(metadata.status, 'READY');
  const saved = JSON.parse(metadata.snapshot);
  const evidence = loadEvidence(db);
  const rebuilt = replay({ chainId: profile.chainId, anchorAddress: profile.anchorAddress, ...evidence, trustedOrigins: profile.collections.map(c => c.address) });
  const savedByCommitment = new Map(saved.anchors.map(x => [x.eventCommitment?.toLowerCase(), x]));
  const changes = rebuilt.anchors.flatMap(a => {
    const prior = savedByCommitment.get(a.eventCommitment?.toLowerCase());
    return !prior || prior.admission !== a.admission ? [{ commitment: a.eventCommitment, previous: prior?.admission, current: a.admission }] : [];
  });
  assert.equal(rebuilt.anchors.length, saved.anchors.length);
  assert.deepEqual(changes, []);
  assert.ok(rebuilt.posts.some(p => p.text === 'test4' && p.accountRef.endsWith(':2')));
  assert.ok(rebuilt.posts.some(p => p.text === 'Hello, world' && p.accountRef.endsWith(':1')));
  const provider = new JsonRpcProvider('https://evm-rpc.infinitedrive.xyz', 421018, { staticNetwork: true });
  assert.equal((await provider.getNetwork()).chainId, 421018n);
  const [checkpoint, head] = await Promise.all([provider.getBlock(metadata.checkpoint), provider.getBlockNumber()]);
  assert.ok(checkpoint && checkpoint.hash.toLowerCase() === metadata.checkpoint_hash.toLowerCase());
  console.log(JSON.stringify({ result: 'PASS_ARCHIVE_REPLAY', savedBlock: metadata.checkpoint, observedHead: head, blocksBehind: head - metadata.checkpoint,
    anchors: rebuilt.anchors.length, valid: rebuilt.anchors.filter(a => a.admission === 'VALID_PENDING_FINALITY').length,
    posts: rebuilt.posts.length, admissionChanges: changes.length, checkpointMatchesSingleRpc: true,
    note: 'Archived observations only; not synchronized to head; no finality or independent-RPC claim.' }, null, 2));
} finally { db.exec('ROLLBACK'); db.close(); }
