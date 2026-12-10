// SPDX-License-Identifier: AGPL-3.0-or-later
// Posting keys (anchor bound-v3, docs/DELEGATION.md): the Indexer reads the anchor's delegation
// logs and accepts an event signed by a key only while the key is live and the event (also the
// kinds inside OTHER, which the contract cannot see) is in its scope. bound-v1 is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encode } from '@ipld/dag-cbor';
import { Wallet, getBytes, hexlify, keccak256, toBeHex, zeroPadValue } from 'ethers';
import {
  ACTION_OF_KIND, DELEGATE_BODY_BITS, DELEGATION_TOPICS, EIP712_TYPES_V4, SKIP_REASONS, anchorInterface,
  anchorV4BoundInterface, priceOf, replay, replayHeaderNumbers, transferInterface
} from '../src/core.mjs';
import { ENVELOPE_SEAL_TYPES, envelopeSealData, hasDelegation } from '../../shared/bound-envelope.mjs';

const chainId = 31337;
const nft = '0x1111111111111111111111111111111111111111';
const anchor = '0x2222222222222222222222222222222222222222';
const alice = new Wallet('0x' + '01'.padStart(64, '0'));
const bob = new Wallet('0x' + '02'.padStart(64, '0'));
const relayer = new Wallet('0x' + '03'.padStart(64, '0'));
const phone = new Wallet('0x' + '04'.padStart(64, '0')); // alice's posting key
const stranger = new Wallet('0x' + '05'.padStart(64, '0'));
const ALICE = 123n, BOB = 456n, VALIDATOR = 900n;
const ZERO = '0x' + '00'.repeat(32);
const ZERO_ADDRESS = '0x' + '00'.repeat(20);
const ALL = 0xBF; // every payment action a key may have
const h = (i) => toBeHex(i + 10000, 32);
const txHash = (i) => toBeHex(i + 20000, 32);
const headers = Array.from({ length: 12 }, (_, i) => ({
  number: i, hash: h(i), parentHash: i ? h(i - 1) : toBeHex(0, 32), timestamp: 1000 + i
}));
const b20 = (address) => getBytes(address);
const b32 = (number) => getBytes(zeroPadValue(toBeHex(number), 32));
const ref = (token) => 'cawdbp:eip155:' + chainId + ':' + nft.toLowerCase() + ':' + token;
const post = (text, createdAt = 1001) => ({ kind: 'post.create', createdAt, text, media: [], replyTo: null });

/** One bound event of `token` (held by `owner`), signed and sealed by `signer`. */
async function signed({
  signer = alice, owner = alice, token = ALICE, sequence = 0, previous = ZERO, nonce = sequence + 1,
  body = post('Hello'), action = ACTION_OF_KIND[body.kind], receiver = null, tip = 10
} = {}) {
  const receiverContract = receiver === null ? ZERO_ADDRESS : nft;
  const receiverTokenId = receiver === null ? 0n : receiver;
  const auth = {
    chainId, nftContract: nft, tokenId: token, transferRevision: 0,
    ownershipBlock: 1, ownershipBlockHash: h(1), owner: owner.address,
    sequence, previousEventDigest: previous, nonce: toBeHex(nonce, 32), expiresAt: 2000,
    bodyDigest: keccak256(encode(body)), action, receiverContract, receiverTokenId, tip,
    validatorContract: nft, validatorTokenId: VALIDATOR, issuedAt: 1000
  };
  const domain = { name: 'CAWDBProtocol', version: '3', chainId, verifyingContract: anchor };
  const signature = await signer.signTypedData(domain, EIP712_TYPES_V4, auth);
  const raw = encode({
    v: 2, body, sig: getBytes(signature),
    auth: {
      chainId, nftContract: b20(nft), tokenId: b32(token), transferRevision: 0,
      ownershipBlock: 1, ownershipBlockHash: getBytes(h(1)), owner: b20(owner.address),
      sequence, previousEventDigest: getBytes(previous), nonce: getBytes(auth.nonce), expiresAt: 2000,
      bodyDigest: getBytes(auth.bodyDigest), action, receiverContract: b20(receiverContract),
      receiverTokenId: b32(receiverTokenId), tip, validatorContract: b20(nft), validatorTokenId: b32(VALIDATOR), issuedAt: 1000
    }
  });
  const sealData = envelopeSealData(auth, hexlify(raw), anchor, EIP712_TYPES_V4);
  const seal = await signer.signTypedData(sealData.domain, ENVELOPE_SEAL_TYPES, sealData.value);
  return { auth, signature, seal, raw, commitment: keccak256(raw) };
}

function transfer(from, to, block, token, logIndex = Number(token % 50n)) {
  const { data, topics } = transferInterface.encodeEventLog(transferInterface.getEvent('Transfer'), [from, to, token]);
  const log = { address: nft, topics, data, blockHash: h(block), blockNumber: toBeHex(block),
    transactionHash: txHash(block * 100 + 99 - logIndex), transactionIndex: '0x0', logIndex: toBeHex(logIndex) };
  return { kind: 'transfer', blockNumber: block, transactionIndex: 0, logIndex, log };
}
const minted = [transfer(ZERO_ADDRESS, alice.address, 1, ALICE), transfer(ZERO_ADDRESS, bob.address, 1, BOB)];

/** A log of the anchor that sets or revokes posting keys, in its own transaction. */
function delegationLog(name, args, block, txIndex = 0) {
  const { data, topics } = anchorV4BoundInterface.encodeEventLog(anchorV4BoundInterface.getEvent(name), args);
  const log = { address: anchor, topics, data, blockHash: h(block), blockNumber: toBeHex(block),
    transactionHash: txHash(block * 100 + 50 + txIndex), transactionIndex: toBeHex(txIndex), logIndex: '0x0' };
  return { kind: 'delegation', blockNumber: block, transactionIndex: txIndex, logIndex: 0, log };
}
const setKey = (block, { key = phone.address, expiresAt = 5000n, dailyCap = 100000n, scope = ALL, epoch = 0, revision = 0n } = {}) =>
  delegationLog('DelegateSet', [nft, ALICE, key, revision, epoch, expiresAt, dailyCap, scope], block);

/** One bound publishEvents transaction, with Paid logs and BatchPublished, as the contract emits them. */
function batch(items, block, { txIndex = 1 } = {}) {
  const hash = txHash(block * 100 + txIndex);
  const base = { address: anchor, blockNumber: toBeHex(block), blockHash: h(block), transactionIndex: toBeHex(txIndex), transactionHash: hash };
  const logs = [], records = [];
  items.forEach((item) => {
    const a = item.event.auth;
    const committed = { ...base, ...anchorInterface.encodeEventLog(anchorInterface.getEvent('EventCommitted'),
      [a.nftContract, a.tokenId, item.commitIndex, item.event.commitment]), logIndex: toBeHex(logs.length) };
    logs.push(committed);
    records.push({ kind: 'anchor', blockNumber: block, transactionIndex: txIndex, logIndex: logs.length - 1, log: committed });
    const price = priceOf(a.action, BigInt(a.tip)) || { cost: 0n, toValidator: 0n };
    logs.push({ ...base, ...anchorV4BoundInterface.encodeEventLog(anchorV4BoundInterface.getEvent('Paid'),
      [a.nftContract, a.tokenId, item.commitIndex, a.action, a.receiverContract, a.receiverTokenId,
        price.cost * 10n ** 18n, price.toValidator * 10n ** 18n]), logIndex: toBeHex(logs.length) });
  });
  logs.push({ ...base, ...anchorV4BoundInterface.encodeEventLog(anchorV4BoundInterface.getEvent('BatchPublished'),
    [nft, VALIDATOR, relayer.address, records.length]), logIndex: toBeHex(logs.length) });
  const input = anchorV4BoundInterface.encodeFunctionData('publishEvents', [nft, VALIDATOR, items.map(({ event }) => ({
    auth: event.auth, signature: event.signature, envelope: hexlify(event.raw), envelopeSeal: event.seal
  }))]);
  const tx = { hash, from: relayer.address, to: anchor, input, blockHash: h(block), transactionIndex: toBeHex(txIndex) };
  const receipt = { transactionHash: hash, blockHash: h(block), transactionIndex: toBeHex(txIndex), status: '0x1', logs };
  for (const record of records) Object.assign(record, { tx, receipt });
  return records;
}

const project = (records, anchorFormat = 'bound-v3') => replay({
  chainId, anchorAddress: anchor, headers, records, trustedOrigins: [nft], anchorVersion: 4, anchorFormat
});
/** A chain of alice's events, each anchored in its own batch at blocks 3, 4, … */
async function chainOf(specs) {
  const out = [];
  let previous = ZERO;
  for (const [i, spec] of specs.entries()) {
    const event = await signed({ sequence: i, previous, nonce: i + 1, ...spec });
    out.push(...batch([{ event, commitIndex: i }], 3 + i));
    previous = event.commitment;
  }
  return out;
}

test('bound-v3: the format, the skip reasons 16-17, the delegation logs and the body bits', () => {
  assert.equal(hasDelegation(4, 'bound-v3'), true);
  assert.equal(hasDelegation(4, 'bound-v1'), false);
  assert.equal(hasDelegation(4, null), false);
  assert.throws(() => hasDelegation(4, 'bound-v9'), /UNSUPPORTED_ANCHOR_FORMAT/);
  assert.equal(SKIP_REASONS[16], 'SKIP_DELEGATE');
  assert.equal(SKIP_REASONS[17], 'SKIP_DELEGATE_LIMIT');
  assert.equal(DELEGATION_TOPICS.length, 3);
  assert.deepEqual(DELEGATE_BODY_BITS, { 'post.update': 8, 'post.delete': 9, 'post.unrecaw': 10, 'post.bad': 11, 'post.unbad': 11 });
});

test('the holder posts as before; a live key posts for the name and its day is counted', async () => {
  const records = [...minted, setKey(2), ...await chainOf([
    { body: post('from the PC') },
    { signer: phone, body: post('from the phone', 1002) },
    // A like of a post that does not exist: anchored and paid (the contract does not read bodies), not applied.
    { signer: phone, body: { kind: 'post.like', createdAt: 1003, target: getBytes(ZERO.slice(0, -2) + '01') }, receiver: BOB }
  ])];
  const snapshot = project(records);
  assert.equal(snapshot.anchors[0].admission, 'VALID_PENDING_FINALITY');
  assert.equal(snapshot.anchors[1].admission, 'VALID_PENDING_FINALITY');
  assert.equal(snapshot.anchors[0].signer, undefined, 'the holder signed');
  assert.equal(snapshot.anchors[1].signer, phone.address);
  assert.equal(snapshot.anchors[2].admission, 'INVALID');
  assert.deepEqual(snapshot.posts.map((p) => [p.text, p.accountRef]).sort(), [['from the PC', ref(ALICE)], ['from the phone', ref(ALICE)]]);
  // The key's day: the post (5,000 + 10 tip) and the like (2,000 + 10), anchored and paid even if the like's body is invalid.
  assert.equal(snapshot.delegations.length, 1);
  const d = snapshot.delegations[0];
  assert.equal(d.accountRef, ref(ALICE));
  assert.equal(d.key, phone.address);
  assert.equal(d.spent, '7020');
  assert.equal(d.day, '0');
  assert.equal(d.current, true);
  assert.equal(d.dailyCap, '100000');
});

test('a key the holder never set, or revoked, does not post for the name', async () => {
  const never = project([...minted, ...await chainOf([{ signer: stranger }])]);
  assert.equal(never.anchors[0].admission, 'INVALID');
  assert.equal(never.anchors[0].reason, 'DELEGATE_UNKNOWN');
  assert.equal(never.posts.length, 0);
  const revoked = project([...minted, setKey(2), delegationLog('DelegateRevoked', [nft, ALICE, phone.address], 2, 1),
    ...await chainOf([{ signer: phone }])]);
  assert.equal(revoked.anchors[0].reason, 'DELEGATE_UNKNOWN');
  assert.equal(revoked.delegations.length, 0);
});

test('revoke-all, an expired key and a key of another revision are not live', async () => {
  const all = project([...minted, setKey(2), delegationLog('DelegatesRevokedAll', [nft, ALICE, 1], 2, 1),
    ...await chainOf([{ signer: phone }])]);
  assert.equal(all.anchors[0].reason, 'DELEGATE_NOT_LIVE');
  assert.equal(all.delegations[0].current, false);
  const expired = project([...minted, setKey(2, { expiresAt: 1002n }), ...await chainOf([{ signer: phone }])]); // block 3 is at 1003
  assert.equal(expired.anchors[0].reason, 'DELEGATE_NOT_LIVE');
  const oldRevision = project([...minted, setKey(2, { revision: 1n }), ...await chainOf([{ signer: phone }])]);
  assert.equal(oldRevision.anchors[0].reason, 'DELEGATE_NOT_LIVE');
});

test('scope: the payment actions, and the kinds inside OTHER that only the Indexer sees', async () => {
  const postsOnly = project([...minted, setKey(2, { scope: 1 }), ...await chainOf([
    { signer: phone, body: { kind: 'account.follow', createdAt: 1002, targetContract: b20(nft), targetTokenId: b32(BOB) }, receiver: BOB }
  ])]);
  assert.equal(postsOnly.anchors[0].reason, 'DELEGATE_NOT_LIVE');
  // OTHER allowed (bit 7) but not edits (bit 8): the edit is paid and anchored, but not applied.
  const target = await signed({ body: post('to edit') });
  const records = [...minted, setKey(2, { scope: 0x81 }), ...batch([{ event: target, commitIndex: 0 }], 3)];
  const edit = await signed({ signer: phone, sequence: 1, previous: target.commitment, nonce: 2,
    body: { kind: 'post.update', createdAt: 1004, target: getBytes(target.commitment), text: 'edited', media: [] } });
  const noEdits = project([...records, ...batch([{ event: edit, commitIndex: 1 }], 4)]);
  assert.equal(noEdits.anchors[1].reason, 'DELEGATE_SCOPE');
  assert.equal(noEdits.posts[0].text, 'to edit');
  // With bit 8 the same edit applies.
  const withEdits = project([...minted, setKey(2, { scope: 0x181 }), ...batch([{ event: target, commitIndex: 0 }], 3),
    ...batch([{ event: edit, commitIndex: 1 }], 4)]);
  assert.equal(withEdits.anchors[1].admission, 'VALID_PENDING_FINALITY');
  assert.equal(withEdits.posts[0].text, 'edited');
});

test('bound-v1 is unchanged: no delegation logs, and only the holder signs', async () => {
  const records = [...minted, ...await chainOf([{}, { signer: phone, body: post('key', 1002) }])];
  const snapshot = project(records, 'bound-v1');
  assert.equal(snapshot.anchors[0].admission, 'VALID_PENDING_FINALITY');
  assert.equal(snapshot.anchors[1].reason, 'INVALID_SIGNATURE');
  assert.equal(Object.hasOwn(snapshot, 'delegations'), false);
  assert.throws(() => project([...minted, setKey(2)], 'bound-v1'), /UNKNOWN_SOURCE_RECORD/);
});

test('the headers a key-signed event needs are listed for a replay (its ownership checkpoint)', async () => {
  const records = [...minted, setKey(2), ...await chainOf([{ signer: phone }])];
  const numbers = replayHeaderNumbers({ chainId, anchorAddress: anchor, records, anchorVersion: 4, anchorFormat: 'bound-v3' });
  assert.ok(numbers.includes(1), 'ownership checkpoint of the key-signed event');
  assert.ok(numbers.includes(3));
});
