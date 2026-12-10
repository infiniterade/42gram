// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { Wallet, getBytes, hexlify } from 'ethers';
import { decodeSignedEnvelope } from '../../indexer/src/core.mjs';
import {
  CLIENT_42CHANNEL, CLIENT_42GRAM, accountRef, createBody, deriveWriteContext, formatMediaCid, parseAccountRef, parseMediaCid,
  signEnvelope, validateText, withClient, ZERO_DIGEST
} from '../src/protocol.mjs';
import { buildTimeline, summarizeSocial } from '../src/social.mjs';

const owner = new Wallet('0x' + '01'.padStart(64, '0'));
const nftContract = '0x1111111111111111111111111111111111111111';
const anchorAddress = '0x2222222222222222222222222222222222222222';
const blockHash = '0x' + 'ab'.repeat(32);
const ref = accountRef(31337, nftContract, 123n);
function baseSnapshot() {
  return {
    chainId: '31337', anchorAddress,
    finality: 'FINALITY_UNKNOWN', trustLevel: 'UNVERIFIED_RPC',
    asOfBlockNumber: 5, asOfBlockHash: blockHash,
    transfers: [{ accountRef: ref, to: owner.address, revision: '0' }],
    anchors: [], posts: []
  };
}
test('canonical account reference and text limits', () => {
  assert.equal(ref, 'cawdbp:eip155:31337:' + nftContract + ':123');
  assert.equal(validateText('hello\n\t 🌎'), 'hello\n\t 🌎');
  assert.throws(() => validateText('a'.repeat(421)), /420文字/);
  assert.throws(() => validateText('a\rb'), /制御文字/);
});
test('create/update/delete Body fields and media restrictions', () => {
  assert.deepEqual(Object.keys(createBody('post.create', {
    text: 'first', createdAt: 500
  })).sort(), ['createdAt', 'kind', 'media', 'replyTo', 'text']);
  const id = '0x' + 'ab'.repeat(32);
  assert.deepEqual(Object.keys(createBody('post.update', {
    target: id, text: 'updated', createdAt: 500
  })).sort(), ['createdAt', 'kind', 'media', 'target', 'text']);
  assert.deepEqual(Object.keys(createBody('post.delete', {
    target: id, createdAt: 500
  })).sort(), ['createdAt', 'kind', 'target']);
  assert.throws(() => createBody('post.create', { text: '', createdAt: 1 }), /空の投稿/);
  assert.throws(() => createBody('post.delete', { target: 'bad', createdAt: 1 }), /投稿ID/);
});
test('post.create carries a validated 32-byte replyTo through signing', async () => {
  const parent = '0x' + 'cd'.repeat(32);
  const body = createBody('post.create', { text: '返信です', replyTo: parent, createdAt: 600 });
  assert.equal(hexlify(body.replyTo), parent);
  assert.equal(createBody('post.create', { text: '通常投稿', createdAt: 600 }).replyTo, null);
  assert.throws(() => createBody('post.create', {
    text: 'x', replyTo: 'bad', createdAt: 1
  }), /返信先/);
  assert.throws(() => createBody('post.create', {
    text: 'x', replyTo: '0x1234', createdAt: 1
  }), /返信先/);
  const signed = await signEnvelope({
    signer: owner, chainId: 31337, nftContract, tokenId: 123n, anchorAddress,
    owner: owner.address, revision: 0n, sequence: 0n,
    previousEventDigest: ZERO_DIGEST,
    ownershipBlock: 5, ownershipBlockHash: blockHash, blockTimestamp: 1000,
    body, nonceBytes: new Uint8Array(32).fill(7)
  });
  const verified = decodeSignedEnvelope(getBytes(signed.envelopeBytes), {
    chainId: 31337, anchorAddress, nftContract, tokenId: 123n
  });
  assert.equal(hexlify(verified.body.replyTo), parent);
});
test('post.create carries validated media entries through signing', async () => {
  const cid = 'bafkreih32aunsdivcz6yvgrxzdkyvqgayipfc65u65uiniow3idpuostzi';
  assert.equal(formatMediaCid(parseMediaCid(cid)), cid);
  const media = [{ cid, mime: 'image/png', sizeBytes: 12345 }];
  const body = createBody('post.create', { text: '', media, createdAt: 700 });
  assert.equal(body.media[0].cidBytes.length, 36);
  assert.throws(() => createBody('post.create', {
    text: 'x', media: [{ cid: 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG', mime: 'image/png', sizeBytes: 1 }], createdAt: 1
  }), /CID/);
  assert.throws(() => createBody('post.create', {
    text: 'x', media: [{ cid, mime: 'image/gif', sizeBytes: 1 }], createdAt: 1
  }), /PNG/);
  assert.throws(() => createBody('post.create', {
    text: 'x', media: Array(5).fill(media[0]), createdAt: 1
  }), /最大4件/);
  assert.throws(() => createBody('post.create', {
    text: 'x', media: [{ cid, mime: 'image/png', sizeBytes: 10485761 }], createdAt: 1
  }), /サイズ/);
  const signed = await signEnvelope({
    signer: owner, chainId: 31337, nftContract, tokenId: 123n, anchorAddress,
    owner: owner.address, revision: 0n, sequence: 0n,
    previousEventDigest: ZERO_DIGEST,
    ownershipBlock: 5, ownershipBlockHash: blockHash, blockTimestamp: 1000,
    body, nonceBytes: new Uint8Array(32).fill(3)
  });
  const verified = decodeSignedEnvelope(getBytes(signed.envelopeBytes), {
    chainId: 31337, anchorAddress, nftContract, tokenId: 123n
  });
  assert.equal(verified.body.media[0].mime, 'image/png');
  assert.equal(Number(verified.body.media[0].sizeBytes), 12345);
  assert.equal(formatMediaCid(verified.body.media[0].cidBytes), cid);
});
test('browser-generated EIP-712 envelope passes existing Indexer validator', async () => {
  const body = createBody('post.create', { text: 'ブラウザからの投稿 👀', createdAt: 1000 });
  const signed = await signEnvelope({
    signer: owner, chainId: 31337, nftContract, tokenId: 123n, anchorAddress,
    owner: owner.address, revision: 0n, sequence: 0n,
    previousEventDigest: ZERO_DIGEST,
    ownershipBlock: 5, ownershipBlockHash: blockHash, blockTimestamp: 1000,
    body, nonceBytes: new Uint8Array(32).fill(9)
  });
  const verified = decodeSignedEnvelope(getBytes(signed.envelopeBytes), {
    chainId: 31337, anchorAddress, nftContract, tokenId: 123n
  });
  assert.equal(signed.commitment, verified.commitment);
  assert.equal(verified.auth.owner.toLowerCase(), owner.address.toLowerCase());
  assert.equal(verified.body.text, body.text);
  assert.equal(verified.auth.transferRevision, 0n);
  assert.equal(verified.auth.expiresAt, 1900n);
  await assert.rejects(
    signEnvelope({ signer: owner, chainId: 421018, nftContract, tokenId: 123n,
      anchorAddress, owner: owner.address, revision: 0n, sequence: 0n,
      previousEventDigest: ZERO_DIGEST, ownershipBlock: 5,
      ownershipBlockHash: blockHash, blockTimestamp: 1000,
      body, nonceBytes: new Uint8Array(32).fill(9) }),
    /Anvil/
  );
});
test('space (docs/CAWDBP-EXTENSIONS.md): written only when given, checked as the Indexer checks it', async () => {
  // No space: the body is as before (the common timeline).
  assert.deepEqual(Object.keys(createBody('post.create', { text: 'hi', createdAt: 1 })), ['kind', 'createdAt', 'text', 'media', 'replyTo']);
  const body = createBody('post.create', { text: 'トピック\n最初の文', createdAt: 1000, space: '42gram.bbs' });
  assert.equal(body.space, '42gram.bbs');
  for (const space of ['42Gram.bbs', 'bbs ', 'a'.repeat(65), '', '42gram..bbs']) {
    assert.throws(() => createBody('post.create', { text: 'x', createdAt: 1, space }), /space|場所/, space);
  }
  const signed = await signEnvelope({
    signer: owner, chainId: 31337, nftContract, tokenId: 123n, anchorAddress,
    owner: owner.address, revision: 0n, sequence: 0n, previousEventDigest: ZERO_DIGEST,
    ownershipBlock: 5, ownershipBlockHash: blockHash, blockTimestamp: 1000,
    body, nonceBytes: new Uint8Array(32).fill(7)
  });
  const verified = decodeSignedEnvelope(getBytes(signed.envelopeBytes), { chainId: 31337, anchorAddress, nftContract, tokenId: 123n });
  assert.equal(verified.body.space, '42gram.bbs');
});

test('client (docs/CAWDBP-EXTENSIONS.md): the app on every kind of record, checked as the Indexer checks it', async () => {
  assert.equal(CLIENT_42GRAM, '42gram');
  assert.equal(CLIENT_42CHANNEL, '42channel');
  const target = '0x' + 'ab'.repeat(32);
  const bodies = [
    createBody('post.create', { text: 'hi', createdAt: 1 }),
    createBody('post.create', { text: 'topic', createdAt: 1, space: '42gram.bbs' }),
    createBody('post.update', { text: 'edited', target, createdAt: 1 }),
    createBody('post.delete', { target, createdAt: 1 }),
    ...['post.like', 'post.unlike', 'post.recaw', 'post.unrecaw', 'post.bad', 'post.unbad'].map((kind) => createBody(kind, { target, createdAt: 1 })),
    createBody('account.follow', { target: ref, createdAt: 1 }),
    createBody('account.unfollow', { target: ref, createdAt: 1 })
  ];
  for (const plain of bodies) {
    const body = withClient(plain, CLIENT_42CHANNEL);
    assert.equal(body.client, '42channel', plain.kind);
    assert.deepEqual(Object.keys(body), [...Object.keys(plain), 'client'], plain.kind);
    assert.equal(Object.hasOwn(plain, 'client'), false, 'the record it was made from is not changed');
    // The Indexer reads it back as written (every kind).
    const signed = await signEnvelope({
      signer: owner, chainId: 31337, nftContract, tokenId: 123n, anchorAddress,
      owner: owner.address, revision: 0n, sequence: 0n, previousEventDigest: ZERO_DIGEST,
      ownershipBlock: 5, ownershipBlockHash: blockHash, blockTimestamp: 1000,
      body, nonceBytes: new Uint8Array(32).fill(7)
    });
    const verified = decodeSignedEnvelope(getBytes(signed.envelopeBytes), { chainId: 31337, anchorAddress, nftContract, tokenId: 123n });
    assert.equal(verified.body.client, '42channel', plain.kind);
  }
  for (const client of ['42GRAM', '42 gram', 'a'.repeat(65), '', 7, null]) {
    assert.throws(() => withClient(bodies[0], client), /client/, String(client));
  }
});

test('signed sequence and previousEventDigest derive from valid events, not commitIndex', () => {
  const snapshot = baseSnapshot();
  snapshot.anchors = [
    { accountRef: ref, admission: 'VALID_PENDING_FINALITY',
      sequence: '0', eventCommitment: '0x' + '01'.repeat(32) },
    { accountRef: ref, admission: 'INVALID', commitIndex: '1' },
    { accountRef: ref, admission: 'VALID_PENDING_FINALITY', commitIndex: '2',
      sequence: '1', eventCommitment: '0x' + '03'.repeat(32) }
  ];
  const ctx = deriveWriteContext({
    snapshot, chainId: 31337, nftContract, tokenId: 123n,
    owner: owner.address, chainHead: 5
  });
  assert.equal(ctx.sequence, 2n);
  assert.equal(ctx.revision, 0n);
  assert.equal(ctx.previousEventDigest, '0x' + '03'.repeat(32));
});
test('no signing if transfer revision changed or Indexer is behind', () => {
  const snapshot = baseSnapshot();
  snapshot.transfers.push({
    accountRef: ref, to: '0x2222222222222222222222222222222222222222', revision: '1'
  });
  assert.throws(() => deriveWriteContext({
    snapshot, chainId: 31337, nftContract, tokenId: 123n,
    owner: owner.address, chainHead: 5
  }), /所有者ではありません/);
  snapshot.transfers.pop();
  assert.throws(() => deriveWriteContext({
    snapshot, chainId: 31337, nftContract, tokenId: 123n,
    owner: owner.address, chainHead: 6
  }), /追いついていません/);
  snapshot.anchors.push({ accountRef: ref, admission: 'PENDING_DEPENDENCY' });
  assert.throws(() => deriveWriteContext({
    snapshot, chainId: 31337, nftContract, tokenId: 123n,
    owner: owner.address, chainHead: 5
  }), /署名を停止/);
});
test('caw.is social action bodies: like / unlike / reCAW / unReCAW / follow / unfollow', async () => {
  const id = '0x' + 'ef'.repeat(32);
  for (const kind of ['post.like', 'post.unlike', 'post.recaw', 'post.unrecaw', 'post.bad', 'post.unbad']) {
    const body = createBody(kind, { target: id, createdAt: 800 });
    assert.deepEqual(Object.keys(body).sort(), ['createdAt', 'kind', 'target']);
    assert.equal(hexlify(body.target), id);
  }
  assert.throws(() => createBody('post.like', { target: '0x12', createdAt: 1 }), /投稿ID/);
  const other = accountRef(31337, nftContract, 7n);
  assert.deepEqual(parseAccountRef(other), { chainId: 31337n, nftContract, tokenId: 7n });
  assert.throws(() => parseAccountRef(other.toUpperCase()), /アカウント/);
  assert.throws(() => parseAccountRef('cawdbp:eip155:31337:' + nftContract + ':007'), /アカウント/);
  for (const kind of ['account.follow', 'account.unfollow']) {
    const body = createBody(kind, { target: other, createdAt: 800 });
    assert.deepEqual(Object.keys(body).sort(), ['createdAt', 'kind', 'targetContract', 'targetTokenId']);
    assert.equal(hexlify(body.targetContract), nftContract);
    assert.equal(BigInt(hexlify(body.targetTokenId)), 7n);
  }
  // The exact browser envelopes pass the Indexer's strict decoder.
  for (const body of [createBody('post.recaw', { target: id, createdAt: 800 }),
    createBody('account.follow', { target: other, createdAt: 800 })]) {
    const signed = await signEnvelope({
      signer: owner, chainId: 31337, nftContract, tokenId: 123n, anchorAddress,
      owner: owner.address, revision: 0n, sequence: 0n, previousEventDigest: ZERO_DIGEST,
      ownershipBlock: 5, ownershipBlockHash: blockHash, blockTimestamp: 1000,
      body, nonceBytes: new Uint8Array(32).fill(9)
    });
    const verified = decodeSignedEnvelope(getBytes(signed.envelopeBytes), {
      chainId: 31337, anchorAddress, nftContract, tokenId: 123n
    });
    assert.equal(verified.body.kind, body.kind);
  }
});
test('social summary and chronological timeline with reCAW entries', () => {
  const p = (n) => '0x' + String(n).repeat(64);
  const other = accountRef(31337, nftContract, 7n);
  const snapshot = {
    anchors: [
      { admission: 'VALID_PENDING_FINALITY', kind: 'post.create', eventCommitment: p(2), position: [2, 0, 0] },
      { admission: 'VALID_PENDING_FINALITY', kind: 'post.create', eventCommitment: p(1), position: [3, 0, 0] },
      { admission: 'INVALID', kind: undefined, eventCommitment: p(9), position: [4, 0, 0] }
    ],
    posts: [
      { accountRef: ref, postId: p(1), text: 'later', deleted: false },
      { accountRef: other, postId: p(2), text: 'earlier', deleted: false }
    ],
    likes: [{ accountRef: ref, postId: p(2) }, { accountRef: other, postId: p(2) }],
    recaws: [{ accountRef: ref, postId: p(2), position: [5, 0, 0] }],
    follows: [{ accountRef: ref, target: other }]
  };
  const social = summarizeSocial(snapshot, ref);
  assert.equal(social.likes(p(2)), 2);
  assert.equal(social.liked(p(2)), true);
  assert.equal(social.liked(p(1)), false);
  assert.equal(social.recaws(p(2)), 1);
  assert.equal(social.recawed(p(2)), true);
  assert.equal(social.follows(other), true);
  assert.equal(social.followerCount(other), 1);
  assert.equal(social.followingCount(ref), 1);
  assert.equal(social.followerCount(ref), 0);
  const timeline = buildTimeline(snapshot);
  assert.deepEqual(timeline.map((x) => [x.type, x.post.text]),
    [['recaw', 'earlier'], ['post', 'later'], ['post', 'earlier']]);
  // Older Indexers without social tables still render posts.
  assert.equal(summarizeSocial({ posts: [] }, ref).likes(p(1)), 0);
  assert.equal(buildTimeline({ posts: snapshot.posts, anchors: [] }).length, 2);
});
test('handles show which registry a name belongs to', async () => {
  const { CHAIN_LABELS, chainLabel, formatHandle, parseHandle } = await import('../src/handles.mjs');
  assert.equal(chainLabel(421018), '42Chain', '42 Chain (formerly Infinite Drive, "ID")');
  assert.equal(chainLabel('766'), 'QL1');
  assert.equal(chainLabel(31337), null);
  assert.equal(chainLabel(31337, 'ID'), 'ID', 'a local profile may stand in for a chain');
  assert.equal(chainLabel(31337, '<b>'), null);
  assert.equal(formatHandle('poorboy', chainLabel(421018)), '@poorboy@42Chain');
  const { labelMeans } = await import('../src/handles.mjs');
  assert.ok(labelMeans('42Chain', 421018) && labelMeans('42chain', 421018) && labelMeans('ID', 421018) && labelMeans('42', 421018) && labelMeans('id', '421018'),
    'the former labels still mean 42 Chain');
  assert.ok(!labelMeans('QL1', 421018) && !labelMeans('ID', 766) && labelMeans('QL1', 766));
  assert.ok(labelMeans('ID', 31337, 'ID') && !labelMeans('42Chain', 31337, 'ID'));
  assert.deepEqual(parseHandle('@poorboy@42Chain'), { name: 'poorboy', label: '42Chain' });
  assert.equal(formatHandle('poorboy', chainLabel(766)), '@poorboy@QL1');
  assert.equal(formatHandle('poorboy'), '@poorboy');
  assert.throws(() => formatHandle('Poor Boy', 'ID'), /CAW NAME/);
  assert.deepEqual(parseHandle('@poorboy@ID'), { name: 'poorboy', label: 'ID' });
  assert.deepEqual(parseHandle(' @poorboy '), { name: 'poorboy', label: null });
  assert.deepEqual(parseHandle('poorboy@ql1'), { name: 'poorboy', label: 'ql1' });
  assert.equal(parseHandle('@Poorboy'), null);
  assert.equal(parseHandle('@poor boy@ID'), null);
  // caw.is names are 1–255 characters (CawNamesV2).
  const longest = 'a'.repeat(255);
  assert.equal(formatHandle(longest, 'ID'), '@' + longest + '@ID');
  assert.throws(() => formatHandle(longest + 'a', 'ID'), /CAW NAME/);
  assert.deepEqual(parseHandle('@' + longest + '@ID'), { name: longest, label: 'ID' });
  assert.equal(parseHandle('@' + longest + 'a@ID'), null);
  assert.ok(Object.isFrozen(CHAIN_LABELS));
});
