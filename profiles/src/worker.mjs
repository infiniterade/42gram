// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * IDGRAM shared profiles — Cloudflare Worker + D1 (SNS layer, not CAWDBProtocol).
 *
 * GET  /v1/profiles?accounts=<ref>,<ref>  public read, verified against the chain
 * PUT  /v1/profiles                        write, EIP-712 signed by the account owner (or by its posting key: below)
 * POST /v1/media, GET /v1/media/<cid>      post images (see media.mjs)
 * POST /v1/media/release                   remove photos of deleted posts
 * GET  /v1/nfts?owner=<address>            NFTs that wallet owns and that can be an icon
 * GET  /v1/nft-image/<contract>/<tokenId>  that NFT's image, relayed (the pages only
 *                                          load images from their own origin)
 * GET  /v1/blocks                          every block list, applied only while its signer owns the account
 * PUT  /v1/blocks                          an account's block list, EIP-712 signed by its owner (42GRAM screen
 *                                          feature: the screen hides by it; nothing on the chain changes)
 * GET  /v1/pins                            every pin list (up to 2 pinned posts), applied only while its signer owns the account
 * PUT  /v1/pins                            an account's pinned posts, EIP-712 signed by its owner (42GRAM screen feature)
 *
 * The icon is either an image uploaded through POST /v1/media (stored here,
 * named by its CID) or an NFT on the same chain.
 * Dressed avatars (DRESSED_AVATAR_CONTRACTS, e.g. 42gAvatarMaker): the picture
 * changes as items are put on and taken off, so it is never copied. Only the
 * contract and token ID are kept; the picture is read from dressedTokenURI
 * each time it is shown (GET /v1/nft-image, cached for a few minutes).
 * Every read re-checks on-chain ownership: a profile is shown only while its
 * signer still owns the account NFT (a sold name starts empty for the new
 * owner), and an NFT avatar only while that same wallet still owns the NFT.
 * Posting keys (2026-12-06): a profile, block list or pin list may also be signed by a key the
 * owner gave 「プロフィール・固定・ブロック」 (profile-schema.mjs PROFILE_KEY_BIT). It still names
 * the owner; on each write the key is read from the chain (ANCHOR_ADDRESS: delegationOf, the
 * name's delegateEpoch and transferRevision) and must be live with that bit. Without
 * ANCHOR_ADDRESS only the owner's own signature is taken. Reads are the same either way.
 * The Worker holds no keys and never sends transactions.
 */
import { Interface, getAddress } from 'ethers';
import {
  PROFILE_LIMITS, avatarKind, blockListSigner, coversProfile, normalizeBlockList, normalizePinList, normalizeProfile,
  parseProfileAccount, pinListSigner, profileSigner, safeImageUrl
} from '../../web/src/profile-schema.mjs';
import { MEDIA_FREE_SQL, MediaError, RELEASE_HOLD_SECONDS, checkMediaCid, clientKey, limitRequests, mediaMode, releaseMedia, serveMedia, uploadMedia } from './media.mjs';

const MAX_BODY_BYTES = 4096;
// A block list of up to 500 accounts (about 70 bytes each).
const MAX_BLOCKS_BODY_BYTES = 49152;
const BLOCKS_BODY_KEYS = ['account', 'blocked', 'owner', 'signature', 'updatedAt'];
const MAX_PINS_BODY_BYTES = 4096;
const PINS_BODY_KEYS = ['account', 'owner', 'pinned', 'signature', 'updatedAt'];
// Block lists read at once (GET /v1/blocks); each is re-checked against the chain.
const MAX_BLOCK_LISTS = 5000;
const MAX_ACCOUNTS_PER_READ = 25;
const MIN_WRITE_INTERVAL_SECONDS = 10;
const MAX_METADATA_BYTES = 65536;
const BODY_KEYS = ['account', 'owner', 'name', 'bio', 'avatar', 'header', 'updatedAt', 'signature'].sort();
// ERC-721 and ERC-20 share this event; ERC-721 indexes the token ID (4 topics).
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const MAX_NFT_CANDIDATES = 200;
const MAX_NFT_RESULTS = 100;
const MAX_METADATA_FETCHES = 16;
const DEFAULT_NFT_LISTS_PER_HOUR = 30;
// Pages of the explorer's NFT list to read (Blockscout pages hold 50).
const MAX_EXPLORER_PAGES = 4;
// eth_call requests sent together in one JSON-RPC batch.
const RPC_BATCH = 100;
const MAX_RELAY_BYTES = 5242880;
const DEFAULT_NFT_IMAGES_PER_HOUR = 600;
// Profile, pin and block writes from one client in an hour (PROFILE_WRITES_PER_HOUR). Each write that gets this
// far reads the chain (the account's owner, and a posting key's permission) before anything is stored.
const DEFAULT_WRITES_PER_HOUR = 60;
const NFT_IMAGE_PATH = /^\/v1\/nft-image\/(0x[0-9a-f]{40})\/(\d{1,78})$/;
const erc721 = new Interface([
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)'
]);
// Avatar contracts whose tokenURI shows the bare figure and dressedTokenURI the
// figure with the items it wears (42gAvatarMaker): data:application/json;base64
// metadata whose image is the dressed SVG.
const dressedAbi = new Interface(['function dressedTokenURI(uint256 tokenId) view returns (string)']);
// The dressed metadata is on chain and can be large (an SVG with its items).
const MAX_DRESSED_URI_CHARS = 8388608;
// How long a dressed picture is kept (edge cache and browsers) before it is read again.
const DRESSED_CACHE_SECONDS = 60; // 1 minute (2026-12-09, the owner: a changed background took up to 5 minutes to show)

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const reject = (status, code) => { throw new HttpError(status, code); };

export function readConfig(env) {
  let chainId, rpcUrl, collections;
  try {
    chainId = BigInt(env.CHAIN_ID);
    rpcUrl = new URL(env.RPC_URL);
    collections = String(env.ACCOUNT_COLLECTIONS).split(',').map((value) => getAddress(value.trim()).toLowerCase());
  } catch { reject(500, 'INVALID_CONFIG'); }
  // Plain http only for a local development chain.
  const localHttp = rpcUrl.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(rpcUrl.hostname);
  if (chainId <= 0n || !collections.length || !(rpcUrl.protocol === 'https:' || localHttp)) {
    reject(500, 'INVALID_CONFIG');
  }
  const origins = String(env.ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean);
  const gateway = env.IPFS_GATEWAY || 'https://ipfs.io/ipfs/';
  // More IPFS gateways, tried in turn when one refuses (some refuse requests from
  // Cloudflare Workers). IPFS_EXTRA_GATEWAYS: comma-separated; "" for none.
  const extra = env.IPFS_EXTRA_GATEWAYS === undefined ? DEFAULT_EXTRA_GATEWAYS
    : String(env.IPFS_EXTRA_GATEWAYS).split(',').map((value) => value.trim()).filter(Boolean);
  const gateways = [...new Set([gateway, ...extra])];
  if (!gateways.every((value) => /^https:\/\/[^\s,]+\/$/.test(value))) reject(500, 'INVALID_CONFIG');
  // NFT_EXPLORER_API: a Blockscout explorer of the same chain, asked which NFTs a
  // wallet holds (a long eth_getLogs scan is refused by many RPCs). What it
  // says is only a list of candidates: ownership is still read from the chain.
  let explorer = null;
  if (env.NFT_EXPLORER_API) {
    try { explorer = new URL(env.NFT_EXPLORER_API); } catch { reject(500, 'INVALID_CONFIG'); }
    const localExplorer = explorer.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(explorer.hostname);
    if (!(explorer.protocol === 'https:' || localExplorer) || explorer.search || explorer.hash || explorer.username) {
      reject(500, 'INVALID_CONFIG');
    }
    explorer = explorer.href.replace(/\/+$/, '');
  }
  // DRESSED_AVATAR_CONTRACTS: comma-separated avatar contracts read through
  // dressedTokenURI (42gAvatarMaker); "" or unset for none.
  let dressed = [];
  try {
    dressed = String(env.DRESSED_AVATAR_CONTRACTS || '').split(',').map((value) => value.trim()).filter(Boolean)
      .map((value) => getAddress(value).toLowerCase());
  } catch { reject(500, 'INVALID_CONFIG'); }
  // ANCHOR_ADDRESS: the bound-v3 Anchor whose posting keys may sign (unset: the owner only).
  let anchor = null;
  if (env.ANCHOR_ADDRESS) {
    try { anchor = getAddress(String(env.ANCHOR_ADDRESS).trim()).toLowerCase(); } catch { reject(500, 'INVALID_CONFIG'); }
  }
  return { chainId, rpcUrl: rpcUrl.href, collections, origins, gateway, gateways, explorer, dressed, anchor };
}

const keysAbi = new Interface([
  'function delegationOf(address collection,uint256 tokenId,address key) view returns (uint64 transferRevision,uint64 expiresAt,uint64 dailyCap,uint32 epoch,uint32 scope,uint64 day,uint64 spent)',
  'function delegateEpoch(address collection,uint256 tokenId) view returns (uint32)',
  'function transferRevision(uint256 tokenId) view returns (uint64)'
]);
/**
 * True when `key` may sign for the account now: the owner set it on the Anchor and it is live
 * (the name's transfer revision and key epoch it was set under, not past its time) with
 * 「プロフィール・固定・ブロック」 in its scope. Read from the chain on every write.
 */
async function keyMaySign(config, account, key) {
  if (!config.anchor) return false;
  const calls = [
    { to: config.anchor, data: keysAbi.encodeFunctionData('delegationOf', [account.collection, account.tokenId, key]) },
    { to: config.anchor, data: keysAbi.encodeFunctionData('delegateEpoch', [account.collection, account.tokenId]) },
    { to: account.collection, data: keysAbi.encodeFunctionData('transferRevision', [account.tokenId]) }
  ];
  const [d, e, r] = await ethCalls(config, calls);
  if (!d || !e || !r) reject(503, 'RPC_UNAVAILABLE');
  let delegation, epoch, revision;
  try {
    delegation = keysAbi.decodeFunctionResult('delegationOf', d);
    [epoch] = keysAbi.decodeFunctionResult('delegateEpoch', e);
    [revision] = keysAbi.decodeFunctionResult('transferRevision', r);
  } catch { reject(503, 'RPC_UNAVAILABLE'); }
  const [transferRevision, expiresAt, , keyEpoch, scope] = delegation;
  const now = BigInt(Math.floor(Date.now() / 1000));
  return expiresAt !== 0n && now <= expiresAt && transferRevision === revision && BigInt(keyEpoch) === BigInt(epoch) && coversProfile(scope);
}
/**
 * The owner signed, or a key the owner let sign this. Without ANCHOR_ADDRESS anyone else's
 * signature is INVALID_SIGNATURE, as before keys; with it, a key the chain does not allow now
 * (or any other address) is KEY_NOT_ALLOWED.
 */
async function requireSigner(config, account, fields, signer) {
  if (signer === fields.owner) return;
  if (!config.anchor) reject(401, 'INVALID_SIGNATURE');
  if (!(await keyMaySign(config, account, signer))) reject(403, 'KEY_NOT_ALLOWED');
}

/** One JSON-RPC batch (a single subrequest) of eth_call; null for any failed call. */
/** Counts this write for its client (before the chain is read); TOO_MANY_WRITES (429) over the hourly limit. */
async function limitWrites(request, env, now) {
  await env.DB.batch(await limitRequests(env, await clientKey(request), 'write',
    Number(env.PROFILE_WRITES_PER_HOUR || DEFAULT_WRITES_PER_HOUR), now, 'TOO_MANY_WRITES'));
}
async function ethCalls(config, calls) {
  if (!calls.length) return [];
  if (calls.length > RPC_BATCH) {
    const parts = [];
    for (let i = 0; i < calls.length; i += RPC_BATCH) parts.push(await ethCalls(config, calls.slice(i, i + RPC_BATCH)));
    return parts.flat();
  }
  let response;
  try {
    response = await fetch(config.rpcUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(calls.map((call, id) => ({
        jsonrpc: '2.0', id, method: 'eth_call', params: [{ to: call.to, data: call.data }, 'latest']
      }))),
      signal: AbortSignal.timeout(8000)
    });
  } catch { reject(503, 'RPC_UNAVAILABLE'); }
  let results;
  try { results = await response.json(); } catch { reject(503, 'RPC_UNAVAILABLE'); }
  if (!response.ok || !Array.isArray(results)) reject(503, 'RPC_UNAVAILABLE');
  const byId = new Map(results.map((item) => [item?.id, item]));
  return calls.map((_, id) => {
    const item = byId.get(id);
    return item && !item.error && typeof item.result === 'string' ? item.result : null;
  });
}
const ownerOfCall = (contract, tokenId) => ({ to: contract, data: erc721.encodeFunctionData('ownerOf', [tokenId]) });
function decodeOwner(raw) {
  try { return getAddress(erc721.decodeFunctionResult('ownerOf', raw)[0]); } catch { return null; }
}

const IPFS_CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,100})$/;
/** Public gateways tried after IPFS_GATEWAY (the explorer of 42 Chain reads NFT images through Filebase's). */
const DEFAULT_EXTRA_GATEWAYS = ['https://ipfs.filebase.io/ipfs/', 'https://dweb.link/ipfs/'];
/**
 * The same file through our own IPFS gateway when `url` is an IPFS gateway URL
 * on another host (https://<host>/ipfs/<cid>/… or https://<cid>.ipfs.<host>/…).
 * NFTs often name a gateway that has since closed (or that refuses servers);
 * the content is the same on any gateway. Anything else is returned as it is.
 */
export function throughGateway(url, gateway) {
  let parsed;
  try { parsed = new URL(url); } catch { return url; }
  if (parsed.protocol !== 'https:' || url.startsWith(gateway)) return url;
  const path = /^\/ipfs\/([^/]+)(\/.*)?$/.exec(parsed.pathname);
  if (path && IPFS_CID.test(path[1])) return gateway + path[1] + (path[2] || '');
  const sub = /^([a-z2-7]{50,100})\.ipfs\./.exec(parsed.hostname);
  if (sub && IPFS_CID.test(sub[1])) return gateway + sub[1] + (parsed.pathname === '/' ? '' : parsed.pathname);
  return url;
}
// Some hosts refuse requests that do not say who is asking.
const USER_AGENT = 'IDGRAM-profile-worker/1';
/**
 * GET through our gateways in turn (for IPFS URLs), then from the URL itself;
 * `read` turns an OK answer into the value wanted, or null to try the next one.
 */
async function fetchFirst(url, gateways, accept, timeout, read) {
  for (const target of [...new Set([...gateways.map((gateway) => throughGateway(url, gateway)), url])]) {
    try {
      const response = await fetch(target, { headers: { accept, 'user-agent': USER_AGENT }, redirect: 'follow',
        signal: AbortSignal.timeout(timeout) });
      const value = response.ok ? await read(response) : null;
      if (value) return value;
    } catch { /* try the next one */ }
  }
  return null;
}
function fetchMetadata(url, gateways) {
  return fetchFirst(url, gateways, 'application/json', 6000, async (response) => {
    const text = await response.text();
    if (text.length > MAX_METADATA_BYTES) return null;
    try { return JSON.parse(text); } catch { return null; }
  });
}
function decodeBase64Utf8(value) {
  const binary = atob(value);
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}
const tokenUriCall = (contract, tokenId) => ({ to: contract, data: erc721.encodeFunctionData('tokenURI', [tokenId]) });
function decodeTokenUri(raw) {
  if (!raw) return null;
  let uri;
  try { uri = erc721.decodeFunctionResult('tokenURI', raw)[0]; } catch { return null; }
  return typeof uri === 'string' && uri.length <= MAX_METADATA_BYTES * 2 ? uri : null;
}
/** Metadata of a tokenURI: inline data: JSON, or fetched from https / IPFS (when `fetchAllowed`). */
async function metadataFromUri(config, uri, fetchAllowed = true) {
  let metadata = null;
  try {
    if (uri.startsWith('data:application/json;base64,')) {
      metadata = JSON.parse(decodeBase64Utf8(uri.slice('data:application/json;base64,'.length)));
    } else if (uri.startsWith('data:application/json,')) {
      metadata = JSON.parse(decodeURIComponent(uri.slice('data:application/json,'.length)));
    } else if (fetchAllowed) {
      const url = uri.startsWith('ipfs://') ? safeImageUrl(uri, config.gateway) : safeImageUrl(uri);
      if (url && !url.startsWith('data:')) metadata = await fetchMetadata(url, config.gateways);
    }
  } catch { return null; }
  return metadata && typeof metadata === 'object' ? metadata : null;
}
const isRemote = (uri) => !uri.startsWith('data:');
/**
 * The metadata the explorer (NFT_EXPLORER_API) already read for one token: the
 * same copy the icon picker lists. Null when there is no explorer or no copy.
 */
async function explorerMetadata(config, contract, tokenId) {
  if (!config.explorer) return null;
  try {
    const response = await fetch(config.explorer + '/api/v2/tokens/' + getAddress(contract) + '/instances/' + tokenId.toString(),
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    const text = response.ok ? await response.text() : '';
    if (!text || text.length > 2097152) return null;
    const metadata = JSON.parse(text)?.metadata;
    return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : null;
  } catch { return null; }
}
export const isDressed = (config, contract) => (config.dressed || []).includes(String(contract).toLowerCase());
const dressedCall = (contract, tokenId) => ({ to: contract, data: dressedAbi.encodeFunctionData('dressedTokenURI', [tokenId]) });
/** The image field of the dressed metadata (dressedTokenURI), as written there, or null. */
async function readDressedImage(config, contract, tokenId) {
  const [raw] = await ethCalls(config, [dressedCall(contract, tokenId)]);
  if (!raw) return null;
  let uri;
  try { uri = dressedAbi.decodeFunctionResult('dressedTokenURI', raw)[0]; } catch { return null; }
  if (typeof uri !== 'string' || uri.length > MAX_DRESSED_URI_CHARS) return null;
  const metadata = await metadataFromUri(config, uri, false); // inline data: JSON only
  const image = metadata && (metadata.image ?? metadata.image_url);
  return typeof image === 'string' ? image.trim() : null;
}
const INLINE_IMAGE = /^data:image\/(svg\+xml|png|jpeg|gif|webp)((?:;[\w=.+-]+)*?)(;base64)?,(.*)$/s;
/** A data:image picture decoded to bytes ({ bytes, type }), within the relay limit; null otherwise. */
export function inlineImage(image) {
  const hit = typeof image === 'string' && INLINE_IMAGE.exec(image);
  if (!hit) return null;
  const type = 'image/' + hit[1];
  let bytes;
  try {
    if (hit[3]) {
      if (!/^[A-Za-z0-9+/=\s]*$/.test(hit[4])) return null;
      const binary = atob(hit[4].replace(/\s+/g, ''));
      bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(hit[4]));
    }
  } catch { return null; }
  if (!bytes.length || bytes.length > MAX_RELAY_BYTES) return null;
  if (type === 'image/svg+xml') {
    const head = new TextDecoder().decode(bytes.slice(0, 512)).replace(/^\uFEFF/, '').trimStart();
    return /^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head) ? { bytes, type } : null;
  }
  return relayImageType(bytes) === type ? { bytes, type } : null;
}
/**
 * The dressed picture now: { bytes, type } for an inline image, { url } for an
 * https / IPFS one (fetched by the relay), or null.
 */
export async function dressedPicture(config, contract, tokenId) {
  const image = await readDressedImage(config, contract, tokenId);
  if (!image) return null;
  if (image.startsWith('data:')) return inlineImage(image);
  const url = safeImageUrl(image, config.gateway);
  return url ? { url } : null;
}

/**
 * tokenURI -> metadata -> vetted image URL; when the metadata cannot be read here
 * (its host refuses servers), the explorer's copy of it. Null when anything is
 * missing or unsafe.
 */
export async function resolveAvatarImage(config, contract, tokenId) {
  const [raw] = await ethCalls(config, [tokenUriCall(contract, tokenId)]);
  const uri = decodeTokenUri(raw);
  const metadata = uri && await metadataFromUri(config, uri);
  const image = metadata && safeImageUrl(metadata.image ?? metadata.image_url, config.gateway);
  if (image) return image;
  const copy = await explorerMetadata(config, contract, tokenId);
  return copy ? safeImageUrl(copy.image ?? copy.image_url, config.gateway) : null;
}

async function rpcRequest(config, method, params) {
  let response;
  try {
    response = await fetch(config.rpcUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10000)
    });
  } catch { return null; }
  const body = await response.json().catch(() => null);
  return response.ok && body && !body.error ? body.result : null;
}
const cleanName = (value, fallback) => {
  if (typeof value !== 'string') return fallback;
  const text = value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim();
  return text ? [...text].slice(0, 80).join('') : fallback;
};
/** Candidates from the ERC-721 Transfer events to that wallet, newest first; null when the RPC refuses the scan. */
async function logCandidates(env, config, owner) {
  let fromBlock = '0x0';
  try { if (env.NFT_SCAN_FROM_BLOCK) fromBlock = '0x' + BigInt(env.NFT_SCAN_FROM_BLOCK).toString(16); }
  catch { reject(500, 'INVALID_CONFIG'); }
  const logs = await rpcRequest(config, 'eth_getLogs', [{
    fromBlock, toBlock: 'latest', topics: [TRANSFER_TOPIC, null, '0x' + owner.slice(2).toLowerCase().padStart(64, '0')]
  }]);
  if (!Array.isArray(logs)) return null;
  const order = (log) => [Number(BigInt(log.blockNumber || 0)), Number(BigInt(log.logIndex || 0))];
  const list = [];
  for (const log of logs.filter((log) => Array.isArray(log.topics) && log.topics.length === 4)
    .sort((a, b) => { const [x, y] = [order(a), order(b)]; return y[0] - x[0] || y[1] - x[1]; })) {
    let contract, tokenId;
    try { contract = getAddress(log.address); tokenId = BigInt(log.topics[3]); } catch { continue; }
    list.push({ contract, tokenId, metadata: null });
  }
  return { list, more: false };
}
const PAGE_KEY = /^[a-z_]{1,40}$/;
/**
 * Candidates from the explorer (Blockscout API v2: the ERC-721 tokens it
 * lists for that wallet, with the metadata it already read); null when it
 * cannot be read.
 */
async function explorerCandidates(config, owner) {
  const list = [];
  let next = null, more = false;
  for (let page = 0; page < MAX_EXPLORER_PAGES; page += 1) {
    const url = new URL(config.explorer + '/api/v2/addresses/' + owner + '/nft');
    url.searchParams.set('type', 'ERC-721');
    if (next) for (const [key, value] of Object.entries(next)) url.searchParams.set(key, String(value));
    let body = null;
    try {
      const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      const text = response.ok ? await response.text() : '';
      if (text.length <= 2097152) body = JSON.parse(text);
    } catch { body = null; }
    if (!body || !Array.isArray(body.items)) return page ? { list, more: true } : null;
    for (const item of body.items) {
      const id = String(item?.id ?? '');
      let contract;
      try { contract = getAddress(item?.token?.address_hash ?? item?.token?.address); } catch { continue; }
      if (!/^\d{1,78}$/.test(id) || BigInt(id) >= 1n << 256n) continue;
      const metadata = item.metadata && typeof item.metadata === 'object' && !Array.isArray(item.metadata) ? item.metadata : null;
      list.push({ contract, tokenId: BigInt(id), metadata });
    }
    next = body.next_page_params;
    const usable = next && typeof next === 'object' && !Array.isArray(next) && Object.entries(next).every(([key, value]) =>
      PAGE_KEY.test(key) && (typeof value === 'number' || (typeof value === 'string' && value.length <= 100)));
    if (!usable) { next = null; break; }
    if (list.length >= MAX_NFT_CANDIDATES) break;
  }
  if (next) more = true;
  return { list, more };
}
/**
 * The NFTs a wallet owns on this chain that can be its icon. Candidates come
 * from the explorer (NFT_EXPLORER_API) when one is set, otherwise from the
 * ERC-721 Transfer events to that wallet. Each is kept only while ownerOf
 * still says so, and only with an image that passes the same check as saving
 * a profile. At most 100, name NFTs first.
 */
async function listNfts(request, env, config) {
  const url = new URL(request.url);
  let owner;
  try { owner = getAddress(url.searchParams.get('owner') || ''); } catch { reject(400, 'INVALID_OWNER'); }
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch(await limitRequests(env, await clientKey(request), 'nfts',
    Number(env.NFT_LISTS_PER_HOUR || DEFAULT_NFT_LISTS_PER_HOUR), now, 'TOO_MANY_REQUESTS'));
  const found = (config.explorer && await explorerCandidates(config, owner)) || await logCandidates(env, config, owner);
  if (!found) reject(503, 'NFT_SCAN_UNAVAILABLE');
  const seen = new Set(), candidates = [];
  for (const candidate of found.list) {
    const key = candidate.contract + ':' + candidate.tokenId;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(candidate);
  }
  const checked = candidates.slice(0, MAX_NFT_CANDIDATES);
  const owners = await ethCalls(config, checked.map((c) => ownerOfCall(c.contract, c.tokenId)));
  const owned = checked.filter((_, i) => decodeOwner(owners[i]) === owner).slice(0, MAX_NFT_RESULTS);
  // Metadata the explorer already read is used as it is; the rest comes from tokenURI.
  // Dressed avatars are shown through the relay (their picture changes): only checked here.
  const dressedOwned = owned.filter((c) => isDressed(config, c.contract));
  const dressedOk = new Set();
  for (const nft of dressedOwned.slice(0, MAX_METADATA_FETCHES)) {
    if (await dressedPicture(config, nft.contract, nft.tokenId)) dressedOk.add(nft);
  }
  const needUri = owned.filter((c) => !c.metadata && !isDressed(config, c.contract));
  const uris = (await ethCalls(config, needUri.map((c) => tokenUriCall(c.contract, c.tokenId)))).map(decodeTokenUri);
  const uriOf = new Map(needUri.map((c, i) => [c, uris[i]]));
  let fetches = 0;
  const nfts = [];
  for (const nft of owned) {
    if (isDressed(config, nft.contract)) {
      if (dressedOk.has(nft)) nfts.push({ contract: nft.contract, tokenId: nft.tokenId.toString(),
        name: cleanName(nft.metadata?.name, '#' + nft.tokenId), image: null, dressed: true, account: false });
      continue;
    }
    let metadata = nft.metadata;
    if (!metadata) {
      const uri = uriOf.get(nft);
      if (!uri) continue;
      const remote = isRemote(uri);
      if (remote && fetches >= MAX_METADATA_FETCHES) continue;
      if (remote) fetches += 1;
      metadata = await metadataFromUri(config, uri);
    }
    const image = metadata && safeImageUrl(metadata.image ?? metadata.image_url, config.gateway);
    if (!image) continue;
    nfts.push({ contract: nft.contract, tokenId: nft.tokenId.toString(),
      name: cleanName(metadata.name, '#' + nft.tokenId), image,
      account: config.collections.includes(nft.contract.toLowerCase()) });
  }
  // Name NFTs (the accounts of this SNS) first, then the rest in the order found.
  nfts.sort((a, b) => Number(b.account) - Number(a.account));
  return { owner, nfts, more: found.more || candidates.length > checked.length };
}

/** PNG, JPEG, WebP or GIF by its first bytes (the same kinds an <img> of an NFT may show), else null. */
function relayImageType(bytes) {
  const starts = (...head) => head.every((byte, i) => bytes[i] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  return null;
}
async function readCapped(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { bytes.set(part, at); at += part.length; }
  return bytes;
}
/**
 * GET /v1/nft-image/<contract>/<tokenId>: the image of an NFT on this chain,
 * fetched here so that pages keep loading images from their own origin only
 * (viewers never contact the NFT's image host). The image URL is the one a
 * saved profile stored, or else read through tokenURI; it passes the same
 * check as saving an icon. Only PNG / JPEG / WebP / GIF up to 5 MB.
 */
async function relayNftImage(request, env, config, contract, tokenText, head) {
  const tokenId = BigInt(tokenText);
  if (tokenId >= 1n << 256n || tokenText !== tokenId.toString()) reject(404, 'NOT_FOUND');
  let cache = null;
  try { cache = caches.default; } catch { cache = null; }
  const cacheKey = new Request(new URL(request.url).origin + '/v1/nft-image/' + contract + '/' + tokenText);
  const cached = cache && await cache.match(cacheKey).catch(() => null);
  if (cached) return head ? new Response(null, { status: cached.status, headers: cached.headers }) : cached;
  const dressed = isDressed(config, contract);
  const keep = async (answer) => {
    if (cache) await cache.put(cacheKey, answer.clone()).catch(() => {});
    return head ? new Response(null, { status: 200, headers: answer.headers }) : answer;
  };
  if (dressed) {
    // Read again from the chain each time the cached copy runs out (within the per-client limit).
    await env.DB.batch(await limitRequests(env, await clientKey(request), 'nft-image',
      Number(env.NFT_IMAGES_PER_HOUR || DEFAULT_NFT_IMAGES_PER_HOUR), Math.floor(Date.now() / 1000), 'TOO_MANY_REQUESTS'));
    const picture = await dressedPicture(config, getAddress(contract), tokenId);
    if (!picture) reject(404, 'NOT_FOUND');
    if (picture.bytes) return keep(imageResponse(picture, DRESSED_CACHE_SECONDS));
    const fetched = await relayFetch(picture.url, config);
    if (!fetched) reject(502, 'IMAGE_UNAVAILABLE');
    return keep(imageResponse(fetched, DRESSED_CACHE_SECONDS));
  }
  const saved = await env.DB.prepare(
    'SELECT avatar_image FROM profiles WHERE avatar_contract=? AND avatar_token_id=? AND avatar_image IS NOT NULL LIMIT 1'
  ).bind(contract, tokenText).first();
  let url = saved?.avatar_image || null;
  if (!url) {
    // Not anyone's icon yet (the picker): read it from the chain, within a per-client limit.
    await env.DB.batch(await limitRequests(env, await clientKey(request), 'nft-image',
      Number(env.NFT_IMAGES_PER_HOUR || DEFAULT_NFT_IMAGES_PER_HOUR), Math.floor(Date.now() / 1000), 'TOO_MANY_REQUESTS'));
    url = await resolveAvatarImage(config, getAddress(contract), tokenId);
  }
  // data: images are shown by the page as they are; only https is relayed.
  if (!url || !url.startsWith('https://')) reject(404, 'NOT_FOUND');
  const image = await relayFetch(url, config);
  if (!image) reject(502, 'IMAGE_UNAVAILABLE');
  return keep(imageResponse(image, 86400));
}
function relayFetch(url, config) {
  return fetchFirst(url, config.gateways, 'image/png,image/jpeg,image/webp,image/gif', 10000, async (response) => {
    const bytes = await readCapped(response, MAX_RELAY_BYTES);
    const type = bytes && relayImageType(bytes);
    return type ? { bytes, type } : null;
  });
}
/**
 * The picture as an image answer. An SVG is only ever an image here: no
 * scripts, no outside requests, and a sandbox if it is opened on its own.
 */
function imageResponse({ bytes, type }, maxAge) {
  return new Response(bytes, { status: 200, headers: {
    'content-type': type, 'content-length': String(bytes.length),
    'cache-control': 'public, max-age=' + maxAge, 'x-content-type-options': 'nosniff',
    'content-security-policy': type === 'image/svg+xml'
      ? "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; sandbox" : "default-src 'none'",
    'cross-origin-resource-policy': 'cross-origin'
  } });
}

function json(status, value, headers) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', ...headers }
  });
}
/** The same response with the CORS headers for this request's page added. */
function withCors(response, cors) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}
function corsHeaders(config, request) {
  const origin = request.headers.get('origin');
  if (origin && config.origins.includes(origin)) {
    return { 'access-control-allow-origin': origin, vary: 'Origin' };
  }
  return { vary: 'Origin' };
}

async function readProfiles(request, env, config) {
  const url = new URL(request.url);
  const refs = [...new Set((url.searchParams.get('accounts') || '').split(',').map((v) => v.trim()).filter(Boolean))];
  if (!refs.length || refs.length > MAX_ACCOUNTS_PER_READ) reject(400, 'INVALID_ACCOUNTS');
  for (const ref of refs) {
    try { parseProfileAccount(ref); } catch { reject(400, 'INVALID_ACCOUNTS'); }
  }
  const { results } = await env.DB.prepare(
    'SELECT * FROM profiles WHERE account_ref IN (' + refs.map(() => '?').join(',') + ')'
  ).bind(...refs).all();
  const calls = [], plan = [], cardPlan = [];
  // The account's own name NFT: its picture is the icon of anyone who has not
  // chosen one. Only inline (data:) metadata is read here, nothing from outside.
  for (const ref of refs) {
    const account = parseProfileAccount(ref);
    if (account.chainId !== config.chainId || !config.collections.includes(account.collection)) continue;
    cardPlan.push({ ref, account, call: calls.push(tokenUriCall(account.collection, account.tokenId)) - 1 });
  }
  for (const row of results) {
    const account = parseProfileAccount(row.account_ref);
    if (account.chainId !== config.chainId || !config.collections.includes(account.collection)) continue;
    const item = { row, accountCall: calls.push(ownerOfCall(account.collection, account.tokenId)) - 1, avatarCall: null };
    if (row.avatar_contract) item.avatarCall = calls.push(ownerOfCall(row.avatar_contract, BigInt(row.avatar_token_id))) - 1;
    plan.push(item);
  }
  const answers = await ethCalls(config, calls);
  const profiles = {};
  for (const { row, accountCall, avatarCall } of plan) {
    const owner = decodeOwner(answers[accountCall]);
    if (!owner || owner.toLowerCase() !== row.owner) continue; // account sold or burned
    const avatarOwner = avatarCall === null ? null : decodeOwner(answers[avatarCall]);
    let avatar = null;
    if (row.avatar_cid) avatar = { kind: 'image', cid: row.avatar_cid };
    else if (avatarOwner && avatarOwner.toLowerCase() === row.owner) {
      avatar = isDressed(config, row.avatar_contract)
        // Read fresh through GET /v1/nft-image (a copy saved before is not used).
        ? { kind: 'nft', contract: getAddress(row.avatar_contract), tokenId: row.avatar_token_id, image: null, dressed: true }
        : { kind: 'nft', contract: getAddress(row.avatar_contract), tokenId: row.avatar_token_id, image: row.avatar_image };
    }
    profiles[row.account_ref] = { owner, name: row.name, bio: row.bio, updatedAt: row.updated_at, avatar,
      header: row.header_cid ? { cid: row.header_cid } : null };
  }
  const cards = {};
  for (const { ref, account, call } of cardPlan) {
    const uri = decodeTokenUri(answers[call]);
    const metadata = uri && await metadataFromUri(config, uri, false);
    const image = metadata && safeImageUrl(metadata.image ?? metadata.image_url, config.gateway);
    if (image) cards[ref] = { contract: getAddress(account.collection), tokenId: account.tokenId.toString(), image };
  }
  return { profiles, cards };
}

async function writeProfile(request, env, config) {
  if (!/^application\/json(;|$)/i.test(request.headers.get('content-type') || '')) reject(415, 'JSON_REQUIRED');
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY_BYTES) reject(413, 'BODY_TOO_LARGE');
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) reject(413, 'BODY_TOO_LARGE');
  let body;
  try { body = JSON.parse(text); } catch { reject(400, 'INVALID_JSON'); }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      JSON.stringify(Object.keys(body).sort()) !== JSON.stringify(BODY_KEYS)) reject(400, 'INVALID_BODY');
  let fields;
  try { fields = normalizeProfile(body); } catch (error) { reject(400, error.code || 'INVALID_BODY'); }
  const account = parseProfileAccount(fields.account);
  if (account.chainId !== config.chainId) reject(400, 'WRONG_CHAIN');
  if (!config.collections.includes(account.collection)) reject(400, 'COLLECTION_NOT_ALLOWED');
  const now = Math.floor(Date.now() / 1000);
  if (fields.updatedAt < now - PROFILE_LIMITS.maxSkewSeconds || fields.updatedAt > now + PROFILE_LIMITS.maxFutureSeconds) {
    reject(400, 'STALE_TIMESTAMP');
  }
  let signer;
  try { signer = profileSigner(fields, body.signature); } catch { reject(401, 'INVALID_SIGNATURE'); }
  await limitWrites(request, env, now);

  const kind = avatarKind(fields);
  const hasAvatar = kind === 'nft';
  const calls = [ownerOfCall(account.collection, account.tokenId)];
  if (hasAvatar) calls.push(ownerOfCall(fields.avatarContract, fields.avatarTokenId));
  const [accountOwner, avatarOwner] = (await ethCalls(config, calls)).map(decodeOwner);
  if (accountOwner !== fields.owner) reject(403, 'NOT_ACCOUNT_OWNER');
  await requireSigner(config, account, fields, signer);
  let image = null;
  const dressed = hasAvatar && isDressed(config, fields.avatarContract);
  if (hasAvatar) {
    if (avatarOwner !== fields.owner) reject(403, 'NOT_AVATAR_OWNER');
    // A dressed avatar: checked that its picture can be read now, but not copied (image stays NULL).
    if (dressed) { if (!await dressedPicture(config, fields.avatarContract, fields.avatarTokenId)) reject(422, 'AVATAR_IMAGE_UNAVAILABLE'); }
    else {
      image = await resolveAvatarImage(config, fields.avatarContract, fields.avatarTokenId);
      if (!image) reject(422, 'AVATAR_IMAGE_UNAVAILABLE');
    }
  }
  // An uploaded icon: only an image this service stores (sent through POST /v1/media),
  // and not one a release is checking (the write below checks it again, in the same statement).
  const cid = kind === 'image' ? checkMediaCid(fields.avatarImage) : null;
  const free = async (one) => Boolean(await env.DB.prepare('SELECT ' + MEDIA_FREE_SQL + ' AS free').bind(one, now - RELEASE_HOLD_SECONDS).first('free'));
  const imageFree = () => free(cid);
  if (kind === 'image' && !(cid && cid === fields.avatarImage && await imageFree())) reject(422, 'AVATAR_IMAGE_NOT_FOUND');
  // The header photo: the same rule as an uploaded icon.
  const headerCid = fields.headerImage ? checkMediaCid(fields.headerImage) : null;
  if (fields.headerImage && !(headerCid && headerCid === fields.headerImage && await free(headerCid))) reject(422, 'HEADER_IMAGE_NOT_FOUND');

  const owner = fields.owner.toLowerCase();
  const existing = await env.DB.prepare('SELECT owner, updated_at, stored_at FROM profiles WHERE account_ref=?')
    .bind(fields.account).first();
  if (existing && existing.owner === owner) {
    if (fields.updatedAt <= existing.updated_at) reject(409, 'STALE_UPDATE');
    if (now - existing.stored_at < MIN_WRITE_INTERVAL_SECONDS) reject(429, 'TOO_FREQUENT');
  }
  // The upsert's WHERE keeps a concurrent older write from replacing a newer one. With
  // an uploaded icon or header, the row is written only while no release holds that
  // photo, in the same statement as the write (audit, round 2, new 6): a release marks
  // a photo only when no profile uses it, so the two can never both go ahead.
  const result = await env.DB.prepare(
    `INSERT INTO profiles (account_ref, owner, name, bio, avatar_contract, avatar_token_id, avatar_image,
       avatar_cid, header_cid, updated_at, stored_at, signature) SELECT ?,?,?,?,?,?,?,?,?,?,?,?
     WHERE (? IS NULL OR ${MEDIA_FREE_SQL}) AND (? IS NULL OR ${MEDIA_FREE_SQL})
     ON CONFLICT(account_ref) DO UPDATE SET owner=excluded.owner, name=excluded.name, bio=excluded.bio,
       avatar_contract=excluded.avatar_contract, avatar_token_id=excluded.avatar_token_id,
       avatar_image=excluded.avatar_image, avatar_cid=excluded.avatar_cid, header_cid=excluded.header_cid,
       updated_at=excluded.updated_at, stored_at=excluded.stored_at, signature=excluded.signature
     WHERE profiles.owner <> excluded.owner OR profiles.updated_at < excluded.updated_at`
  ).bind(fields.account, owner, fields.name, fields.bio,
    hasAvatar ? fields.avatarContract.toLowerCase() : null,
    hasAvatar ? fields.avatarTokenId.toString() : null, image, cid, headerCid, fields.updatedAt, now, body.signature,
    cid, cid, now - RELEASE_HOLD_SECONDS, headerCid, headerCid, now - RELEASE_HOLD_SECONDS).run();
  if (!result.meta?.changes) {
    if (cid && !await imageFree()) reject(422, 'AVATAR_IMAGE_NOT_FOUND');
    if (headerCid && !await free(headerCid)) reject(422, 'HEADER_IMAGE_NOT_FOUND');
    reject(409, 'STALE_UPDATE');
  }
  let avatar = null;
  if (cid) avatar = { kind: 'image', cid };
  if (hasAvatar) avatar = { kind: 'nft', contract: fields.avatarContract, tokenId: fields.avatarTokenId.toString(), image,
    ...(dressed ? { dressed: true } : {}) };
  return {
    ok: true, account: fields.account,
    profile: { owner: fields.owner, name: fields.name, bio: fields.bio, updatedAt: fields.updatedAt, avatar,
      header: headerCid ? { cid: headerCid } : null }
  };
}

/**
 * GET /v1/blocks: { lists: { <accountRef>: [<blocked accountRef>, ...] } }, only for
 * lists whose signer still owns the account (a sold CAW NAME starts with no blocks).
 */
async function readBlocks(env, config) {
  const { results } = await env.DB.prepare('SELECT account_ref, owner, blocked FROM blocks ORDER BY account_ref LIMIT ?')
    .bind(MAX_BLOCK_LISTS).all();
  const rows = [];
  for (const row of results) {
    let account;
    try { account = parseProfileAccount(row.account_ref); } catch { continue; }
    if (account.chainId !== config.chainId || !config.collections.includes(account.collection)) continue;
    rows.push({ row, account });
  }
  const answers = await ethCalls(config, rows.map(({ account }) => ownerOfCall(account.collection, account.tokenId)));
  const lists = {};
  rows.forEach(({ row }, i) => {
    const owner = decodeOwner(answers[i]);
    if (!owner || owner.toLowerCase() !== row.owner) return;
    let blocked;
    try { blocked = JSON.parse(row.blocked); } catch { return; }
    if (Array.isArray(blocked) && blocked.length) lists[row.account_ref] = blocked;
  });
  return { lists };
}

/** PUT /v1/blocks: the whole list, signed by the account's owner (replaces the previous one). */
async function writeBlocks(request, env, config) {
  if (!/^application\/json(;|$)/i.test(request.headers.get('content-type') || '')) reject(415, 'JSON_REQUIRED');
  if (Number(request.headers.get('content-length') || 0) > MAX_BLOCKS_BODY_BYTES) reject(413, 'BODY_TOO_LARGE');
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BLOCKS_BODY_BYTES) reject(413, 'BODY_TOO_LARGE');
  let body;
  try { body = JSON.parse(text); } catch { reject(400, 'INVALID_JSON'); }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      JSON.stringify(Object.keys(body).sort()) !== JSON.stringify(BLOCKS_BODY_KEYS)) reject(400, 'INVALID_BODY');
  let fields;
  try { fields = normalizeBlockList(body); } catch (error) { reject(400, error.code || 'INVALID_BODY'); }
  const account = parseProfileAccount(fields.account);
  if (account.chainId !== config.chainId) reject(400, 'WRONG_CHAIN');
  if (!config.collections.includes(account.collection)) reject(400, 'COLLECTION_NOT_ALLOWED');
  // Only accounts of this SNS can be blocked.
  if (fields.blocked.some((ref) => !config.collections.includes(parseProfileAccount(ref).collection))) reject(400, 'INVALID_BLOCKS');
  const now = Math.floor(Date.now() / 1000);
  if (fields.updatedAt < now - PROFILE_LIMITS.maxSkewSeconds || fields.updatedAt > now + PROFILE_LIMITS.maxFutureSeconds) {
    reject(400, 'STALE_TIMESTAMP');
  }
  let signer;
  try { signer = blockListSigner(fields, body.signature); } catch { reject(401, 'INVALID_SIGNATURE'); }
  await limitWrites(request, env, now);
  const [accountOwner] = (await ethCalls(config, [ownerOfCall(account.collection, account.tokenId)])).map(decodeOwner);
  if (accountOwner !== fields.owner) reject(403, 'NOT_ACCOUNT_OWNER');
  await requireSigner(config, account, fields, signer);
  const owner = fields.owner.toLowerCase();
  const existing = await env.DB.prepare('SELECT owner, updated_at, stored_at FROM blocks WHERE account_ref=?')
    .bind(fields.account).first();
  if (existing && existing.owner === owner) {
    if (fields.updatedAt <= existing.updated_at) reject(409, 'STALE_UPDATE');
    if (now - existing.stored_at < MIN_WRITE_INTERVAL_SECONDS) reject(429, 'TOO_FREQUENT');
  }
  const result = await env.DB.prepare(
    `INSERT INTO blocks (account_ref, owner, blocked, updated_at, stored_at, signature) VALUES (?,?,?,?,?,?)
     ON CONFLICT(account_ref) DO UPDATE SET owner=excluded.owner, blocked=excluded.blocked,
       updated_at=excluded.updated_at, stored_at=excluded.stored_at, signature=excluded.signature
     WHERE blocks.owner <> excluded.owner OR blocks.updated_at < excluded.updated_at`
  ).bind(fields.account, owner, JSON.stringify(fields.blocked), fields.updatedAt, now, body.signature).run();
  if (!result.meta?.changes) reject(409, 'STALE_UPDATE');
  return { ok: true, account: fields.account, blocked: fields.blocked, updatedAt: fields.updatedAt };
}

/**
 * GET /v1/pins: { lists: { <accountRef>: [<postId>, ...] } }, only for lists whose
 * signer still owns the account (a sold CAW NAME starts with nothing pinned).
 * Which posts are the account's own is checked by the screen (it has the posts).
 */
async function readPins(env, config) {
  const { results } = await env.DB.prepare('SELECT account_ref, owner, pinned FROM pins ORDER BY account_ref LIMIT ?')
    .bind(MAX_BLOCK_LISTS).all();
  const rows = [];
  for (const row of results) {
    let account;
    try { account = parseProfileAccount(row.account_ref); } catch { continue; }
    if (account.chainId !== config.chainId || !config.collections.includes(account.collection)) continue;
    rows.push({ row, account });
  }
  const answers = await ethCalls(config, rows.map(({ account }) => ownerOfCall(account.collection, account.tokenId)));
  const lists = {};
  rows.forEach(({ row }, i) => {
    const owner = decodeOwner(answers[i]);
    if (!owner || owner.toLowerCase() !== row.owner) return;
    let pinned;
    try { pinned = JSON.parse(row.pinned); } catch { return; }
    if (Array.isArray(pinned) && pinned.length) lists[row.account_ref] = pinned;
  });
  return { lists };
}

/** PUT /v1/pins: the whole list (up to 2 post IDs), signed by the account's owner (replaces the previous one). */
async function writePins(request, env, config) {
  if (!/^application\/json(;|$)/i.test(request.headers.get('content-type') || '')) reject(415, 'JSON_REQUIRED');
  if (Number(request.headers.get('content-length') || 0) > MAX_PINS_BODY_BYTES) reject(413, 'BODY_TOO_LARGE');
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_PINS_BODY_BYTES) reject(413, 'BODY_TOO_LARGE');
  let body;
  try { body = JSON.parse(text); } catch { reject(400, 'INVALID_JSON'); }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      JSON.stringify(Object.keys(body).sort()) !== JSON.stringify(PINS_BODY_KEYS)) reject(400, 'INVALID_BODY');
  let fields;
  try { fields = normalizePinList(body); } catch (error) { reject(400, error.code || 'INVALID_BODY'); }
  const account = parseProfileAccount(fields.account);
  if (account.chainId !== config.chainId) reject(400, 'WRONG_CHAIN');
  if (!config.collections.includes(account.collection)) reject(400, 'COLLECTION_NOT_ALLOWED');
  const now = Math.floor(Date.now() / 1000);
  if (fields.updatedAt < now - PROFILE_LIMITS.maxSkewSeconds || fields.updatedAt > now + PROFILE_LIMITS.maxFutureSeconds) {
    reject(400, 'STALE_TIMESTAMP');
  }
  let signer;
  try { signer = pinListSigner(fields, body.signature); } catch { reject(401, 'INVALID_SIGNATURE'); }
  await limitWrites(request, env, now);
  const [accountOwner] = (await ethCalls(config, [ownerOfCall(account.collection, account.tokenId)])).map(decodeOwner);
  if (accountOwner !== fields.owner) reject(403, 'NOT_ACCOUNT_OWNER');
  await requireSigner(config, account, fields, signer);
  const owner = fields.owner.toLowerCase();
  const existing = await env.DB.prepare('SELECT owner, updated_at, stored_at FROM pins WHERE account_ref=?')
    .bind(fields.account).first();
  if (existing && existing.owner === owner) {
    if (fields.updatedAt <= existing.updated_at) reject(409, 'STALE_UPDATE');
    if (now - existing.stored_at < MIN_WRITE_INTERVAL_SECONDS) reject(429, 'TOO_FREQUENT');
  }
  const result = await env.DB.prepare(
    `INSERT INTO pins (account_ref, owner, pinned, updated_at, stored_at, signature) VALUES (?,?,?,?,?,?)
     ON CONFLICT(account_ref) DO UPDATE SET owner=excluded.owner, pinned=excluded.pinned,
       updated_at=excluded.updated_at, stored_at=excluded.stored_at, signature=excluded.signature
     WHERE pins.owner <> excluded.owner OR pins.updated_at < excluded.updated_at`
  ).bind(fields.account, owner, JSON.stringify(fields.pinned), fields.updatedAt, now, body.signature).run();
  if (!result.meta?.changes) reject(409, 'STALE_UPDATE');
  return { ok: true, account: fields.account, pinned: fields.pinned, updatedAt: fields.updatedAt };
}

export default {
  async fetch(request, env) {
    let config;
    try { config = readConfig(env); } catch (error) { return json(error.status || 500, { error: error.code || 'INVALID_CONFIG' }); }
    const cors = corsHeaders(config, request);
    const origin = request.headers.get('origin');
    const path = new URL(request.url).pathname;
    try {
      if (origin && !config.origins.includes(origin)) reject(403, 'ORIGIN_DENIED');
      if (request.method === 'OPTIONS' && (path === '/v1/media' || path === '/v1/media/release')) {
        return new Response(null, { status: 204, headers: { ...cors,
          'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type',
          'access-control-max-age': '600' } });
      }
      if (path === '/v1/media' && request.method === 'POST') {
        if (!origin) reject(403, 'ORIGIN_REQUIRED');
        return json(200, await uploadMedia(request, env), cors);
      }
      if (path === '/v1/media/release' && request.method === 'POST') {
        if (!origin) reject(403, 'ORIGIN_REQUIRED');
        return json(200, await releaseMedia(request, env), cors);
      }
      // Images are shown with <img> from any allowed page; the CORS headers also let
      // a page on another origin ask with fetch() whether a photo is still kept.
      if (path.startsWith('/v1/media/') && (request.method === 'GET' || request.method === 'HEAD')) {
        return withCors(await serveMedia(path.slice('/v1/media/'.length), env, config.gateway,
          { head: request.method === 'HEAD' }), cors);
      }
      if (request.method === 'OPTIONS' && (path === '/v1/blocks' || path === '/v1/pins')) {
        return new Response(null, { status: 204, headers: { ...cors,
          'access-control-allow-methods': 'GET, PUT', 'access-control-allow-headers': 'content-type',
          'access-control-max-age': '600' } });
      }
      if (path === '/v1/blocks' && request.method === 'GET') return json(200, await readBlocks(env, config), cors);
      if (path === '/v1/blocks' && request.method === 'PUT') return json(200, await writeBlocks(request, env, config), cors);
      if (path === '/v1/pins' && request.method === 'GET') return json(200, await readPins(env, config), cors);
      if (path === '/v1/pins' && request.method === 'PUT') return json(200, await writePins(request, env, config), cors);
      if (request.method === 'OPTIONS' && path === '/v1/profiles') {
        return new Response(null, { status: 204, headers: { ...cors,
          'access-control-allow-methods': 'GET, PUT', 'access-control-allow-headers': 'content-type',
          'access-control-max-age': '600' } });
      }
      if (path === '/health' && request.method === 'GET') {
        return json(200, { status: 'OK', chainId: config.chainId.toString(), uploads: mediaMode(env) !== null }, cors);
      }
      if (path === '/v1/nfts' && request.method === 'GET') return json(200, await listNfts(request, env, config), cors);
      const relay = NFT_IMAGE_PATH.exec(path);
      if (relay && (request.method === 'GET' || request.method === 'HEAD')) {
        return withCors(await relayNftImage(request, env, config, relay[1], relay[2], request.method === 'HEAD'), cors);
      }
      if (path !== '/v1/profiles') reject(404, 'NOT_FOUND');
      if (request.method === 'GET') return json(200, await readProfiles(request, env, config), cors);
      if (request.method === 'PUT') return json(200, await writeProfile(request, env, config), cors);
      reject(405, 'METHOD_NOT_ALLOWED');
    } catch (error) {
      if (error instanceof HttpError || error instanceof MediaError) return json(error.status, { error: error.code }, cors);
      return json(500, { error: 'INTERNAL_ERROR' }, cors);
    }
  }
};
