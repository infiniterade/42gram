// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardPhoto, photoRoute, photoServer } from '../real-post-trial/photos-proxy.mjs';

const CID = 'bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq';
const PAGE = 'http://127.0.0.1:8797';
const SERVER = 'https://idgram-trial-photos.example.workers.dev';

function fake(status, type, body = '{}', extra = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, ...init });
    return new Response(status === 302 ? null : body, { status, headers: { 'content-type': type, ...extra } });
  };
  return { calls, fetcher };
}

const ACCOUNT = encodeURIComponent('cawdbp:eip155:421018:0x2c18e5b70723c345e02ab5937f8cf75d54dae556:5');
const NFT = '0x1b414531d825b9caa201142c0e5d4fc3b4b6d8bc';
test('only the photo and profile paths are passed on', () => {
  assert.equal(photoRoute('POST', '/v1/media'), 'upload');
  assert.equal(photoRoute('POST', '/v1/media/release'), 'release');
  assert.equal(photoRoute('GET', '/v1/media/' + CID), 'read');
  assert.equal(photoRoute('HEAD', '/v1/media/' + CID), 'read');
  assert.equal(photoRoute('GET', '/health'), 'health');
  assert.equal(photoRoute('GET', '/v1/profiles?accounts=' + ACCOUNT + ',' + ACCOUNT), 'profiles');
  assert.equal(photoRoute('PUT', '/v1/profiles'), 'profile-save');
  assert.equal(photoRoute('GET', '/v1/nfts?owner=0x2493c525577701eA4833dE6D08d7e86405B54200'), 'nfts');
  assert.equal(photoRoute('GET', '/v1/nft-image/' + NFT + '/2'), 'nft-image');
  for (const [method, path] of [['GET', '/v1/profiles'], ['GET', '/v1/profiles?accounts=a&x=1'], ['GET', '/v1/profiles?accounts=<b>'],
    ['POST', '/v1/profiles'], ['GET', '/v1/nfts'], ['GET', '/v1/nfts?owner=0x12'], ['GET', '/v1/media/../x'],
    ['GET', '/v1/nft-image/' + NFT.toUpperCase() + '/2'], ['GET', '/v1/nft-image/' + NFT + '/2?x'], ['PUT', '/v1/nft-image/' + NFT + '/2'],
    ['GET', '/v1/media/' + CID + '?x=1'], ['DELETE', '/v1/media/' + CID], ['POST', '/health']]) {
    assert.equal(photoRoute(method, path), null, method + ' ' + path);
  }
});

test('a signed profile is saved through the Worker with this page as its origin; NFT images come back as images', async () => {
  const { calls, fetcher } = fake(200, 'application/json', '{"ok":true}');
  const body = Buffer.from('{"account":"x"}');
  let out = await forwardPhoto({ method: 'PUT', path: '/v1/profiles', body, contentType: 'application/json', server: SERVER, pageOrigin: PAGE, fetcher });
  assert.equal(out.status, 200);
  assert.deepEqual([calls[0].url, calls[0].method, calls[0].body], [SERVER + '/v1/profiles', 'PUT', body]);
  assert.deepEqual(calls[0].headers, { origin: PAGE, 'content-type': 'application/json' });
  out = await forwardPhoto({ method: 'PUT', path: '/v1/profiles', body, contentType: 'text/plain', server: SERVER, pageOrigin: PAGE,
    fetcher: async () => assert.fail('not sent') });
  assert.equal(out.status, 415);
  const gif = fake(200, 'image/gif', 'GIF89a');
  out = await forwardPhoto({ method: 'GET', path: '/v1/nft-image/' + NFT + '/2', server: SERVER, pageOrigin: PAGE, fetcher: gif.fetcher });
  assert.deepEqual([out.status, out.headers['content-type'], out.headers['content-security-policy']], [200, 'image/gif', "default-src 'none'"]);
  const svg = fake(200, 'image/svg+xml', '<svg/>');
  out = await forwardPhoto({ method: 'GET', path: '/v1/nft-image/' + NFT + '/2', server: SERVER, pageOrigin: PAGE, fetcher: svg.fetcher });
  assert.equal(out.status, 502);
  const list = fake(200, 'application/json', '{"nfts":[]}');
  out = await forwardPhoto({ method: 'GET', path: '/v1/nfts?owner=' + NFT, server: SERVER, pageOrigin: PAGE, fetcher: list.fetcher });
  assert.deepEqual([out.status, JSON.parse(out.body)], [200, { nfts: [] }]);
  assert.equal(list.calls[0].url, SERVER + '/v1/nfts?owner=' + NFT);
});

test('the photo server address: https only (a local one only in rehearsals)', () => {
  assert.equal(photoServer(JSON.stringify({ workerUrl: SERVER })), SERVER);
  assert.equal(photoServer(JSON.stringify({ workerUrl: SERVER + '/' })), SERVER);
  for (const bad of ['http://idgram.example', SERVER + '/path', SERVER + '/?q=1', 'https://user@x.example', 'not json']) {
    assert.equal(photoServer(JSON.stringify({ workerUrl: bad })), null, bad);
  }
  assert.equal(photoServer('{}'), null);
  assert.equal(photoServer('http://127.0.0.1:18788', { test: true }), 'http://127.0.0.1:18788');
  assert.equal(photoServer(JSON.stringify({ workerUrl: 'http://127.0.0.1:18788' })), null);
  assert.equal(photoServer('http://192.168.1.2:80', { test: true }), null);
});

test('an upload goes to the Worker with this page as its origin', async () => {
  const { calls, fetcher } = fake(200, 'application/json', JSON.stringify({ cid: CID, mime: 'image/webp', sizeBytes: 3 }));
  const out = await forwardPhoto({ method: 'POST', path: '/v1/media', body: Buffer.from([1, 2, 3]), server: SERVER, pageOrigin: PAGE, fetcher });
  assert.equal(out.status, 200);
  assert.deepEqual(JSON.parse(out.body), { cid: CID, mime: 'image/webp', sizeBytes: 3 });
  assert.equal(calls[0].url, SERVER + '/v1/media');
  assert.deepEqual(calls[0].headers, { origin: PAGE, 'content-type': 'application/octet-stream' });
  assert.equal(calls[0].redirect, 'manual');
});

test('a photo comes back as an image with a strict policy; anything else is refused', async () => {
  const image = fake(200, 'image/webp', 'RIFF....WEBP');
  const out = await forwardPhoto({ method: 'GET', path: '/v1/media/' + CID, server: SERVER, pageOrigin: PAGE, fetcher: image.fetcher });
  assert.equal(out.status, 200);
  assert.equal(out.headers['content-type'], 'image/webp');
  assert.equal(out.headers['content-security-policy'], "default-src 'none'");
  assert.equal(out.body.toString(), 'RIFF....WEBP');
  assert.equal(image.calls[0].headers.origin, undefined);
  for (const [status, type] of [[200, 'text/html'], [200, 'image/svg+xml'], [302, 'text/plain']]) {
    const bad = fake(status, type, '<svg/>', status === 302 ? { location: 'https://ipfs.io/ipfs/x' } : {});
    const res = await forwardPhoto({ method: 'GET', path: '/v1/media/' + CID, server: SERVER, pageOrigin: PAGE, fetcher: bad.fetcher });
    assert.deepEqual([res.status, JSON.parse(res.body).error], [502, 'STORAGE_UNAVAILABLE'], type);
  }
  const missing = fake(404, 'application/json', '{"error":"NOT_FOUND"}');
  const gone = await forwardPhoto({ method: 'GET', path: '/v1/media/' + CID, server: SERVER, pageOrigin: PAGE, fetcher: missing.fetcher });
  assert.deepEqual([gone.status, JSON.parse(gone.body).error], [404, 'NOT_FOUND']);
});

test('without a photo server, or when it cannot be reached, nothing is stored', async () => {
  const off = await forwardPhoto({ method: 'POST', path: '/v1/media', body: Buffer.from([1]), server: null, pageOrigin: PAGE });
  assert.deepEqual([off.status, JSON.parse(off.body).error], [503, 'MEDIA_UNAVAILABLE']);
  const down = await forwardPhoto({ method: 'POST', path: '/v1/media', body: Buffer.from([1]), server: SERVER, pageOrigin: PAGE,
    fetcher: async () => { throw new Error('offline'); } });
  assert.deepEqual([down.status, JSON.parse(down.body).error], [502, 'STORAGE_UNAVAILABLE']);
  const notJson = await forwardPhoto({ method: 'POST', path: '/v1/media/release', body: Buffer.from('x'), contentType: 'text/plain',
    server: SERVER, pageOrigin: PAGE, fetcher: async () => assert.fail('not sent') });
  assert.equal(notJson.status, 415);
  const other = await forwardPhoto({ method: 'GET', path: '/v1/admin', server: SERVER, pageOrigin: PAGE, fetcher: async () => assert.fail('not sent') });
  assert.equal(other.status, 404);
});
