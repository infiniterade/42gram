// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encode } from '@ipld/dag-cbor';
import {
  Wallet, getBytes, hexlify, keccak256, toBeHex, zeroPadValue
} from 'ethers';
import {
  ACTION_OF_KIND, ANCHOR_TOPIC, EIP712_TYPES, POST_ACTION_KINDS, anchorInterface, transferInterface,
  decodeSignedEnvelope, priceOf, replay, verifyAnchorEvidence
} from '../src/core.mjs';
import { makeApiHandler, mediaUsage, scanNetwork, validateProfile } from '../src/node.mjs';
import { openIndexDatabase, readDatabaseStatus, readDatabaseSnapshot, appendEvidenceBatch, publishDatabaseSnapshot } from '../src/database.mjs';
import { syncDatabase } from '../src/persistent-sync.mjs';
import { makeDatabaseApiHandler } from '../src/database-api.mjs';
import { checkHealth } from '../scripts/monitor-health.mjs';
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupDatabase } from '../src/backup.mjs';
import { exportPortableSql } from '../src/export-sql.mjs';

const chainId = 31337;
const nft = '0x1111111111111111111111111111111111111111';
const anchor = '0x2222222222222222222222222222222222222222';
const alice = new Wallet('0x' + '01'.padStart(64, '0'));
const bob = new Wallet('0x' + '02'.padStart(64, '0'));
const tokenId = 123n;
const h = (i) => toBeHex(i + 10000, 32);
const txHash = (i) => toBeHex(i + 20000, 32);
const headers = Array.from({ length: 9 }, (_, i) => ({
  number: i, hash: h(i), parentHash: i ? h(i - 1) : toBeHex(0, 32), timestamp: 1000 + i
}));
function b20(address) { return getBytes(address); }
function b32(number) { return getBytes(zeroPadValue(toBeHex(number), 32)); }

async function eventBytes({
  wallet = alice, revision = 0, sequence = 0, previous = '0x' + '00'.repeat(32),
  checkpoint = 1, body = null, nonce = sequence + 1, overrideAuth = {}, token = tokenId
} = {}) {
  body ||= { kind: 'post.create', createdAt: 1001, text: 'Hello CAWDBP', media: [], replyTo: null };
  const bodyDigest = keccak256(encode(body));
  const typed = {
    chainId, nftContract: nft, tokenId: token, transferRevision: revision,
    ownershipBlock: checkpoint, ownershipBlockHash: h(checkpoint),
    owner: wallet.address, sequence, previousEventDigest: previous,
    nonce: toBeHex(nonce, 32), expiresAt: 2000, bodyDigest,
    ...overrideAuth
  };
  const signature = await wallet.signTypedData({
    name: 'CAWDBProtocol', version: '1', chainId, verifyingContract: anchor
  }, EIP712_TYPES, typed);
  const auth = {
    chainId: typed.chainId, nftContract: b20(typed.nftContract),
    tokenId: b32(typed.tokenId), transferRevision: typed.transferRevision,
    ownershipBlock: typed.ownershipBlock,
    ownershipBlockHash: getBytes(typed.ownershipBlockHash),
    owner: b20(typed.owner), sequence: typed.sequence,
    previousEventDigest: getBytes(typed.previousEventDigest),
    nonce: getBytes(typed.nonce), expiresAt: typed.expiresAt,
    bodyDigest: getBytes(typed.bodyDigest)
  };
  return encode({ v: 1, body, auth, sig: getBytes(signature) });
}

function transfer(from, to, block, logIndex = 0, token = tokenId) {
  const { data, topics } = transferInterface.encodeEventLog(
    transferInterface.getEvent('Transfer'), [from, to, token]
  );
  const log = {
    address: nft, topics, data, blockHash: h(block),
    blockNumber: toBeHex(block), transactionHash: txHash(block * 10 + logIndex),
    transactionIndex: '0x0', logIndex: toBeHex(logIndex)
  };
  return { kind: 'transfer', blockNumber: block, transactionIndex: 0, logIndex, log };
}

function anchored(raw, block, index, signer, logIndex = 0, token = tokenId) {
  const commitment = keccak256(raw);
  const { topics, data } = anchorInterface.encodeEventLog(
    anchorInterface.getEvent('EventCommitted'), [nft, token, index, commitment]
  );
  const log = {
    address: anchor, topics, data, blockNumber: toBeHex(block), blockHash: h(block),
    transactionIndex: '0x0', logIndex: toBeHex(logIndex), transactionHash: txHash(block * 10 + logIndex)
  };
  const tx = {
    hash: log.transactionHash, from: signer.address, to: anchor,
    input: anchorInterface.encodeFunctionData('publishEvent', [
      nft, token, index, commitment, hexlify(raw)
    ]), blockHash: log.blockHash, transactionIndex: '0x0'
  };
  const receipt = {
    transactionHash: log.transactionHash, blockHash: log.blockHash,
    transactionIndex: '0x0', status: '0x1', logs: [log]
  };
  return {
    kind: 'anchor', blockNumber: block, transactionIndex: 0, logIndex, log, tx, receipt
  };
}
function project(records, extra = {}) {
  return replay({
    chainId, anchorAddress: anchor, headers, records,
    trustedOrigins: [nft], ...extra
  });
}
const ZERO_ADDRESS = '0x' + '00'.repeat(20);

test('strictly checks calldata, one log, receipt and full commitment', async () => {
  const bytes = await eventBytes();
  const record = anchored(bytes, 2, 0, alice);
  const verified = verifyAnchorEvidence({
    log: record.log, tx: record.tx, receipt: record.receipt, anchorAddress: anchor
  });
  assert.equal(verified.commitment, keccak256(bytes));
  assert.equal(verified.commitIndex, 0n);
  assert.equal(verified.caller.toLowerCase(), alice.address.toLowerCase());
  const broken = structuredClone(record);
  broken.tx.input += '00'; // EVM may accept trailing bytes, CIP rejects noncanonical ABI.
  assert.throws(() => verifyAnchorEvidence({
    log: broken.log, tx: broken.tx, receipt: broken.receipt, anchorAddress: anchor
  }), (error) => error.code === 'INVALID_CALLDATA');
  const forged = structuredClone(record);
  forged.log.topics = [...forged.log.topics, h(88)];
  assert.throws(() => verifyAnchorEvidence({
    log: forged.log, tx: forged.tx, receipt: forged.receipt, anchorAddress: anchor
  }), (error) => error.code === 'INVALID_ANCHOR_LOG');
});

test('cryptographically validates EIP-712, strict DAG-CBOR and signed body hash', async () => {
  const envelope = await eventBytes();
  const decoded = decodeSignedEnvelope(envelope, {
    chainId, anchorAddress: anchor, nftContract: nft, tokenId
  });
  assert.equal(decoded.body.text, 'Hello CAWDBP');
  assert.equal(decoded.commitment, keccak256(envelope));
  assert.match(decoded.bodyCID, /^bafy/);
  assert.match(decoded.envelopeCID, /^bafy/);
  assert.throws(() => decodeSignedEnvelope(Buffer.from('ff', 'hex'), {
    chainId, anchorAddress: anchor, nftContract: nft, tokenId
  }), (error) => error.code === 'INVALID_DAG_CBOR');
  assert.throws(() => decodeSignedEnvelope(envelope, {
    chainId: 1, anchorAddress: anchor, nftContract: nft, tokenId
  }), (error) => error.code === 'INVALID_ACCOUNT_REF');
});

test('reconstructs create -> update -> delete and rejects update after tombstone', async () => {
  const original = await eventBytes();
  const id = keccak256(original);
  const updated = await eventBytes({
    sequence: 1, previous: id, nonce: 2,
    body: {
      kind: 'post.update', createdAt: 1002,
      target: getBytes(id), text: 'Updated', media: []
    }
  });
  const updatedId = keccak256(updated);
  const deleted = await eventBytes({
    sequence: 2, previous: updatedId, nonce: 3,
    body: { kind: 'post.delete', createdAt: 1003, target: getBytes(id) }
  });
  const afterDelete = await eventBytes({
    sequence: 3, previous: keccak256(deleted), nonce: 4,
    body: {
      kind: 'post.update', createdAt: 1004, target: getBytes(id),
      text: 'Should not be published', media: []
    }
  });
  const snapshot = project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    anchored(original, 2, 0, alice),
    anchored(updated, 3, 1, alice),
    anchored(deleted, 4, 2, alice),
    anchored(afterDelete, 5, 3, alice)
  ]);
  assert.deepEqual(snapshot.anchors.map((a) => a.admission), [
    'VALID_PENDING_FINALITY', 'VALID_PENDING_FINALITY',
    'VALID_PENDING_FINALITY', 'INVALID'
  ]);
  assert.equal(snapshot.anchors[3].reason, 'INVALID_POST_TARGET');
  assert.equal(snapshot.posts.length, 1);
  assert.equal(snapshot.posts[0].text, 'Updated');
  assert.equal(snapshot.posts[0].deleted, true);
});

test('reply with non-null replyTo is accepted and returned in the timeline', async () => {
  const parent = await eventBytes();
  const parentId = keccak256(parent);
  const reply = await eventBytes({
    sequence: 1, previous: parentId, nonce: 2,
    body: {
      kind: 'post.create', createdAt: 1002, text: 'Reply post',
      media: [], replyTo: getBytes(parentId)
    }
  });
  const snapshot = project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    anchored(parent, 2, 0, alice),
    anchored(reply, 3, 1, alice)
  ]);
  assert.deepEqual(snapshot.anchors.map((a) => a.admission), [
    'VALID_PENDING_FINALITY', 'VALID_PENDING_FINALITY'
  ]);
  assert.equal(snapshot.posts.length, 2);
  const parentPost = snapshot.posts.find((p) => p.text === 'Hello CAWDBP');
  const replyPost = snapshot.posts.find((p) => p.text === 'Reply post');
  assert.equal(parentPost.postId, parentId);
  assert.equal(parentPost.replyTo, null);
  assert.equal(replyPost.replyTo, parentId);
});

test('post with media entries is accepted and returned in the timeline', async () => {
  const cidHex = '0x01551220fbd028d90d15167d8a9a37c8d58ac0c0c21e517bb4f76886a1d6da06fa3a53ca';
  const body = {
    kind: 'post.create', createdAt: 1001, text: 'With image',
    media: [{ cidBytes: getBytes(cidHex), mime: 'image/png', sizeBytes: 12345 }],
    replyTo: null
  };
  const bytes = await eventBytes({ body });
  const snapshot = project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    anchored(bytes, 2, 0, alice)
  ]);
  assert.equal(snapshot.anchors[0].admission, 'VALID_PENDING_FINALITY');
  assert.equal(snapshot.posts.length, 1);
  assert.equal(snapshot.posts[0].media.length, 1);
  assert.equal(snapshot.posts[0].media[0].cidBytes, cidHex);
  assert.equal(snapshot.posts[0].media[0].mime, 'image/png');
  assert.equal(snapshot.posts[0].media[0].sizeBytes, '12345');
});

test('media CIDs may be raw or dag-pb (UnixFS, as IPFS pinning services return)', async () => {
  const digest = 'fbd028d90d15167d8a9a37c8d58ac0c0c21e517bb4f76886a1d6da06fa3a53ca';
  const media = (prefix) => [{ cidBytes: getBytes('0x' + prefix + digest), mime: 'image/jpeg', sizeBytes: 9 }];
  const results = [];
  for (const prefix of ['01551220', '01701220', '01711220', '01551320']) {
    const body = { kind: 'post.create', createdAt: 1001, text: 'cid ' + prefix, media: media(prefix), replyTo: null };
    const snapshot = project([transfer(ZERO_ADDRESS, alice.address, 1), anchored(await eventBytes({ body }), 2, 0, alice)]);
    results.push([prefix, snapshot.anchors[0].admission, snapshot.posts[0]?.media[0].cidBytes ?? null]);
  }
  assert.deepEqual(results, [
    ['01551220', 'VALID_PENDING_FINALITY', '0x01551220' + digest],
    ['01701220', 'VALID_PENDING_FINALITY', '0x01701220' + digest],
    ['01711220', 'INVALID', null],
    ['01551320', 'INVALID', null]
  ]);
});

test('A→B→A: old revision cannot be revived; new revision remains valid', async () => {
  const first = await eventBytes();
  const b = await eventBytes({
    wallet: bob, revision: 1, checkpoint: 3, sequence: 1,
    previous: keccak256(first), nonce: 2
  });
  const oldAlice = await eventBytes({
    wallet: alice, revision: 0, checkpoint: 1, sequence: 2,
    previous: keccak256(b), nonce: 3
  });
  const nextAlice = await eventBytes({
    wallet: alice, revision: 2, checkpoint: 5, sequence: 2,
    previous: keccak256(b), nonce: 3
  });
  const snapshot = project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    anchored(first, 2, 0, alice),
    transfer(alice.address, bob.address, 3),
    anchored(b, 4, 1, bob),
    transfer(bob.address, alice.address, 5),
    anchored(oldAlice, 6, 2, alice),
    anchored(nextAlice, 7, 3, alice)
  ]);
  assert.deepEqual(snapshot.anchors.map((a) => a.admission), [
    'VALID_PENDING_FINALITY', 'VALID_PENDING_FINALITY',
    'INVALID', 'VALID_PENDING_FINALITY'
  ]);
  assert.equal(snapshot.anchors[2].reason, 'STALE_TRANSFER_REVISION');
  assert.equal(snapshot.anchors[3].transferRevision, '2');
  assert.equal(snapshot.posts.length, 3);
});

test('on-chain success with malformed CBOR consumes commit index, not valid sequence', async () => {
  const invalid = anchored(Buffer.from([0xff]), 2, 0, alice);
  const good = anchored(await eventBytes(), 3, 1, alice);
  const snapshot = project([transfer(ZERO_ADDRESS, alice.address, 1), invalid, good]);
  assert.equal(snapshot.anchors[0].admission, 'INVALID');
  assert.equal(snapshot.anchors[0].reason, 'INVALID_DAG_CBOR');
  assert.equal(snapshot.anchors[1].admission, 'VALID_PENDING_FINALITY');
  assert.equal(snapshot.anchors[1].sequence, '0');
  assert.equal(snapshot.posts.length, 1);
});

test('missing mint history is pending, not accepted', async () => {
  const snapshot = project([anchored(await eventBytes(), 2, 0, alice)]);
  assert.equal(snapshot.anchors[0].admission, 'PENDING_DEPENDENCY');
  assert.equal(snapshot.anchors[0].reason, 'UNVERIFIABLE_OWNERSHIP_HISTORY');
  assert.equal(snapshot.posts.length, 0);
});

test('wrong commitment / wrong transaction cannot be accepted', async () => {
  const record = anchored(await eventBytes(), 2, 0, alice);
  record.tx.to = nft;
  const snapshot = project([transfer(ZERO_ADDRESS, alice.address, 1), record]);
  assert.equal(snapshot.anchors[0].admission, 'INVALID');
  assert.equal(snapshot.anchors[0].reason, 'INVALID_ANCHOR_PROVENANCE');
});

test('profile fails closed without chain fingerprints', () => {
  assert.throws(() => validateProfile({ chainId }), (error) => error.code === 'INVALID_NETWORK_PROFILE');
});

test('HTTP API paginates and pins cursor to snapshot hash', async () => {
  const { ServerResponse, IncomingMessage } = await import('node:http');
  assert.ok(ServerResponse && IncomingMessage);
  const snapshot = {
    chainId: '31337', anchorAddress: anchor, anchors: [
      { txHash: txHash(1) }, { txHash: txHash(2) }
    ], posts: [], transfers: [], asOfBlockHash: h(7), asOfBlockNumber: 7,
    finality: 'FINALITY_UNKNOWN', trustLevel: 'UNVERIFIED_RPC'
  };
  const handler = makeApiHandler(snapshot);
  function ask(path) {
    let status, body;
    const response = {
      writeHead(code) { status = code; },
      end(text) { body = JSON.parse(text); }
    };
    handler({ method: 'GET', url: path }, response);
    return { status, body };
  }
  const first = ask('/v1/sync/anchors?limit=1');
  assert.equal(first.status, 200);
  assert.equal(first.body.records.length, 1);
  assert.ok(first.body.nextCursor);
  const second = ask('/v1/sync/anchors?limit=1&cursor=' +
    encodeURIComponent(first.body.nextCursor));
  assert.equal(second.body.records[0].txHash, txHash(2));
  const newer = makeApiHandler({ ...snapshot, asOfBlockHash: h(8) });
  const stale = {
    writeHead(code) { this.status = code; },
    end(data) { this.body = JSON.parse(data); }
  };
  newer({ method: 'GET', url: '/v1/sync/anchors?cursor=' +
    encodeURIComponent(first.body.nextCursor) }, stale);
  assert.equal(stale.status, 409);
});


test('CIP-0002 permits TAB and LF while excluding other controls', async () => {
  const body = {
    kind: 'post.create', createdAt: 1001, text: 'a\tb\nc', media: [], replyTo: null
  };
  const bytes = await eventBytes({ body });
  const snapshot = project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    anchored(bytes, 2, 0, alice)
  ]);
  assert.equal(snapshot.anchors[0].admission, 'VALID_PENDING_FINALITY');
  assert.equal(snapshot.posts[0].text, body.text);
});

test('nonce reuse within a revision is invalid despite correct sequence and digest', async () => {
  const first = await eventBytes({ nonce: 7 });
  const second = await eventBytes({
    sequence: 1, previous: keccak256(first), nonce: 7,
    body: { kind: 'post.create', createdAt: 1002, text: 'second', media: [], replyTo: null }
  });
  const snapshot = project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    anchored(first, 2, 0, alice), anchored(second, 3, 1, alice)
  ]);
  assert.equal(snapshot.anchors[1].admission, 'INVALID');
  assert.equal(snapshot.anchors[1].reason, 'NONCE_REUSED');
  assert.equal(snapshot.posts.length, 1);
});

test('replay uses transaction/log order within one block, never timestamp', async () => {
  const first = await eventBytes();
  const before = anchored(first, 2, 0, alice, 0);
  const move = transfer(alice.address, bob.address, 2, 1);
  move.transactionIndex = 1;
  move.log.transactionIndex = '0x1';
  const good = project([transfer(ZERO_ADDRESS, alice.address, 1), move, before]);
  assert.equal(good.anchors[0].admission, 'VALID_PENDING_FINALITY');

  const transferredFirst = transfer(alice.address, bob.address, 2, 0);
  const after = anchored(first, 2, 0, alice, 1);
  after.transactionIndex = 1;
  after.log.transactionIndex = '0x1';
  after.tx.transactionIndex = '0x1';
  after.receipt.transactionIndex = '0x1';
  const invalid = project([transfer(ZERO_ADDRESS, alice.address, 1), after, transferredFirst]);
  assert.equal(invalid.anchors[0].admission, 'INVALID');
  assert.equal(invalid.anchors[0].reason, 'OWNER_MISMATCH');
});

test('EIP-712 owner and recovered signer must match', async () => {
  const wronglySigned = await eventBytes({ overrideAuth: { owner: bob.address } });
  const snapshot = project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    anchored(wronglySigned, 2, 0, alice)
  ]);
  assert.equal(snapshot.anchors[0].admission, 'INVALID');
  assert.equal(snapshot.anchors[0].reason, 'INVALID_SIGNATURE');
});

test('gapped on-chain commit index remains pending, not guessed away', async () => {
  const snapshot = project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    anchored(await eventBytes(), 2, 1, alice)
  ]);
  assert.equal(snapshot.anchors[0].admission, 'PENDING_DEPENDENCY');
  assert.equal(snapshot.anchors[0].reason, 'COMMIT_INDEX_GAP');
});


test('mock JSON-RPC cold sync verifies headers, receipt logs and creates a snapshot', async () => {
  const signed = await eventBytes();
  const minted = transfer(ZERO_ADDRESS, alice.address, 1);
  const entry = anchored(signed, 2, 0, alice);
  const code = '0x6001';
  const codeHash = keccak256(code);
  const profile = {
    chainId, genesisBlockHash: h(0), anchorAddress: anchor, anchorRuntimeCodeHash: codeHash,
    anchorDeploymentBlock: 2, collections: [
      { address: nft, runtimeCodeHash: codeHash, deploymentBlock: 1 }
    ], chunkSize: 5, maxBlockCount: 10, confirmations: 0
  };
  const mintReceipt = {
    transactionHash: minted.log.transactionHash, blockHash: minted.log.blockHash,
    transactionIndex: '0x0', status: '0x1', logs: [minted.log]
  };
  const receipts = new Map([
    [minted.log.transactionHash, mintReceipt],
    [entry.log.transactionHash, entry.receipt]
  ]);
  const txs = new Map([[entry.log.transactionHash, entry.tx]]);
  const rpc = async (method, params = []) => {
    switch (method) {
      case 'eth_chainId': return toBeHex(chainId);
      case 'eth_getBlockByNumber': {
        const head = headers[Number(BigInt(params[0]))];
        return { ...head, number: toBeHex(head.number), timestamp: toBeHex(head.timestamp) };
      }
      case 'eth_getCode': return code;
      case 'eth_getStorageAt': return '0x' + '00'.repeat(32);
      case 'eth_blockNumber': return '0x2';
      case 'eth_getLogs': {
        const filter = params[0];
        const row = filter.address.toLowerCase() === nft.toLowerCase() ? minted.log : entry.log;
        return Number(BigInt(filter.fromBlock)) <= Number(BigInt(row.blockNumber)) &&
          Number(BigInt(filter.toBlock)) >= Number(BigInt(row.blockNumber)) ? [row] : [];
      }
      case 'eth_getTransactionReceipt': return receipts.get(params[0]);
      case 'eth_getTransactionByHash': return txs.get(params[0]);
      default: throw new Error('Unexpected RPC ' + method);
    }
  };
  const proxySlot = '0x' + '00'.repeat(12) + '11'.repeat(20);
  await assert.rejects(() => scanNetwork(profile, async (method, params) =>
    method === 'eth_getStorageAt' ? proxySlot : rpc(method, params)),
  error => error.code === 'UNSUPPORTED_COLLECTION_PROXY');
  const beaconSlot = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';
  const beaconRpc = async (method, params) => method === 'eth_getStorageAt' && params[1] === beaconSlot
    ? proxySlot : rpc(method, params);
  await assert.rejects(() => scanNetwork(profile, beaconRpc), error => error.code === 'UNSUPPORTED_COLLECTION_PROXY');
  const guardDb = openIndexDatabase(':memory:', profile);
  try {
    await assert.rejects(() => syncDatabase(guardDb, profile, beaconRpc), error => error.code === 'UNSUPPORTED_COLLECTION_PROXY');
    assert.throws(() => readDatabaseSnapshot(guardDb), error => error.code === 'DATABASE_NOT_READY');
  } finally { guardDb.close(); }
  let reads = 0;
  await assert.rejects(() => scanNetwork(profile, async (method, params) => {
    if (method === 'eth_getStorageAt') return ++reads === 1 ? '0x' + '00'.repeat(32) : proxySlot;
    return rpc(method, params);
  }), error => error.code === 'UNSUPPORTED_COLLECTION_PROXY');
  const snapshot = await scanNetwork(profile, rpc);
  assert.equal(snapshot.asOfBlockNumber, 2);
  assert.equal(snapshot.finality, 'FINALITY_UNKNOWN');
  assert.equal(snapshot.trustLevel, 'UNVERIFIED_RPC');
  assert.equal(snapshot.anchors[0].admission, 'VALID_PENDING_FINALITY');
  assert.equal(snapshot.posts[0].text, 'Hello CAWDBP');
  assert.equal(snapshot.transfers.length, 1);
  const withConfirmations = { ...profile, confirmations: 1 };
  const confirmed = await scanNetwork(withConfirmations, rpc);
  assert.equal(confirmed.asOfBlockNumber, 1);
  assert.equal(confirmed.confirmations, 1);
  const tipView = await scanNetwork(withConfirmations, rpc, 2);
  assert.equal(tipView.asOfBlockNumber, 2);
  assert.equal(tipView.confirmations, 0);
  assert.equal(tipView.configuredConfirmations, 1);
  assert.equal(tipView.finality, 'FINALITY_UNKNOWN');
});

test('persistent sync resumes after restart, reconstructs posts, and stops serving on a reorg', async () => {
  const signed = await eventBytes(), minted = transfer(ZERO_ADDRESS, alice.address, 1), entry = anchored(signed, 2, 0, alice);
  const code = '0x6001', profile = { chainId, genesisBlockHash: h(0), anchorAddress: anchor,
    anchorRuntimeCodeHash: keccak256(code), anchorDeploymentBlock: 2,
    collections: [{ address: nft, runtimeCodeHash: keccak256(code), deploymentBlock: 1 }],
    chunkSize: 1, maxBlockCount: 1, confirmations: 0 };
  const mintReceipt = { transactionHash: minted.log.transactionHash, blockHash: minted.log.blockHash,
    transactionIndex: '0x0', status: '0x1', logs: [minted.log] };
  const receipts = new Map([[minted.log.transactionHash, mintReceipt], [entry.log.transactionHash, entry.receipt]]);
  let head = 2, reorg = false;
  const calls = [];
  const rpc = async (method, params = []) => {
    calls.push([method, params]);
    switch (method) {
      case 'eth_chainId': return toBeHex(chainId);
      case 'eth_getBlockByNumber': {
        const height = Number(BigInt(params[0])), row = headers[height];
        return { ...row, hash: reorg && height === 3 ? h(88) : row.hash,
          number: toBeHex(row.number), timestamp: toBeHex(row.timestamp) };
      }
      case 'eth_getCode': return code;
      case 'eth_getStorageAt': return '0x' + '00'.repeat(32);
      case 'eth_blockNumber': return toBeHex(head);
      case 'eth_getLogs': {
        const filter = params[0], row = filter.address.toLowerCase() === nft.toLowerCase() ? minted.log : entry.log;
        return Number(BigInt(filter.fromBlock)) <= Number(BigInt(row.blockNumber)) &&
          Number(BigInt(filter.toBlock)) >= Number(BigInt(row.blockNumber)) ? [row] : [];
      }
      case 'eth_getTransactionReceipt': return receipts.get(params[0]);
      case 'eth_getTransactionByHash': return entry.tx;
      default: throw new Error('Unexpected RPC ' + method);
    }
  };
  rpc.readHeaders = async (start, end) => Promise.all(Array.from({ length: end - start + 1 }, (_, i) => rpc('eth_getBlockByNumber', [toBeHex(start + i), false])));
  const dir = mkdtempSync(join(tmpdir(), 'cawdbp-db-test-')), file = join(dir, 'index.sqlite'), backupFile = join(dir, 'backup.sqlite'), pendingBackup = join(dir, 'pending.sqlite'), sqlFile = join(dir, 'export.sql');
  let db;
  try {
    db = openIndexDatabase(file, profile);
    assert.equal((await syncDatabase(db, profile, rpc)).status, 'SYNCING');
    assert.equal(readDatabaseStatus(db).checkpoint, 1);
    assert.throws(() => readDatabaseSnapshot(db), e => e.code === 'DATABASE_NOT_READY');
    assert.equal(backupDatabase(db, profile, pendingBackup).status, 'SYNCING');
    const pending = openIndexDatabase(pendingBackup, profile);
    assert.throws(() => readDatabaseSnapshot(pending), e => e.code === 'DATABASE_NOT_READY');
    pending.close();
    db.close(); db = openIndexDatabase(file, profile);
    assert.equal((await syncDatabase(db, profile, rpc)).status, 'READY');
    assert.equal(readDatabaseSnapshot(db).posts[0].text, 'Hello CAWDBP');
    assert.equal(db.prepare('SELECT count(*) AS n FROM posts').get().n, 1);
    const saved = backupDatabase(db, profile, backupFile);
    assert.equal(saved.status, 'READY'); assert.equal(saved.checkpoint, 2);
    const restored = openIndexDatabase(backupFile, profile);
    assert.equal(readDatabaseSnapshot(restored).posts[0].text, 'Hello CAWDBP');
    restored.close();
    assert.throws(() => backupDatabase(db, profile, backupFile), error => error.code === 'EEXIST');
    assert.throws(() => backupDatabase(db, profile, file), error => error.code === 'EEXIST');
    assert.equal(readDatabaseSnapshot(db).posts[0].text, 'Hello CAWDBP');
    // Exercise quotes, Japanese, NUL and a uint256-sized account identity.
    const complexText = "日本語 'quoted' \u0000 🎁", bigId = '1'.repeat(77);
    db.prepare('INSERT INTO posts (account_ref,post_id,text,deleted,data) VALUES (?,?,?,?,?)').run(bigId, 'special', complexText, 0, '{"nested":true}');
    const exported = exportPortableSql(db, profile, sqlFile);
    assert.equal(exported.sourceStatus, 'READY'); assert.equal(exported.counts.posts, 2);
    const dump = readFileSync(sqlFile, 'utf8');
    assert.equal(exported.sha256, createHash('sha256').update(dump).digest('hex'));
    const imported = new DatabaseSync(':memory:');
    try {
      imported.exec(dump);
      assert.equal(readDatabaseStatus(imported).status, 'SYNCING');
      assert.throws(() => readDatabaseSnapshot(imported), e => e.code === 'DATABASE_NOT_READY');
      // Compare bytes: some Node SQLite versions truncate returned text at NUL.
      const textBytes = 'SELECT hex(text) AS value FROM posts WHERE account_ref=?';
      assert.equal(imported.prepare(textBytes).get(bigId).value, db.prepare(textBytes).get(bigId).value);
      for (const table of ['headers', 'evidence', 'posts', 'anchors', 'transfers']) {
        assert.equal(imported.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n);
      }
    } finally { imported.close(); }
    const incomplete = new DatabaseSync(':memory:');
    try {
      const withoutMarker = dump.replace("UPDATE metadata SET status='SYNCING' WHERE id=1;\n", '');
      assert.notEqual(withoutMarker, dump);
      incomplete.exec(withoutMarker);
      assert.equal(readDatabaseStatus(incomplete).status, 'IMPORTING');
      await assert.rejects(() => syncDatabase(incomplete, profile, async () => { throw new Error('RPC must not be called'); }), e => e.code === 'IMPORT_INCOMPLETE');
      assert.throws(() => readDatabaseSnapshot(incomplete), e => e.code === 'DATABASE_NOT_READY');
      assert.throws(() => exportPortableSql(incomplete, profile, join(dir, 'incomplete.sql')), e => e.code === 'IMPORT_INCOMPLETE');
    } finally { incomplete.close(); }
    assert.throws(() => exportPortableSql(db, profile, sqlFile), e => e.code === 'EEXIST');
    assert.equal(readFileSync(sqlFile, 'utf8'), dump);
    db.prepare('DELETE FROM posts WHERE account_ref=?').run(bigId);
    head = 3; calls.length = 0;
    assert.equal((await syncDatabase(db, profile, rpc)).status, 'READY');
    assert(!calls.some(([method, params]) => method === 'eth_getBlockByNumber' && Number(BigInt(params[0])) === 1));
    reorg = true;
    await assert.rejects(() => syncDatabase(db, profile, rpc), e => e.code === 'REORG_PENDING');
    assert.throws(() => readDatabaseSnapshot(db), e => e.code === 'DATABASE_NOT_READY');
    db.close(); db = null;
    assert.throws(() => openIndexDatabase(file, { ...profile, chainId: 99 }), e => e.code === 'DATABASE_PROFILE_MISMATCH');
  } finally {
    db?.close();
    for (const path of [file, backupFile, pendingBackup]) for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
    rmSync(sqlFile, { force: true });
    rmdirSync(dir);
  }
});

test('a database with unrelated tables is not modified', () => {
  const code = '0x6001', profile = { chainId, genesisBlockHash: h(0), anchorAddress: anchor,
    anchorRuntimeCodeHash: keccak256(code), anchorDeploymentBlock: 2,
    collections: [{ address: nft, runtimeCodeHash: keccak256(code), deploymentBlock: 1 }],
    chunkSize: 1, maxBlockCount: 1, confirmations: 0 };
  const dir = mkdtempSync(join(tmpdir(), 'cawdbp-db-test-')), file = join(dir, 'foreign.sqlite');
  try {
    const foreign = new DatabaseSync(file); foreign.exec('CREATE TABLE important (value TEXT)'); foreign.close();
    assert.throws(() => openIndexDatabase(file, profile), e => e.code === 'DATABASE_NOT_EMPTY');
    const verify = new DatabaseSync(file);
    assert.equal(verify.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='metadata'").get().n, 0);
    verify.close();
  } finally {
    for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
    rmdirSync(dir);
  }
});

test('database API isolates NFT accounts and binds page cursors to account and snapshot', () => {
  const code = '0x6001', profile = { chainId, genesisBlockHash: h(0), anchorAddress: anchor,
    anchorRuntimeCodeHash: keccak256(code), anchorDeploymentBlock: 2,
    collections: [{ address: nft, runtimeCodeHash: keccak256(code), deploymentBlock: 1 }],
    chunkSize: 1, maxBlockCount: 1, confirmations: 0 };
  const db = openIndexDatabase(':memory:', profile), handler = makeDatabaseApiHandler(db);
  function request(url) {
    let status, payload;
    handler({ method: 'GET', url }, { writeHead(s) { status = s; }, end(body) { payload = JSON.parse(body); } });
    return { status, payload };
  }
  try {
    assert.equal(request('/v1/posts').status, 503);
    appendEvidenceBatch(db, [headers[1]], []);
    const key = 'cawdbp:eip155:' + chainId + ':' + nft.toLowerCase() + ':123';
    const other = 'cawdbp:eip155:' + chainId + ':' + nft.toLowerCase() + ':124';
    const item = (accountRef, postId, text, deleted = false) => ({ accountRef, postId, text, deleted, media: [], replyTo: null });
    const snap = { chainId: String(chainId), asOfBlockNumber: 1, asOfBlockHash: h(1),
      trustLevel: 'UNVERIFIED_RPC', finality: 'FINALITY_UNKNOWN', anchors: [], transfers: [],
      posts: [item(key, '0x01', 'first'), item(key, '0x02', 'second'),
        item(key, '0x03', 'hidden', true), item(other, '0x04', 'other')] };
    publishDatabaseSnapshot(db, snap);
    const url = '/v1/accounts/' + chainId + '/' + nft + '/123/posts?limit=1';
    const one = request(url);
    assert.equal(one.status, 200); assert.equal(one.payload.records[0].text, 'first');
    const two = request(url + '&cursor=' + encodeURIComponent(one.payload.nextCursor));
    assert.equal(two.payload.records[0].text, 'second'); assert.equal(two.payload.nextCursor, null);
    assert.equal(request('/v1/accounts/' + chainId + '/' + nft + '/124/posts?cursor=' + encodeURIComponent(one.payload.nextCursor)).status, 409);
    assert.equal(request(url + '&cursor=' + Buffer.from('null').toString('base64url')).status, 400);
    const all = request('/v1/accounts/' + chainId + '/' + nft + '/123/posts');
    assert.deepEqual(all.payload.records.map(p => p.text), ['first', 'second']);
  } finally { db.close(); }
});

test('database API fails closed when synchronization stops, the clock moves back, or a snapshot predates freshness tracking', () => {
  const code = '0x6001', profile = { chainId, genesisBlockHash: h(0), anchorAddress: anchor,
    anchorRuntimeCodeHash: keccak256(code), anchorDeploymentBlock: 2,
    collections: [{ address: nft, runtimeCodeHash: keccak256(code), deploymentBlock: 1 }],
    chunkSize: 1, maxBlockCount: 1, confirmations: 0 };
  const db = openIndexDatabase(':memory:', profile);
  let time = Date.now();
  const handler = makeDatabaseApiHandler(db, { now: () => time, maxAgeMs: 2000 });
  const request = url => {
    let status, payload;
    handler({ method: 'GET', url }, { writeHead(s) { status = s; }, end(body) { payload = JSON.parse(body); } });
    return { status, payload };
  };
  try {
    assert.equal(request('/health').status, 503);
    appendEvidenceBatch(db, [headers[1]], []);
    publishDatabaseSnapshot(db, { chainId: String(chainId), asOfBlockNumber: 1, asOfBlockHash: h(1),
      finality: 'FINALITY_UNKNOWN', anchors: [], transfers: [], posts: [] });
    const saved = readDatabaseSnapshot(db);
    time = saved.publishedAtMs;
    assert.equal(request('/health').status, 200);
    time += 2001;
    assert.equal(request('/health').payload.error, 'DATABASE_STALE');
    assert.equal(request('/v1/posts').status, 503);
    time = saved.publishedAtMs - 1;
    assert.equal(request('/health').payload.error, 'DATABASE_STALE');
    delete saved.publishedAtMs;
    db.prepare('UPDATE metadata SET snapshot=? WHERE id=1').run(JSON.stringify(saved));
    time = Date.now();
    assert.equal(request('/health').payload.error, 'DATABASE_STALE');
    publishDatabaseSnapshot(db, saved);
    time = readDatabaseSnapshot(db).publishedAtMs;
    assert.equal(request('/health').status, 200);
  } finally { db.close(); }
});

test('health monitor reports unavailable and malformed API responses', async () => {
  const ready = { status: 'READY', publishedAtMs: 1234, asOfBlockNumber: 7 };
  const check = status => async (url) => {
    assert.equal(url, 'http://127.0.0.1:8787/health');
    return { status, json: async () => ready };
  };
  assert.deepEqual(await checkHealth(8787, check(200)), ready);
  await assert.rejects(() => checkHealth(8787, check(503)), /API_UNHEALTHY/);
  await assert.rejects(() => checkHealth(8787, async () => ({ status: 200, json: async () => ({ status: 'READY' }) })), /API_INVALID_HEALTH/);
  await assert.rejects(() => checkHealth(65536, check(200)), /INVALID_PORT/);
});

// caw.is social actions: LIKE / UNLIKE / RECAW / FOLLOW / UNFOLLOW.
const bobToken = 7n;
const socialHeaders = Array.from({ length: 20 }, (_, i) => ({
  number: i, hash: h(i), parentHash: i ? h(i - 1) : toBeHex(0, 32), timestamp: 1000 + i
}));
function socialAccount(wallet, token) {
  return { wallet, token, sequence: 0, previous: '0x' + '00'.repeat(32), commit: 0 };
}
// `expectValid` only tracks the signer's view of its own chain; the replay decides.
async function act(account, block, body, expectValid = true) {
  const raw = await eventBytes({
    wallet: account.wallet, token: account.token, sequence: account.sequence,
    previous: account.previous, body
  });
  const record = anchored(raw, block, account.commit, account.wallet, 0, account.token);
  account.commit += 1;
  if (expectValid) { account.sequence += 1; account.previous = keccak256(raw); }
  return { record, id: keccak256(raw) };
}
const postAction = (kind, target, createdAt = 1100) => ({ kind, createdAt, target: getBytes(target) });
const accountAction = (kind, token, createdAt = 1100) => ({
  kind, createdAt, targetContract: getBytes(nft), targetTokenId: b32(token)
});
const socialRef = (token) => 'cawdbp:eip155:31337:' + nft.toLowerCase() + ':' + token;

test('likes, reCAWs and follows follow caw.is semantics and reject invalid actions', async () => {
  const a = socialAccount(alice, tokenId), b = socialAccount(bob, bobToken);
  const post = await act(a, 2, { kind: 'post.create', createdAt: 1001, text: 'Hello CAWDBP', media: [], replyTo: null });
  const steps = [
    await act(b, 3, postAction('post.like', post.id)),
    await act(b, 4, postAction('post.like', post.id), false),
    await act(b, 5, postAction('post.recaw', post.id)),
    await act(b, 6, accountAction('account.follow', tokenId)),
    await act(b, 7, accountAction('account.follow', bobToken), false),
    await act(b, 8, accountAction('account.follow', 999n), false),
    await act(a, 9, postAction('post.like', post.id)),
    await act(b, 10, postAction('post.unlike', post.id)),
    await act(b, 11, accountAction('account.unfollow', tokenId)),
    await act(b, 12, accountAction('account.unfollow', tokenId), false),
    await act(b, 13, postAction('post.recaw', post.id), false),
    await act(a, 14, { kind: 'post.delete', createdAt: 1200, target: getBytes(post.id) }),
    await act(b, 15, postAction('post.like', post.id), false)
  ];
  const snapshot = project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    transfer(ZERO_ADDRESS, bob.address, 1, 1, bobToken),
    post.record, ...steps.map((s) => s.record)
  ], { headers: socialHeaders });
  assert.deepEqual(snapshot.anchors.map((x) => x.reason), [
    null, null, 'DUPLICATE_ACTION', null, null, 'SELF_FOLLOW', 'INVALID_FOLLOW_TARGET',
    null, null, null, 'ACTION_NOT_ACTIVE', 'DUPLICATE_ACTION', null, 'INVALID_POST_TARGET'
  ]);
  assert.deepEqual(snapshot.anchors.filter((x) => x.admission === 'VALID_PENDING_FINALITY')
    .map((x) => x.kind), ['post.create', 'post.like', 'post.recaw', 'account.follow',
    'post.like', 'post.unlike', 'account.unfollow', 'post.delete']);
  // Bob's like and follow were withdrawn; Alice's own like and Bob's reCAW remain.
  assert.deepEqual(snapshot.likes.map((x) => [x.accountRef, x.postId]), [[socialRef(tokenId), post.id]]);
  assert.deepEqual(snapshot.recaws.map((x) => [x.accountRef, x.postId, x.eventCommitment]),
    [[socialRef(bobToken), post.id, steps[2].id]]);
  assert.deepEqual(snapshot.recaws[0].position, [5, 0, 0]);
  assert.deepEqual(snapshot.follows, []);
  assert.equal(snapshot.posts[0].deleted, true);
});

test('follow targets the NFT account and survives its transfer', async () => {
  const b = socialAccount(bob, bobToken);
  const follow = await act(b, 3, accountAction('account.follow', tokenId));
  const snapshot = project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    transfer(ZERO_ADDRESS, bob.address, 1, 1, bobToken),
    transfer(alice.address, bob.address, 2),
    follow.record
  ], { headers: socialHeaders });
  assert.equal(snapshot.anchors[0].admission, 'VALID_PENDING_FINALITY');
  assert.deepEqual(snapshot.follows.map((x) => [x.accountRef, x.target]),
    [[socialRef(bobToken), socialRef(tokenId)]]);
});

test('a reCAW can be withdrawn (IDGRAM extension) and made again', async () => {
  const a = socialAccount(alice, tokenId), b = socialAccount(bob, bobToken);
  const post = await act(a, 2, { kind: 'post.create', createdAt: 1001, text: 'ReCAW me', media: [], replyTo: null });
  const steps = [
    await act(b, 3, postAction('post.unrecaw', post.id), false),
    await act(b, 4, postAction('post.recaw', post.id)),
    await act(b, 5, postAction('post.unrecaw', post.id)),
    await act(b, 6, postAction('post.unrecaw', post.id), false),
    await act(b, 7, postAction('post.recaw', post.id)),
    await act(a, 8, { kind: 'post.delete', createdAt: 1200, target: getBytes(post.id) }),
    await act(b, 9, postAction('post.unrecaw', post.id))
  ];
  const project_ = (count) => project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    transfer(ZERO_ADDRESS, bob.address, 1, 1, bobToken),
    post.record, ...steps.slice(0, count).map((s) => s.record)
  ], { headers: socialHeaders });
  const beforeDelete = project_(5);
  assert.deepEqual(beforeDelete.anchors.map((x) => x.reason),
    [null, 'ACTION_NOT_ACTIVE', null, null, 'ACTION_NOT_ACTIVE', null]);
  // The second reCAW is a new event: it carries its own commitment and position.
  assert.deepEqual(beforeDelete.recaws.map((x) => [x.accountRef, x.postId, x.eventCommitment]),
    [[socialRef(bobToken), post.id, steps[4].id]]);
  const after = project_(steps.length);
  assert.deepEqual(after.anchors.slice(-2).map((x) => [x.kind, x.reason]),
    [['post.delete', null], ['post.unrecaw', null]]);
  assert.deepEqual(after.recaws, []);
});

test('a 42GRAM BBS Bad is kept apart from likes and can be withdrawn', async () => {
  const a = socialAccount(alice, tokenId), b = socialAccount(bob, bobToken);
  const post = await act(a, 2, { kind: 'post.create', createdAt: 1001, text: 'Bad me', media: [], replyTo: null });
  const steps = [
    await act(b, 3, postAction('post.unbad', post.id), false),
    await act(b, 4, postAction('post.bad', post.id)),
    await act(b, 5, postAction('post.bad', post.id), false),
    await act(b, 6, postAction('post.like', post.id)),
    await act(b, 7, postAction('post.unbad', post.id)),
    await act(b, 8, postAction('post.bad', post.id)),
    await act(a, 9, { kind: 'post.delete', createdAt: 1200, target: getBytes(post.id) }),
    await act(b, 10, postAction('post.bad', post.id), false)
  ];
  const project_ = (count) => project([
    transfer(ZERO_ADDRESS, alice.address, 1),
    transfer(ZERO_ADDRESS, bob.address, 1, 1, bobToken),
    post.record, ...steps.slice(0, count).map((s) => s.record)
  ], { headers: socialHeaders });
  const some = project_(4);
  assert.deepEqual(some.anchors.map((x) => x.reason), [null, 'ACTION_NOT_ACTIVE', null, 'DUPLICATE_ACTION', null]);
  // A Bad and a like of the same account live side by side.
  assert.deepEqual(some.bads.map((x) => [x.accountRef, x.postId]), [[socialRef(bobToken), post.id]]);
  assert.deepEqual(some.likes.map((x) => [x.accountRef, x.postId]), [[socialRef(bobToken), post.id]]);
  const after = project_(steps.length);
  assert.deepEqual(after.anchors.slice(-4).map((x) => [x.kind ?? null, x.reason]),
    [['post.unbad', null], ['post.bad', null], ['post.delete', null], [null, 'INVALID_POST_TARGET']]);
  assert.deepEqual(after.bads.map((x) => x.eventCommitment), [steps[5].id]);
});

test('a Bad pays as OTHER: no receiver, 1,000 CAW to the validator when there is no tip', () => {
  assert.equal(POST_ACTION_KINDS.includes('post.bad') && POST_ACTION_KINDS.includes('post.unbad'), true);
  assert.equal(ACTION_OF_KIND['post.bad'], 7);
  assert.equal(ACTION_OF_KIND['post.unbad'], 7);
  assert.deepEqual(priceOf(ACTION_OF_KIND['post.bad'], 0n), { cost: 0n, toDepositors: 0n, toReceiver: 0n, toValidator: 1000n });
});

test('social action bodies are strictly shaped', async () => {
  const a = socialAccount(alice, tokenId);
  const post = await act(a, 2, { kind: 'post.create', createdAt: 1001, text: 'x', media: [], replyTo: null });
  const bad = [
    { kind: 'post.like', createdAt: 1, target: getBytes(post.id), text: '' },
    { kind: 'post.recaw', createdAt: 1, target: getBytes(post.id).slice(1) },
    { kind: 'account.follow', createdAt: 1, targetContract: getBytes(nft).slice(1), targetTokenId: b32(tokenId) },
    { kind: 'account.unfollow', createdAt: 1, targetContract: getBytes(nft) },
    { kind: 'post.unrecaw', createdAt: 1, target: getBytes(post.id), text: '' },
    { kind: 'post.boost', createdAt: 1, target: getBytes(post.id) }
  ];
  const records = [];
  for (let i = 0; i < bad.length; i++) records.push((await act(a, 3 + i, bad[i], false)).record);
  const snapshot = project([transfer(ZERO_ADDRESS, alice.address, 1), post.record, ...records],
    { headers: socialHeaders });
  assert.deepEqual(snapshot.anchors.slice(1).map((x) => x.reason), [
    'INVALID_SCHEMA', 'INVALID_SCHEMA', 'INVALID_SCHEMA', 'INVALID_SCHEMA', 'INVALID_SCHEMA',
    'UNSUPPORTED_BODY_KIND'
  ]);
  assert.deepEqual([snapshot.likes, snapshot.recaws, snapshot.follows], [[], [], []]);
});

test('HTTP API exposes social tables, also for older snapshots', async () => {
  const handler = makeApiHandler({
    chainId: '31337', asOfBlockNumber: 3, asOfBlockHash: h(3), trustLevel: 'UNVERIFIED_RPC',
    finality: 'FINALITY_UNKNOWN', anchors: [], transfers: [], posts: []
  });
  const call = (path) => new Promise((resolve) => {
    const res = { writeHead(status) { this.status = status; }, end(body) { resolve({ status: this.status, body: JSON.parse(body) }); } };
    handler({ method: 'GET', url: path }, res);
  });
  for (const path of ['/v1/likes', '/v1/recaws', '/v1/follows', '/v1/bads']) {
    const result = await call(path);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.records, []);
  }
});

test('photo usage counts live and deleted posts that carry a CID', () => {
  const photo = '0x01551220' + 'ab'.repeat(32), other = '0x01701220' + 'cd'.repeat(32);
  const post = (id, deleted, ...cids) => ({ postId: h(id), deleted,
    media: cids.map((cidBytes) => ({ cidBytes, mime: 'image/png', sizeBytes: '10' })) });
  const snapshot = { posts: [post(1, false, photo), post(2, true, photo, other), post(3, true, other), post(4, false)],
    asOfBlockNumber: 9, asOfBlockHash: h(9), finality: 'FINALITY_UNKNOWN', trustLevel: 'UNVERIFIED_RPC' };
  assert.deepEqual(mediaUsage(snapshot, photo.toUpperCase().replace('0X', '0x')), { cidBytes: photo, livePosts: 1, deletedPosts: 1 });
  assert.deepEqual(mediaUsage(snapshot, other), { cidBytes: other, livePosts: 0, deletedPosts: 2 });
  let status, body;
  makeApiHandler(snapshot)({ method: 'GET', url: '/v1/media/' + other }, {
    writeHead(code) { status = code; }, end(text) { body = JSON.parse(text); } });
  assert.equal(status, 200);
  assert.deepEqual([body.livePosts, body.deletedPosts, body.asOfBlockNumber], [0, 2, 9]);
  makeApiHandler(snapshot)({ method: 'GET', url: '/v1/media/0x1234' }, {
    writeHead(code) { status = code; }, end() {} });
  assert.equal(status, 404);
});

test('peer check: a peer whose Indexer predates 👎 (no /v1/bads) is compared on the rest', async () => {
  const { fetchUntrustedPeerView, comparePeerWithLocal } = await import('../src/recovery.mjs');
  const status = { chainId: '421018', asOfBlockNumber: 10, asOfBlockHash: '0x' + 'ab'.repeat(32) };
  const tables = { '/v1/sync/anchors': [{ a: 1 }], '/v1/sync/transfers': [], '/v1/posts': [], '/v1/likes': [], '/v1/recaws': [], '/v1/follows': [] };
  const fetcher = (bads) => async (url) => {
    const path = new URL(url).pathname;
    if (path === '/v1/sync/status') return new Response(JSON.stringify(status));
    if (path === '/v1/bads' && bads === undefined) return new Response('{"error":"NOT_FOUND"}', { status: 404 });
    // A peer without posting keys (no bound-v3 anchor, or an older Indexer): not served, as node.mjs answers.
    if (path === '/v1/delegations') return new Response('{"error":"NOT_FOUND"}', { status: 404 });
    const records = path === '/v1/bads' ? bads : tables[path];
    if (!records) return new Response('{}', { status: 500 });
    return new Response(JSON.stringify({ ...status, records, nextCursor: null }));
  };
  const local = { chainId: '421018', asOfBlockNumber: 10, asOfBlockHash: status.asOfBlockHash, anchors: [{ a: 1 }], transfers: [], posts: [],
    likes: [], recaws: [], follows: [], bads: [{ b: 1 }], finality: 'FINALITY_UNKNOWN' };
  const peer = 'http://127.0.0.1:9999';
  const old = await fetchUntrustedPeerView(peer, { fetcher: fetcher(undefined) });
  assert.equal(old.bads, null);
  assert.equal(comparePeerWithLocal(old, local).status, 'PEER_MATCHES_INDEPENDENT_CHAIN_REPLAY');
  assert.equal(comparePeerWithLocal(await fetchUntrustedPeerView(peer, { fetcher: fetcher([{ b: 1 }]) }), local).status, 'PEER_MATCHES_INDEPENDENT_CHAIN_REPLAY');
  const wrong = await fetchUntrustedPeerView(peer, { fetcher: fetcher([]) });
  assert.throws(() => comparePeerWithLocal(wrong, local), /PEER_DIVERGENCE/);
  // Every other table must still be served.
  const noLikes = async (url) => (new URL(url).pathname === '/v1/likes' ? new Response('', { status: 404 }) : fetcher([])(url));
  await assert.rejects(fetchUntrustedPeerView(peer, { fetcher: noLikes }), /PEER_UNAVAILABLE/);
});
