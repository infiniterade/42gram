// SPDX-License-Identifier: AGPL-3.0-or-later
// A post's versions and its deletion, read back from the signed envelopes (CAWGRAM's archive).
import test from 'node:test';
import assert from 'node:assert/strict';
import { encode } from '@ipld/dag-cbor';
import { getBytes, hexlify } from 'ethers';
import { indexSnapshot } from '../src/page-views.mjs';
import { postHistory } from '../src/post-history.mjs';

const A = 'cawdbp:eip155:421018001:0x685d8cfae1c6205f117569941c144454b6733eeb:1';
const B = 'cawdbp:eip155:421018001:0x685d8cfae1c6205f117569941c144454b6733eeb:2';
const id = (n) => '0x' + String(n).padStart(64, '0');
const envelope = (body) => hexlify(encode({ v: 2, body, auth: {}, sig: new Uint8Array(65) }));
const anchor = (n, accountRef, kind, body, extra = {}) => ({
  position: [n, 0, 0], txHash: '0x' + String(n).padStart(64, 'a'), accountRef, eventCommitment: id(n), kind,
  admission: 'VALID_PENDING_FINALITY', anchoredAt: String(1765000000 + n), envelopeHex: envelope(body), ...extra
});

test('every version of the words, oldest first, and when the post was deleted', () => {
  const target = getBytes(id(10));
  const snapshot = {
    posts: [{ postId: id(10), accountRef: A, text: 'third words', anchoredAt: '1765000010', editedAt: '1765000030', deleted: true, media: [] }],
    anchors: [
      anchor(10, A, 'post.create', { kind: 'post.create', text: 'first words', media: [{}] }),
      anchor(20, A, 'post.update', { kind: 'post.update', target, text: 'second words', media: [] }),
      anchor(25, A, 'post.update', { kind: 'post.update', target: getBytes(id(99)), text: 'another post', media: [] }),
      anchor(26, B, 'post.update', { kind: 'post.update', target, text: 'not the author', media: [] }),
      anchor(28, A, 'post.update', { kind: 'post.update', target, text: 'refused' }, { admission: 'INVALID' }),
      anchor(30, A, 'post.update', { kind: 'post.update', target, text: 'third words', media: [] }),
      anchor(40, A, 'post.delete', { kind: 'post.delete', target })
    ]
  };
  const h = postHistory(indexSnapshot(snapshot), id(10).toUpperCase().replace('0X', '0x'));
  assert.equal(h.deleted, true);
  assert.deepEqual(h.versions.map((v) => [v.kind, v.text, v.media, v.anchoredAt]), [
    ['post.create', 'first words', 1, '1765000010'],
    ['post.update', 'second words', 0, '1765000020'],
    ['post.update', 'third words', 0, '1765000030']
  ]);
  assert.equal(h.deletion.anchoredAt, '1765000040');
  assert.equal(h.deletion.txHash, '0x' + String(40).padStart(64, 'a'));
});

test('a post never edited, a post without its envelope, and what is not a post', () => {
  const index = indexSnapshot({
    posts: [
      { postId: id(1), accountRef: A, text: 'only words', anchoredAt: '1765000001', deleted: false, media: [] },
      { postId: id(2), accountRef: A, text: 'latest', anchoredAt: '1765000002', editedAt: '1765000009', deleted: false, media: [] }
    ],
    anchors: [anchor(1, A, 'post.create', { kind: 'post.create', text: 'only words', media: [] })]
  });
  const one = postHistory(index, id(1));
  assert.deepEqual(one.versions.map((v) => v.text), ['only words']);
  assert.equal(one.deletion, null);
  assert.deepEqual(postHistory(index, id(2)).versions.map((v) => v.text), [null], 'edited, first words not known: not guessed');
  for (const bad of [id(3), 'junk', '', null]) assert.equal(postHistory(index, bad), null);
});

test('every version, however many: no cap (audit, 2026-12-12)', () => {
  const target = getBytes(id(10));
  const edits = Array.from({ length: 150 }, (_, i) => anchor(100 + i, A, 'post.update', { kind: 'post.update', target, text: 'edit ' + (i + 1), media: [] }));
  const h = postHistory(indexSnapshot({
    posts: [{ postId: id(10), accountRef: A, text: 'edit 150', anchoredAt: '1765000010', editedAt: '1765000249', deleted: false, media: [] }],
    anchors: [anchor(10, A, 'post.create', { kind: 'post.create', text: 'first words', media: [] }), ...edits]
  }), id(10));
  assert.equal(h.versions.length, 151);
  assert.equal(h.versions.at(-1).text, 'edit 150');
});
