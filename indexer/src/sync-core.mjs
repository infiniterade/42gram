// SPDX-License-Identifier: AGPL-3.0-or-later
// Reading the chain into a store, for the PC Indexer (node:sqlite, persistent-sync.mjs)
// and the Cloudflare Indexer (D1, d1-store.mjs). No Node-only modules here.
import { keccak256 } from 'ethers';
import { ANCHOR_TOPIC, DELEGATION_TOPICS, TRANSFER_TOPIC, replay, replayHeaderNumbers, VerificationError } from './core.mjs';
import { hasDelegation } from '../../shared/bound-envelope.mjs';
import { anchorAbiVersion, validateProfile } from './profile.mjs';
import { rejectKnownProxies } from './proxy-guard.mjs';

const num = v => {
  let n;
  try { n = Number(BigInt(v)); } catch { fail('SOURCE_UNAVAILABLE', 'invalid RPC quantity'); }
  if (!Number.isSafeInteger(n) || n < 0) fail('SOURCE_UNAVAILABLE', 'unsafe RPC quantity');
  return n;
};
const hex = v => '0x' + BigInt(v).toString(16);
const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const fail = (code, message = '') => { throw new VerificationError(code, message); };

function sameLog(a, b) {
  return eq(a.transactionHash, b.transactionHash) && eq(a.blockHash, b.blockHash) &&
    num(a.logIndex) === num(b.logIndex) && eq(a.address, b.address) && eq(a.data, b.data) &&
    Array.isArray(a.topics) && Array.isArray(b.topics) && a.topics.length === b.topics.length &&
    a.topics.every((v, i) => eq(v, b.topics[i]));
}

async function checkContracts(profile, rpc) {
  if (BigInt(await rpc('eth_chainId')) !== BigInt(profile.chainId)) fail('NETWORK_PROFILE_MISMATCH', 'chain ID');
  const genesis = await rpc('eth_getBlockByNumber', ['0x0', false]);
  if (!genesis || !eq(genesis.hash, profile.genesisBlockHash)) fail('NETWORK_PROFILE_MISMATCH', 'genesis');
  for (const [address, expected] of [[profile.anchorAddress, profile.anchorRuntimeCodeHash],
    ...profile.collections.map(c => [c.address, c.runtimeCodeHash])]) {
    const code = await rpc('eth_getCode', [address, 'latest']);
    if (typeof code !== 'string' || code === '0x' || !eq(keccak256(code), expected)) fail('NETWORK_PROFILE_MISMATCH', 'code hash');
  }
  await rejectProxies(profile, rpc);
}

async function rejectProxies(profile, rpc) {
  await rejectKnownProxies(profile, rpc);
}

// Bump when replay() output changes, so a stored snapshot from older code is
// never reused as current (see `reusable` below).
export const REPLAY_REVISION = 5; // 2 (2026-11-27): V4 anchored events carry anchoredAt (the block time)
// 3 (2026-12-01): posts may carry `space`, and 👎 (post.bad / post.unbad) is read into bads
// 4 (2026-12-02): every record may carry `client` (the app that wrote it); a post keeps it
// 5 (2026-12-02): bound-v3 posting keys: delegation logs, key-signed events, snapshot.delegations

/**
 * One sync step against a store (node:sqlite on a PC, D1 on Cloudflare). A
 * single invocation processes at most maxBlockCount new blocks. Every batch
 * commits its raw evidence and checkpoint atomically; a restart resumes there.
 * The stored database is trusted local state and is NOT an independent chain proof.
 *
 * store: assertProfile(profile), status(), setSyncing(), append(headers, records),
 * loadRecords(), loadHeaders(numbers), storedSnapshot(), recordsAfter(blockNumber),
 * publish(snapshot). Each may return a value or a promise.
 */
export async function syncWithStore(store, profile, rpc) {
  validateProfile(profile);
  await store.assertProfile(profile);
  if ((await store.status()).status === 'IMPORTING') fail('IMPORT_INCOMPLETE', 'discard or complete the import before syncing');
  await store.setSyncing(); // Never serve an older snapshot as current during recovery.
  await checkContracts(profile, rpc);
  const head = num(await rpc('eth_blockNumber'));
  const target = head - profile.confirmations;
  const first = Math.min(profile.anchorDeploymentBlock, ...profile.collections.map(c => c.deploymentBlock));
  if (!Number.isSafeInteger(head) || !Number.isSafeInteger(target) || target < first) fail('INVALID_SCAN_HEIGHT');
  let status = await store.status();
  let previous;
  if (status.checkpoint !== null) {
    if (status.checkpoint < first || status.checkpoint > target) fail('REORG_PENDING', 'stored checkpoint beyond selected head');
    previous = await rpc('eth_getBlockByNumber', [hex(status.checkpoint), false]);
    if (!previous || !eq(previous.hash, status.checkpointHash)) fail('REORG_PENDING', 'stored checkpoint changed');
  } else {
    previous = first === 0 ? null : await rpc('eth_getBlockByNumber', [hex(first - 1), false]);
    if (first !== 0 && (!previous || num(previous.number) !== first - 1)) fail('SOURCE_UNAVAILABLE', 'missing initial parent');
  }
  let start = status.checkpoint === null ? first : status.checkpoint + 1;
  const limit = Math.min(target, start + profile.maxBlockCount - 1);
  while (start <= limit) {
    const end = Math.min(limit, start + profile.chunkSize - 1);
    const headers = [], byNumber = new Map();
    // Optional bounded bulk transport; validation and the live end-of-batch
    // recheck below remain identical to the original single-request path.
    const prefetched = rpc.readHeaders ? await rpc.readHeaders(start, end) : null;
    if (rpc.readHeaders && (!Array.isArray(prefetched) || prefetched.length !== end - start + 1)) fail('SOURCE_UNAVAILABLE', 'incomplete header batch');
    for (let height = start; height <= end; height++) {
      const h = prefetched ? prefetched[height - start] : await rpc('eth_getBlockByNumber', [hex(height), false]);
      if (!h || !/^0x[0-9a-f]{64}$/i.test(h.hash || '') || !/^0x[0-9a-f]{64}$/i.test(h.parentHash || '') ||
          num(h.number) !== height || (previous && !eq(h.parentHash, previous.hash))) fail('REORG_PENDING', 'header continuity');
      const row = { number: height, hash: h.hash, parentHash: h.parentHash, timestamp: num(h.timestamp) };
      headers.push(row); byNumber.set(height, row); previous = h;
    }
    const receipts = new Map(), txs = new Map(), records = [];
    const sources = [...profile.collections.map(c => ({ address: c.address, topics: [TRANSFER_TOPIC], from: c.deploymentBlock, kind: 'transfer' })),
      { address: profile.anchorAddress, topics: [ANCHOR_TOPIC], from: profile.anchorDeploymentBlock, kind: 'anchor' },
      // bound-v3: the anchor's logs that set and revoke posting keys (docs/DELEGATION.md).
      ...(hasDelegation(profile.anchorVersion || 2, profile.anchorFormat)
        ? [{ address: profile.anchorAddress, topics: DELEGATION_TOPICS, from: profile.anchorDeploymentBlock, kind: 'delegation' }] : [])];
    for (const source of sources) {
      const from = Math.max(start, source.from);
      if (from > end) continue;
      const topic = source.topics.length === 1 ? source.topics[0] : [...source.topics];
      const logs = await rpc('eth_getLogs', [{ address: source.address, fromBlock: hex(from), toBlock: hex(end), topics: [topic] }]);
      if (!Array.isArray(logs)) fail('SOURCE_UNAVAILABLE', 'invalid log response');
      for (const log of logs) {
        const height = num(log.blockNumber), header = byNumber.get(height);
        if (height < from || height > end || log.removed || !header || !eq(header.hash, log.blockHash) ||
            !eq(log.address, source.address) || !source.topics.some((t) => eq(log.topics?.[0], t))) fail('REORG_PENDING', 'inconsistent logs');
        if (!receipts.has(log.transactionHash)) receipts.set(log.transactionHash, await rpc('eth_getTransactionReceipt', [log.transactionHash]));
        const receipt = receipts.get(log.transactionHash);
        if (!receipt || num(receipt.status) !== 1 || !eq(receipt.transactionHash, log.transactionHash) ||
            !eq(receipt.blockHash, log.blockHash) ||
            num(receipt.transactionIndex) !== num(log.transactionIndex) ||
            (receipt.logs || []).filter(entry => sameLog(entry, log)).length !== 1) fail('SOURCE_UNAVAILABLE', 'receipt mismatch');
        const record = { kind: source.kind, blockNumber: height, transactionIndex: num(log.transactionIndex), logIndex: num(log.logIndex), log };
        if (source.kind === 'anchor') {
          if (!txs.has(log.transactionHash)) txs.set(log.transactionHash, await rpc('eth_getTransactionByHash', [log.transactionHash]));
          record.tx = txs.get(log.transactionHash); record.receipt = receipt;
          if (!record.tx || !eq(record.tx.blockHash, log.blockHash)) fail('SOURCE_UNAVAILABLE', 'missing transaction');
        }
        records.push(record);
      }
    }
    const last = await rpc('eth_getBlockByNumber', [hex(end), false]);
    if (!last || !eq(last.hash, byNumber.get(end).hash)) fail('REORG_PENDING', 'batch head changed');
    await rejectProxies(profile, rpc);
    await store.append(headers, records);
    start = end + 1;
  }
  status = await store.status();
  if (status.checkpoint < target) return { status: 'SYNCING', checkpoint: status.checkpoint, target };
  const checkpoint = await rpc('eth_getBlockByNumber', [hex(target), false]);
  if (!checkpoint || !eq(checkpoint.hash, status.checkpointHash)) fail('REORG_PENDING', 'checkpoint changed before publication');
  await rejectProxies(profile, rpc);
  const current = { asOfBlockNumber: target, asOfBlockHash: status.checkpointHash, observedHead: head,
    confirmations: head - target, scannedBlocks: target - first + 1 };
  // Nothing new since the stored snapshot (same code, no records after it): the
  // replay would give the same answer, so only the block it is current at moves.
  const stored = await store.storedSnapshot();
  const reusable = stored && stored.replayRevision === REPLAY_REVISION && stored.scanFrom === first &&
    stored.anchorAbiVersion === anchorAbiVersion(profile) && Number.isSafeInteger(stored.asOfBlockNumber) &&
    stored.asOfBlockNumber <= target && (await store.recordsAfter(stored.asOfBlockNumber)) === 0;
  let snapshot;
  if (reusable) {
    const { publishedAtMs, ...rest } = stored;
    snapshot = { ...rest, ...current };
  } else {
    const records = await store.loadRecords();
    const anchorVersion = profile.anchorVersion || 2;
    // Only the headers replay() looks up (each record's block and the ownership
    // checkpoints signed in anchored events); the result is the same as with all.
    const headers = await store.loadHeaders(replayHeaderNumbers({
      chainId: profile.chainId, anchorAddress: profile.anchorAddress, records, anchorVersion, anchorFormat: profile.anchorFormat }));
    snapshot = replay({ chainId: profile.chainId, anchorAddress: profile.anchorAddress, headers, records,
      trustedOrigins: profile.collections.map(c => c.address), anchorVersion, anchorFormat: profile.anchorFormat });
    Object.assign(snapshot, current, {
      scanFrom: first, protocolVersion: '0.1.0-draft.2', anchorAbiVersion: anchorAbiVersion(profile),
      configuredConfirmations: profile.confirmations, finality: 'FINALITY_UNKNOWN',
      networkProfileId: [profile.chainId, profile.genesisBlockHash, profile.anchorAddress, profile.anchorRuntimeCodeHash].join(':'),
      replayRevision: REPLAY_REVISION });
  }
  await store.publish(snapshot);
  return { status: 'READY', checkpoint: target, target, posts: snapshot.posts.length };
}
