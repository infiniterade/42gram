// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * LOCAL DEVELOPMENT ONLY: read-only HTTP bridge between the browser and the
 * chain-derived Indexer. Recalculates a fresh snapshot on every state request.
 * No wallet keys, transaction submission, arbitrary RPC forwarding or CORS.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Interface } from 'ethers';
import { MEDIA_USAGE_PATH, createRpc, mediaUsage, scanNetwork, validateProfile } from './node.mjs';
import { reconcileWithCanonicalChain } from './recovery.mjs';

const hostname = '127.0.0.1';
const port = 8787;
const profilePath = process.env.CAWDBP_PROFILE ||
  fileURLToPath(new URL('../dev/network-profile.json', import.meta.url));
const rpcUrl = process.env.CAWDBP_RPC_URL || 'http://127.0.0.1:8545';
const url = new URL(rpcUrl);
if (url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.username || url.password) {
  throw new Error('Local SNS only allows the local development Anvil RPC.');
}
const profile = validateProfile(JSON.parse(await readFile(profilePath, 'utf8')));
if (profile.chainId !== 31337 || profile.collections.length !== 1) {
  throw new Error('Local SNS is restricted to Anvil chainId=31337 and one mock NFT collection.');
}
// The account the local UI writes as: #123 for the mock IIDP setup, or the
// first minted username for `npm run deploy:local:names`.
const localTokenId = profile.localTokenId ?? '123';
if (!/^\d{1,78}$/.test(String(localTokenId))) throw new Error('Invalid localTokenId in the network profile.');
// Display label for "@name@LABEL" handles on this test chain (e.g. "ID" when
// the local setup stands in for Infinite Drive). Display only.
const handleLabel = profile.handleLabel ?? null;
if (handleLabel !== null && !/^[A-Za-z0-9-]{1,16}$/.test(handleLabel)) throw new Error('Invalid handleLabel in the network profile.');
const avatarContract = profile.localAvatarContract ?? null;
if (avatarContract !== null && !/^0x[0-9a-fA-F]{40}$/.test(avatarContract)) throw new Error('Invalid localAvatarContract in the network profile.');
const rpc = createRpc(rpcUrl);
// caw.is usernames (CawNames.nameOf). A collection without nameOf (mock IIDP)
// simply has no names. Names never change once minted, so results are cached.
const namesInterface = new Interface(['function nameOf(uint256 tokenId) view returns (string)']);
const nameCache = new Map();
async function resolveNames(snapshot) {
  const names = {};
  for (const transfer of snapshot.transfers || []) {
    const ref = transfer.accountRef;
    if (!nameCache.has(ref)) {
      const [, , , collection, tokenId] = ref.split(':');
      let name = null;
      try {
        const data = namesInterface.encodeFunctionData('nameOf', [BigInt(tokenId)]);
        const raw = await rpc('eth_call', [{ to: collection, data }, 'latest']);
        const decoded = namesInterface.decodeFunctionResult('nameOf', raw)[0];
        if (/^[a-z0-9]{1,255}$/.test(decoded)) name = decoded;
      } catch { /* not a username collection */ }
      nameCache.set(ref, name);
    }
    if (nameCache.get(ref)) names[ref] = nameCache.get(ref);
  }
  return names;
}
let current = null;
let inFlight = null;
const snapshot = async () => {
  if (!inFlight) {
    inFlight = (async () => {
      // The local write UI needs a complete tip view, even when the profile's
      // separate read view intentionally lags for confirmation depth.
      const writeHeight = Number(BigInt(await rpc('eth_blockNumber')));
      const checked = await reconcileWithCanonicalChain(profile, rpc, current, { upperBound: writeHeight });
      current = checked.next;
      return current;
    })().finally(() => { inFlight = null; });
  }
  return inFlight;
};
function respond(res, status, value) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'access-control-allow-origin': 'http://127.0.0.1:5173',
    'vary': 'Origin'
  });
  res.end(JSON.stringify(value));
}
const server = createServer(async (req, res) => {
  const requestOrigin = req.headers.origin;
  if (requestOrigin && !['http://127.0.0.1:5173', 'http://localhost:5173'].includes(requestOrigin)) {
    respond(res, 403, { error: 'ORIGIN_DENIED' }); return;
  }
  const path = new URL(req.url || '/', 'http://127.0.0.1').pathname;
  // Which posts carry a photo: asked by the local profile Worker before it
  // removes the photo of a deleted post.
  const usage = req.method === 'GET' && MEDIA_USAGE_PATH.exec(path);
  if (usage) {
    try {
      const head = await snapshot();
      respond(res, 200, { asOfBlockNumber: head.asOfBlockNumber, asOfBlockHash: head.asOfBlockHash,
        trustLevel: head.trustLevel, finality: head.finality, ...mediaUsage(head, usage[1]) });
    } catch (error) {
      respond(res, 503, { error: error.code || 'INDEXER_UNAVAILABLE' });
    }
    return;
  }
  if (req.method !== 'GET' || path !== '/v1/local/state') {
    respond(res, 404, { error: 'NOT_FOUND' }); return;
  }
  try {
    const head = await snapshot();
    respond(res, 200, {
      mode: 'LOCAL_ONLY', profile: {
        chainId: profile.chainId,
        anchorAddress: profile.anchorAddress,
        nftContract: profile.collections[0].address,
        testTokenId: String(localTokenId),
        handleLabel,
        avatarContract,
        rpcUrl: url.origin
      }, snapshot: head, names: await resolveNames(head)
    });
  } catch (error) {
    respond(res, 503, { error: error.code || 'INDEXER_UNAVAILABLE',
      message: String(error.message || error).slice(0, 300) });
  }
});
server.listen(port, hostname, () => {
  console.log('Local CAWDBP read-only Indexer bridge: http://' + hostname + ':' + port);
  console.log('Chain 31337 only; endpoints /v1/local/state and /v1/media/<cid bytes>; no private keys or signing');
});
