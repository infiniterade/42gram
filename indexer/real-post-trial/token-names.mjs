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

/** The token id (BigInt) of an accountRef of this chain and collection; null for any other ref. */
export function tokenIdOf(ref, chainId, collection) {
  const parts = String(ref).split(':');
  if (parts.length !== 5 || parts[0] !== 'cawdbp' || parts[1] !== 'eip155' || parts[2] !== String(chainId)) return null;
  if (parts[3].toLowerCase() !== collection.toLowerCase() || !/^(0|[1-9]\d{0,77})$/.test(parts[4])) return null;
  return BigInt(parts[4]);
}

/** The read-only eth_call asking the collection for one token's tokenURI. */
export const tokenUriCall = (collection, tokenId) => ({
  method: 'eth_call', params: [{ to: collection, data: abi.encodeFunctionData('tokenURI', [tokenId]) }, 'latest']
});
/** The tokenURI string in an eth_call answer, or null when it is not one. */
export function decodeTokenUri(raw) {
  try { const uri = abi.decodeFunctionResult('tokenURI', raw)[0]; return typeof uri === 'string' ? uri : null; } catch { return null; }
}

/**
 * JSON-RPC batches (2026-12-12 audit): many read-only calls in one request, `size` a request, so a
 * page or the Cron run does not open one connection per token (Cloudflare Workers limit how many a
 * request may open). calls: [{ method, params }] -> [{ result } | { error }], in the same order; an
 * answer that is missing, repeated or malformed is an error for that call only. A node that does not
 * take batches (its answer is not a list) gets small groups one call at a time.
 */
export function createRpcBatch(url, { fetcher = fetch, size = 100, timeout = 15000 } = {}) {
  if (!/^https?:\/\//i.test(url || '') || !Number.isInteger(size) || size < 1 || size > 100) throw new Error('INVALID_BATCH_SETTINGS');
  let serial = 0;
  const post = async (body) => {
    const response = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error('RPC HTTP ' + response.status);
    return response.json();
  };
  return async (calls) => {
    const out = calls.map(() => ({ error: 'NOT_READ' }));
    for (let first = 0; first < calls.length; first += size) {
      const group = calls.slice(first, first + size).map((call, i) => ({ jsonrpc: '2.0', id: ++serial, method: call.method, params: call.params, at: first + i }));
      let answer;
      try { answer = await post(group.map(({ at, ...request }) => request)); } catch (error) {
        for (const g of group) out[g.at] = { error: String(error?.message || error) };
        continue;
      }
      if (!Array.isArray(answer)) {
        if (group.length > 10) { for (const g of group) out[g.at] = { error: 'NO_BATCH' }; continue; }
        for (const g of group) {
          try {
            const one = await post({ jsonrpc: '2.0', id: g.id, method: g.method, params: g.params });
            out[g.at] = one?.result != null && !one.error ? { result: one.result } : { error: 'RPC_ERROR' };
          } catch (error) { out[g.at] = { error: String(error?.message || error) }; }
        }
        continue;
      }
      const byId = new Map(group.map((g) => [g.id, g.at]));
      const seen = new Set();
      for (const item of answer) {
        const at = byId.get(item?.id);
        if (at === undefined || seen.has(item.id)) continue;
        seen.add(item.id);
        out[at] = item.error || item.result == null ? { error: 'RPC_ERROR' } : { result: item.result };
      }
    }
    return out;
  };
}

/**
 * resolve(transfers) -> { accountRef: name } for the accounts in a snapshot.
 * A lookup that fails is simply left out (the screen then shows the number)
 * and is tried again next time. A name used by more than one account is not
 * shown for any of them, so one account cannot pass for another. The answer
 * does not wait longer than `wait` ms: slow lookups finish in the background
 * and show up on the next request.
 *
 * resolve.cards(refs) -> { cards: { accountRef: picture }, pending: [accountRef] } for the same
 * accounts' cards, from the same tokenURI reads (and the same keeping time); pending: not read
 * yet (the node was slow or did not answer), to be asked again.
 */
export function createNameResolver({ rpc, chainId, collection, now = Date.now, ttl = NAME_TTL_MS, limit = 200, wait = 4000, batch = null, keep = 1000 }) {
  const cache = new Map();
  async function lookup(ref, tokenId) {
    const data = abi.encodeFunctionData('tokenURI', [tokenId]);
    const raw = await rpc('eth_call', [{ to: collection, data }, 'latest']);
    const uri = abi.decodeFunctionResult('tokenURI', raw)[0];
    return { name: nameFromTokenUri(uri), image: imageFromTokenUri(uri) };
  }
  // At most `keep` answers are kept (a card is up to 64 KB; a Worker has 128 MB): the oldest go first.
  const remember = (ref, value) => {
    cache.delete(ref);
    cache.set(ref, { ...value, at: now() });
    while (cache.size > keep) cache.delete(cache.keys().next().value);
  };
  /** The refs of this chain and collection, once each, at most `limit`. */
  function accountsOf(list) {
    const refs = [];
    for (const ref of list) {
      if (typeof ref === 'string' && !refs.includes(ref) && tokenIdOf(ref, chainId, collection) !== null) refs.push(ref);
      if (refs.length >= limit) break;
    }
    return refs;
  }
  /** Reads what is not kept (or kept too long), waiting at most `wait` ms. */
  async function refresh(refs) {
    const todo = refs.filter((ref) => { const known = cache.get(ref); return !(known && now() - known.at < ttl); });
    // With `batch`, all of them in JSON-RPC batches (one request per 100), else one call each.
    const work = batch
      ? (todo.length ? batch(todo.map((ref) => tokenUriCall(collection, tokenIdOf(ref, chainId, collection)))) : Promise.resolve([]))
        .then((answers) => answers.forEach((answer, k) => {
          const uri = answer && 'result' in answer ? decodeTokenUri(answer.result) : null;
          if (uri !== null) remember(todo[k], { name: nameFromTokenUri(uri), image: imageFromTokenUri(uri) });
        })).catch(() => { /* try again next time */ })
      : Promise.all(todo.map(async (ref) => {
        try { remember(ref, await lookup(ref, tokenIdOf(ref, chainId, collection))); }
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
    const out = {}, pending = [];
    for (const ref of refs) {
      if (!cache.has(ref)) { pending.push(ref); continue; }
      const image = cache.get(ref).image;
      if (image) out[ref] = image;
    }
    return { cards: out, pending };
  };
  return resolve;
}
