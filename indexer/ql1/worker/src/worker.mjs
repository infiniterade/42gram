// SPDX-License-Identifier: AGPL-3.0-or-later
// The QL1 reader for CAWGRAM on Cloudflare Workers (D1 + Cron). It reads the CAW
// community port on QL1 (chain 766) into D1 and answers the screen's reads:
//   GET /api/ql1/status            how far it has read, and how much it holds
//   GET /api/ql1/feed              the timeline, newest first (?before=<seq>&limit=&name=)
//   GET /api/ql1/post/<seq>        a post and its replies
//   GET /api/ql1/name/<name|id>    a name: follows and posts counts
//   GET /api/ql1/search?q=         posts by words or name
//   GET /health
// Everything here is public chain data: reads are open, and the pages listed in
// ALLOWED_ORIGINS get CORS headers. Nothing here holds a key or sends a transaction.
// The Cron Trigger reads new blocks once a minute; one sync runs at a time (a D1 lock).
//
// Settings (wrangler.toml [vars]): RPC_URL (an archive node), ALLOWED_ORIGINS,
// CRON_SECONDS, and for tests BUDGET, CONFIRMATIONS.
import { jsonRpc } from '../../src/rpc.mjs';
import { syncQl1 } from '../../src/sync.mjs';
import { ql1Store } from '../../src/d1-store.mjs';

const BASE = '/api/ql1/';
// The source not answering, or a node without the history, is passing: the
// stored rows stay right for the blocks read. Another chain or other contract
// code stops the reader until someone looks (status HALTED).
const STOPPING = new Set(['WRONG_CHAIN', 'CONTRACT_CHANGED', 'INVALID_DATABASE']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);

function settings(env) {
  if (!/^https?:\/\//.test(env.RPC_URL || '')) throw new Error('RPC_URL is required');
  const opts = {};
  if (env.BUDGET) opts.budget = Number(env.BUDGET);
  if (env.CONFIRMATIONS) opts.confirmations = Number(env.CONFIRMATIONS);
  return { rpcUrl: env.RPC_URL, allowedOrigins: list(env.ALLOWED_ORIGINS), opts };
}

export async function runSync(env, { until, holder }) {
  const { rpcUrl, opts } = settings(env);
  const store = ql1Store(env.DB);
  await store.ensure();
  while (!(await store.lock(holder))) {
    if (Date.now() > until) return { ok: false, body: { error: 'BUSY' } };
    await sleep(1000);
  }
  try {
    let result;
    // Several runs while catching up; each makes a fresh connection and stays within its request budget.
    // Each run stops reading 10 s before `until` and saves what it has, so it ends well
    // before the lock (3 minutes) runs out and the next Cron run can take over.
    do { result = await syncQl1(store, jsonRpc(rpcUrl), { ...opts, deadline: until - 10_000 }); }
    while (result.status === 'CATCHING_UP' && Date.now() < until - 10_000);
    return { ok: result.status === 'READY', body: result };
  } catch (error) {
    console.error('ql1 sync failed', error?.code || '', error?.message || error);
    if (STOPPING.has(error?.code)) { try { await store.halt(error.code); } catch { /* next run tries again */ } }
    return { ok: false, body: { error: 'SYNC_FAILED', code: error?.code || null } };
  } finally { await store.unlock(holder); }
}

function cors(request, allowed) {
  const origin = request.headers.get('origin');
  if (!origin || !allowed.includes(origin)) return {};
  return { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-max-age': '600', vary: 'origin' };
}

export default {
  async fetch(request, env) {
    const { allowedOrigins } = settings(env);
    const headers = cors(request, allowedOrigins);
    const reply = (status, body, maxAge = 0) => new Response(JSON.stringify(body), { status, headers: {
      'content-type': 'application/json; charset=utf-8', 'cache-control': maxAge ? 'public, max-age=' + maxAge : 'no-store',
      'x-content-type-options': 'nosniff', ...headers } });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'GET') return reply(405, { error: 'METHOD_NOT_ALLOWED' });
    const url = new URL(request.url);
    const store = ql1Store(env.DB);
    try {
      if (url.pathname === '/health') return reply(200, { ok: true, ...(await store.status()) });
      if (!url.pathname.startsWith(BASE)) return reply(404, { error: 'NOT_FOUND' });
      const [call, arg, extra] = url.pathname.slice(BASE.length).split('/');
      if (extra !== undefined) return reply(404, { error: 'NOT_FOUND' });
      const q = url.searchParams;
      if (call === 'status' && arg === undefined) return reply(200, await store.status(), 10);
      if (call === 'feed' && arg === undefined) {
        const before = q.get('before');
        if (before != null && !/^\d{1,16}$/.test(before)) return reply(400, { error: 'BAD_REQUEST' });
        let authorId = null;
        if (q.get('name')) {
          const name = await store.name(q.get('name'));
          if (!name) return reply(404, { error: 'NO_SUCH_NAME' });
          authorId = name.id;
        }
        return reply(200, await store.feed({ before: before == null ? null : Number(before), limit: q.get('limit'), authorId }), 10);
      }
      if (call === 'post' && arg) {
        const found = await store.post(arg);
        return found ? reply(200, found, 10) : reply(404, { error: 'NO_SUCH_POST' });
      }
      if (call === 'name' && arg) {
        const found = /^[a-z0-9_]{1,64}$|^\d{1,16}$/.test(arg) ? await store.name(arg) : null;
        return found ? reply(200, found, 10) : reply(404, { error: 'NO_SUCH_NAME' });
      }
      if (call === 'search' && arg === undefined) {
        const text = (q.get('q') || '').slice(0, 100);
        return reply(200, await store.search(text, q.get('limit')), 10);
      }
      return reply(404, { error: 'NOT_FOUND' });
    } catch (error) {
      if (/no such table/i.test(String(error?.message))) return reply(503, { error: 'NOT_READY' });
      console.error('ql1 read failed', error?.message || error);
      return reply(500, { error: 'READ_FAILED' });
    }
  },
  async scheduled(controller, env) {
    const seconds = Number(env.CRON_SECONDS || 45);
    const result = await runSync(env, { until: Date.now() + seconds * 1000, holder: 'cron:' + crypto.randomUUID() });
    if (!result.ok) console.log('ql1 sync', JSON.stringify(result.body));
  }
};
