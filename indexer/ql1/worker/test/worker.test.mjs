// SPDX-License-Identifier: AGPL-3.0-or-later
// The QL1 reader as a Cloudflare Worker (Miniflare: local D1 + Cron), reading a
// QL1 node made from recorded chain data over real HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { Miniflare } from 'miniflare';
import { buildWorker } from '../scripts/build.mjs';
import { fakeQl1, loadFixture } from '../../test/helpers.mjs';

const fx = loadFixture('ql1-sample.json.gz');
const ORIGIN = 'https://cawgram.pages.dev';

function serve(nodeRef) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const reply = async (c) => {
      try { return { jsonrpc: '2.0', id: c.id, result: await nodeRef.node.call(c.method, c.params) }; }
      catch (e) { return { jsonrpc: '2.0', id: c.id, error: { code: -32000, message: e.message } }; }
    };
    if (nodeRef.down) { res.writeHead(502); res.end('down'); return; }
    const parsed = JSON.parse(body);
    const out = Array.isArray(parsed) ? await Promise.all(parsed.map(reply)) : await reply(parsed);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('the Worker catches up from QL1, serves the timeline, and stops on other code', async () => {
  const ref = { node: fakeQl1(fx), down: false };
  const server = await serve(ref);
  const script = await buildWorker();
  const mf = new Miniflare({
    modules: true, scriptPath: script, modulesRoot: dirname(script),
    compatibilityDate: '2025-01-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'],
    bindings: { RPC_URL: 'http://127.0.0.1:' + server.address().port, ALLOWED_ORIGINS: ORIGIN, CRON_SECONDS: '60', BUDGET: '120' }
  });
  try {
    const get = (path, origin = ORIGIN) => mf.dispatchFetch('https://ql1.test' + path, { headers: origin ? { origin } : {} });
    assert.equal((await get('/api/ql1/status')).status, 503, 'nothing to read before the first sync');

    const worker = await mf.getWorker();
    await worker.scheduled({ cron: '* * * * *' });
    const status = await (await get('/api/ql1/status')).json();
    assert.equal(status.status, 'READY');
    assert.equal(status.counts.actions, fx.processedLogs);
    assert.equal(status.cursor, fx.head - 3);

    const feedRes = await get('/api/ql1/feed?limit=20');
    assert.equal(feedRes.headers.get('access-control-allow-origin'), ORIGIN);
    assert.match(feedRes.headers.get('cache-control'), /max-age=10/);
    const feed = await feedRes.json();
    assert.equal(feed.items.length, 20);
    assert.ok(feed.next);
    const more = await (await get('/api/ql1/feed?limit=20&before=' + feed.next)).json();
    assert.ok(more.items[0].seq < feed.items.at(-1).seq);
    assert.equal((await get('/api/ql1/feed', 'https://elsewhere.test')).headers.get('access-control-allow-origin'), null);
    assert.equal((await get('/api/ql1/feed?before=abc')).status, 400);

    const one = feed.items.find((x) => x.kind !== 'recaw');
    const post = await (await get('/api/ql1/post/' + one.seq)).json();
    assert.equal(post.post.text, one.text);
    assert.equal((await get('/api/ql1/post/123')).status, 404);
    const name = await (await get('/api/ql1/name/' + one.author.name)).json();
    assert.equal(name.id, one.author.id);
    assert.equal((await get('/api/ql1/name/' + encodeURIComponent('<x>'))).status, 404);
    const mine = await (await get('/api/ql1/feed?name=' + one.author.name)).json();
    assert.ok(mine.items.every((x) => x.author.id === one.author.id));
    const found = await (await get('/api/ql1/search?q=' + encodeURIComponent(one.author.name))).json();
    assert.ok(found.items.length > 0);
    // Follows, likers and ReCAWers, posts by seq (CAWGRAM, 2026-12-12).
    const following = await (await get('/api/ql1/follows/' + name.id + '?list=following')).json();
    const followers = await (await get('/api/ql1/follows/' + name.id + '?list=followers')).json();
    assert.equal(following.items.length, name.following);
    assert.equal(followers.items.length, name.followers);
    assert.ok(following.items.every((x) => Number.isSafeInteger(x.id)));
    const liked = feed.items.find((x) => x.kind !== 'recaw' && x.counts.likes > 0) || more.items.find((x) => x.kind !== 'recaw' && x.counts.likes > 0);
    if (liked) {
      const likers = await (await get('/api/ql1/actors/' + liked.seq + '?kind=like')).json();
      assert.equal(likers.items.length, liked.counts.likes, 'each liker once, as counted');
    }
    const byseq = await (await get('/api/ql1/posts?seqs=' + [one.seq, 1, one.seq].join(','))).json();
    assert.equal(byseq.items[0].seq, one.seq, 'in the order asked');
    assert.equal(byseq.items.at(-1).seq, one.seq);
    assert.ok(byseq.items.every((x) => x.kind !== 'recaw' && typeof x.cawId === 'string'));
    for (const bad of ['/api/ql1/follows/x', '/api/ql1/follows/1?list=all', '/api/ql1/actors/1?kind=bad', '/api/ql1/posts', '/api/ql1/posts?seqs=a']) {
      assert.equal((await get(bad)).status, 400, bad);
    }
    // The names' card pictures (CAWGRAM's icons, 2026-12-12): read once from the node, then kept.
    const cardRes = await get('/api/ql1/cards?ids=' + [one.author.id, 999999, one.author.id].join(','));
    assert.equal(cardRes.status, 200);
    assert.match(cardRes.headers.get('cache-control'), /max-age=86400/);
    const cardBody = await cardRes.json();
    assert.deepEqual(Object.keys(cardBody.cards), [String(one.author.id)], 'a name the reader has not seen is not read');
    assert.match(cardBody.cards[one.author.id], /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/);
    assert.deepEqual(cardBody.pending, []);
    ref.down = true;
    assert.deepEqual((await (await get('/api/ql1/cards?ids=' + one.author.id)).json()).cards, cardBody.cards, 'kept: the node is not needed again');
    // A name not read yet while the node is down: pending, and the answer is not kept by browsers (audit, 2026-12-12).
    const other = [...feed.items, ...more.items].find((x) => x.author.id !== one.author.id && x.author.name);
    const downRes = await get('/api/ql1/cards?ids=' + other.author.id);
    assert.equal(downRes.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await downRes.json(), { chainId: 766, cards: {}, pending: [other.author.id] });
    ref.down = false;
    const upRes = await get('/api/ql1/cards?ids=' + other.author.id);
    assert.match(upRes.headers.get('cache-control'), /max-age=86400/);
    assert.deepEqual(Object.keys((await upRes.json()).cards), [String(other.author.id)], 'read when the node is back');
    for (const bad of ['', '?ids=', '?ids=abc', '?ids=0', '?ids=' + Array.from({ length: 51 }, (_, i) => i + 1).join(',')]) {
      assert.equal((await get('/api/ql1/cards' + bad)).status, 400, bad.slice(0, 20));
    }
    assert.equal((await mf.dispatchFetch('https://ql1.test/api/ql1/feed', { method: 'POST', body: '{}' })).status, 405);
    assert.equal((await get('/api/ql1/feed/extra')).status, 404);

    // The node stops answering: nothing changes, the reads go on.
    ref.down = true;
    await worker.scheduled({ cron: '* * * * *' });
    assert.equal((await (await get('/api/ql1/status')).json()).status, 'READY');
    ref.down = false;

    // Other code at the CawActions address: the reader stops and says why; what it read is still served.
    ref.node = fakeQl1({ ...fx, code: fx.code + '00' });
    await worker.scheduled({ cron: '* * * * *' });
    const halted = await (await get('/api/ql1/status')).json();
    assert.equal(halted.status, 'HALTED');
    assert.equal(halted.haltedCode, 'CONTRACT_CHANGED');
    assert.equal((await get('/api/ql1/feed?limit=5')).status, 200);
    const health = await (await get('/health', null)).json();
    assert.equal(health.ok, true);
  } finally {
    await mf.dispose();
    server.close();
  }
});
