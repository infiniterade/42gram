// SPDX-License-Identifier: AGPL-3.0-or-later
// Anchor V3: batches of owner-signed events, sent by anyone (a validator).
import test from 'node:test';
import assert from 'node:assert/strict';
import { encode } from '@ipld/dag-cbor';
import { Wallet, getBytes, hexlify, keccak256, toBeHex, zeroPadValue } from 'ethers';
import {
  EIP712_TYPES, anchorInterface, anchorV3Interface, transferInterface,
  replay, verifyBatchAnchorEvidence
} from '../src/core.mjs';
import { anchorAbiVersion, validateProfile } from '../src/node.mjs';
import { profileFingerprint } from '../src/database.mjs';

const chainId = 31337;
const nft = '0x1111111111111111111111111111111111111111';
const anchor = '0x2222222222222222222222222222222222222222';
const alice = new Wallet('0x' + '01'.padStart(64, '0'));
const bob = new Wallet('0x' + '02'.padStart(64, '0'));
const relayer = new Wallet('0x' + '03'.padStart(64, '0'));
const tokenId = 123n;
const ZERO = '0x' + '00'.repeat(32);
const ZERO_ADDRESS = '0x' + '00'.repeat(20);
const h = (i) => toBeHex(i + 10000, 32);
const txHash = (i) => toBeHex(i + 20000, 32);
const headers = Array.from({ length: 9 }, (_, i) => ({
  number: i, hash: h(i), parentHash: i ? h(i - 1) : toBeHex(0, 32), timestamp: 1000 + i
}));
const b20 = (address) => getBytes(address);
const b32 = (number) => getBytes(zeroPadValue(toBeHex(number), 32));

/** One signed event: what the validator receives from the screen. */
async function signed({
  wallet = alice, revision = 0, sequence = 0, previous = ZERO, checkpoint = 1,
  text = 'Hello V3', nonce = sequence + 1, token = tokenId
} = {}) {
  const body = { kind: 'post.create', createdAt: 1001, text, media: [], replyTo: null };
  const auth = {
    chainId, nftContract: nft, tokenId: token, transferRevision: revision,
    ownershipBlock: checkpoint, ownershipBlockHash: h(checkpoint), owner: wallet.address,
    sequence, previousEventDigest: previous, nonce: toBeHex(nonce, 32), expiresAt: 2000,
    bodyDigest: keccak256(encode(body))
  };
  const signature = await wallet.signTypedData(
    { name: 'CAWDBProtocol', version: '1', chainId, verifyingContract: anchor }, EIP712_TYPES, auth
  );
  const raw = encode({
    v: 1, body, sig: getBytes(signature),
    auth: {
      chainId, nftContract: b20(nft), tokenId: b32(token), transferRevision: revision,
      ownershipBlock: checkpoint, ownershipBlockHash: getBytes(h(checkpoint)), owner: b20(wallet.address),
      sequence, previousEventDigest: getBytes(previous), nonce: getBytes(auth.nonce), expiresAt: 2000,
      bodyDigest: getBytes(auth.bodyDigest)
    }
  });
  return { auth, signature, raw, commitment: keccak256(raw) };
}

function transfer(from, to, block, token = tokenId) {
  const { data, topics } = transferInterface.encodeEventLog(transferInterface.getEvent('Transfer'), [from, to, token]);
  const log = {
    address: nft, topics, data, blockHash: h(block), blockNumber: toBeHex(block),
    transactionHash: txHash(block * 100 + 99), transactionIndex: '0x0', logIndex: '0x0'
  };
  return { kind: 'transfer', blockNumber: block, transactionIndex: 0, logIndex: 0, log };
}

/**
 * One publishEvents transaction. items: [{ event, commitIndex }] for anchored
 * items, [{ event, skip: reason }] for skipped ones. Returns the records an
 * Indexer would collect (EventCommitted logs only) plus the raw tx/receipt.
 */
function batch(items, block, { sender = relayer, txIndex = 1, firstLog = 0 } = {}) {
  const hash = txHash(block * 100 + txIndex);
  const base = { address: anchor, blockNumber: toBeHex(block), blockHash: h(block),
    transactionIndex: toBeHex(txIndex), transactionHash: hash };
  const logs = items.map((item, i) => {
    const encoded = item.skip === undefined
      ? anchorInterface.encodeEventLog(anchorInterface.getEvent('EventCommitted'),
        [item.event.auth.nftContract, item.event.auth.tokenId, item.commitIndex, item.event.commitment])
      : anchorV3Interface.encodeEventLog(anchorV3Interface.getEvent('EventSkipped'),
        [i, item.event.commitment, item.skip]);
    return { ...base, ...encoded, logIndex: toBeHex(firstLog + i) };
  });
  const input = anchorV3Interface.encodeFunctionData('publishEvents', [items.map(({ event }) => ({
    auth: event.auth, signature: event.signature, envelope: hexlify(event.raw)
  }))]);
  const tx = { hash, from: sender.address, to: anchor, input, blockHash: h(block), transactionIndex: toBeHex(txIndex) };
  const receipt = { transactionHash: hash, blockHash: h(block), transactionIndex: toBeHex(txIndex), status: '0x1', logs };
  const records = logs.flatMap((log, i) => items[i].skip === undefined
    ? [{ kind: 'anchor', blockNumber: block, transactionIndex: txIndex, logIndex: firstLog + i, log, tx, receipt }]
    : []);
  return { records, tx, receipt, logs };
}

const project = (records, anchorVersion = 3) => replay({
  chainId, anchorAddress: anchor, headers, records, trustedOrigins: [nft], anchorVersion
});

test('a relayed batch is read item by item; skipped items take no index', async () => {
  const first = await signed();
  const stranger = await signed({ wallet: bob, text: 'not the owner' });
  const second = await signed({ sequence: 1, previous: first.commitment, text: 'second' });
  const sent = batch([
    { event: first, commitIndex: 0 },
    { event: stranger, skip: 6 },
    { event: second, commitIndex: 1 }
  ], 3);
  const snapshot = project([transfer(ZERO_ADDRESS, alice.address, 1), ...sent.records]);
  assert.deepEqual(snapshot.anchors.map((a) => a.admission), ['VALID_PENDING_FINALITY', 'VALID_PENDING_FINALITY']);
  assert.deepEqual(snapshot.anchors.map((a) => a.publisher), [relayer.address, relayer.address]);
  assert.deepEqual(snapshot.posts.map((p) => p.text).sort(), ['Hello V3', 'second']);
  // The same chain read as V2 is not owner-sent publishEvent calldata.
  const asV2 = project([transfer(ZERO_ADDRESS, alice.address, 1), ...sent.records], 2);
  assert.deepEqual(asV2.anchors.map((a) => a.admission), ['INVALID', 'INVALID']);
  assert.equal(asV2.posts.length, 0);
});

test('the owner may also send their own batch', async () => {
  const own = await signed();
  const sent = batch([{ event: own, commitIndex: 0 }], 3, { sender: alice });
  const snapshot = project([transfer(ZERO_ADDRESS, alice.address, 1), ...sent.records]);
  assert.equal(snapshot.posts.length, 1);
  assert.equal(snapshot.anchors[0].publisher, alice.address);
});

test('order, duplicates and ownership stay Indexer rules', async () => {
  const first = await signed();
  const again = await signed({ text: 'same sequence again', nonce: 9 });
  const reused = await signed({ sequence: 1, previous: first.commitment, text: 'nonce reused', nonce: 1 });
  const sent = batch([
    { event: first, commitIndex: 0 },
    { event: again, commitIndex: 1 },
    { event: reused, commitIndex: 2 }
  ], 3);
  const snapshot = project([transfer(ZERO_ADDRESS, alice.address, 1), ...sent.records]);
  assert.deepEqual(snapshot.anchors.map((a) => a.reason), [null, 'SEQUENCE_CONFLICT', 'NONCE_REUSED']);
  assert.equal(snapshot.posts.length, 1);

  // Signed by Alice before she sold the name; anchored after the sale.
  const old = await signed();
  const late = batch([{ event: old, commitIndex: 0 }], 5);
  const sold = project([transfer(ZERO_ADDRESS, alice.address, 1), transfer(alice.address, bob.address, 4), ...late.records]);
  assert.equal(sold.anchors[0].reason, 'STALE_TRANSFER_REVISION');
});

test('calldata must be the envelope\'s own auth and signature', async () => {
  const shown = await signed({ text: 'what the contract checked' });
  const hidden = await signed({ text: 'what was stored', nonce: 7 });
  // Both are valid Alice signatures, but the item pairs one with the other's envelope.
  const mixed = { ...shown, raw: hidden.raw, commitment: hidden.commitment };
  const sent = batch([{ event: mixed, commitIndex: 0 }], 3);
  const next = batch([{ event: await signed({ text: 'after', nonce: 8 }), commitIndex: 1 }], 4);
  const snapshot = project([transfer(ZERO_ADDRESS, alice.address, 1), ...sent.records, ...next.records]);
  assert.equal(snapshot.anchors[0].admission, 'INVALID');
  assert.equal(snapshot.anchors[0].reason, 'INVALID_CALLDATA');
  // The bad item still used index 0, so the next one is read normally.
  assert.equal(snapshot.anchors[1].admission, 'VALID_PENDING_FINALITY');
  assert.deepEqual(snapshot.posts.map((p) => p.text), ['after']);
});

test('strict batch evidence: logs, receipt and canonical calldata', async () => {
  const first = await signed();
  const second = await signed({ sequence: 1, text: 'b', nonce: 2 });
  const sent = batch([{ event: first, commitIndex: 0 }, { event: second, skip: 5 }], 3);
  const [record] = sent.records;
  const check = (r) => verifyBatchAnchorEvidence({ log: r.log, tx: r.tx, receipt: r.receipt, anchorAddress: anchor });
  const ok = check(record);
  assert.equal(ok.commitment, first.commitment);
  assert.equal(ok.commitIndex, 0n);
  assert.equal(ok.caller, relayer.address);
  const expectCode = (mutate, code) => {
    const copy = structuredClone(record);
    mutate(copy);
    assert.throws(() => check(copy), (error) => error.code === code, code);
  };
  expectCode((r) => { r.tx.input += '00'; }, 'INVALID_CALLDATA');
  expectCode((r) => { r.tx.input = anchorInterface.encodeFunctionData('publishEvent', [nft, tokenId, 0, first.commitment, hexlify(first.raw)]); }, 'INVALID_CALLDATA');
  expectCode((r) => { r.receipt.logs.pop(); }, 'INVALID_ANCHOR_RECEIPT');
  expectCode((r) => { r.receipt.logs[1].topics[1] = toBeHex(7, 32); }, 'INVALID_ANCHOR_RECEIPT');
  expectCode((r) => { r.receipt.logs.reverse(); r.receipt.logs.forEach((l, i) => { l.logIndex = toBeHex(i); }); }, 'INVALID_ANCHOR_RECEIPT');
  expectCode((r) => { r.receipt.status = '0x0'; }, 'INVALID_ANCHOR_PROVENANCE');
  expectCode((r) => { r.tx.to = nft; }, 'INVALID_ANCHOR_PROVENANCE');
  expectCode((r) => { r.receipt.logs[0].data = second.commitment; r.log.data = second.commitment; }, 'INVALID_ANCHOR_LOG_MISMATCH');
  expectCode((r) => { delete r.receipt; }, 'DATA_UNAVAILABLE');
  // Two separate batches in one block: each log is matched within its own receipt.
  const other = batch([{ event: second, commitIndex: 1 }], 3, { txIndex: 2, firstLog: 2 });
  assert.equal(check(other.records[0]).commitment, second.commitment);
});

test('profiles: anchorVersion is 2, 3 or 4, and V2 fingerprints do not change', () => {
  const profile = {
    chainId, genesisBlockHash: h(0), anchorAddress: anchor, anchorRuntimeCodeHash: h(1),
    anchorDeploymentBlock: 0, collections: [{ address: nft, runtimeCodeHash: h(2), deploymentBlock: 0 }],
    chunkSize: 100, maxBlockCount: 1000, confirmations: 0
  };
  const v2 = profileFingerprint(profile);
  assert.equal(profileFingerprint({ ...profile, anchorVersion: 2 }), v2);
  assert.notEqual(profileFingerprint({ ...profile, anchorVersion: 3 }), v2);
  assert.throws(() => validateProfile({ ...profile, anchorVersion: 5 }), /anchorVersion/);
  assert.notEqual(profileFingerprint({ ...profile, anchorVersion: 4 }), profileFingerprint({ ...profile, anchorVersion: 3 }));
  assert.equal(anchorAbiVersion(profile), 'AWP-0001-draft.1');
  assert.equal(anchorAbiVersion({ ...profile, anchorVersion: 3 }), 'AWP-0001-v3-draft.1');
  assert.equal(anchorAbiVersion({ ...profile, anchorVersion: 4 }), 'AWP-0001-v4-draft.1');
  assert.throws(() => project([], 5), (error) => error.code === 'UNSUPPORTED_ANCHOR_VERSION');
});
