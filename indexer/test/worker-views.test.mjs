// SPDX-License-Identifier: AGPL-3.0-or-later
// The Indexer Worker's idgram-view (src/page-views.mjs) through its fetch(), on a stand-in D1
// (fake-d1.mjs), so it runs without Miniflare: the route, the checks of the request, and the index
// kept while the published snapshot is the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../worker/src/worker.mjs';
import { D1_SCHEMA } from '../src/d1-store.mjs';
import { profileFingerprint, validateProfile } from '../src/profile.mjs';
import { fakeD1 } from './fake-d1.mjs';
import { fakeSnapshot, refOf } from '../../web/test/fake-snapshot.mjs';

const profile = validateProfile(JSON.parse(readFileSync(new URL('../real-post-trial/names-v4-profile.json', import.meta.url), 'utf8')));
const other = validateProfile({ ...profile, anchorAddress: '0x' + '42'.repeat(20) });
const ORIGIN = 'https://page.test';

async function indexerWith(snapshot, { fingerprint = profileFingerprint(profile), published = Date.now(), status = 'READY' } = {}) {
  const DB = fakeD1();
  await DB.batch(D1_SCHEMA.map((sql) => DB.prepare(sql)));
  await DB.prepare('INSERT INTO metadata (id, fingerprint, status, checkpoint, checkpoint_hash, published_at) VALUES (1, ?, ?, 10, ?, ?)')
    .bind(fingerprint, status, '0x' + 'ab'.repeat(32), published).run();
  await DB.prepare("INSERT INTO blobs (key, part, data) VALUES ('snapshot', 0, ?)").bind(JSON.stringify(snapshot)).run();
  const env = { DB, PROFILE: JSON.stringify(profile), RPC_URL: 'https://rpc.invalid', ALLOWED_ORIGINS: ORIGIN };
  const get = async (path, origin = ORIGIN) => {
    const response = await worker.fetch(new Request('https://indexer.test' + path, { headers: { origin } }), env);
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
  return { DB, env, get };
}

test('idgram-view: one page of the snapshot, with its counts and the names', async () => {
  const snapshot = fakeSnapshot({ seed: 3, events: 600 });
  const { get } = await indexerWith(snapshot, { published: 1001 });
  const answer = await get('/api/names-v4/idgram-view?view=home&limit=10&viewer=' + encodeURIComponent(refOf(2)));
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(answer.headers.get('cache-control'), 'no-store');
  assert.equal(answer.body.mode, 'MAINNET_READ_ONLY');
  assert.equal(answer.body.profile.chainId, profile.chainId);
  const page = answer.body.snapshot;
  assert.equal(page.partial, true);
  assert.equal(page.view.limit, 10);
  assert.equal(page.view.more, true);
  assert.ok(page.posts.filter((p) => !p.context).length + page.recaws.filter((r) => !r.context).length === 10);
  assert.ok(page.counts && page.notes);
  assert.deepEqual(page.anchors, []);
  assert.equal(typeof answer.body.names, 'object');
  assert.ok(JSON.stringify(answer.body).length < JSON.stringify(snapshot).length / 5);
});

test('idgram-view: the index is kept until a sync publishes another snapshot', async () => {
  const first = fakeSnapshot({ seed: 4, events: 300 });
  const { DB, get } = await indexerWith(first, { published: 2002 });
  const path = '/api/names-v4/idgram-view?view=none';
  assert.equal((await get(path)).body.snapshot.asOfBlockNumber, first.asOfBlockNumber);
  // The same publication: the kept index answers (the stored text is not read again).
  await DB.prepare("UPDATE blobs SET data = ? WHERE key = 'snapshot'").bind(JSON.stringify({ ...first, asOfBlockNumber: 1 })).run();
  assert.equal((await get(path)).body.snapshot.asOfBlockNumber, first.asOfBlockNumber);
  // Another publication: read and indexed again.
  await DB.prepare('UPDATE metadata SET published_at = 2003 WHERE id = 1').run();
  assert.equal((await get(path)).body.snapshot.asOfBlockNumber, 1);
});

test('idgram-view: a request it cannot read is 400; another profile\'s or a halted database gives nothing', async () => {
  const snapshot = fakeSnapshot({ seed: 5, events: 100 });
  const { get } = await indexerWith(snapshot, { published: 3003 });
  for (const query of ['view=all', 'view=account', 'view=topic&t=x', 'view=post']) {
    const answer = await get('/api/names-v4/idgram-view?' + query);
    assert.equal(answer.status, 400, query);
    assert.equal(answer.body.error, 'BAD_VIEW');
  }
  const foreign = await indexerWith(snapshot, { fingerprint: profileFingerprint(other), published: 3004 });
  const refused = await foreign.get('/api/names-v4/idgram-view?view=home');
  assert.deepEqual([refused.status, refused.body.error], [503, 'DATABASE_PROFILE_MISMATCH']);
  const halted = await indexerWith(snapshot, { status: 'HALTED', published: 3005 });
  const stopped = await halted.get('/api/names-v4/idgram-view?view=home');
  assert.deepEqual([stopped.status, stopped.body.error], [503, 'HALTED']);
});

test('idgram-state still gives the whole snapshot (CAWGRAM, and pages before idgram-view)', async () => {
  const snapshot = fakeSnapshot({ seed: 6, events: 120 });
  const { get } = await indexerWith(snapshot, { published: 4004 });
  const answer = await get('/api/names-v4/idgram-state');
  assert.equal(answer.status, 200);
  assert.equal(answer.body.snapshot.posts.length, snapshot.posts.length);
  assert.equal(answer.body.snapshot.anchors.length, snapshot.anchors.length);
  assert.equal('envelopeHex' in answer.body.snapshot.anchors[0], false);
});

test('a page\'s sync goes on when the page is left: it is handed to waitUntil, and its lock is let go (2026-12-06)', async () => {
  const { DB, env } = await indexerWith(fakeSnapshot({ seed: 3, events: 50 }));
  const kept = [];
  const ctx = { waitUntil: (promise) => kept.push(promise) };
  // No chain to read here (rpc.invalid): the sync fails as passing, and still answers.
  const response = await worker.fetch(new Request('https://indexer.test/api/names-v4/sync', { method: 'POST', body: '{}',
    headers: { origin: ORIGIN, 'content-type': 'application/json' } }), env, ctx);
  assert.equal(kept.length, 1);
  await Promise.all(kept);
  assert.equal(response.status, 503);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM locks WHERE name = 'sync'").first()).n, 0);
  // Without a ctx (a server that does not cancel), the same.
  const plain = await worker.fetch(new Request('https://indexer.test/api/names-v4/sync', { method: 'POST', body: '{}',
    headers: { origin: ORIGIN, 'content-type': 'application/json' } }), env);
  assert.equal(plain.status, 503);
});
