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

/** The name inside an inline JSON tokenURI; null for anything else. */
export function nameFromTokenUri(uri) {
  if (typeof uri !== 'string' || uri.length > MAX_URI) return null;
  let text = null;
  const base64 = /^data:application\/json;base64,([A-Za-z0-9+/]+={0,2})$/.exec(uri);
  if (base64) text = Buffer.from(base64[1], 'base64').toString('utf8');
  else {
    const plain = /^data:application\/json(?:;charset=utf-?8|;utf8)?,(.*)$/is.exec(uri);
    if (!plain) return null;
    try { text = decodeURIComponent(plain[1]); } catch { return null; }
  }
  try {
    const name = JSON.parse(text)?.name;
    return typeof name === 'string' && NAME.test(name) ? name : null;
  } catch { return null; }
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
 */
export function createNameResolver({ rpc, chainId, collection, now = Date.now, ttl = NAME_TTL_MS, limit = 200, wait = 4000 }) {
  const cache = new Map();
  async function lookup(ref, tokenId) {
    const data = abi.encodeFunctionData('tokenURI', [tokenId]);
    const raw = await rpc('eth_call', [{ to: collection, data }, 'latest']);
    return nameFromTokenUri(abi.decodeFunctionResult('tokenURI', raw)[0]);
  }
  return async function resolve(transfers) {
    const refs = [];
    for (const transfer of transfers || []) {
      const ref = transfer?.accountRef;
      if (typeof ref === 'string' && !refs.includes(ref) && tokenOf(ref, chainId, collection) !== null) refs.push(ref);
      if (refs.length >= limit) break;
    }
    const work = Promise.all(refs.map(async (ref) => {
      const known = cache.get(ref);
      if (known && now() - known.at < ttl) return;
      try { cache.set(ref, { name: await lookup(ref, tokenOf(ref, chainId, collection)), at: now() }); }
      catch { /* keep the earlier answer, if any; try again next time */ }
    }));
    let timer;
    await Promise.race([work, new Promise((done) => { timer = setTimeout(done, wait); })]);
    clearTimeout(timer);
    const names = {}, count = new Map();
    for (const ref of refs) {
      const name = cache.get(ref)?.name;
      if (name) { names[ref] = name; count.set(name, (count.get(name) || 0) + 1); }
    }
    for (const ref of Object.keys(names)) if (count.get(names[ref]) > 1) delete names[ref];
    return names;
  };
}
