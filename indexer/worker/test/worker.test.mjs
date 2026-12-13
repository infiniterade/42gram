// SPDX-License-Identifier: AGPL-3.0-or-later
// The Indexer Worker's read routes in Miniflare (local D1): it gives out a
// snapshot only from a database made for its own profile (audit 09).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { buildWorker } from '../scripts/build.mjs';
import { D1_SCHEMA } from '../../src/d1-store.mjs';
import { profileFingerprint, validateProfile } from '../../src/profile.mjs';

const profile = validateProfile(JSON.parse(readFileSync(new URL('../../real-post-trial/names-v4-profile.json', import.meta.url), 'utf8')));
// Another profile: the same chain, another anchor (a trial database bound by mistake).
const other = validateProfile({ ...profile, anchorAddress: '0x' + '42'.repeat(20) });
const script = await buildWorker();
const PHOTO_A = '0x01551220' + 'aa'.repeat(32), PHOTO_B = '0x01551220' + 'bb'.repeat(32);

async function workerWith(setup) {
  const mf = new Miniflare({
    modules: true, scriptPath: script, compatibilityDate: '2025-01-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: { DB: 'indexer-' + Math.random().toString(36).slice(2) },
    bindings: { PROFILE: JSON.stringify(profile), RPC_URL: 'https://rpc.invalid', ALLOWED_ORIGINS: 'https://page.test' }
  });
  const db = await mf.getD1Database('DB');
  await setup(db);
  return { mf, get: async (path) => { const r = await mf.dispatchFetch('https://indexer.test' + path); return { status: r.status, body: await r.json() }; } };
}
const schema = (db) => db.batch(D1_SCHEMA.map((sql) => db.prepare(sql)));
const stored = (fingerprint, status = 'READY') => async (db) => {
  await schema(db);
  await db.prepare('INSERT INTO metadata (id, fingerprint, status, checkpoint, checkpoint_hash) VALUES (1, ?, ?, 10, ?)')
    .bind(fingerprint, status, '0x' + 'ab'.repeat(32)).run();
  await db.prepare("INSERT INTO blobs (key, part, data) VALUES ('snapshot', 0, ?)")
    .bind(JSON.stringify({ asOfBlockNumber: 10, asOfBlockHash: '0x' + 'cd'.repeat(32), transfers: [], anchors: [], recaws: [],
      posts: [{ postId: '0x01', deleted: false, media: [{ cidBytes: PHOTO_A }] }, { postId: '0x02', deleted: true, media: [{ cidBytes: PHOTO_A }, { cidBytes: PHOTO_B }] }] })).run();
};

test('a READY database of this profile: snapshot and health', async () => {
  const { mf, get } = await workerWith(stored(profileFingerprint(profile)));
  try {
    assert.equal((await get('/api/names-v4/snapshot')).status, 200);
    const health = await get('/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.status, 'READY');
  } finally { await mf.dispose(); }
});

test('idgram-state gives the pages each record without its envelope; /snapshot keeps the whole evidence (2026-12-05)', async () => {
  const anchor = { position: [10, 0, 0], txHash: '0x' + 'aa'.repeat(32), blockHash: '0x' + 'bb'.repeat(32), eventCommitment: '0x01',
    envelopeHex: '0x' + 'dd'.repeat(800), bodyCID: 'bafy1', envelopeCID: 'bafy2', kind: 'post.create', accountRef: 'x' };
  const setup = async (db) => {
    await stored(profileFingerprint(profile))(db);
    await db.prepare("UPDATE blobs SET data = ? WHERE key = 'snapshot'")
      .bind(JSON.stringify({ asOfBlockNumber: 10, asOfBlockHash: '0x' + 'cd'.repeat(32), transfers: [], anchors: [anchor], recaws: [], posts: [] })).run();
  };
  const { mf, get } = await workerWith(setup);
  try {
    const page = await get('/api/names-v4/idgram-state');
    assert.equal(page.status, 200);
    const sent = page.body.snapshot.anchors[0];
    for (const field of ['envelopeHex', 'bodyCID', 'envelopeCID', 'blockHash']) assert.equal(field in sent, false, field);
    assert.deepEqual([sent.txHash, sent.eventCommitment, sent.kind, sent.accountRef], [anchor.txHash, '0x01', 'post.create', 'x']);
    const whole = await get('/api/names-v4/snapshot');
    assert.equal(whole.body.anchors[0].envelopeHex, anchor.envelopeHex);
  } finally { await mf.dispose(); }
});

test('idgram-view gives one page\'s part, and refuses a request it cannot read (2026-12-06)', async () => {
  const { mf, get } = await workerWith(stored(profileFingerprint(profile)));
  try {
    const page = await get('/api/names-v4/idgram-view?view=home&limit=1');
    assert.equal(page.status, 200);
    assert.equal(page.body.snapshot.partial, true);
    assert.equal(page.body.snapshot.view.limit, 1);
    assert.deepEqual(page.body.snapshot.anchors, []);
    assert.equal((await get('/api/names-v4/idgram-view?view=everything')).status, 400);
  } finally { await mf.dispose(); }
});

test('a READY database of another profile gives out nothing, and health says so', async () => {
  const { mf, get } = await workerWith(stored(profileFingerprint(other)));
  try {
    for (const path of ['/api/names-v4/snapshot', '/api/names-v4/idgram-state', '/api/names-v4/idgram-view?view=home']) {
      const answer = await get(path);
      assert.equal(answer.status, 503, path);
      assert.equal(answer.body.error, 'DATABASE_PROFILE_MISMATCH', path);
    }
    const health = await get('/health');
    assert.equal(health.status, 503);
    assert.deepEqual([health.body.ok, health.body.status], [false, 'PROFILE_MISMATCH']);
  } finally { await mf.dispose(); }
});

test('before the first sync: nothing to give out, and health is not ok', async () => {
  for (const setup of [async () => {}, schema]) {
    const { mf, get } = await workerWith(setup);
    try {
      assert.equal((await get('/api/names-v4/snapshot')).status, 503);
      const health = await get('/health');
      assert.equal(health.status, 200);
      assert.deepEqual([health.body.ok, health.body.status], [false, 'EMPTY']);
    } finally { await mf.dispose(); }
  }
});

test('a HALTED database of this profile gives out nothing', async () => {
  const { mf, get } = await workerWith(stored(profileFingerprint(profile), 'HALTED'));
  try {
    assert.equal((await get('/api/names-v4/snapshot')).body.error, 'HALTED');
    assert.equal((await get('/health')).body.ok, false);
  } finally { await mf.dispose(); }
});

test('the photo server asks how many live and deleted posts carry a photo (audit 14)', async () => {
  const { mf, get } = await workerWith(stored(profileFingerprint(profile)));
  try {
    const a = await get('/v1/media/' + PHOTO_A);
    assert.equal(a.status, 200);
    assert.deepEqual([a.body.cidBytes, a.body.livePosts, a.body.deletedPosts, a.body.asOfBlockNumber], [PHOTO_A, 1, 1, 10]);
    const b = await get('/v1/media/' + PHOTO_B.toUpperCase().replace('0X', '0x'));
    assert.deepEqual([b.body.livePosts, b.body.deletedPosts], [0, 1]);
    assert.equal((await get('/v1/media/0x1234')).status, 404);
  } finally { await mf.dispose(); }
  // Not from another profile's database.
  const other2 = await workerWith(stored(profileFingerprint(other)));
  try { assert.equal((await other2.get('/v1/media/' + PHOTO_A)).body.error, 'DATABASE_PROFILE_MISMATCH'); }
  finally { await other2.mf.dispose(); }
});

test('cards: each known account\'s CAW NAME picture, read-only pages included; unknown accounts are not read (2026-12-12)', async () => {
  const { Interface } = await import('ethers');
  const abi = new Interface(['function tokenURI(uint256 tokenId) view returns (string)']);
  const nft = profile.collections[0].address.toLowerCase();
  const acct = (id) => `cawdbp:eip155:${profile.chainId}:${nft}:${id}`;
  const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  const asked = [];
  const mf = new Miniflare({
    modules: true, scriptPath: script, compatibilityDate: '2025-01-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: { DB: 'indexer-' + Math.random().toString(36).slice(2) },
    bindings: { PROFILE: JSON.stringify(profile), RPC_URL: 'https://rpc.test', ALLOWED_ORIGINS: 'https://page.test', READ_ORIGINS: 'https://cawgram.test' },
    // The cards are read in one JSON-RPC batch (2026-12-12 audit); a single call is answered too.
    outboundService: async (request) => {
      const body = await request.json();
      const one = ({ id, params }) => {
        const token = Number(abi.decodeFunctionData('tokenURI', params[0].data)[0]);
        asked.push(token);
        if (token === 8) return { jsonrpc: '2.0', id, error: { code: -32000, message: 'node down' } };
        const uri = 'data:application/json;base64,' + Buffer.from(JSON.stringify({ name: 'n' + token, image: svg })).toString('base64');
        return { jsonrpc: '2.0', id, result: abi.encodeFunctionResult('tokenURI', [uri]) };
      };
      return Response.json(Array.isArray(body) ? body.map(one) : one(body));
    }
  });
  try {
    const db = await mf.getD1Database('DB');
    await stored(profileFingerprint(profile))(db);
    await db.prepare("UPDATE blobs SET data = ? WHERE key = 'snapshot'").bind(JSON.stringify({ asOfBlockNumber: 10, asOfBlockHash: '0x' + 'cd'.repeat(32),
      transfers: [{ accountRef: acct(5) }, { accountRef: acct(6) }, { accountRef: acct(8) }], anchors: [], recaws: [], posts: [] })).run();
    const r = await mf.dispatchFetch('https://indexer.test/api/names-v4/cards?accounts=' + [acct(5), acct(7), acct(6)].join(','),
      { headers: { origin: 'https://cawgram.test' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://cawgram.test');
    assert.deepEqual(await r.json(), { chainId: profile.chainId, cards: { [acct(5)]: svg, [acct(6)]: svg }, pending: [] });
    assert.deepEqual(asked.sort(), [5, 6], 'token 7 is not in the snapshot and is never read');
    // The node did not answer for token 8: pending, so the page asks again later (audit, 2026-12-12).
    const failed = await (await mf.dispatchFetch('https://indexer.test/api/names-v4/cards?accounts=' + [acct(5), acct(8)].join(','))).json();
    assert.deepEqual(failed, { chainId: profile.chainId, cards: { [acct(5)]: svg }, pending: [acct(8)] });
    for (const q of ['', '?accounts=', '?accounts=' + Array.from({ length: 51 }, (_, i) => acct(i)).join(',')]) {
      assert.equal((await mf.dispatchFetch('https://indexer.test/api/names-v4/cards' + q)).status, 400, q.slice(0, 20));
    }
  } finally { await mf.dispose(); }
});

test('post-history: a post\'s versions from the snapshot; a malformed or unknown id is refused (2026-12-12)', async () => {
  const { encode } = await import('@ipld/dag-cbor');
  const { getBytes, hexlify } = await import('ethers');
  const pid = '0x' + 'ab'.repeat(32);
  const env = (body) => hexlify(encode({ v: 2, body, auth: {}, sig: new Uint8Array(65) }));
  const setup = async (db) => {
    await stored(profileFingerprint(profile))(db);
    await db.prepare("UPDATE blobs SET data = ? WHERE key = 'snapshot'").bind(JSON.stringify({ asOfBlockNumber: 10, asOfBlockHash: '0x' + 'cd'.repeat(32),
      transfers: [], recaws: [],
      posts: [{ postId: pid, accountRef: 'acct', text: 'edited', anchoredAt: '100', editedAt: '200', deleted: true, media: [] }],
      anchors: [
        { position: [1, 0, 0], accountRef: 'acct', eventCommitment: pid, kind: 'post.create', admission: 'VALID_PENDING_FINALITY', anchoredAt: '100', envelopeHex: env({ kind: 'post.create', text: 'first', media: [] }) },
        { position: [2, 0, 0], accountRef: 'acct', eventCommitment: '0x' + '02'.repeat(32), kind: 'post.update', admission: 'VALID_PENDING_FINALITY', anchoredAt: '200', envelopeHex: env({ kind: 'post.update', target: getBytes(pid), text: 'edited', media: [] }) },
        { position: [3, 0, 0], accountRef: 'acct', eventCommitment: '0x' + '03'.repeat(32), kind: 'post.delete', admission: 'VALID_PENDING_FINALITY', anchoredAt: '300', envelopeHex: env({ kind: 'post.delete', target: getBytes(pid) }) }
      ] })).run();
  };
  const { mf, get } = await workerWith(setup);
  try {
    const h = await get('/api/names-v4/post-history?id=' + pid);
    assert.equal(h.status, 200);
    assert.deepEqual(h.body.versions.map((v) => v.text), ['first', 'edited']);
    assert.equal(h.body.deleted, true);
    assert.equal(h.body.deletion.anchoredAt, '300');
    assert.equal((await get('/api/names-v4/post-history?id=junk')).status, 400);
    assert.equal((await get('/api/names-v4/post-history?id=0x' + 'cd'.repeat(32))).status, 404);
  } finally { await mf.dispose(); }
});
