// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaCid } from '../src/media.mjs';
import { mediaUrl, missingImages, releaseImages, uploadImage } from '../src/media-upload.mjs';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
const file = (bytes, name = 'photo.png') => new File([bytes], name);
const reply = (status, body) => async (url, init) => {
  reply.calls.push({ url, init });
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
};
reply.calls = [];

test('a picked photo is sent to the service and its CID comes back', async () => {
  const cid = await mediaCid(png);
  reply.calls = [];
  const entry = await uploadImage('/profiles-api', file(png), {
    fetchImpl: reply(200, { cid, mime: 'image/png', sizeBytes: png.length })
  });
  assert.deepEqual(entry, { cid, mime: 'image/png', sizeBytes: png.length });
  assert.equal(reply.calls[0].url, '/profiles-api/v1/media');
  assert.equal(reply.calls[0].init.method, 'POST');
  assert.deepEqual(new Uint8Array(reply.calls[0].init.body), png);
  assert.equal(mediaUrl('/profiles-api', cid), '/profiles-api/v1/media/' + cid);
});

test('non-images never leave the browser; service errors read as plain Japanese', async () => {
  let sent = false;
  await assert.rejects(uploadImage('/s', file(new TextEncoder().encode('<svg/>'), 'x.svg'), {
    fetchImpl: async () => { sent = true; }
  }), /PNG・JPEG・WebP/);
  assert.equal(sent, false);
  await assert.rejects(uploadImage('/s', file(png), { fetchImpl: reply(429, { error: 'TOO_MANY_UPLOADS' }) }),
    /しばらく待って/);
  await assert.rejects(uploadImage('/s', file(png), { fetchImpl: reply(503, { error: 'MEDIA_UNAVAILABLE' }) }),
    /受け付けていません/);
  await assert.rejects(uploadImage('/s', file(png), { fetchImpl: async () => { throw new TypeError('offline'); } }),
    /接続を確かめて/);
});

test('a reply with a bad CID or the wrong size is refused', async () => {
  await assert.rejects(uploadImage('/s', file(png), {
    fetchImpl: reply(200, { cid: 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG', mime: 'image/png', sizeBytes: png.length })
  }), /正しくない返事/);
  await assert.rejects(uploadImage('/s', file(png), {
    fetchImpl: reply(200, { cid: await mediaCid(png), mime: 'image/png', sizeBytes: 1 })
  }), /正しくない返事/);
});

test('after a 削除宣言 the photos are released, retrying while the service is unsure', async () => {
  const calls = [];
  const answers = [
    [{ cid: 'a', status: 'released' }, { cid: 'b', status: 'unknown' }, { cid: 'c', status: 'in_use' }, { cid: 'd', status: 'not_stored' }],
    null, // the service cannot be reached once
    [{ cid: 'b', status: 'released' }]
  ];
  const fetchImpl = async (url, init) => {
    calls.push(JSON.parse(init.body).cids);
    const answer = answers.shift();
    if (!answer) throw new TypeError('offline');
    return new Response(JSON.stringify({ results: answer }), { status: 200 });
  };
  const outcome = await releaseImages('/s', ['a', 'b', 'c', 'd', 'a'], { fetchImpl, wait: async () => {} });
  assert.deepEqual(outcome, { released: 2, kept: 1, unsettled: 0 });
  assert.deepEqual(calls, [['a', 'b', 'c', 'd'], ['b'], ['b']]);
  const never = await releaseImages('/s', ['x'], { fetchImpl: async () => new Response('{}', { status: 503 }), wait: async () => {} });
  assert.deepEqual(never, { released: 0, kept: 0, unsettled: 1 });
});

test('before posting, newly added photos that the service lost are found', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([url, init.method]);
    if (url.endsWith('/gone')) return new Response(null, { status: 404 });
    if (url.endsWith('/down')) throw new TypeError('offline');
    return new Response(null, { status: 200 });
  };
  assert.deepEqual(await missingImages('/s', ['ok', 'gone', 'down'], { fetchImpl }), ['gone']);
  assert.deepEqual(seen, [['/s/v1/media/ok', 'HEAD'], ['/s/v1/media/gone', 'HEAD'], ['/s/v1/media/down', 'HEAD']]);
});
