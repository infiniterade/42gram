// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { REPEAT_WARNING, repeatsLastPost } from '../src/repeat-post.mjs';

const ME = 'eip155:421018/erc721:0xabc/1', YOU = 'eip155:421018/erc721:0xabc/2';
const post = (text, at, extra = {}) => ({ accountRef: ME, text, anchoredAt: String(at), media: [], replyTo: null, deleted: false, ...extra });
const body = (text, extra = {}) => ({ kind: 'post.create', text, media: [], replyTo: null, ...extra });

test('the same words as my newest post are noticed; anything else is not', () => {
  const posts = [post('older', 100), post('おはよう', 200), { ...post('おはよう', 300), accountRef: YOU }];
  assert.equal(repeatsLastPost({ posts, accountRef: ME, body: body('おはよう') }), true);
  assert.equal(repeatsLastPost({ posts, accountRef: ME.toUpperCase(), body: body(' おはよう \n') }), true, 'case of the ref and spaces at the ends do not matter');
  assert.equal(repeatsLastPost({ posts, accountRef: ME, body: body('older') }), false, 'only the newest post is compared');
  assert.equal(repeatsLastPost({ posts, accountRef: ME, body: body('おはよう!') }), false);
  assert.equal(repeatsLastPost({ posts, accountRef: YOU, body: body('older') }), false);
  assert.equal(repeatsLastPost({ posts, accountRef: ME, body: body('おはよう', { replyTo: new Uint8Array(32) }) }), false, 'replies are not compared');
  assert.equal(repeatsLastPost({ posts, accountRef: ME, body: { kind: 'post.update', text: 'おはよう' } }), false);
  assert.equal(repeatsLastPost({ posts: [post('おはよう', 200, { deleted: true })], accountRef: ME, body: body('おはよう') }), false, 'a deleted post may be posted again');
  assert.equal(repeatsLastPost({ posts: [], accountRef: ME, body: body('おはよう') }), false);
  assert.equal(repeatsLastPost({ posts: null, accountRef: ME, body: body('おはよう') }), false);
  // A reply of mine that came later does not count as my newest post.
  assert.equal(repeatsLastPost({ posts: [post('おはよう', 200), post('返事', 300, { replyTo: '0x01' })], accountRef: ME, body: body('おはよう') }), true);
  assert.match(REPEAT_WARNING, /まったく同じ内容/);
});

test('photos count: the same words with other photos are a different post', () => {
  const cidBytes = new Uint8Array([1, 85, 18, 32, ...new Array(32).fill(7)]);
  const other = new Uint8Array([1, 85, 18, 32, ...new Array(32).fill(8)]);
  const posts = [post('写真', 100, { media: [{ cidBytes, mime: 'image/png', sizeBytes: 1 }] })];
  assert.equal(repeatsLastPost({ posts, accountRef: ME, body: body('写真', { media: [{ cidBytes, mime: 'image/png', sizeBytes: 1 }] }) }), true);
  assert.equal(repeatsLastPost({ posts, accountRef: ME, body: body('写真', { media: [{ cidBytes: other, mime: 'image/png', sizeBytes: 1 }] }) }), false);
  assert.equal(repeatsLastPost({ posts, accountRef: ME, body: body('写真') }), false);
});
