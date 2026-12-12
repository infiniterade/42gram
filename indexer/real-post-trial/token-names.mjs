// SPDX-License-Identifier: AGPL-3.0-or-later
// Names of the CAWID account NFTs, for display on the read-only IDGRAM screen.
//
// The name is read from the NFT's own metadata: tokenURI(tokenId) answers a
// `data:application/json` document whose "name" is the account's name. Only
// that inline document is read; a tokenURI that points anywhere else (http,
// ipfs, ...) is never fetched. These are read-only eth_call requests to the one
// public RPC the trial already uses. The CAWID contract is unverified, so a
// name here is what that contract says, not a verified identity.
import { Interface } from 'ethers';

const abi = new Interface(['function tokenURI(uint256 tokenId) view returns (string)']);
// caw.is names: 1–255 characters (CawNamesV2; the CAW NAME TEST trial allowed 32).
const NAME = /^[a-z0-9]{1,255}$/;
const MAX_URI = 200_000;
export const NAME_TTL_MS = 10 * 60 * 1000;
// The card's picture (CAWGRAM shows it as the icon, 2026-12-12): an inline SVG or PNG only.
// CawNamesV2's card is an SVG with a mark of at most 16,384 bytes in it, well under this.
export const MAX_CARD_IMAGE = 64_000;
const CARD_IMAGE = /^data:image\/(?:svg\+xml|png);base64,[A-Za-z0-9+/]+={0,2}$/;

/** The parsed inline JSON document of a tokenURI; null for anything else. */
function inlineDocument(uri) {
  if (typeof uri !== 'string' || uri.length > MAX_URI) return null;
  let text = null;
  const base64 = /^data:application\/json;base64,([A-Za-z0-9+/]+={0,2})$/.exec(uri);
  if (base64) text = Buffer.from(base64[1], 'base64').toString('utf8');
  else {
    const plain = /^data:application\/json(?:;charset=utf-?8|;utf8)?,(.*)$/is.exec(uri);
    if (!plain) return null;
    try { text = decodeURIComponent(plain[1]); } catch { return null; }
  }
  try { const doc = JSON.parse(text); return doc && typeof doc === 'object' ? doc : null; } catch { return null; }
}

/** The name inside an inline JSON tokenURI; null for anything else. */
export function nameFromTokenUri(uri) {
  const name = inlineDocument(uri)?.name;
  return typeof name === 'string' && NAME.test(name) ? name : null;
}

/**
 * The card's picture inside an inline JSON tokenURI: a base64 data:image/svg+xml or
 * data:image/png only (never a link to fetch); null for anything else. Shown with <img>,
 * where an SVG runs no script.
 */
export function imageFromTokenUri(uri) {
  const image = inlineDocument(uri)?.image;
  return typeof image === 'string' && image.length <= MAX_CARD_IMAGE && CARD_IMAGE.test(image) ? image : null;
}

/** accountRef -> { collection, tokenId } for refs of this chain and collection only. */
function tokenOf(ref, chainId, collection) {
  const parts = String(ref).split(':');
  if (parts.length !== 5 || parts[0] !== 'cawdbp' || parts[1] !== 'eip155' || parts[2] !== String(chainId)) return null;
  if (parts[3].toLowerCase() !== collection.toLowerCase() || !/^(0|[1-9]\d{0,77})$/.test(parts[4])) return null;
  return BigInt(parts[4]);
}

/**
 * resolve(transfers) -> { accountRef: name } for the accounts in a snapshot.
 * A lookup that fails is simply left out (the screen then shows the number)
 * and is tried again next time. A name used by more than one account is not
 * shown for any of them, so one account cannot pass for another. The answer
 * does not wait longer than `wait` ms: slow lookups finish in the background
 * and show up on the next request.
 *
 * resolve.cards(refs) -> { accountRef: picture } for the same accounts' cards, from the
 * same tokenURI reads (and the same keeping time).
 */
export function createNameResolver({ rpc, chainId, collection, now = Date.now, ttl = NAME_TTL_MS, limit = 200, wait = 4000 }) {
  const cache = new Map();
  async function lookup(ref, tokenId) {
    const data = abi.encodeFunctionData('tokenURI', [tokenId]);
    const raw = await rpc('eth_call', [{ to: collection, data }, 'latest']);
    const uri = abi.decodeFunctionResult('tokenURI', raw)[0];
    return { name: nameFromTokenUri(uri), image: imageFromTokenUri(uri) };
  }
  /** The refs of this chain and collection, once each, at most `limit`. */
  function accountsOf(list) {
    const refs = [];
    for (const ref of list) {
      if (typeof ref === 'string' && !refs.includes(ref) && tokenOf(ref, chainId, collection) !== null) refs.push(ref);
      if (refs.length >= limit) break;
    }
    return refs;
  }
  /** Reads what is not kept (or kept too long), waiting at most `wait` ms. */
  async function refresh(refs) {
    const work = Promise.all(refs.map(async (ref) => {
      const known = cache.get(ref);
      if (known && now() - known.at < ttl) return;
      try { cache.set(ref, { ...(await lookup(ref, tokenOf(ref, chainId, collection))), at: now() }); }
      catch { /* keep the earlier answer, if any; try again next time */ }
    }));
    let timer;
    await Promise.race([work, new Promise((done) => { timer = setTimeout(done, wait); })]);
    clearTimeout(timer);
  }
  async function resolve(transfers) {
    const refs = accountsOf((transfers || []).map((transfer) => transfer?.accountRef));
    await refresh(refs);
    const names = {}, count = new Map();
    for (const ref of refs) {
      const name = cache.get(ref)?.name;
      if (name) { names[ref] = name; count.set(name, (count.get(name) || 0) + 1); }
    }
    for (const ref of Object.keys(names)) if (count.get(names[ref]) > 1) delete names[ref];
    return names;
  }
  resolve.cards = async function cards(list) {
    const refs = accountsOf(list || []);
    await refresh(refs);
    const out = {};
    for (const ref of refs) { const image = cache.get(ref)?.image; if (image) out[ref] = image; }
    return out;
  };
  return resolve;
}
