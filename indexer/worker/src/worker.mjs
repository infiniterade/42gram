// SPDX-License-Identifier: AGPL-3.0-or-later
// The IDGRAM Indexer on Cloudflare Workers (D1 + Cron), for the Anchor V4 trial.
// It answers the same requests as the PC server (indexer/real-post-trial/
// compare-server.mjs) under /api/names-v4/:
//   GET  snapshot      the published snapshot (UNVERIFIED_RPC, FINALITY_UNKNOWN)
//   GET  idgram-state  the snapshot for the pages (without the fields they never read: src/page-state.mjs),
//                      the profile, the names (tokenURI) and the ReCAWs' block times (CAWGRAM, and
//                      42GRAM / 42Channel before idgram-view)
//   GET  cards         ?accounts=<accountRef>,… (at most 50, accounts in the snapshot): each CAW NAME's
//                      card picture from its tokenURI, an inline SVG or PNG (CAWGRAM's icons, 2026-12-12)
//   GET  post-history  ?id=<postId>: every version of a post's words and its deletion, read back from
//                      its signed envelopes (src/post-history.mjs; CAWGRAM's archive, 2026-12-12)
//   GET  idgram-view   one page's part of the snapshot: ?view=home|account|post|search|posts|follows|
//                      notifications|none|board|topic&limit=…&viewer=… (src/page-views.mjs), with the
//                      profile and the names. Each Worker instance indexes a published snapshot once.
//   POST sync          read the new blocks now (pages allowed in ALLOWED_ORIGINS)
//   POST chain         one read-only JSON-RPC request about the trial's contracts
//   GET  /health       where the Indexer is
//   GET  /v1/media/<cid bytes>  how many live / deleted posts carry a photo (for
//                      the photo server, before it removes a deleted post's photo)
// Pages in ALLOWED_ORIGINS may use all of these; pages in READ_ORIGINS (CAWGRAM)
// only the GET requests. The Cron Trigger reads new blocks once a minute. One sync runs at a time (a
// D1 lock). Nothing here holds a key or sends a transaction.
//
// Settings (wrangler.toml [vars]): PROFILE (the network profile, as in
// names-v4-profile.json), RPC_URL, ALLOWED_ORIGINS, READ_ORIGINS, CRON_SECONDS.
import { Buffer } from 'node:buffer';
import { createRpc, validateProfile } from '../../src/profile.mjs';
import { syncWithStore } from '../../src/sync-core.mjs';
import { d1Store } from '../../src/d1-store.mjs';
import { makeHeaderReader } from '../../real-post-trial/batch-headers.mjs';
import { forwardRead } from '../../real-post-trial/chain-reads.mjs';
import { createNameResolver } from '../../real-post-trial/token-names.mjs';
import { MEDIA_USAGE_PATH, mediaUsage } from '../../src/media-usage.mjs';
import { pageSnapshot } from '../../src/page-state.mjs';
import { indexSnapshot, pageView, readViewQuery } from '../../src/page-views.mjs';
import { POST_ID, postHistory } from '../../src/post-history.mjs';

globalThis.Buffer ??= Buffer; // token-names.mjs reads base64 tokenURIs with Buffer

const BASE = '/api/names-v4/';
const TRANSIENT = new Set(['SOURCE_UNAVAILABLE']); // sync errors that do not stop the snapshot
const MAX_BODY = 65536;
const MAX_CARDS = 50;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const list = (value) => String(value || '').split(',').map((x) => x.trim()).filter(Boolean);
// Kept while this Worker instance lives (Cloudflare starts and stops them as it likes; nothing
// depends on it): the published snapshot's index for idgram-view, read again only when a sync has
// published another, and the names read from the chain (token-names.mjs keeps them 10 minutes).
let viewIndex = null; // { published, index }
const nameResolvers = new Map();
function namesOf(profile, rpcUrl) {
  const key = rpcUrl + '|' + profile.chainId + '|' + profile.collections[0].address;
  if (!nameResolvers.has(key)) {
    nameResolvers.set(key, createNameResolver({ rpc: createRpc(rpcUrl), chainId: profile.chainId,
      collection: profile.collections[0].address, wait: 8000 }));
  }
  return nameResolvers.get(key);
}
/** The index of the snapshot the store gives out now, or { error }. */
async function currentIndex(store, profile) {
  let stamp;
  try { stamp = await store.snapshotStamp(profile); } catch { return { error: 'NOT_READY' }; }
  if (stamp.error) return stamp;
  if (viewIndex && stamp.published !== null && viewIndex.published === stamp.published) return { index: viewIndex.index };
  let found;
  try { found = await store.readSnapshot(profile); } catch { return { error: 'NOT_READY' }; }
  if (found.error) return found;
  const index = indexSnapshot(JSON.parse(found.text));
  viewIndex = { published: found.published, index };
  return { index };
}

function settings(env) {
  const profile = validateProfile(typeof env.PROFILE === 'string' ? JSON.parse(env.PROFILE) : { ...env.PROFILE });
  if (!/^https?:\/\//.test(env.RPC_URL || '')) throw new Error('RPC_URL is required');
  return { profile, rpcUrl: env.RPC_URL, allowedOrigins: list(env.ALLOWED_ORIGINS), readOrigins: list(env.READ_ORIGINS) };
}
// A fresh connection for every request and Cron run: Cloudflare does not let
// one request finish work that another started. Everything that lasts is in D1.
function rpcFor(rpcUrl) {
  const rpc = createRpc(rpcUrl);
  if (rpcUrl.startsWith('https://')) rpc.readHeaders = makeHeaderReader(rpcUrl);
  return rpc;
}
function cors(request, allowedOrigins, readOrigins) {
  const origin = request.headers.get('origin');
  if (origin && allowedOrigins.includes(origin)) return {
    'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type', 'access-control-max-age': '600', vary: 'origin'
  };
  // Read-only pages: GET answers only (no POST, and a preflight for one is not granted).
  if (origin && readOrigins.includes(origin) && (request.method === 'GET' ||
    (request.method === 'OPTIONS' && request.headers.get('access-control-request-method') === 'GET'))) return {
    'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET', 'access-control-max-age': '600', vary: 'origin'
  };
  return {};
}

/**
 * Reads new blocks until the snapshot is current or `until` passes. Waits for a
 * sync already running (the Cron run, or another page) instead of starting a second.
 */
export async function runSync(env, { until, holder }) {
  const { profile, rpcUrl } = settings(env);
  const store = d1Store(env.DB, { part: Number(env.BLOB_PART) || undefined }); // BLOB_PART: tests only
  await store.ensure(profile);
  while (!(await store.lock(holder))) {
    if (Date.now() > until) return { status: 503, body: { error: 'BUSY' } };
    await sleep(1000);
  }
  try {
    // At most 4 steps per invocation (each up to maxBlockCount blocks): D1 allows
    // 1,000 statements per invocation, and a step uses about 120 while catching up.
    let result, steps = 0;
    do { result = await syncWithStore(store, profile, rpcFor(rpcUrl)); }
    while (result.status !== 'READY' && ++steps < 4 && Date.now() < until);
    return { status: result.status === 'READY' ? 200 : 503, body: result };
  } catch (error) {
    console.error('sync failed', error?.code || '', error?.message || error);
    // The RPC or D1 not answering is passing: the last snapshot stays good for
    // its block. Anything the checks found wrong (a changed block or checkpoint,
    // other contract code, a proxy, records that do not add up) stops giving it out.
    if (error?.code && !TRANSIENT.has(error.code)) {
      try { await store.halt(); } catch { /* the next sync tries again */ }
    }
    return { status: 503, body: { error: 'SYNC_FAILED', code: error?.code || null } };
  } finally { await store.unlock(holder); }
}

export default {
  async fetch(request, env, ctx) {
    const { profile, rpcUrl, allowedOrigins, readOrigins } = settings(env);
    const headers = cors(request, allowedOrigins, readOrigins);
    const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }
    });
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const store = d1Store(env.DB, { part: Number(env.BLOB_PART) || undefined });
    if (request.method === 'GET' && url.pathname === '/health') {
      // ok only when there is a snapshot of this profile to give out (audit 09):
      // a database that cannot be read, or one of another profile, is 503.
      const where = { chainId: profile.chainId, anchorAddress: profile.anchorAddress };
      let found;
      try { found = await store.health(profile); }
      catch { return reply(503, { ok: false, ...where, status: 'UNAVAILABLE' }); }
      if (found.status === 'PROFILE_MISMATCH') return reply(503, { ok: false, ...where, status: 'PROFILE_MISMATCH' });
      return reply(200, { ok: ['READY', 'SYNCING'].includes(found.status), ...where, ...found });
    }
    // The photo server's question (profiles/src/media.mjs usageOf): from the same
    // snapshot the pages read, so only from a database of this profile (audit 14).
    const usage = request.method === 'GET' ? MEDIA_USAGE_PATH.exec(url.pathname) : null;
    if (usage) {
      let found;
      try { found = await store.readSnapshot(profile); } catch { found = { error: 'NOT_READY' }; }
      if (found.error) return reply(503, { error: found.error });
      const snapshot = JSON.parse(found.text);
      return reply(200, { asOfBlockNumber: snapshot.asOfBlockNumber, asOfBlockHash: snapshot.asOfBlockHash,
        trustLevel: snapshot.trustLevel, finality: snapshot.finality, ...mediaUsage(snapshot, usage[1]) });
    }
    if (!url.pathname.startsWith(BASE)) return reply(404, { error: 'NOT_FOUND' });
    const call = url.pathname.slice(BASE.length);
    if (request.method === 'GET' && (call === 'snapshot' || call === 'idgram-state')) {
      let found;
      try { found = await store.readSnapshot(profile); } catch { found = { error: 'NOT_READY' }; }
      if (found.error) return reply(503, { error: found.error });
      if (call === 'snapshot') return reply(200, found.text);
      const snapshot = JSON.parse(found.text);
      let names = {};
      try { names = await namesOf(profile, rpcUrl)(snapshot.transfers); } catch { /* numbers only */ }
      // When each ReCAW was recorded (its block's time; posts carry their own), for CAWGRAM's timeline.
      const blockTimes = {};
      try {
        const numbers = [...new Set((snapshot.recaws || []).map((r) => Number(r.position?.[0])).filter(Number.isSafeInteger))];
        if (numbers.length) for (const h of await store.loadHeaders(numbers)) blockTimes[h.number] = Number(h.timestamp);
      } catch { /* the posts' times only */ }
      return reply(200, { mode: 'MAINNET_READ_ONLY',
        profile: { chainId: profile.chainId, anchorAddress: profile.anchorAddress, nftContract: profile.collections[0].address },
        snapshot: pageSnapshot(snapshot), names, blockTimes });
    }
    if (request.method === 'GET' && call === 'cards') {
      const asked = [...new Set(String(url.searchParams.get('accounts') || '').split(',').map((x) => x.trim()).filter(Boolean))];
      if (!asked.length || asked.length > MAX_CARDS) return reply(400, { error: 'BAD_ACCOUNTS' });
      const found = await currentIndex(store, profile);
      if (found.error) return reply(503, { error: found.error });
      // Only accounts the snapshot knows: nobody can make this Worker read any token they like.
      const known = new Set((found.index.snapshot.transfers || []).map((t) => t?.accountRef));
      let cards = {};
      try { cards = await namesOf(profile, rpcUrl).cards(asked.filter((ref) => known.has(ref))); } catch { /* none this time */ }
      return reply(200, { chainId: profile.chainId, cards });
    }
    if (request.method === 'GET' && call === 'post-history') {
      const id = String(url.searchParams.get('id') || '').toLowerCase();
      if (!POST_ID.test(id)) return reply(400, { error: 'BAD_POST_ID' });
      const found = await currentIndex(store, profile);
      if (found.error) return reply(503, { error: found.error });
      const history = postHistory(found.index, id);
      return history ? reply(200, { chainId: profile.chainId, ...history }) : reply(404, { error: 'NO_SUCH_POST' });
    }
    if (request.method === 'GET' && call === 'idgram-view') {
      let query;
      try { query = readViewQuery(url.searchParams); } catch { return reply(400, { error: 'BAD_VIEW' }); }
      const found = await currentIndex(store, profile);
      if (found.error) return reply(503, { error: found.error });
      let names = {};
      try { names = await namesOf(profile, rpcUrl)(found.index.snapshot.transfers); } catch { /* numbers only */ }
      // メンション: the viewer's CAW NAME, as the chain says it (2026-12-09).
      if (query.viewer && names[query.viewer]) query.viewerName = names[query.viewer];
      return reply(200, { mode: 'MAINNET_READ_ONLY',
        profile: { chainId: profile.chainId, anchorAddress: profile.anchorAddress, nftContract: profile.collections[0].address },
        snapshot: pageView(found.index, query), names });
    }
    if (request.method === 'POST' && (call === 'sync' || call === 'chain')) {
      // Only the IDGRAM pages listed in ALLOWED_ORIGINS, as the PC server allows only its own page.
      if (!allowedOrigins.includes(request.headers.get('origin')) || !/^application\/json(;|$)/i.test(request.headers.get('content-type') || '')) {
        return reply(403, { error: 'FORBIDDEN' });
      }
      if (call === 'sync') {
        // A page that is closed or left while it waits (42Channel → 42GRAM right after a send)
        // must not stop the sync half-way: on Cloudflare that cancels the request, and the
        // lock it holds then keeps every other sync out for 2 minutes (2026-12-06, the testnet
        // stopped so). waitUntil lets it finish; a server without it does not cancel anyway.
        const work = runSync(env, { until: Date.now() + 25_000, holder: 'http:' + crypto.randomUUID() });
        if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(work.catch(() => null));
        const result = await work;
        return reply(result.status, result.body);
      }
      const text = await request.text();
      if (text.length > MAX_BODY) return reply(413, { error: 'TOO_LARGE' });
      let body;
      try { body = JSON.parse(text); } catch { return reply(400, { error: 'BAD_REQUEST' }); }
      const contracts = [profile.anchorAddress, ...profile.collections.map((c) => c.address),
        ...(profile.tokenAddress ? [profile.tokenAddress] : [])];
      return reply(200, await forwardRead(body, { endpoint: rpcUrl, contracts }));
    }
    return reply(404, { error: 'NOT_FOUND' });
  },
  // Once a minute: read new blocks (a first run catches up over several minutes).
  async scheduled(controller, env) {
    const seconds = Number(env.CRON_SECONDS || 45);
    const result = await runSync(env, { until: Date.now() + seconds * 1000, holder: 'cron:' + crypto.randomUUID() });
    if (result.status !== 200) console.log('sync', JSON.stringify(result.body));
  }
};
