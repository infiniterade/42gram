// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * CIP-0003 experimental peer reconciliation and reorg recovery.
 *
 * Peer HTTP data is an untrusted hint only. A node ALWAYS re-scans its own RPC
 * and revalidates native chain receipts and transaction inputs before adopting a
 * changed history. Full cold replay avoids retaining orphaned dependencies.
 * NOT normative DAG-CBOR wire protocol or a finality implementation.
 */
import { scanNetwork } from './node.mjs';
import { VerificationError } from './core.mjs';

function fail(code, reason = '') {
  throw new VerificationError(code, reason);
}
const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
function height(n) {
  if ((typeof n !== 'number' && typeof n !== 'bigint') ||
      !Number.isSafeInteger(Number(n)) || Number(n) < 0) fail('INVALID_SNAPSHOT', 'height');
  return Number(n);
}
export function assertSnapshotProfile(profile, snapshot) {
  if (!snapshot || Number(snapshot.chainId) !== profile.chainId ||
      !eq(snapshot.anchorAddress, profile.anchorAddress) ||
      !eq(snapshot.networkProfileId, [
        profile.chainId, profile.genesisBlockHash,
        profile.anchorAddress, profile.anchorRuntimeCodeHash
      ].join(':'))) {
    fail('NETWORK_PROFILE_MISMATCH', 'Refuse checkpoint from another chain or Anchor');
  }
  height(snapshot.asOfBlockNumber);
  if (!/^0x[0-9a-f]{64}$/i.test(snapshot.asOfBlockHash || '')) {
    fail('INVALID_SNAPSHOT', 'Checkpoint hash');
  }
}
const hexHeight = (h) => '0x' + BigInt(h).toString(16);

/** Only returns a replacement snapshot if independently revalidated against RPC. */
export async function reconcileWithCanonicalChain(profile, rpc, previous, { upperBound = null } = {}) {
  let orphaned = false;
  let previouslyAhead = false;
  if (previous) {
    assertSnapshotProfile(profile, previous);
    const currentHead = Number(BigInt(await rpc('eth_blockNumber')));
    previouslyAhead = height(previous.asOfBlockNumber) > currentHead;
    if (!previouslyAhead) {
      const oldHeightNow = await rpc('eth_getBlockByNumber', [
        hexHeight(previous.asOfBlockNumber), false
      ]);
      orphaned = !oldHeightNow || !eq(oldHeightNow.hash, previous.asOfBlockHash);
    }
    if ((orphaned || previouslyAhead) &&
        !['FINALITY_UNKNOWN', 'REORG_PENDING', 'HEAD_OBSERVED'].includes(previous.finality)) {
      fail('FINALITY_VIOLATION', 'Previously finalized checkpoint changed; manual handling required');
    }
  }
  const next = await scanNetwork(profile, rpc, upperBound);
  if (previous && next.asOfBlockNumber < previous.asOfBlockNumber) previouslyAhead = true;
  const oldCheckpointChanged = Boolean(previous && (
    orphaned || previouslyAhead ||
    (next.asOfBlockNumber === previous.asOfBlockNumber &&
     !eq(next.asOfBlockHash, previous.asOfBlockHash))
  ));
  if (oldCheckpointChanged) {
    // Full canonical reindex is complete, no orphaned post/nonce/Transfer copied.
    return { status: 'REORG_REBUILT', next, oldCheckpointChanged: true };
  }
  return {
    status: previous ? 'CANONICAL_RESCANNED' : 'BOOTSTRAPPED',
    next, oldCheckpointChanged: false
  };
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable(value[k])]));
  }
  return value;
}
const sameData = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
function parseOrigin(url) {
  let parsed;
  try { parsed = new URL(url); } catch { fail('INVALID_PEER_URL'); }
  if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname) ||
      parsed.username || parsed.password || parsed.search || parsed.hash ||
      parsed.pathname !== '/') fail('INVALID_PEER_URL', 'Only local test peers supported');
  return parsed.origin;
}
async function readJSON(origin, path, fetcher, maxBytes, { missingOk = false } = {}) {
  const response = await fetcher(origin + path);
  // A table the peer does not serve at all (an older Indexer): null, when the caller allows it.
  if (missingOk && response.status === 404) return null;
  if (!response.ok) fail(response.status === 409 ? 'CURSOR_REORGED' : 'PEER_UNAVAILABLE');
  const raw = await response.text();
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) fail('PEER_RESPONSE_OVERSIZED');
  try { return JSON.parse(raw); } catch { fail('INVALID_PEER_RESPONSE'); }
}
async function peerPageAll(origin, name, expected, fetcher, maxPages, { missingOk = false } = {}) {
  const results = [];
  let cursor = null;
  const visited = new Set();
  for (let page = 0; page < maxPages; page++) {
    const path = name + '?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    // Only the first page may be missing (the table is not served); later pages must come.
    const data = await readJSON(origin, path, fetcher, 3_000_000, { missingOk: missingOk && page === 0 });
    if (data === null) return null;
    if (!eq(data.asOfBlockHash, expected.asOfBlockHash) ||
        Number(data.asOfBlockNumber) !== Number(expected.asOfBlockNumber)) {
      fail('PEER_FORK', 'Page changed checkpoint during peer read');
    }
    if (!Array.isArray(data.records) || data.records.length > 100 ||
        (data.nextCursor && typeof data.nextCursor !== 'string')) fail('INVALID_PEER_RESPONSE');
    results.push(...data.records);
    if (!data.nextCursor) return results;
    if (visited.has(data.nextCursor)) fail('INVALID_PEER_RESPONSE', 'Cursor loop');
    visited.add(data.nextCursor);
    cursor = data.nextCursor;
  }
  fail('PEER_PAGINATION_LIMIT');
}

/** Peer contents are hints, not canonical history. */
export async function fetchUntrustedPeerView(url, { fetcher = fetch, maxPages = 100 } = {}) {
  const origin = parseOrigin(url);
  if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 100) fail('INVALID_PEER_OPTION');
  const status = await readJSON(origin, '/v1/sync/status', fetcher, 100_000);
  if (!/^0x[0-9a-f]{64}$/i.test(status.asOfBlockHash || '') ||
      !Number.isSafeInteger(Number(status.asOfBlockNumber))) fail('INVALID_PEER_RESPONSE');
  const anchors = await peerPageAll(origin, '/v1/sync/anchors', status, fetcher, maxPages);
  const transfers = await peerPageAll(origin, '/v1/sync/transfers', status, fetcher, maxPages);
  const posts = await peerPageAll(origin, '/v1/posts', status, fetcher, maxPages);
  const likes = await peerPageAll(origin, '/v1/likes', status, fetcher, maxPages);
  const recaws = await peerPageAll(origin, '/v1/recaws', status, fetcher, maxPages);
  const follows = await peerPageAll(origin, '/v1/follows', status, fetcher, maxPages);
  // 42GRAM BBS 👎 (docs/BBS.md) came later: null from a peer whose Indexer predates it.
  const bads = await peerPageAll(origin, '/v1/bads', status, fetcher, maxPages, { missingOk: true });
  // Posting keys (bound-v3): null from a peer that predates them.
  const delegations = await peerPageAll(origin, '/v1/delegations', status, fetcher, maxPages, { missingOk: true });
  return { status, anchors, transfers, posts, likes, recaws, follows, bads, delegations };
}
/** Compare against locally verified chain replay. Never overwrite with peer data. */
export function comparePeerWithLocal(peer, local) {
  if (!local || peer.status.chainId !== local.chainId ||
      Number(peer.status.asOfBlockNumber) !== Number(local.asOfBlockNumber) ||
      !eq(peer.status.asOfBlockHash, local.asOfBlockHash)) {
    fail('PEER_FORK', 'Peer reports different height/block hash');
  }
  for (const name of ['anchors', 'transfers', 'posts', 'likes', 'recaws', 'follows', 'bads', 'delegations']) {
    // A peer that predates 👎 (no /v1/bads) is compared on the rest; its anchors still cover every 👎 event.
    if (name === 'bads' && peer.bads === null) continue;
    // Likewise posting keys (no /v1/delegations): only compared where both have them.
    if (name === 'delegations' && (peer.delegations === null || !local.delegations)) continue;
    if (!sameData(peer[name] || [], local[name] || [])) fail('PEER_DIVERGENCE', name);
  }
  return {
    status: 'PEER_MATCHES_INDEPENDENT_CHAIN_REPLAY',
    asOfBlockHash: local.asOfBlockHash, anchorCount: local.anchors.length,
    postCount: local.posts.length, finality: local.finality
  };
}
