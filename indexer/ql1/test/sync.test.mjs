// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncQl1, DEFAULTS } from '../src/sync.mjs';
import { ql1Store } from '../src/d1-store.mjs';
import { decodeBatch, acceptedActions, splitMarker, QL1 } from '../src/decode.mjs';
import { sqliteD1, loadFixture, fakeQl1 } from './helpers.mjs';

const fx = loadFixture('ql1-sample.json.gz');
const node = (opts) => fakeQl1({ ...fx, creationTx: fx.creationTx }, opts);

async function freshStore() {
  const db = sqliteD1();
  const store = ql1Store(db);
  await store.ensure();
  return { db, store };
}
async function catchUp(store, rpcMaker = () => node(), opts = {}) {
  const runs = [];
  for (let i = 0; i < 40; i++) {
    const rpc = rpcMaker();
    const r = await syncQl1(store, rpc, opts);
    runs.push(r);
    assert.ok(rpc.requests <= (opts.budget ?? DEFAULTS.budget) + 11, 'run ' + i + ' used ' + rpc.requests + ' requests');
    if (r.status === 'READY') return runs;
  }
  throw new Error('did not catch up');
}

// What the sample holds, worked out directly from the recorded logs and calldata.
const expected = (() => {
  const types = [0, 0, 0, 0, 0];
  let posts = 0;
  let replies = 0;
  for (const tx of fx.txs) {
    const logs = fx.logs.filter((l) => l.transactionHash.toLowerCase() === tx.hash.toLowerCase());
    for (const a of acceptedActions(decodeBatch(tx.input), logs).accepted) {
      types[a.type] += 1;
      if (a.type === 0) { posts += 1; if (splitMarker(a.text).kind) replies += 1; }
    }
  }
  return { types, posts, actions: types.reduce((x, y) => x + y, 0), replies };
})();

test('catches up over several runs within the request budget, then stays current', async () => {
  const { db, store } = await freshStore();
  const runs = await catchUp(store, () => node(), { budget: 40 });
  assert.ok(runs.length > 1, 'with a small budget the history takes more than one run');
  const st = await store.state();
  assert.equal(st.cursor, fx.head - DEFAULTS.confirmations);
  const n = db.sql.prepare('SELECT COUNT(*) AS n FROM ql1_actions').get().n;
  assert.equal(n, fx.processedLogs, 'one row per ActionProcessed log');
  assert.equal(n, expected.actions);
  const byType = db.sql.prepare('SELECT type, COUNT(*) AS n FROM ql1_actions GROUP BY type ORDER BY type').all();
  assert.deepEqual(byType.map((r) => r.n), expected.types.filter((x) => x > 0));
  assert.ok(st.rejected > 0, 'rejected actions are counted, not stored');
  assert.equal(st.unreadable, 0);

  // Every name the rows mention was read from its card.
  const missing = db.sql.prepare(`SELECT COUNT(*) AS n FROM (SELECT sender_id AS id FROM ql1_actions UNION SELECT receiver_id FROM ql1_actions WHERE receiver_id > 0)
    WHERE id NOT IN (SELECT id FROM ql1_names WHERE name IS NOT NULL)`).get().n;
  assert.equal(missing, 0);

  // A later run with nothing new adds nothing; new blocks are read from the cursor on.
  const again = await syncQl1(store, node());
  assert.equal(again.status, 'READY');
  assert.equal(again.added, 0);
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM ql1_actions').get().n, n);
});

test('a node that has pruned the history, other code or another chain stops the reader', async () => {
  const { store } = await freshStore();
  await assert.rejects(syncQl1(store, node({ prune: fx.head - 50000 })), { code: 'RPC_NOT_ARCHIVE' });
  await assert.rejects(syncQl1(store, fakeQl1({ ...fx, code: fx.code + '00' })), { code: 'CONTRACT_CHANGED' });
  const other = node();
  const call = other.batch.bind(other);
  other.batch = async (calls) => (await call(calls)).map((r, i) => (calls[i].method === 'eth_chainId' ? '0x1' : r));
  await assert.rejects(syncQl1(store, other), { code: 'WRONG_CHAIN' });
  assert.equal((await store.state()).cursor, null, 'nothing was saved');
});

test('a node that stops answering half way leaves the store as it was', async () => {
  const { db, store } = await freshStore();
  const busyBlock = parseInt(fx.txs.at(-1).blockNumber, 16);
  let seen = 0;
  const flaky = () => node({ failOn: (method) => method === 'eth_getTransactionByHash' && ++seen > 30 });
  await assert.rejects(catchUp(store, flaky), { code: 'SOURCE_UNAVAILABLE' });
  const st = await store.state();
  const rows = db.sql.prepare('SELECT COUNT(*) AS n, MAX(block) AS last FROM ql1_actions').get();
  assert.ok(st.cursor == null || rows.last == null || rows.last <= st.cursor, 'no row past the cursor');
  assert.ok(st.cursor == null || st.cursor < busyBlock);
  await catchUp(store);
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM ql1_actions').get().n, fx.processedLogs);
});

test('the screen reads: timeline pages, a post with replies, a name, search', async () => {
  const { db, store } = await freshStore();
  await catchUp(store);

  // Paging through the whole timeline: newest first, no repeats, every post and recaw once.
  const seen = [];
  let before = null;
  for (let i = 0; i < 100; i++) {
    const page = await store.feed({ before, limit: 50 });
    seen.push(...page.items);
    if (page.next == null) break;
    before = page.next;
  }
  const keys = seen.map((x) => x.key);
  assert.equal(new Set(keys).size, keys.length, 'no repeats');
  assert.equal(seen.filter((x) => x.kind !== 'recaw').length, expected.posts, 'every post, also posts that share a cawId');
  const resolved = db.sql.prepare('SELECT COUNT(*) AS n FROM ql1_actions WHERE type = 2 AND target_seq IS NOT NULL').get().n;
  assert.equal(seen.filter((x) => x.kind === 'recaw').length, resolved, 'recaws of a known post');
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i - 1].seq > seen[i].seq, 'newest first');
  for (const item of seen) {
    assert.equal(item.chain, 'QL1');
    assert.ok(item.time > 1700000000);
    assert.ok(item.author.name, 'named ' + item.author.id);
  }
  assert.ok(seen.filter((x) => x.kind === 'recaw').every((x) => x.target && x.target.chain === 'QL1'));

  // A like belongs to the newest earlier post with its cawId by its receiver (the author), as the contract counts.
  const links = db.sql.prepare(`SELECT l.seq, l.target_seq, p.sender_id AS author, l.receiver_id, p.caw_id AS pc, l.caw_id AS lc
    FROM ql1_actions l JOIN ql1_actions p ON p.seq = l.target_seq WHERE l.type IN (1, 2)`).all();
  assert.ok(links.length > 0, 'the sample has likes of known posts');
  for (const k of links) { assert.equal(k.author, k.receiver_id); assert.equal(k.pc, k.lc); assert.ok(k.target_seq < k.seq); }
  const top = db.sql.prepare(`SELECT target_seq, COUNT(DISTINCT sender_id) AS n FROM ql1_actions WHERE type = 1 AND target_seq IS NOT NULL
    GROUP BY target_seq ORDER BY n DESC LIMIT 1`).get();
  assert.equal((await store.post(top.target_seq)).post.counts.likes, top.n);
  assert.equal(await store.post('12x'), null);
  assert.equal(await store.post(1), null);

  // A name page: follow counts as the latest follow / unfollow of each pair.
  const busiest = db.sql.prepare('SELECT receiver_id AS id FROM ql1_actions WHERE type = 3 GROUP BY receiver_id ORDER BY COUNT(*) DESC LIMIT 1').get();
  const pairs = db.sql.prepare('SELECT sender_id, type FROM ql1_actions WHERE receiver_id = ? AND type IN (3,4) ORDER BY seq').all(busiest.id);
  const last = new Map();
  for (const p of pairs) last.set(p.sender_id, p.type);
  const name = await store.name(busiest.id);
  assert.equal(name.followers, [...last.values()].filter((t) => t === 3).length);
  assert.equal((await store.name(name.name)).id, busiest.id, 'found by name too');
  assert.equal(await store.name('no_such_name_here'), null);

  // Search by a word from a post, and by a name.
  const post = seen.find((x) => x.kind === 'post' && /[a-z]{5,}/i.test(x.text));
  const word = /[a-z]{5,}/i.exec(post.text)[0];
  const found = await store.search(word);
  assert.ok(found.items.some((x) => x.cawId === post.cawId), 'found by "' + word + '"');
  assert.ok((await store.search(post.author.name)).items.length > 0);
  assert.deepEqual((await store.search('%')).items.filter((x) => !x.text.includes('%') && !x.author.name.includes('%')), []);

  // One author's timeline.
  const mine = await store.feed({ authorId: post.author.id, limit: 50 });
  assert.ok(mine.items.length > 0);
  assert.ok(mine.items.every((x) => x.author.id === post.author.id));

  const status = await store.status();
  assert.equal(status.chainId, QL1.chainId);
  assert.equal(status.counts.posts, expected.posts);
});

test('a database made for another source is refused', async () => {
  const db = sqliteD1();
  const store = ql1Store(db);
  await store.ensure();
  db.sql.prepare("UPDATE ql1_meta SET v = 'other' WHERE k = 'fingerprint'").run();
  await assert.rejects(store.ensure(), { code: 'INVALID_DATABASE' });
});

test('one sync at a time: the lock', async () => {
  const { store } = await freshStore();
  assert.equal(await store.lock('a'), true);
  assert.equal(await store.lock('b'), false);
  await store.unlock('a');
  assert.equal(await store.lock('b'), true);
});

test('posts that share a cawId stay separate, and a reply finds its parent by marker', async () => {
  const { db, store } = await freshStore();
  const empty = '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470'; // keccak256 of nothing: the first app's cawId for every post
  const row = (seq, type, sender, receiver, cawId, text = null, parent = null) => ({ seq, tx: '0x' + String(seq).padStart(64, '0'), block: Math.floor(seq / 1e6),
    time: 1700000000 + seq / 1e6, type, senderId: sender, receiverId: receiver, cawId, text, parent, refKind: parent ? 'reply' : null,
    norm: text, signedAt: 1, sender: '0x' + '11'.repeat(20) });
  const p = '0x' + 'aa'.repeat(32);
  const b64 = Buffer.from(p.slice(2), 'hex').toString('base64url');
  await store.save({ rows: [
    row(1_000_000, 0, 7, 0, empty, 'first'),
    row(2_000_000, 0, 8, 0, empty, 'second'),
    row(3_000_000, 1, 9, 7, empty, 'LIKE'),            // the like of 7's post
    row(4_000_000, 0, 7, 0, p, 'with a fresh cawId'),
    row(5_000_000, 0, 8, 0, '0x' + 'bb'.repeat(32), 'a reply', p),
    row(6_000_000, 1, 9, 8, '0x' + 'cc'.repeat(32), 'LIKE') // the first app: a random cawId, no post
  ], names: { 7: 'seven', 8: 'eight', 9: 'nine' }, cursor: 10, head: 10, rejected: 0, unreadable: 0, at: 1 });
  const { items } = await store.feed({ limit: 10 });
  assert.deepEqual(items.map((x) => x.text), ['a reply', 'with a fresh cawId', 'second', 'first']);
  assert.deepEqual(items.map((x) => x.counts.likes), [0, 0, 0, 1]);
  const parent = await store.post(4_000_000);
  assert.deepEqual(parent.replies.map((r) => r.text), ['a reply']);
  assert.equal(parent.post.counts.replies, 1);
  assert.equal(items[0].kind, 'reply');
  assert.equal(items[0].parent, 4_000_000);
  void b64; void db;
});

test('a run stops at its deadline and saves what it has; the cursor never goes back', async () => {
  const { store } = await freshStore();
  const none = await syncQl1(store, node(), { deadline: Date.now() - 1 });
  assert.equal(none.status, 'CATCHING_UP');
  assert.equal(none.added, 0);
  const first = await syncQl1(store, node(), { budget: 40 });
  assert.ok(first.cursor > 0);
  // An older run finishing late (a lower cursor) does not move it back.
  await store.save({ rows: [], names: {}, cursor: first.cursor - 50000, head: fx.head, rejected: 0, unreadable: 0, at: Date.now() });
  assert.equal((await store.state()).cursor, first.cursor);
});
