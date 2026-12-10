// SPDX-License-Identifier: AGPL-3.0-or-later
import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { keccak256 } from 'ethers';
import { rejectKnownProxies } from './proxy-guard.mjs';
import { MEDIA_USAGE_PATH, mediaUsage } from './media-usage.mjs';
import {
  ANCHOR_TOPIC, TRANSFER_TOPIC, replay, VerificationError
} from './core.mjs';
import { anchorAbiVersion, createRpc, validateProfile } from './profile.mjs';

// Defined in profile.mjs (no Node-only modules, so the Cloudflare Indexer uses them too).
export { anchorAbiVersion, createRpc, validateProfile };

const hexNumber = (value) => '0x' + BigInt(value).toString(16);
const intNumber = (value) => Number(BigInt(value));
function bad(code, message) { throw new VerificationError(code, message); }
function equal(a, b) { return String(a).toLowerCase() === String(b).toLowerCase(); }
function isSameLog(a, b) {
  return equal(a.transactionHash, b.transactionHash) && equal(a.blockHash, b.blockHash) &&
    intNumber(a.logIndex) === intNumber(b.logIndex) && equal(a.address, b.address) &&
    equal(a.data, b.data) && a.topics.length === b.topics.length &&
    a.topics.every((t, i) => equal(t, b.topics[i]));
}

export async function scanNetwork(profile, rpc, upperBound = null) {
  validateProfile(profile);
  const id = await rpc('eth_chainId');
  if (BigInt(id) !== BigInt(profile.chainId)) bad('NETWORK_PROFILE_MISMATCH', 'chain ID');
  const genesis = await rpc('eth_getBlockByNumber', ['0x0', false]);
  if (!equal(genesis.hash, profile.genesisBlockHash)) bad('NETWORK_PROFILE_MISMATCH', 'genesis');
  for (const [address, expectedHash] of [
    [profile.anchorAddress, profile.anchorRuntimeCodeHash],
    ...profile.collections.map((c) => [c.address, c.runtimeCodeHash])
  ]) {
    const code = await rpc('eth_getCode', [address, 'latest']);
    if (code === '0x' || !equal(keccak256(code), expectedHash)) {
      bad('NETWORK_PROFILE_MISMATCH', 'deployed code hash mismatch at ' + address);
    }
  }
  // A proxy's runtime hash does not bind the code it delegates to. Until
  // historical implementation changes can be verified, reject EIP-1967
  // implementation proxies instead of treating the proxy hash as sufficient.
  async function rejectImplementationProxies() { await rejectKnownProxies(profile, rpc); }
  await rejectImplementationProxies();
  const observedHead = intNumber(await rpc('eth_blockNumber'));
  const end = upperBound === null ? observedHead - profile.confirmations : upperBound;
  if (!Number.isSafeInteger(end) || end > observedHead || end < 0) bad('INVALID_SCAN_HEIGHT');
  const start = Math.min(profile.anchorDeploymentBlock,
    ...profile.collections.map((c) => c.deploymentBlock));
  if (start > end || end - start + 1 > profile.maxBlockCount) {
    bad('SCAN_LIMIT_EXCEEDED', 'Widen maxBlockCount only after node resource review');
  }

  const headers = [], headerMap = new Map();
  let prior = start === 0 ? null : await rpc('eth_getBlockByNumber', [hexNumber(start - 1), false]);
  for (let number = start; number <= end; number++) {
    const h = await rpc('eth_getBlockByNumber', [hexNumber(number), false]);
    if (!h || intNumber(h.number) !== number || (prior && !equal(h.parentHash, prior.hash))) {
      bad('REORG_PENDING', 'Header continuity at block ' + number);
    }
    const decoded = {
      number, hash: h.hash, parentHash: h.parentHash, timestamp: intNumber(h.timestamp)
    };
    headers.push(decoded);
    headerMap.set(number, decoded);
    prior = h;
  }

  async function getLogs(address, topic, fromBlock) {
    const all = [];
    for (let block = fromBlock; block <= end; block += profile.chunkSize) {
      const last = Math.min(end, block + profile.chunkSize - 1);
      const logs = await rpc('eth_getLogs', [{
        address, fromBlock: hexNumber(block), toBlock: hexNumber(last), topics: [topic]
      }]);
      if (!Array.isArray(logs)) bad('SOURCE_UNAVAILABLE', 'eth_getLogs shape');
      for (const log of logs) {
        const num = intNumber(log.blockNumber);
        if (num < block || num > last || log.removed ||
            !headerMap.has(num) || !equal(headerMap.get(num).hash, log.blockHash) ||
            !equal(log.address, address) || !equal(log.topics?.[0], topic)) {
          bad('REORG_PENDING', 'Inconsistent eth_getLogs response');
        }
        all.push(log);
      }
    }
    return all;
  }

  const records = [];
  const receiptCache = new Map(), txCache = new Map();
  async function getReceipt(hash) {
    if (!receiptCache.has(hash)) receiptCache.set(hash, await rpc('eth_getTransactionReceipt', [hash]));
    return receiptCache.get(hash);
  }
  async function getTx(hash) {
    if (!txCache.has(hash)) txCache.set(hash, await rpc('eth_getTransactionByHash', [hash]));
    return txCache.get(hash);
  }
  async function proveReceiptLog(log) {
    const receipt = await getReceipt(log.transactionHash);
    if (!receipt || intNumber(receipt.status) !== 1 ||
        !equal(receipt.blockHash, log.blockHash) ||
        intNumber(receipt.transactionIndex) !== intNumber(log.transactionIndex) ||
        (receipt.logs || []).filter((entry) => isSameLog(entry, log)).length !== 1) {
      bad('SOURCE_UNAVAILABLE', 'Cannot corroborate exact canonical receipt log');
    }
    return receipt;
  }
  for (const collection of profile.collections) {
    const logs = await getLogs(collection.address, TRANSFER_TOPIC, collection.deploymentBlock);
    for (const log of logs) {
      await proveReceiptLog(log);
      records.push({
        kind: 'transfer', blockNumber: intNumber(log.blockNumber),
        transactionIndex: intNumber(log.transactionIndex), logIndex: intNumber(log.logIndex), log
      });
    }
  }
  const logEntries = await getLogs(profile.anchorAddress, ANCHOR_TOPIC, profile.anchorDeploymentBlock);
  for (const log of logEntries) {
    const receipt = await proveReceiptLog(log);
    const tx = await getTx(log.transactionHash);
    if (!tx || !equal(tx.blockHash, log.blockHash)) bad('SOURCE_UNAVAILABLE', 'Missing canonical tx input');
    records.push({
      kind: 'anchor', blockNumber: intNumber(log.blockNumber),
      transactionIndex: intNumber(log.transactionIndex), logIndex: intNumber(log.logIndex),
      log, receipt, tx
    });
  }

  // Refuse to commit results if the head changed at any point during the scan.
  const lastHeader = await rpc('eth_getBlockByNumber', [hexNumber(end), false]);
  if (!lastHeader || !equal(lastHeader.hash, headerMap.get(end).hash)) {
    bad('REORG_PENDING', 'The scanned canonical head changed');
  }
  await rejectImplementationProxies();
  const snapshot = replay({
    chainId: profile.chainId, anchorAddress: profile.anchorAddress, headers,
    records, trustedOrigins: profile.collections.map((c) => c.address),
    anchorVersion: profile.anchorVersion || 2, anchorFormat: profile.anchorFormat
  });
  snapshot.asOfBlockNumber = end;
  snapshot.asOfBlockHash = headerMap.get(end).hash;
  snapshot.observedHead = observedHead;
  snapshot.scanFrom = start;
  snapshot.protocolVersion = '0.1.0-draft.2';
  snapshot.anchorAbiVersion = anchorAbiVersion(profile);
  // 'confirmations' only removes the tip. It does not prove finality on Infinite Drive.
  // An explicit upper bound may request the tip for a separate write view.
  // Report the actual distance from the observed head, not the configured
  // read-view policy. Neither count proves finality.
  snapshot.confirmations = observedHead - end;
  snapshot.configuredConfirmations = profile.confirmations;
  snapshot.finality = 'FINALITY_UNKNOWN';
  snapshot.networkProfileId = [
    profile.chainId, profile.genesisBlockHash, profile.anchorAddress, profile.anchorRuntimeCodeHash
  ].join(':');
  return snapshot;
}

export async function saveSnapshotAtomic(filepath, snapshot) {
  await mkdir(dirname(filepath), { recursive: true });
  const tmp = filepath + '.' + process.pid + '.tmp';
  await writeFile(tmp, JSON.stringify(snapshot, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, filepath);
}

function reply(res, status, json) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff'
  });
  res.end(JSON.stringify(json));
}
// mediaUsage and MEDIA_USAGE_PATH live in media-usage.mjs (also used by the Indexer Worker).
export { MEDIA_USAGE_PATH, mediaUsage };
export function makeApiHandler(snapshot) {
  return (req, res) => {
    if (req.method !== 'GET') { reply(res, 405, { error: 'METHOD_NOT_ALLOWED' }); return; }
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/v1/sync/status') {
        reply(res, 200, {
          chainId: snapshot.chainId, asOfBlockNumber: snapshot.asOfBlockNumber,
          asOfBlockHash: snapshot.asOfBlockHash, observedHead: snapshot.observedHead,
          finality: snapshot.finality, trustLevel: snapshot.trustLevel,
          anchorAbiVersion: snapshot.anchorAbiVersion,
          anchors: snapshot.anchors.length, transfers: snapshot.transfers.length,
          validPendingFinality: snapshot.anchors.filter((a) => a.admission === 'VALID_PENDING_FINALITY').length,
          pending: snapshot.anchors.filter((a) => a.admission === 'PENDING_DEPENDENCY').length
        }); return;
      }
      const usage = MEDIA_USAGE_PATH.exec(url.pathname);
      if (usage) {
        reply(res, 200, {
          asOfBlockNumber: snapshot.asOfBlockNumber, asOfBlockHash: snapshot.asOfBlockHash,
          trustLevel: snapshot.trustLevel, finality: snapshot.finality,
          ...mediaUsage(snapshot, usage[1])
        }); return;
      }
      const table = {
        '/v1/sync/anchors': snapshot.anchors,
        '/v1/sync/transfers': snapshot.transfers,
        '/v1/posts': snapshot.posts,
        // Snapshots written before social actions existed have none.
        '/v1/likes': snapshot.likes || [],
        '/v1/recaws': snapshot.recaws || [],
        '/v1/follows': snapshot.follows || [],
        // 42GRAM BBS 👎 (docs/BBS.md); none in snapshots made before it.
        '/v1/bads': snapshot.bads || [],
        // Posting keys (bound-v3, docs/DELEGATION.md); none for other anchors.
        '/v1/delegations': snapshot.delegations || []
      }[url.pathname];
      if (!table) { reply(res, 404, { error: 'NOT_FOUND' }); return; }
      const limit = Number(url.searchParams.get('limit') || 100);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        reply(res, 400, { error: 'INVALID_LIMIT' }); return;
      }
      let offset = 0;
      if (url.searchParams.has('cursor')) {
        let cursor;
        try { cursor = JSON.parse(Buffer.from(url.searchParams.get('cursor'), 'base64url').toString()); }
        catch { reply(res, 400, { error: 'INVALID_CURSOR' }); return; }
        if (cursor.v !== 1 || cursor.path !== url.pathname ||
            cursor.asOfBlockHash !== snapshot.asOfBlockHash) {
          reply(res, 409, { error: 'CURSOR_REORGED' }); return;
        }
        if (!Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > table.length) {
          reply(res, 400, { error: 'INVALID_CURSOR' }); return;
        }
        offset = cursor.offset;
      }
      const next = offset + limit < table.length ? Buffer.from(JSON.stringify({
        v: 1, path: url.pathname, asOfBlockHash: snapshot.asOfBlockHash,
        offset: offset + limit
      })).toString('base64url') : null;
      reply(res, 200, {
        asOfBlockNumber: snapshot.asOfBlockNumber, asOfBlockHash: snapshot.asOfBlockHash,
        trustLevel: snapshot.trustLevel, finality: snapshot.finality,
        records: table.slice(offset, offset + limit), nextCursor: next
      });
    } catch (error) { reply(res, 500, { error: 'INTERNAL_ERROR' }); }
  };
}
export function serveSnapshot(snapshot, { host = '127.0.0.1', port = 8787 } = {}) {
  const server = createServer(makeApiHandler(snapshot));
  server.listen(port, host);
  return server;
}
export async function readSnapshot(filepath) {
  return JSON.parse(await readFile(filepath, 'utf8'));
}
