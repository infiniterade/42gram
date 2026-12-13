// SPDX-License-Identifier: AGPL-3.0-or-later
// The accounts' CAW NAMEs kept in D1 (src/token-name-store.mjs, 2026-12-12 audit): every account gets
// its name however many there are, each token is read once, in JSON-RPC batches; through the Worker's
// fetch() and its Cron step on a stand-in D1 (fake-d1.mjs) and a stand-in node.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Interface } from 'ethers';
import worker, { readNamesAfterSync } from '../worker/src/worker.mjs';
import { D1_SCHEMA } from '../src/d1-store.mjs';
import { profileFingerprint, validateProfile } from '../src/profile.mjs';
import { RETRY_UNUSABLE_MS, accountsOf, namesToRead, readNames, shownNames, tokenNameStore } from '../src/token-name-store.mjs';
import { createNameResolver, createRpcBatch } from '../real-post-trial/token-names.mjs';
import { fakeD1 } from './fake-d1.mjs';

const profile = validateProfile(JSON.parse(readFileSync(new URL('../real-post-trial/names-v4-profile.json', import.meta.url), 'utf8')));
const NFT = profile.collections[0].address;
const ref = (id) => `cawdbp:eip155:${profile.chainId}:${NFT.toLowerCase()}:${id}`;
const abi = new Interface(['function tokenURI(uint256 tokenId) view returns (string)']);
const inline = (value) => 'data:application/json;base64,' + Buffer.from(JSON.stringify(value)).toString('base64');
const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');

/** A stand-in node answering tokenURI, one call or a batch; counts requests and calls. */
function fakeNode({ down = () => false, nameOf = (id) => 'n' + id, batches = true } = {}) {
  const node = { requests: 0, calls: 0, sizes: [] };
  const one = (call) => {
    node.calls += 1;
    const id = Number(abi.decodeFunctionData('tokenURI', call.params[0].data)[0]);
    if (down(id)) return { jsonrpc: '2.0', id: call.id, error: { code: -32000, message: 'down' } };
    return { jsonrpc: '2.0', id: call.id, result: abi.encodeFunctionResult('tokenURI', [inline({ name: nameOf(id), image: svg })]) };
  };
  node.fetch = async (url, init) => {
    node.requests += 1;
    const body = JSON.parse(init.body);
    if (Array.isArray(body)) {
      node.sizes.push(body.length);
      if (!batches) return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'no batches' } });
      return Response.json(body.map(one));
    }
    return Response.json(one(body));
  };
  return node;
}
const call = (id) => ({ method: 'eth_call', params: [{ to: NFT, data: abi.encodeFunctionData('tokenURI', [id]) }, 'latest'] });
const nameIn = (answer) => JSON.parse(Buffer.from(abi.decodeFunctionResult('tokenURI', answer.result)[0].split(',')[1], 'base64')).name;

async function database({ withNamesTable = true } = {}) {
  const DB = fakeD1();
  const schema = withNamesTable ? D1_SCHEMA : D1_SCHEMA.filter((sql) => !sql.includes('token_names'));
  await DB.batch(schema.map((sql) => DB.prepare(sql)));
  return DB;
}

test('JSON-RPC batches: 100 calls a request, each answer to its own call, a bad answer only that call\'s error', async () => {
  const node = fakeNode({ down: (id) => id === 7 });
  const batch = createRpcBatch('https://rpc.test', { fetcher: node.fetch });
  const ids = Array.from({ length: 250 }, (_, i) => i + 1);
  const answers = await batch(ids.map(call));
  assert.deepEqual(node.sizes, [100, 100, 50]);
  assert.equal(answers.length, 250);
  assert.equal(nameIn(answers[0]), 'n1');
  assert.equal(nameIn(answers[249]), 'n250');
  assert.ok(answers[6].error, 'the call the node failed');
  assert.ok(answers.filter((a) => a.error).length === 1);

  // Answers out of order, one missing, one repeated, one for a call never made.
  const odd = createRpcBatch('https://rpc.test', { fetcher: async (url, init) => {
    const body = JSON.parse(init.body);
    const ok = (c, name) => ({ jsonrpc: '2.0', id: c.id, result: abi.encodeFunctionResult('tokenURI', [inline({ name })]) });
    return Response.json([ok(body[2], 'c'), ok(body[0], 'a'), ok(body[0], 'again'), { jsonrpc: '2.0', id: 999, result: '0x' }]);
  } });
  const got = await odd([call(1), call(2), call(3)]);
  assert.equal(nameIn(got[0]), 'a', 'the first answer to a call counts');
  assert.ok(got[1].error, 'no answer: an error');
  assert.equal(nameIn(got[2]), 'c');

  // A node without batches: small groups one call at a time; large ones are left for later.
  const plain = fakeNode({ batches: false });
  const small = await createRpcBatch('https://rpc.test', { fetcher: plain.fetch })([call(1), call(2)]);
  assert.deepEqual(small.map(nameIn), ['n1', 'n2']);
  const large = await createRpcBatch('https://rpc.test', { fetcher: plain.fetch })(ids.slice(0, 11).map(call));
  assert.ok(large.every((a) => a.error === 'NO_BATCH'));
  // A node that is down: every call an error, nothing thrown.
  const down = await createRpcBatch('https://rpc.test', { fetcher: async () => new Response('x', { status: 502 }) })([call(1)]);
  assert.ok(down[0].error);
  assert.throws(() => createRpcBatch('ftp://x'), /INVALID_BATCH_SETTINGS/);
  assert.throws(() => createRpcBatch('https://x', { size: 101 }), /INVALID_BATCH_SETTINGS/);
});

test('names kept in D1: all 3,927 names given out at launch get their name over a few Cron runs, each token read once', async () => {
  const DB = await database();
  const node = fakeNode();
  const batch = createRpcBatch('https://rpc.test', { fetcher: node.fetch });
  const store = tokenNameStore(DB);
  const transfers = Array.from({ length: 3927 }, (_, i) => ({ accountRef: ref(i + 1) }));
  transfers.push({ accountRef: ref(5) }, { accountRef: 'junk' }, { accountRef: ref(1).replace(NFT.toLowerCase(), '0x' + '11'.repeat(20)) }, null);
  const refs = accountsOf(transfers, { chainId: profile.chainId, collection: NFT });
  assert.equal(refs.length, 3927, 'each account once; another collection or a malformed ref is not one');
  const known = await store.load();
  let runs = 0;
  while (namesToRead(known, refs, Date.now()).length) {
    await readNames({ store, known, refs, batch, chainId: profile.chainId, collection: NFT, max: 500 });
    runs += 1;
  }
  assert.equal(runs, 8);
  assert.equal(node.calls, 3927, 'each token read once');
  assert.equal(node.requests, 40, 'in batches of 100');
  const names = shownNames(await store.load(), refs);
  assert.equal(Object.keys(names).length, 3927);
  assert.equal(names[ref(201)], 'n201');
  assert.equal(names[ref(3927)], 'n3927');
  // Kept: nothing is read again.
  await readNames({ store, known: await store.load(), refs, batch, chainId: profile.chainId, collection: NFT, max: 500 });
  assert.equal(node.calls, 3927);
});

test('a failed read is not kept (asked again); a tokenURI without a usable name is asked again after a day; a name kept for two accounts is shown for neither', async () => {
  const DB = await database();
  let down = true;
  const node = fakeNode({ down: (id) => down && id === 1, nameOf: (id) => (id === 2 ? 'Not A Name' : id === 4 ? 'twin' : id === 5 ? 'twin' : 'n' + id) });
  const batch = createRpcBatch('https://rpc.test', { fetcher: node.fetch });
  const store = tokenNameStore(DB);
  const refs = [1, 2, 3, 4, 5].map(ref);
  const known = await store.load();
  const t0 = 1_800_000_000_000;
  await readNames({ store, known, refs, batch, chainId: profile.chainId, collection: NFT, now: t0 });
  assert.deepEqual(shownNames(known, refs), { [ref(3)]: 'n3' });
  assert.equal(known.has(ref(1)), false, 'the node was down: not kept');
  assert.deepEqual(known.get(ref(2)), { name: null, readAt: t0 });
  assert.deepEqual(namesToRead(known, refs, t0 + 1000), [ref(1)]);
  assert.deepEqual(namesToRead(known, refs, t0 + RETRY_UNUSABLE_MS + 1), [ref(1), ref(2)]);
  down = false;
  await readNames({ store, known, refs, batch, chainId: profile.chainId, collection: NFT, now: t0 + 1000 });
  assert.deepEqual(shownNames(await store.load(), refs), { [ref(1)]: 'n1', [ref(3)]: 'n3' });
});

async function indexerWith(transfers, { withNamesTable = true, rpc = 'https://rpc.test' } = {}) {
  const DB = await database({ withNamesTable });
  await DB.prepare('INSERT INTO metadata (id, fingerprint, status, checkpoint, checkpoint_hash, published_at) VALUES (1, ?, ?, 10, ?, ?)')
    .bind(profileFingerprint(profile), 'READY', '0x' + 'ab'.repeat(32), Date.now()).run();
  await DB.prepare("INSERT INTO blobs (key, part, data) VALUES ('snapshot', 0, ?)").bind(JSON.stringify({
    asOfBlockNumber: 10, asOfBlockHash: '0x' + 'cd'.repeat(32), transfers, anchors: [], posts: [], likes: [], recaws: [], follows: [] })).run();
  const env = { DB, PROFILE: JSON.stringify(profile), RPC_URL: rpc, ALLOWED_ORIGINS: 'https://page.test', READ_ORIGINS: 'https://cawgram.test' };
  const get = async (path) => {
    const response = await worker.fetch(new Request('https://indexer.test' + path, { headers: { origin: 'https://cawgram.test' } }), env);
    return { status: response.status, body: await response.json() };
  };
  return { DB, env, get };
}
async function withNode(node, run) {
  const real = globalThis.fetch;
  globalThis.fetch = node.fetch;
  try { return await run(); } finally { globalThis.fetch = real; }
}

test('the Worker: a page gets the names from D1 and reads the few new ones at once; the Cron run reads the rest (2026-12-12 audit)', async () => {
  const transfers = Array.from({ length: 250 }, (_, i) => ({ accountRef: ref(i + 1) }));
  const node = fakeNode();
  await withNode(node, async () => {
    const { env, get } = await indexerWith(transfers);
    const first = await get('/api/names-v4/idgram-state');
    assert.equal(first.status, 200);
    assert.equal(Object.keys(first.body.names).length, 100, 'one batch while the page waits');
    assert.equal(node.requests, 1);
    assert.deepEqual(await readNamesAfterSync(env), { read: 150, left: 0 });
    assert.equal(node.calls, 250);
    const again = await get('/api/names-v4/idgram-state');
    assert.equal(Object.keys(again.body.names).length, 250);
    assert.equal(again.body.names[ref(250)], 'n250');
    const view = await get('/api/names-v4/idgram-view?view=home&limit=1');
    assert.equal(view.status, 200);
    assert.equal(view.body.names[ref(201)], 'n201', '42GRAM\'s pages too');
    assert.equal(node.calls, 250, 'nothing read twice');
  });
});

test('the Worker: a D1 made before the names were kept gets the table when a page asks first', async () => {
  const node = fakeNode();
  await withNode(node, async () => {
    const { DB, get } = await indexerWith([{ accountRef: ref(1) }], { withNamesTable: false, rpc: 'https://rpc-old-d1.test' });
    const page = await get('/api/names-v4/idgram-state');
    assert.equal(page.status, 200);
    assert.deepEqual(page.body.names, { [ref(1)]: 'n1' });
    assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM token_names').first()).n, 1);
    assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM token_names_sweep').first()).n, 0, 'the sweep table is made too');
  });
});

/** The same D1 binding, noting each statement it answers (the SQL and how many rows came back). */
function counted(DB, log) {
  const wrap = (statement, sql) => ({
    bind: (...values) => wrap(statement.bind(...values), sql),
    first: async (column) => { const row = await statement.first(column); log.push([sql, row ? 1 : 0]); return row; },
    all: async () => { const result = await statement.all(); log.push([sql, result.results.length]); return result; },
    run: () => statement.run(),
    raw: () => statement.raw()
  });
  return { prepare: (sql) => wrap(DB.prepare(sql), sql), batch: (list) => DB.batch(list) };
}
const snapshotWith = (transfers) => JSON.stringify({ asOfBlockNumber: 10, asOfBlockHash: '0x' + 'cd'.repeat(32), transfers,
  anchors: [], posts: [], likes: [], recaws: [], follows: [] });

test('the Worker reads few D1 rows for names: the table once per instance, then only accounts it does not know; the Cron run looks every 10 minutes once all are read (2026-12-13 audit)', async () => {
  const transfers = Array.from({ length: 120 }, (_, i) => ({ accountRef: ref(i + 1) }));
  const node = fakeNode();
  await withNode(node, async () => {
    const { DB, env, get } = await indexerWith(transfers, { rpc: 'https://rpc-rows.test' });
    const log = [];
    env.DB = counted(DB, log);
    const tableReads = () => log.filter(([sql]) => /FROM token_names(?!_)/.test(sql));
    const t0 = Date.now();
    assert.deepEqual(await readNamesAfterSync(env, { now: t0 }), { read: 120, left: 0 });
    assert.equal(tableReads().length, 1, 'the Cron run\'s look reads the table once');
    for (let i = 0; i < 3; i++) assert.equal(Object.keys((await get('/api/names-v4/idgram-state')).body.names).length, 120);
    assert.equal(tableReads().length, 1, 'pages read no name rows while the instance knows every account');
    assert.deepEqual(await readNamesAfterSync(env, { now: t0 + 60_000 }), { skipped: true });
    assert.deepEqual(await readNamesAfterSync(env, { now: t0 + 9 * 60_000 }), { skipped: true });
    assert.equal(tableReads().length, 1, 'nor the Cron run within 10 minutes of a look that left nothing (it reads one row)');
    // A name minted since: the page reads that account's row only, then the chain for it.
    await DB.prepare("UPDATE blobs SET data = ? WHERE key = 'snapshot'").bind(snapshotWith([...transfers, { accountRef: ref(121) }])).run();
    const calls = node.calls;
    const page = await get('/api/names-v4/idgram-state');
    assert.equal(page.body.names[ref(121)], 'n121');
    assert.equal(node.calls, calls + 1);
    assert.deepEqual(tableReads().slice(1).map(([sql, rows]) => [/WHERE account_ref IN/.test(sql), rows]), [[true, 0]]);
    // The next look, 10 minutes after the last one, reads the table again and finds nothing left.
    assert.deepEqual(await readNamesAfterSync(env, { now: t0 + 10 * 60_000 + 1 }), { read: 0, left: 0 });
    assert.equal(tableReads().length, 3);
    assert.equal(node.calls, calls + 1, 'nothing read twice from the chain');
  });
});

test('the Worker: cards in one JSON-RPC batch; a card the node did not give is pending', async () => {
  const node = fakeNode({ down: (id) => id === 3 });
  await withNode(node, async () => {
    const { get } = await indexerWith([1, 2, 3].map((id) => ({ accountRef: ref(id) })), { rpc: 'https://rpc-cards.test' });
    const cards = await get('/api/names-v4/cards?accounts=' + [1, 2, 3, 9].map(ref).join(','));
    assert.equal(cards.status, 200);
    assert.deepEqual(cards.body, { chainId: profile.chainId, cards: { [ref(1)]: svg, [ref(2)]: svg }, pending: [ref(3)] });
    assert.deepEqual(node.sizes, [3], 'one request for the three known accounts; 9 is not in the snapshot');
  });
});

test('the card reader keeps at most `keep` answers, the oldest going first', async () => {
  const node = fakeNode();
  const resolve = createNameResolver({ rpc: null, chainId: profile.chainId, collection: NFT, keep: 2,
    batch: createRpcBatch('https://rpc.test', { fetcher: node.fetch }) });
  assert.deepEqual(Object.keys((await resolve.cards([ref(1), ref(2)])).cards), [ref(1), ref(2)]);
  await resolve.cards([ref(3)]);
  assert.equal(node.calls, 3);
  await resolve.cards([ref(2), ref(3)]);
  assert.equal(node.calls, 3, 'the two newest are kept');
  await resolve.cards([ref(1)]);
  assert.equal(node.calls, 4, 'the oldest was let go');
});
