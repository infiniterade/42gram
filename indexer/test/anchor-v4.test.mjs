// SPDX-License-Identifier: AGPL-3.0-or-later
// Anchor V4: V3 batches plus caw.is payments signed by the owner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encode } from '@ipld/dag-cbor';
import { Wallet, getBytes, hexlify, keccak256, toBeHex, zeroPadValue } from 'ethers';
import {
  ACTION_OF_KIND, EIP712_TYPES, EIP712_TYPES_V4, SKIP_REASONS, anchorInterface, anchorV4Interface,
  priceOf, replay, transferInterface, verifyBatchAnchorEvidence
} from '../src/core.mjs';

const chainId = 31337;
const nft = '0x1111111111111111111111111111111111111111';
const anchor = '0x2222222222222222222222222222222222222222';
const alice = new Wallet('0x' + '01'.padStart(64, '0'));
const bob = new Wallet('0x' + '02'.padStart(64, '0'));
const relayer = new Wallet('0x' + '03'.padStart(64, '0'));
const ALICE = 123n, BOB = 456n, VALIDATOR = 900n;
const ZERO = '0x' + '00'.repeat(32);
const ZERO_ADDRESS = '0x' + '00'.repeat(20);
const h = (i) => toBeHex(i + 10000, 32);
const txHash = (i) => toBeHex(i + 20000, 32);
const headers = Array.from({ length: 12 }, (_, i) => ({
  number: i, hash: h(i), parentHash: i ? h(i - 1) : toBeHex(0, 32), timestamp: 1000 + i
}));
const b20 = (address) => getBytes(address);
const b32 = (number) => getBytes(zeroPadValue(toBeHex(number), 32));
const ref = (token) => 'cawdbp:eip155:' + chainId + ':' + nft.toLowerCase() + ':' + token;

/**
 * One V4 signed event. `body` is the IDGRAM body; action and receiver default
 * to what the body needs (receiver = { token } for likes, reCAWs and follows).
 */
async function signed({
  wallet = alice, token = ALICE, sequence = 0, previous = ZERO, nonce = sequence + 1,
  body = { kind: 'post.create', createdAt: 1001, text: 'Hello V4', media: [], replyTo: null },
  action = ACTION_OF_KIND[body.kind], receiver = null, tip = 10, version = 2, domainVersion = '3',
  validatorContract = nft, validatorTokenId = VALIDATOR, issuedAt = 1000
} = {}) {
  const receiverContract = receiver === null ? ZERO_ADDRESS : nft;
  const receiverTokenId = receiver === null ? 0n : receiver;
  const auth = {
    chainId, nftContract: nft, tokenId: token, transferRevision: 0,
    ownershipBlock: 1, ownershipBlockHash: h(1), owner: wallet.address,
    sequence, previousEventDigest: previous, nonce: toBeHex(nonce, 32), expiresAt: 2000,
    bodyDigest: keccak256(encode(body)),
    action, receiverContract, receiverTokenId, tip,
    validatorContract, validatorTokenId, issuedAt
  };
  const signature = await wallet.signTypedData(
    { name: 'CAWDBProtocol', version: domainVersion, chainId, verifyingContract: anchor }, EIP712_TYPES_V4, auth
  );
  const raw = encode({
    v: version, body, sig: getBytes(signature),
    auth: {
      chainId, nftContract: b20(nft), tokenId: b32(token), transferRevision: 0,
      ownershipBlock: 1, ownershipBlockHash: getBytes(h(1)), owner: b20(wallet.address),
      sequence, previousEventDigest: getBytes(previous), nonce: getBytes(auth.nonce), expiresAt: 2000,
      bodyDigest: getBytes(auth.bodyDigest),
      action, receiverContract: b20(receiverContract), receiverTokenId: b32(receiverTokenId), tip,
      validatorContract: b20(validatorContract), validatorTokenId: b32(validatorTokenId), issuedAt
    }
  });
  return { auth, signature, raw, commitment: keccak256(raw) };
}

function transfer(from, to, block, token) {
  const { data, topics } = transferInterface.encodeEventLog(transferInterface.getEvent('Transfer'), [from, to, token]);
  const log = {
    address: nft, topics, data, blockHash: h(block), blockNumber: toBeHex(block),
    transactionHash: txHash(block * 100 + 99 - Number(token % 50n)), transactionIndex: '0x0', logIndex: '0x0'
  };
  return { kind: 'transfer', blockNumber: block, transactionIndex: 0, logIndex: Number(token % 50n), log };
}
const minted = [transfer(ZERO_ADDRESS, alice.address, 1, ALICE), transfer(ZERO_ADDRESS, bob.address, 1, BOB)];

/**
 * One V4 publishEvents transaction, with a Paid log after each anchored item
 * and a BatchPublished log at the end, as the contract emits them.
 */
function batch(items, block, { sender = relayer, validatorToken = VALIDATOR, txIndex = 1 } = {}) {
  const hash = txHash(block * 100 + txIndex);
  const base = { address: anchor, blockNumber: toBeHex(block), blockHash: h(block),
    transactionIndex: toBeHex(txIndex), transactionHash: hash };
  const logs = [];
  const records = [];
  items.forEach((item, i) => {
    const a = item.event.auth;
    if (item.skip !== undefined) {
      logs.push({ ...base, ...anchorV4Interface.encodeEventLog(anchorV4Interface.getEvent('EventSkipped'),
        [i, item.event.commitment, item.skip]), logIndex: toBeHex(logs.length) });
      return;
    }
    const committed = { ...base, ...anchorInterface.encodeEventLog(anchorInterface.getEvent('EventCommitted'),
      [a.nftContract, a.tokenId, item.commitIndex, item.event.commitment]), logIndex: toBeHex(logs.length) };
    logs.push(committed);
    records.push({ kind: 'anchor', blockNumber: block, transactionIndex: txIndex, logIndex: logs.length - 1, log: committed });
    const price = priceOf(a.action, BigInt(a.tip)) || { cost: 0n, toValidator: 0n };
    logs.push({ ...base, ...anchorV4Interface.encodeEventLog(anchorV4Interface.getEvent('Paid'),
      [a.nftContract, a.tokenId, item.commitIndex, a.action, a.receiverContract, a.receiverTokenId,
        price.cost * 10n ** 18n, price.toValidator * 10n ** 18n]), logIndex: toBeHex(logs.length) });
  });
  logs.push({ ...base, ...anchorV4Interface.encodeEventLog(anchorV4Interface.getEvent('BatchPublished'),
    [nft, validatorToken, sender.address, records.length]), logIndex: toBeHex(logs.length) });
  const input = anchorV4Interface.encodeFunctionData('publishEvents', [nft, validatorToken, items.map(({ event }) => ({
    auth: event.auth, signature: event.signature, envelope: hexlify(event.raw)
  }))]);
  const tx = { hash, from: sender.address, to: anchor, input, blockHash: h(block), transactionIndex: toBeHex(txIndex) };
  const receipt = { transactionHash: hash, blockHash: h(block), transactionIndex: toBeHex(txIndex), status: '0x1', logs };
  for (const record of records) Object.assign(record, { tx, receipt });
  return { records, tx, receipt };
}

const project = (records, anchorVersion = 4) => replay({
  chainId, anchorAddress: anchor, headers, records, trustedOrigins: [nft], anchorVersion
});

test('skip reason names include the Bound v2 codes 13-15', () => {
  assert.equal(SKIP_REASONS[0], 'OK');
  assert.equal(SKIP_REASONS[11], 'SKIP_ENVELOPE_SEAL');
  assert.equal(SKIP_REASONS[12], 'SKIP_TRANSFER_REVISION');
  assert.equal(SKIP_REASONS[13], 'SKIP_VALIDATOR');
  assert.equal(SKIP_REASONS[14], 'SKIP_TTL');
  assert.equal(SKIP_REASONS[15], 'SKIP_NOT_YET_VALID');
});

test('prices are the caw.is baselines, as the contract', () => {
  assert.deepEqual(priceOf(0, 0n), { cost: 5000n, toDepositors: 5000n, toReceiver: 0n, toValidator: 0n });
  assert.deepEqual(priceOf(1, 7n), { cost: 2000n, toDepositors: 400n, toReceiver: 1600n, toValidator: 7n });
  assert.deepEqual(priceOf(3, 0n), { cost: 4000n, toDepositors: 2000n, toReceiver: 2000n, toValidator: 0n });
  assert.deepEqual(priceOf(4, 0n), { cost: 30000n, toDepositors: 6000n, toReceiver: 24000n, toValidator: 0n });
  assert.equal(priceOf(2, 3n).cost + priceOf(5, 0n).cost, 0n);
  assert.equal(priceOf(7, 0n).toValidator, 1000n);
  assert.equal(priceOf(7, 5n).toValidator, 5n);
  assert.equal(priceOf(6, 0n), null);
});

test('a paid post, like and follow through a validator are read with their payment', async () => {
  const post = await signed();
  const like = await signed({
    wallet: bob, token: BOB, body: { kind: 'post.like', createdAt: 1002, target: getBytes(post.commitment) },
    receiver: ALICE, tip: 3
  });
  const follow = await signed({
    wallet: bob, token: BOB, sequence: 1, previous: like.commitment, nonce: 2,
    body: { kind: 'account.follow', createdAt: 1003, targetContract: b20(nft), targetTokenId: b32(ALICE) },
    receiver: ALICE
  });
  const sent = batch([
    { event: post, commitIndex: 0 }, { event: like, commitIndex: 0 }, { event: follow, commitIndex: 1 }
  ], 3);
  const snapshot = project([...minted, ...sent.records]);
  assert.deepEqual(snapshot.anchors.map((a) => a.admission), Array(3).fill('VALID_PENDING_FINALITY'));
  assert.equal(snapshot.posts.length, 1);
  // When: what the author signed, and the time of the block that recorded it.
  assert.equal(snapshot.posts[0].createdAt, '1001');
  assert.equal(snapshot.posts[0].anchoredAt, String(headers[3].timestamp));
  assert.equal(snapshot.posts[0].blockNumber, 3);
  assert.equal(snapshot.likes.length, 1);
  assert.equal(snapshot.follows.length, 1);
  assert.deepEqual(snapshot.anchors.map((a) => a.payment), [
    { action: 0, receiver: null, tip: '10' },
    { action: 1, receiver: ref(ALICE), tip: '3' },
    { action: 4, receiver: ref(ALICE), tip: '10' }
  ]);
  assert.ok(snapshot.anchors.every((a) => a.validator === ref(VALIDATOR) && a.publisher === relayer.address));
  // The time of the block that sent them (the screen's list of senders).
  assert.ok(snapshot.anchors.every((a) => a.anchoredAt === String(headers[3].timestamp)));
});

test('sequence counts anchored events: a paid but invalid body still takes its number', async () => {
  const post = await signed();
  const likeBody = { kind: 'post.like', createdAt: 1002, target: getBytes(post.commitment) };
  const like = await signed({ sequence: 1, previous: post.commitment, nonce: 2, body: likeBody, receiver: ALICE });
  // A second like of the same post: anchored and paid, but DUPLICATE_ACTION.
  const again = await signed({ sequence: 2, previous: like.commitment, nonce: 3, body: { ...likeBody, createdAt: 1003 }, receiver: ALICE });
  // Next event chained to the duplicate (number 3): valid in V4.
  const next = await signed({ sequence: 3, previous: again.commitment, nonce: 4,
    body: { kind: 'post.create', createdAt: 1004, text: 'after', media: [], replyTo: null } });
  const sent = batch([
    { event: post, commitIndex: 0 }, { event: like, commitIndex: 1 },
    { event: again, commitIndex: 2 }, { event: next, commitIndex: 3 }
  ], 3);
  const snapshot = project([...minted, ...sent.records]);
  assert.deepEqual(snapshot.anchors.map((a) => a.reason), [null, null, 'DUPLICATE_ACTION', null]);
  assert.deepEqual(snapshot.posts.map((p) => p.text).sort(), ['Hello V4', 'after']);
  // The duplicate was still paid for (the record shows it).
  assert.deepEqual(snapshot.anchors[2].payment, { action: 1, receiver: ref(ALICE), tip: '10' });

  // Counted the V3 way (over valid events only), the same chain breaks.
  const v3style = await signed({ sequence: 2, previous: like.commitment, nonce: 5,
    body: { kind: 'post.create', createdAt: 1005, text: 'counted as V3', media: [], replyTo: null } });
  const late = batch([{ event: v3style, commitIndex: 4 }], 4);
  const again2 = project([...minted, ...sent.records, ...late.records]);
  assert.equal(again2.anchors[4].reason, 'SEQUENCE_CONFLICT');
});

test('space: an optional place for a post (docs/CAWDBP-EXTENSIONS.md), kept as it is; a bad one keeps the body out', async () => {
  const plain = await signed();
  const board = await signed({ sequence: 1, previous: plain.commitment, nonce: 2,
    body: { kind: 'post.create', createdAt: 1002, text: 'topic\nfirst words', media: [], replyTo: null, space: '42gram.bbs' } });
  const comment = await signed({ wallet: bob, token: BOB,
    body: { kind: 'post.create', createdAt: 1003, text: 'a comment', media: [], replyTo: getBytes(board.commitment), space: '42gram.bbs' } });
  // Not a place: upper case, a space, too long, empty, not a string.
  const bad = [];
  let previous = board.commitment;
  for (const [i, space] of ['42GRAM.bbs', '42gram bbs', 'a'.repeat(65), '', 7, '/bbs', 'bbs/'].entries()) {
    const event = await signed({ sequence: 2 + i, previous, nonce: 3 + i,
      body: { kind: 'post.create', createdAt: 1004 + i, text: 'odd ' + i, media: [], replyTo: null, space } });
    bad.push(event);
    previous = event.commitment;
  }
  // An edit keeps the place (post.update has no space; one with space is not a post.update).
  const edit = await signed({ sequence: 2 + bad.length, previous, nonce: 3 + bad.length,
    body: { kind: 'post.update', createdAt: 1020, target: getBytes(board.commitment), text: 'topic\nedited', media: [] } });
  const moved = await signed({ sequence: 3 + bad.length, previous: edit.commitment, nonce: 4 + bad.length,
    body: { kind: 'post.update', createdAt: 1021, target: getBytes(plain.commitment), text: 'x', media: [], space: '42gram.bbs' } });
  const sent = batch([
    { event: plain, commitIndex: 0 }, { event: board, commitIndex: 1 }, { event: comment, commitIndex: 0 },
    ...bad.map((event, i) => ({ event, commitIndex: 2 + i })),
    { event: edit, commitIndex: 2 + bad.length }, { event: moved, commitIndex: 3 + bad.length }
  ], 3);
  const snapshot = project([...minted, ...sent.records]);
  const byText = (text) => snapshot.posts.find((p) => p.text === text);
  assert.equal(Object.hasOwn(byText('Hello V4'), 'space'), false); // a post without a place looks as before
  assert.equal(Object.hasOwn(byText('Hello V4'), 'client'), false); // nor one without an app's name
  assert.equal(byText('topic\nedited').space, '42gram.bbs');
  assert.equal(byText('a comment').space, '42gram.bbs');
  assert.deepEqual(snapshot.anchors.slice(3, 3 + bad.length).map((a) => a.reason), Array(bad.length).fill('INVALID_BODY_SCHEMA'));
  assert.equal(snapshot.anchors.at(-1).reason, 'INVALID_SCHEMA');
  assert.equal(snapshot.posts.length, 3);
});

test('client: the app that wrote a record (docs/CAWDBP-EXTENSIONS.md), on every kind; a post keeps it; a bad one keeps the body out', async () => {
  const post = await signed({ body: { kind: 'post.create', createdAt: 1001, text: 'from 42GRAM', media: [], replyTo: null, client: '42gram' } });
  const topic = await signed({ sequence: 1, previous: post.commitment, nonce: 2,
    body: { kind: 'post.create', createdAt: 1002, text: 'topic', media: [], replyTo: null, space: '42gram.bbs', client: '42channel' } });
  const edit = await signed({ sequence: 2, previous: topic.commitment, nonce: 3,
    body: { kind: 'post.update', createdAt: 1003, target: getBytes(post.commitment), text: 'from 42GRAM, edited', media: [], client: '42gram' } });
  const like = await signed({ wallet: bob, token: BOB,
    body: { kind: 'post.like', createdAt: 1004, target: getBytes(post.commitment), client: 'newapp' }, receiver: ALICE });
  const follow = await signed({ wallet: bob, token: BOB, sequence: 1, previous: like.commitment, nonce: 2,
    body: { kind: 'account.follow', createdAt: 1005, targetContract: b20(nft), targetTokenId: b32(ALICE), client: 'newapp/2.1' }, receiver: ALICE });
  // Not an app's name: upper case, a space, too long, empty, not a string.
  const bad = [];
  let previous = edit.commitment;
  for (const [i, client] of ['42GRAM', '42 gram', 'a'.repeat(65), '', 7, '/x'].entries()) {
    const event = await signed({ sequence: 3 + i, previous, nonce: 4 + i,
      body: { kind: 'post.create', createdAt: 1010 + i, text: 'odd ' + i, media: [], replyTo: null, client } });
    bad.push(event);
    previous = event.commitment;
  }
  const del = await signed({ sequence: 3 + bad.length, previous, nonce: 4 + bad.length,
    body: { kind: 'post.delete', createdAt: 1030, target: getBytes(topic.commitment), client: '42channel' } });
  const sent = batch([
    { event: post, commitIndex: 0 }, { event: topic, commitIndex: 1 }, { event: edit, commitIndex: 2 },
    { event: like, commitIndex: 0 }, { event: follow, commitIndex: 1 },
    ...bad.map((event, i) => ({ event, commitIndex: 3 + i })), { event: del, commitIndex: 3 + bad.length }
  ], 3);
  const snapshot = project([...minted, ...sent.records]);
  const reasons = snapshot.anchors.map((a) => a.reason);
  assert.deepEqual(reasons.filter((r) => r !== 'INVALID_BODY_SCHEMA'), Array(6).fill(null));
  assert.equal(reasons.filter((r) => r === 'INVALID_BODY_SCHEMA').length, bad.length);
  const byText = (text) => snapshot.posts.find((p) => p.text === text);
  assert.equal(byText('from 42GRAM, edited').client, '42gram');
  assert.equal(byText('topic').client, '42channel');
  assert.equal(byText('topic').space, '42gram.bbs');
  assert.equal(byText('topic').deleted, true);
  assert.equal(snapshot.likes.length, 1);
  assert.equal(snapshot.follows.length, 1);
  assert.equal(snapshot.posts.length, 2);
});

test('the signed payment must match the body', async () => {
  const post = await signed();
  const target = getBytes(post.commitment);
  const cases = [
    // A like paying Bob, but the post is Alice's.
    { body: { kind: 'post.like', createdAt: 1002, target }, receiver: BOB },
    // A like signed as a cheaper kind.
    { body: { kind: 'post.like', createdAt: 1002, target }, action: 2, receiver: ALICE },
    // A post signed as a like.
    { body: { kind: 'post.create', createdAt: 1002, text: 'x', media: [], replyTo: null }, action: 1, receiver: ALICE },
    // Kinds without a receiver keep it empty.
    { body: { kind: 'post.update', createdAt: 1002, target, text: 'y', media: [] }, receiver: BOB },
    // IDGRAM-only kinds are OTHER.
    { body: { kind: 'post.delete', createdAt: 1002, target }, action: 2 }
  ];
  for (const c of cases) {
    const bad = await signed({ sequence: 1, previous: post.commitment, nonce: 2, ...c });
    const sent = batch([{ event: post, commitIndex: 0 }, { event: bad, commitIndex: 1 }], 3);
    const snapshot = project([...minted, ...sent.records]);
    assert.equal(snapshot.anchors[1].reason, 'PAYMENT_MISMATCH', JSON.stringify(c.body.kind));
  }
  // The right OTHER payment for an edit is accepted.
  const edit = await signed({ sequence: 1, previous: post.commitment, nonce: 2,
    body: { kind: 'post.update', createdAt: 1002, target, text: 'edited', media: [] } });
  const ok = project([...minted, ...batch([{ event: post, commitIndex: 0 }, { event: edit, commitIndex: 1 }], 3).records]);
  assert.equal(ok.anchors[1].reason, null);
  assert.equal(ok.posts[0].text, 'edited');
  assert.equal(ok.posts[0].editedAt, String(headers[3].timestamp));
});

test('envelope v2 and domain version 3 only; calldata must be the envelope', async () => {
  const oldEnvelope = await signed({ version: 1 });
  const oldDomain = await signed({ domainVersion: '2' });
  for (const [event, code] of [[oldEnvelope, 'UNSUPPORTED_PROTOCOL_VERSION'], [oldDomain, 'INVALID_SIGNATURE']]) {
    const snapshot = project([...minted, ...batch([{ event, commitIndex: 0 }], 3).records]);
    assert.equal(snapshot.anchors[0].reason, code);
  }
  // The contract saw tip 10; the stored envelope says tip 1 (both signed by Alice).
  const shown = await signed({ tip: 10 });
  const stored = await signed({ tip: 1 });
  const mixed = { ...shown, raw: stored.raw, commitment: stored.commitment };
  const snapshot = project([...minted, ...batch([{ event: mixed, commitIndex: 0 }], 3).records]);
  assert.equal(snapshot.anchors[0].reason, 'INVALID_CALLDATA');
  assert.equal(snapshot.anchors[0].payment.tip, '10');
  // A V4 transaction read as V3 is not V3 calldata.
  const asV3 = project([...minted, ...batch([{ event: shown, commitIndex: 0 }], 3).records], 3);
  assert.equal(asV3.anchors[0].reason, 'INVALID_CALLDATA');
});

test('strict V4 evidence: Paid and BatchPublished logs are not item outcomes', async () => {
  const first = await signed();
  const skipped = await signed({ wallet: bob, token: BOB, tip: 99 });
  const sent = batch([{ event: skipped, skip: 10 }, { event: first, commitIndex: 0 }], 3);
  const [record] = sent.records;
  const check = (r) => verifyBatchAnchorEvidence({ log: r.log, tx: r.tx, receipt: r.receipt, anchorAddress: anchor, anchorVersion: 4 });
  const ok = check(record);
  assert.equal(ok.commitment, first.commitment);
  assert.deepEqual(ok.validator, { contract: nft, tokenId: VALIDATOR });
  assert.equal(BigInt(ok.signed.auth.tip), 10n);
  // Bound v2: the signed validator name and validity-window start ride along.
  assert.equal(ok.signed.auth.validatorContract, nft);
  assert.equal(BigInt(ok.signed.auth.validatorTokenId), VALIDATOR);
  assert.equal(BigInt(ok.signed.auth.issuedAt), 1000n);
  const expectCode = (mutate, code) => {
    const copy = structuredClone(record);
    mutate(copy);
    assert.throws(() => check(copy), (error) => error.code === code, code);
  };
  expectCode((r) => { r.tx.input += '00'; }, 'INVALID_CALLDATA');
  expectCode((r) => { r.receipt.logs.splice(0, 1); }, 'INVALID_ANCHOR_RECEIPT');
  expectCode((r) => { r.receipt.logs[0].topics[1] = toBeHex(1, 32); }, 'INVALID_ANCHOR_RECEIPT');
  // V3 types and domain are not V4's.
  assert.notDeepEqual(EIP712_TYPES, EIP712_TYPES_V4);
});
