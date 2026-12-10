// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAGE_DROPPED_FIELDS, pageSnapshot } from '../src/page-state.mjs';

const anchor = {
  position: [10, 0, 0], txHash: '0x' + 'aa'.repeat(32), blockHash: '0x' + 'bb'.repeat(32), accountRef: '42:1:0xabc:4',
  commitIndex: 0, eventCommitment: '0x' + 'cc'.repeat(32), envelopeHex: '0x' + 'dd'.repeat(800), admission: 'VALID_PENDING_FINALITY',
  reason: null, payment: { tip: '1' }, validator: '42:1:0xabc:3', anchoredAt: 1, publisher: '0x01', sequence: 1,
  transferRevision: 0, bodyCID: 'bafy1', envelopeCID: 'bafy2', kind: 'post.create'
};

test('the pages get each record without its envelope, CIDs and block hash; everything else is the same', () => {
  const snapshot = { asOfBlockNumber: 10, posts: [{ postId: '0x01', text: 'hi' }], anchors: [anchor], likes: [] };
  const page = pageSnapshot(snapshot);
  assert.deepEqual(PAGE_DROPPED_FIELDS, ['envelopeHex', 'bodyCID', 'envelopeCID', 'blockHash']);
  for (const field of PAGE_DROPPED_FIELDS) assert.equal(field in page.anchors[0], false, field);
  const kept = { ...anchor };
  for (const field of PAGE_DROPPED_FIELDS) delete kept[field];
  assert.deepEqual(page.anchors[0], kept);
  assert.deepEqual({ ...page, anchors: null }, { ...snapshot, anchors: null });
  // the stored snapshot is not changed (/snapshot still gives the whole evidence)
  assert.equal(snapshot.anchors[0].envelopeHex, anchor.envelopeHex);
  assert.ok(JSON.stringify(page).length < JSON.stringify(snapshot).length / 2);
  assert.equal(pageSnapshot(null), null);
  assert.deepEqual(pageSnapshot({ posts: [] }), { posts: [] });
});

test('no page reads the dropped fields, and the Worker gives the pages this copy (idgram-state only)', () => {
  const web = (name) => readFileSync(new URL('../../web/src/' + name, import.meta.url), 'utf8');
  for (const name of ['main.mjs', 'bbs.mjs', 'bbs-data.mjs', 'bbs-chain.mjs', 'cawgram-data.mjs', 'cawgram.mjs', 'view-mode.mjs']) {
    const source = web(name);
    for (const field of PAGE_DROPPED_FIELDS) assert.equal(source.includes(field), false, name + ' reads ' + field);
  }
  const worker = readFileSync(new URL('../worker/src/worker.mjs', import.meta.url), 'utf8');
  assert.match(worker, /snapshot: pageSnapshot\(snapshot\), names, blockTimes \}\);/);
  assert.match(worker, /if \(call === 'snapshot'\) return reply\(200, found\.text\);/);
});
