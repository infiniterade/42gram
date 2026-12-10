// SPDX-License-Identifier: AGPL-3.0-or-later
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { CID } from 'multiformats/cid';
import { sha256 } from 'multiformats/hashes/sha2';
import { buildWorker } from '../scripts/build.mjs';
import { mediaCid } from '../../web/src/media.mjs';
import { MEDIA_FREE_SQL, RELEASE_HOLD_SECONDS, mediaMode } from '../src/media.mjs';

// Post images: an R2 bucket (production and development) and Pinata (when no bucket is bound), with
// local stand-ins for Pinata and the Indexer. No Cloudflare account, no real Pinata.
const ORIGIN = 'https://idgram.example';
const png = (seed) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed, 1, 2, 3]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]);
const cidHex = (cid) => '0x' + Buffer.from(CID.parse(cid).bytes).toString('hex');
let schema, bucketMf, pinataMf, stub, base, requests, pinataReply, deleteStatus, usage, indexerDown, hold, asked;

async function worker(bindings, extra = {}) {
  const mf = new Miniflare({
    modules: true, scriptPath: await buildWorker(), compatibilityDate: '2025-01-01', cf: false,
    d1Databases: { DB: crypto.randomUUID() },
    bindings: { CHAIN_ID: '421018', ACCOUNT_COLLECTIONS: '0x' + '11'.repeat(20), ALLOWED_ORIGINS: ORIGIN,
      RPC_URL: 'https://rpc.example', IPFS_GATEWAY: 'https://gateway.example/ipfs/', ...bindings },
    ...extra
  });
  const db = await mf.getD1Database('DB');
  for (const statement of schema.split(';').map((s) => s.replace(/--[^\n]*/g, '').trim()).filter(Boolean)) {
    await db.prepare(statement).run();
  }
  return mf;
}
before(async () => {
  schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  // One local server stands in for Pinata (/v3/...) and the Indexer (/v1/media/...).
  stub = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization,
        type: req.headers['content-type'], body: Buffer.concat(chunks).toString('latin1') });
      const send = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'POST' && req.url === '/v3/files') return send(pinataReply.status, pinataReply.body);
      if (req.method === 'DELETE' && req.url.startsWith('/v3/files/public/')) return send(deleteStatus, { data: null });
      const used = /^\/v1\/media\/(0x[0-9a-f]{72})$/.exec(req.url);
      if (req.method === 'GET' && used) {
        if (indexerDown) return send(503, { error: 'DATABASE_STALE' });
        const reply = () => send(200, { cidBytes: used[1], livePosts: 0, deletedPosts: 0, ...usage[used[1]] });
        // A held reply: the release is half way, waiting for the Indexer.
        if (hold) { asked?.(); return hold.then(reply); }
        return reply();
      }
      send(404, { error: 'NOT_FOUND' });
    });
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => stub.once('listening', resolve));
  base = `http://127.0.0.1:${stub.address().port}`;
  bucketMf = await worker({ MEDIA_UPLOADS_PER_HOUR: '3', INDEXER_URL: base }, { r2Buckets: ['MEDIA'] });
  pinataMf = await worker({ PINATA_JWT: 'test-jwt', PINATA_UPLOAD_URL: base + '/v3/files',
    PINATA_API_URL: base + '/v3', INDEXER_URL: base, MEDIA_RELEASES_PER_HOUR: '20' });
});
after(async () => { await bucketMf?.dispose(); await pinataMf?.dispose(); stub?.close(); });
beforeEach(() => { requests = []; usage = {}; indexerDown = false; deleteStatus = 200; hold = null; asked = null; });

const upload = (mf, bytes, headers = {}) => mf.dispatchFetch('https://profiles.test/v1/media', {
  method: 'POST', headers: { 'content-type': 'application/octet-stream', origin: ORIGIN, 'cf-connecting-ip': '198.51.100.7', ...headers },
  body: bytes
});
const release = (mf, cids, headers = {}) => mf.dispatchFetch('https://profiles.test/v1/media/release', {
  method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, 'cf-connecting-ip': '192.0.2.50', ...headers },
  body: JSON.stringify({ cids })
});
const statusOf = async (response) => (await response.json()).results.map((r) => r.status);

test('bucket mode: upload, read back, dedupe, and refuse non-images', async () => {
  const bytes = png(1);
  const response = await upload(bucketMf, bytes);
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json();
  assert.deepEqual(result, { cid: await mediaCid(bytes), mime: 'image/png', sizeBytes: bytes.length });
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN);

  const image = await bucketMf.dispatchFetch('https://profiles.test/v1/media/' + result.cid);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(image.headers.get('content-security-policy'), "default-src 'none'");
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), bytes);
  const head = await bucketMf.dispatchFetch('https://profiles.test/v1/media/' + result.cid, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(image.headers.get('access-control-allow-origin'), null, 'no page asked');
  // A page on an allowed origin (the published trial page) may ask with fetch() whether a photo is kept.
  const asked = await bucketMf.dispatchFetch('https://profiles.test/v1/media/' + result.cid, { method: 'HEAD', headers: { origin: ORIGIN } });
  assert.equal(asked.status, 200);
  assert.equal(asked.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(asked.headers.get('content-type'), 'image/png');
  assert.equal(asked.headers.get('cross-origin-resource-policy'), 'cross-origin');

  assert.deepEqual(await (await upload(bucketMf, bytes)).json(), result);
  const svg = await upload(bucketMf, new TextEncoder().encode('<svg onload="alert(1)"/>'));
  assert.deepEqual([svg.status, (await svg.json()).error], [415, 'UNSUPPORTED_IMAGE']);
  const big = await upload(bucketMf, png(2), { 'content-length': String(10485761) }).catch(() => null);
  if (big) assert.equal(big.status, 413);
  const noOrigin = await bucketMf.dispatchFetch('https://profiles.test/v1/media', { method: 'POST', body: png(3) });
  assert.equal(noOrigin.status, 403);
  const other = await upload(bucketMf, png(4), { origin: 'https://evil.example' });
  assert.equal(other.status, 403);
  for (const path of ['/v1/media/bafkreinotreal', '/v1/media/' + await mediaCid(png(99))]) {
    assert.equal((await bucketMf.dispatchFetch('https://profiles.test' + path)).status, 404);
  }
});

test('bucket mode: hourly upload limit per client', async () => {
  const ip = { 'cf-connecting-ip': '203.0.113.9' };
  for (const seed of [10, 11, 12]) assert.equal((await upload(bucketMf, png(seed), ip)).status, 200);
  const blocked = await upload(bucketMf, png(13), ip);
  assert.deepEqual([blocked.status, (await blocked.json()).error], [429, 'TOO_MANY_UPLOADS']);
  assert.equal((await upload(bucketMf, png(13), { 'cf-connecting-ip': '203.0.113.10' })).status, 200);
});

test('release: a photo goes only when every post that shows it is deleted', async () => {
  const { cid } = await (await upload(bucketMf, png(40), { 'cf-connecting-ip': '203.0.113.40' })).json();
  const served = () => bucketMf.dispatchFetch('https://profiles.test/v1/media/' + cid).then((r) => r.status);
  // Uploaded but not posted, or still shown by a live post: kept.
  assert.deepEqual(await statusOf(await release(bucketMf, [cid])), ['not_posted']);
  usage[cidHex(cid)] = { livePosts: 1, deletedPosts: 1 };
  assert.deepEqual(await statusOf(await release(bucketMf, [cid])), ['in_use']);
  // The Indexer cannot answer: nothing is removed.
  indexerDown = true;
  assert.deepEqual(await statusOf(await release(bucketMf, [cid])), ['unknown']);
  indexerDown = false;
  assert.equal(await served(), 200);
  assert.ok(requests.some((r) => r.method === 'GET' && r.url === '/v1/media/' + cidHex(cid)));
  // Only deleted posts show it: removed from the bucket and no longer served.
  usage[cidHex(cid)] = { livePosts: 0, deletedPosts: 2 };
  const done = await release(bucketMf, [cid, 'not-a-cid', await mediaCid(png(98))]);
  assert.equal(done.headers.get('access-control-allow-origin'), ORIGIN);
  assert.deepEqual(await statusOf(done), ['released', 'not_stored', 'not_stored']);
  assert.equal(await served(), 404);
  assert.equal((await bucketMf.dispatchFetch('https://profiles.test/v1/media/' + cid, { method: 'HEAD' })).status, 404);
  assert.equal(await (await bucketMf.getR2Bucket('MEDIA')).head(cid), null);
  assert.deepEqual(await statusOf(await release(bucketMf, [cid])), ['not_stored']);
  // The same photo picked again later is stored afresh.
  assert.equal((await (await upload(bucketMf, png(40), { 'cf-connecting-ip': '203.0.113.41' })).json()).cid, cid);
  assert.equal(await served(), 200);
});

test('release: a photo that a profile uses as its header stays, even when its posts are deleted', async () => {
  const { cid } = await (await upload(bucketMf, png(45), { 'cf-connecting-ip': '203.0.113.45' })).json();
  const db = await bucketMf.getD1Database('DB');
  await db.prepare(`INSERT INTO profiles (account_ref, owner, name, bio, header_cid, updated_at, stored_at, signature)
    VALUES (?,?,?,?,?,?,?,?)`).bind('cawdbp:eip155:421018:0x' + '11'.repeat(20) + ':6', '0x' + '33'.repeat(20), '', '', cid,
    1, 1, '0x').run();
  usage[cidHex(cid)] = { livePosts: 0, deletedPosts: 1 };
  assert.deepEqual(await statusOf(await release(bucketMf, [cid])), ['in_use']);
  assert.equal((await bucketMf.dispatchFetch('https://profiles.test/v1/media/' + cid)).status, 200);
  await db.prepare('UPDATE profiles SET header_cid=NULL').run();
  assert.deepEqual(await statusOf(await release(bucketMf, [cid])), ['released']);
});

test('release: a photo that a profile uses as its icon stays, even when its posts are deleted', async () => {
  const { cid } = await (await upload(bucketMf, png(44), { 'cf-connecting-ip': '203.0.113.44' })).json();
  const db = await bucketMf.getD1Database('DB');
  await db.prepare(`INSERT INTO profiles (account_ref, owner, name, bio, avatar_cid, updated_at, stored_at, signature)
    VALUES (?,?,?,?,?,?,?,?)`).bind('cawdbp:eip155:421018:0x' + '11'.repeat(20) + ':5', '0x' + '33'.repeat(20), '', '', cid,
    1, 1, '0x').run();
  usage[cidHex(cid)] = { livePosts: 0, deletedPosts: 1 };
  assert.deepEqual(await statusOf(await release(bucketMf, [cid])), ['in_use']);
  assert.equal((await bucketMf.dispatchFetch('https://profiles.test/v1/media/' + cid)).status, 200);
  // Once no profile uses it any more, the deleted post's photo can go.
  await db.prepare('UPDATE profiles SET avatar_cid=NULL').run();
  assert.deepEqual(await statusOf(await release(bucketMf, [cid])), ['released']);
});

test('release: requests are checked and limited', async () => {
  const cid = await mediaCid(png(50));
  const noOrigin = await bucketMf.dispatchFetch('https://profiles.test/v1/media/release', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cids: [cid] }) });
  assert.equal(noOrigin.status, 403);
  assert.equal((await release(bucketMf, [cid], { origin: 'https://evil.example' })).status, 403);
  assert.equal((await release(bucketMf, [cid, cid, cid, cid, cid])).status, 400);
  assert.equal((await release(bucketMf, [])).status, 400);
  const form = await bucketMf.dispatchFetch('https://profiles.test/v1/media/release', {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'text/plain' }, body: 'x' });
  assert.equal(form.status, 415);
  const preflight = await bucketMf.dispatchFetch('https://profiles.test/v1/media/release', {
    method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST' } });
  assert.equal(preflight.status, 204);
  const ip = { 'cf-connecting-ip': '203.0.113.60' };
  for (let i = 0; i < 60; i += 1) assert.equal((await release(bucketMf, [cid], ip)).status, 200);
  const blocked = await release(bucketMf, [cid], ip);
  assert.deepEqual([blocked.status, (await blocked.json()).error], [429, 'TOO_MANY_RELEASES']);
});

test('Pinata mode: uploads to public IPFS and serves through the gateway', async () => {
  const dagPb = CID.createV1(0x70, await sha256.digest(jpeg)).toString();
  pinataReply = { status: 200, body: { data: { id: 'file-jpeg-1', cid: dagPb, size: jpeg.length } } };
  const response = await upload(pinataMf, jpeg);
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await response.json(), { cid: dagPb, mime: 'image/jpeg', sizeBytes: jpeg.length });
  const sent = requests.filter((r) => r.method === 'POST');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].auth, 'Bearer test-jwt');
  assert.match(sent[0].type, /^multipart\/form-data/);
  assert.match(sent[0].body, /name="network"\r\n\r\npublic/);
  const image = await pinataMf.dispatchFetch('https://profiles.test/v1/media/' + dagPb, { redirect: 'manual' });
  assert.equal(image.status, 302);
  assert.equal(image.headers.get('location'), 'https://gateway.example/ipfs/' + dagPb);
});

test('Pinata mode: release deletes the file at Pinata; a failed delete keeps it', async () => {
  const bytes = png(70);
  const cid = CID.createV1(0x70, await sha256.digest(bytes)).toString();
  pinataReply = { status: 200, body: { data: { id: 'file-70', cid } } };
  assert.equal((await upload(pinataMf, bytes)).status, 200);
  usage[cidHex(cid)] = { livePosts: 0, deletedPosts: 1 };
  const served = () => pinataMf.dispatchFetch('https://profiles.test/v1/media/' + cid, { redirect: 'manual' }).then((r) => r.status);
  deleteStatus = 500;
  assert.deepEqual(await statusOf(await release(pinataMf, [cid])), ['unknown']);
  assert.equal(await served(), 302);
  deleteStatus = 200;
  assert.deepEqual(await statusOf(await release(pinataMf, [cid])), ['released']);
  const deletes = requests.filter((r) => r.method === 'DELETE');
  assert.deepEqual(deletes.map((r) => [r.url, r.auth]), [
    ['/v3/files/public/file-70', 'Bearer test-jwt'], ['/v3/files/public/file-70', 'Bearer test-jwt']]);
  assert.equal(await served(), 404);
  // Already gone at Pinata (404) also counts as removed.
  const again = png(71);
  const cid2 = CID.createV1(0x70, await sha256.digest(again)).toString();
  pinataReply = { status: 200, body: { data: { id: 'file-71', cid: cid2 } } };
  await upload(pinataMf, again);
  usage[cidHex(cid2)] = { deletedPosts: 3 };
  deleteStatus = 404;
  assert.deepEqual(await statusOf(await release(pinataMf, [cid2])), ['released']);
});

test('Pinata mode: a refused upload or an unusable reply is reported, nothing is stored', async () => {
  pinataReply = { status: 401, body: { error: 'unauthorized' } };
  const refused = await upload(pinataMf, png(20));
  assert.deepEqual([refused.status, (await refused.json()).error], [502, 'STORAGE_REJECTED']);
  pinataReply = { status: 200, body: { data: { id: 'x', cid: 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG' } } };
  const v0 = await upload(pinataMf, png(21));
  assert.deepEqual([v0.status, (await v0.json()).error], [502, 'STORAGE_BAD_CID']);
  pinataReply = { status: 200, body: { data: { cid: await mediaCid(png(22)) } } };
  const noId = await upload(pinataMf, png(22));
  assert.deepEqual([noId.status, (await noId.json()).error], [502, 'STORAGE_BAD_CID']);
  const notStored = await pinataMf.dispatchFetch('https://profiles.test/v1/media/' + await mediaCid(png(21)));
  assert.equal(notStored.status, 404);
});

test('without Pinata or a bucket, uploads and releases are unavailable', async () => {
  const mf = await worker({});
  const response = await upload(mf, png(30));
  assert.deepEqual([response.status, (await response.json()).error], [503, 'MEDIA_UNAVAILABLE']);
  const off = await release(mf, [await mediaCid(png(30))]);
  assert.deepEqual([off.status, (await off.json()).error], [503, 'RELEASE_UNAVAILABLE']);
  await mf.dispose();
});

test('MEDIA_UPLOADS "off" (the public testnet): no uploads even with a bucket, and /health says so', async () => {
  assert.equal(mediaMode({ MEDIA: {}, MEDIA_UPLOADS: 'off' }), null);
  assert.equal(mediaMode({ PINATA_JWT: 'x', MEDIA_UPLOADS: 'off' }), null);
  assert.equal(mediaMode({ MEDIA: {} }), 'bucket');
  const mf = await worker({ MEDIA_UPLOADS: 'off' }, { r2Buckets: ['MEDIA'] });
  const response = await upload(mf, png(31));
  assert.deepEqual([response.status, (await response.json()).error], [503, 'MEDIA_UNAVAILABLE']);
  const health = await (await mf.dispatchFetch('https://profiles.test/health')).json();
  assert.equal(health.uploads, false);
  await mf.dispose();
  const open = await worker({}, { r2Buckets: ['MEDIA'] });
  assert.equal((await (await open.dispatchFetch('https://profiles.test/health')).json()).uploads, true);
  await open.dispose();
});

test('with both an R2 bucket and a Pinata JWT, new photos go to the bucket', async () => {
  const mf = await worker({ PINATA_JWT: 'test-jwt', PINATA_UPLOAD_URL: base + '/v3/files', INDEXER_URL: base }, { r2Buckets: ['MEDIA'] });
  const bytes = png(80);
  const response = await upload(mf, bytes, { 'cf-connecting-ip': '203.0.113.80' });
  assert.equal(response.status, 200, await response.clone().text());
  const { cid } = await response.json();
  assert.equal(cid, await mediaCid(bytes));
  assert.equal(requests.filter((r) => r.method === 'POST').length, 0);
  assert.notEqual(await (await mf.getR2Bucket('MEDIA')).head(cid), null);
  const image = await mf.dispatchFetch('https://profiles.test/v1/media/' + cid);
  assert.equal(image.status, 200);
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), bytes);
  await mf.dispose();
});

test('all stored photos together stay within MEDIA_MAX_TOTAL_MB', async () => {
  // About 21 bytes: the first 12-byte photo fits, a second one does not; the same photo again is still fine.
  const mf = await worker({ MEDIA_MAX_TOTAL_MB: '0.00002' }, { r2Buckets: ['MEDIA'] });
  const ip = { 'cf-connecting-ip': '203.0.113.90' };
  assert.equal((await upload(mf, png(90), ip)).status, 200);
  const full = await upload(mf, png(91), ip);
  assert.deepEqual([full.status, (await full.json()).error], [507, 'STORAGE_FULL']);
  assert.equal((await upload(mf, png(90), ip)).status, 200);
  assert.equal(await (await mf.getR2Bucket('MEDIA')).head(await mediaCid(png(91))), null);
  await mf.dispose();
});

test('release vs icon: while a release checks a photo, no profile can take it, and the same image is not reused (round 2, new 6)', async () => {
  const bytes = png(70);
  const { cid } = await (await upload(bucketMf, bytes, { 'cf-connecting-ip': '203.0.113.70' })).json();
  const db = await bucketMf.getD1Database('DB');
  const free = async () => Boolean(await db.prepare('SELECT ' + MEDIA_FREE_SQL + ' AS free')
    .bind(cid, Math.floor(Date.now() / 1000) - RELEASE_HOLD_SECONDS).first('free'));
  assert.equal(await free(), true);
  usage[cidHex(cid)] = { livePosts: 0, deletedPosts: 1 };

  // The release stops half way, at its question to the Indexer.
  let open;
  hold = new Promise((resolve) => { open = resolve; });
  const reached = new Promise((resolve) => { asked = resolve; });
  const pending = release(bucketMf, [cid]);
  await reached;
  assert.equal(await free(), false, 'the profile write (worker.mjs) sees the photo as taken');
  const again = await upload(bucketMf, bytes, { 'cf-connecting-ip': '203.0.113.71' });
  assert.deepEqual([again.status, (await again.json()).error], [409, 'MEDIA_BUSY']);
  hold = null;
  assert.deepEqual(await statusOf(await release(bucketMf, [cid], { 'cf-connecting-ip': '192.0.2.71' })), ['unknown'],
    'a second release leaves it to the first');
  open();
  assert.deepEqual(await statusOf(await pending), ['released']);
  assert.equal(await db.prepare('SELECT cid FROM media WHERE cid=?').bind(cid).first(), null);

  // A release that keeps the photo takes its mark away again.
  const kept = (await (await upload(bucketMf, png(71), { 'cf-connecting-ip': '203.0.113.72' })).json()).cid;
  usage[cidHex(kept)] = { livePosts: 1, deletedPosts: 1 };
  assert.deepEqual(await statusOf(await release(bucketMf, [kept], { 'cf-connecting-ip': '192.0.2.72' })), ['in_use']);
  assert.equal((await db.prepare('SELECT releasing_at FROM media WHERE cid=?').bind(kept).first()).releasing_at, null);
  // A mark left by a release that stopped (older than RELEASE_HOLD_SECONDS) holds nothing.
  await db.prepare('UPDATE media SET releasing_at=? WHERE cid=?').bind(Math.floor(Date.now() / 1000) - RELEASE_HOLD_SECONDS - 1, kept).run();
  const freeKept = await db.prepare('SELECT ' + MEDIA_FREE_SQL + ' AS free')
    .bind(kept, Math.floor(Date.now() / 1000) - RELEASE_HOLD_SECONDS).first('free');
  assert.equal(Boolean(freeKept), true);
});
