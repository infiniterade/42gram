// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { mediaCid, prepareImage, sniffImageType, MEDIA_LIMIT_BYTES, SOURCE_LIMIT_BYTES } from '../src/media.mjs';
import { parseMediaCid, formatMediaCid } from '../src/protocol.mjs';
import { validateDemoContent } from '../src/demo-store.mjs';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const file = (bytes, name = 'x.png', size = bytes.length) => ({ name, size, arrayBuffer: async () => bytes.buffer });

test('image type comes from the bytes, not the file name', () => {
  assert.equal(sniffImageType(png), 'image/png');
  assert.equal(sniffImageType(jpeg), 'image/jpeg');
  assert.equal(sniffImageType(webp), 'image/webp');
  assert.equal(sniffImageType(new TextEncoder().encode('<svg onload=alert(1)>')), null);
  assert.equal(sniffImageType(new Uint8Array()), null);
});

test('CID is the raw sha2-256 CIDv1 the protocol stores', async () => {
  const cid = await mediaCid(new TextEncoder().encode('hello'));
  // Known CID of "hello" as a raw block.
  assert.equal(cid, 'bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq');
  assert.equal(formatMediaCid(parseMediaCid(cid)), cid);
});

test('prepareImage checks type and size and returns the CID', async () => {
  const ready = await prepareImage(file(png));
  assert.equal(ready.mime, 'image/png');
  assert.equal(ready.sizeBytes, png.length);
  assert.equal(ready.cid, await mediaCid(png));
  await assert.rejects(prepareImage(file(new TextEncoder().encode('not an image'), 'evil.png')), /PNG・JPEG・WebP/);
  await assert.rejects(prepareImage(file(png, 'big.png', SOURCE_LIMIT_BYTES + 1)), /25MB/);
});

test('prepareImage keeps what the shrinking step makes, and its CID', async () => {
  const smaller = new Uint8Array([...webp, 1, 2, 3]);
  let asked = null;
  const ready = await prepareImage(file(jpeg, 'photo.jpg'), { shrink: async (blob, mime) => { asked = [blob.size, mime]; return { bytes: smaller, mime: 'image/webp' }; } });
  assert.deepEqual(asked, [jpeg.length, 'image/jpeg']);
  assert.deepEqual(ready, { bytes: smaller, cid: await mediaCid(smaller), mime: 'image/webp', sizeBytes: smaller.length });
  // Where the browser cannot redraw images, the photo is kept as it is, within 10MB.
  assert.equal((await prepareImage(file(jpeg), { shrink: async () => null })).mime, 'image/jpeg');
  const huge = new Uint8Array(MEDIA_LIMIT_BYTES + 1); huge.set(jpeg);
  await assert.rejects(prepareImage(file(huge, 'huge.jpg'), { shrink: async () => null }), /10MB/);
});

test('a demo post may be images only, but not empty', () => {
  const media = [{ cid: 'bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq', mime: 'image/png', sizeBytes: 5 }];
  assert.deepEqual(validateDemoContent('  ', media), { text: '', media });
  assert.throws(() => validateDemoContent('  ', []), /投稿内容/);
  assert.equal(validateDemoContent('文章', media).text, '文章');
});

test('protocol accepts raw and dag-pb sha2-256 CIDv1 for media', async () => {
  const { CID } = await import('multiformats/cid');
  const raw = await mediaCid(new TextEncoder().encode('hello'));
  const dagPb = CID.createV1(0x70, CID.parse(raw).multihash).toString();
  assert.ok(dagPb.startsWith('bafybei'));
  assert.equal(formatMediaCid(parseMediaCid(dagPb)), dagPb);
  const dagCbor = CID.createV1(0x71, CID.parse(raw).multihash).toString();
  assert.throws(() => parseMediaCid(dagCbor), /CIDv1/);
});
