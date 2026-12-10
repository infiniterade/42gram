// SPDX-License-Identifier: AGPL-3.0-or-later
// Compare the reconstructed copy against contract state at the same checkpoint.
// This is an integrity check against one RPC, not an independent finality proof.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Contract, JsonRpcProvider } from 'ethers';

const db = new DatabaseSync(fileURLToPath(new URL('./mainnet-readonly-data/observation.sqlite', import.meta.url)), { readOnly: true });
try {
  const row = db.prepare('SELECT status, checkpoint, snapshot FROM metadata WHERE id=1').get();
  assert.equal(row.status, 'READY', 'The copy must finish syncing first');
  const snapshot = JSON.parse(row.snapshot);
  const provider = new JsonRpcProvider('https://evm-rpc.infinitedrive.xyz', 421018, { staticNetwork: true });
  const address = '0x2B8878725CC7906FADb40D315A97B68C4AF95040';
  const nft = new Contract(address, ['function nextTokenId() view returns(uint256)', 'function ownerOf(uint256) view returns(address)'], provider);
  const anchor = new Contract('0x6ae18c4ed1672c52d3c3140a4288dbc752c0bf4d', ['function nextCommitIndex(address,uint256) view returns(uint64)'], provider);
  const blockTag = row.checkpoint;
  const block = await provider.getBlock(blockTag);
  assert.equal(block.hash.toLowerCase(), snapshot.asOfBlockHash.toLowerCase());
  const next = await nft.nextTokenId({ blockTag });
  assert(next <= 1000n, 'Unexpected token count; do not issue unbounded RPC calls');
  for (let id = 1n; id < next; id++) {
    const suffix = ':' + id;
    const records = snapshot.anchors.filter(x => x.accountRef.endsWith(suffix));
    const count = await anchor.nextCommitIndex(address, id, { blockTag });
    assert.equal(BigInt(records.length), count, 'Anchor count mismatch for token ' + id);
    for (let i = 0; i < records.length; i++) assert.equal(BigInt(records[i].commitIndex), BigInt(i), 'Missing or duplicate commit');
    const transfers = snapshot.transfers.filter(x => x.accountRef.endsWith(suffix));
    assert(transfers.length, 'Missing token ownership history');
    assert.equal((await nft.ownerOf(id, { blockTag })).toLowerCase(), transfers.at(-1).to.toLowerCase(), 'Owner mismatch for token ' + id);
  }
  console.log(JSON.stringify({ result: 'PASS_SAME_RPC_STATE_COMPARISON', block: blockTag, names: Number(next - 1n), anchors: snapshot.anchors.length, posts: snapshot.posts.length, recaws: snapshot.recaws.length, unverified: snapshot.anchors.filter(x => x.admission !== 'VALID_PENDING_FINALITY').length, finality: snapshot.finality, note: 'Single RPC; no independent finality claim.' }));
} finally { db.close(); }
