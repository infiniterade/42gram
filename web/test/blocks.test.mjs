// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { Wallet } from 'ethers';
import { BLOCKED_BY_TEXT, createBlocks } from '../src/blocks.mjs';
import {
  BLOCK_LIMITS, blockListRequestBody, blockListTypedData, normalizeBlockList, profileDomain, verifyBlockListSignature
} from '../src/profile-schema.mjs';

const C = '0x' + '11'.repeat(20);
const ref = (n, chain = 421018) => `cawdbp:eip155:${chain}:${C}:${n}`;
const A = ref(1), B = ref(2), X = ref(3), V = ref(4);
const post = (author, id, replyTo = null) => ({ accountRef: author, postId: id, replyTo });
const item = (p, by = null) => (by ? { type: 'recaw', post: p, by } : { type: 'post', post: p });

test('A blocks B: who sees what on 42GRAM', () => {
  const view = createBlocks({ [A]: [B] });
  const authors = new Map([['0xa1', A], ['0xb1', B], ['0xx1', X]]);
  const authorOf = (id) => authors.get(id) || null;
  const aPost = post(A, '0xa1'), bPost = post(B, '0xb1'), xPost = post(X, '0xx1');
  const bReplyToA = post(B, '0xb2', '0xa1'), xReplyToA = post(X, '0xx2', '0xa1'), xReplyToB = post(X, '0xx3', '0xb1');
  // A sees nothing of B: B's posts, B's ReCAWs, B's replies, and replies under B's posts.
  for (const it of [item(bPost), item(xPost, B), item(bReplyToA), item(xReplyToB)]) assert.equal(view.hidesItem(it, A, authorOf), true);
  assert.equal(view.hidesItem(item(xPost), A, authorOf), false);
  // B (using B's CAW NAME) does not see A's posts, A's ReCAWs, or the conversation under A's posts.
  for (const it of [item(aPost), item(xPost, A), item(xReplyToA)]) assert.equal(view.hidesItem(it, B, authorOf), true);
  assert.equal(view.hidesItem(item(xPost), B, authorOf), false);
  // Everyone else (V, and someone not logged in) sees everything, B's replies and ReCAWs on A's posts included.
  for (const viewer of [V, null]) {
    for (const it of [item(bReplyToA), item(aPost, B), item(aPost), item(bPost), item(xReplyToA), item(aPost, X)]) {
      assert.equal(view.hidesItem(it, viewer, authorOf), false);
    }
  }
  // Notifications and the actions this screen stops.
  assert.equal(view.hidesNote({ actor: B }, A), true);
  assert.equal(view.hidesNote({ actor: A }, B), true);
  assert.equal(view.hidesNote({ actor: X }, A), false);
  assert.equal(view.hidesNote({ actor: B }, null), false);
  assert.equal(view.stops(B, A), true, 'B cannot reply to / ReCAW / like / follow A here');
  assert.equal(view.stops(A, B), false);
  assert.equal(view.stops(X, A), false);
  assert.equal(view.blocks(A.toUpperCase(), B), true, 'refs compare without case');
  assert.deepEqual(view.listOf(A), [B]);
  assert.deepEqual(createBlocks({ [A]: 'x' }).listOf(A), []);
  assert.equal(createBlocks(null).hidesItem(item(aPost), A), false);
  assert.match(BLOCKED_BY_TEXT('@a'), /^@a さんにブロックされているため/);
});

test('a block list is signed in the profile domain, sorted, same chain only, never yourself', async () => {
  const wallet = new Wallet('0x' + '01'.padStart(64, '0'));
  const fields = normalizeBlockList({ account: A, owner: wallet.address.toLowerCase(), blocked: [X, B, X], updatedAt: 100 });
  assert.deepEqual(fields.blocked, [B, X]);
  assert.equal(fields.owner, wallet.address);
  const { domain, types, message } = blockListTypedData(fields);
  assert.deepEqual(domain, profileDomain(421018));
  assert.equal(domain.name, 'IDGRAM Profile');
  const signature = await wallet.signTypedData(domain, types, message);
  assert.equal(verifyBlockListSignature(fields, signature), wallet.address);
  assert.throws(() => verifyBlockListSignature({ ...fields, blocked: [B] }, signature), /INVALID_SIGNATURE/);
  assert.deepEqual(blockListRequestBody(fields, signature), { account: A, owner: wallet.address, blocked: [B, X], updatedAt: 100, signature });
  for (const blocked of [[A], [ref(2, 1)], ['nope'], 'x', new Array(BLOCK_LIMITS.maxBlocked + 1).fill(0).map((_, i) => ref(i + 10))]) {
    assert.throws(() => normalizeBlockList({ account: A, owner: wallet.address, blocked, updatedAt: 1 }), /INVALID_BLOCKS/);
  }
  assert.deepEqual(normalizeBlockList({ account: A, owner: wallet.address, blocked: [], updatedAt: 1 }).blocked, []);
  assert.throws(() => normalizeBlockList({ account: A, owner: 'x', blocked: [], updatedAt: 1 }), /INVALID_OWNER/);
  assert.throws(() => normalizeBlockList({ account: A, owner: wallet.address, blocked: [], updatedAt: 0 }), /INVALID_TIMESTAMP/);
});
