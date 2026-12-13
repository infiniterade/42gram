// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { BOOKMARKS_KEY, MAX_BOOKMARKS, createBookmarks } from '../src/bookmarks.mjs';

const memory = (initial = {}) => {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), raw: (k) => map.get(k) };
};
const A = 'cawdbp:eip155:421018:0xabc:1', B = 'cawdbp:eip155:421018:0xabc:2';

test('bookmarks: one list per CAW NAME, newest first, kept in this browser', () => {
  const storage = memory();
  let clock = 1;
  const marks = createBookmarks(storage, () => clock++);
  assert.equal(marks.add(A, '0xAA'), true);
  assert.equal(marks.add(A, '0xbb'), true);
  assert.equal(marks.add(A, '0xaa'), false, 'the same post (any letter case) is kept once');
  assert.equal(marks.has(A, '0xAa'), true);
  assert.equal(marks.has(B, '0xaa'), false, 'another CAW NAME has its own list');
  assert.deepEqual(marks.list(A).map((x) => x.postId), ['0xbb', '0xAA']);
  // Read back by a new page.
  const again = createBookmarks(storage);
  assert.deepEqual(again.list(A).map((x) => x.postId), ['0xbb', '0xAA']);
  assert.deepEqual(again.list(B), []);
});

test('bookmarks: toggle, remove and clear', () => {
  const storage = memory();
  const marks = createBookmarks(storage);
  assert.equal(marks.toggle(A, '0x01'), true);
  assert.equal(marks.toggle(A, '0x01'), false);
  assert.equal(marks.has(A, '0x01'), false);
  marks.add(A, '0x02'); marks.add(A, '0x03'); marks.add(B, '0x04');
  assert.equal(marks.remove(A, '0x09'), false);
  assert.equal(marks.clear(A), 2);
  assert.deepEqual(marks.list(A), []);
  assert.deepEqual(marks.list(B).map((x) => x.postId), ['0x04'], 'clearing one name leaves the others');
  assert.equal(marks.clear(A), 0);
});

test('bookmarks: no CAW NAME, broken storage and a full list are handled', () => {
  const marks = createBookmarks(memory());
  assert.equal(marks.add(null, '0x01'), false);
  assert.equal(marks.add(A, ''), false);
  assert.deepEqual(marks.list(undefined), []);
  // Broken or odd saved data: start from what is usable.
  const odd = createBookmarks(memory({ [BOOKMARKS_KEY]: JSON.stringify({ [A]: [{ postId: '0x1' }, { nope: 1 }, { postId: '0x1' }], [B]: 'x' }) }));
  assert.deepEqual(odd.list(A).map((x) => x.postId), ['0x1']);
  assert.deepEqual(odd.list(B), []);
  assert.deepEqual(createBookmarks(memory({ [BOOKMARKS_KEY]: '{not json' })).list(A), []);
  // Storage that refuses to save still works for this visit.
  const refusing = createBookmarks({ getItem: () => null, setItem: () => { throw new Error('full'); } });
  assert.equal(refusing.add(A, '0x5'), true);
  assert.equal(refusing.has(A, '0x5'), true);
  // A full list drops the oldest.
  const full = createBookmarks(memory());
  for (let i = 0; i < MAX_BOOKMARKS + 3; i++) full.add(A, '0x' + i);
  assert.equal(full.list(A).length, MAX_BOOKMARKS);
  assert.equal(full.has(A, '0x0'), false);
  assert.equal(full.list(A)[0].postId, '0x' + (MAX_BOOKMARKS + 2));
});

test('bookmarks: rename keeps the time and the place, and is saved (CAWGRAM, 2026-12-12)', () => {
  let clock = 100;
  const store = memory();
  const marks = createBookmarks(store, () => clock++);
  marks.add(A, 'ID:0x01'); marks.add(A, 'QL1:5'); marks.add(A, 'ID:0x02');
  const before = marks.list(A);
  assert.equal(marks.rename(A, 'ID:0x01', 'ID@421018001:0x01'), true);
  assert.deepEqual(marks.list(A), before.map((e) => (e.postId === 'ID:0x01' ? { ...e, postId: 'ID@421018001:0x01' } : e)));
  assert.deepEqual(createBookmarks(store).list(A).map((e) => e.postId), ['ID:0x02', 'QL1:5', 'ID@421018001:0x01'], 'saved');
  // Already there under the new id: the old entry goes.
  marks.add(A, 'ID@421018001:0x02');
  assert.equal(marks.rename(A, 'ID:0x02', 'ID@421018001:0x02'), true);
  assert.deepEqual(marks.list(A).map((e) => e.postId), ['ID@421018001:0x02', 'QL1:5', 'ID@421018001:0x01']);
  assert.equal(marks.rename(A, 'ID:0x09', 'x'), false, 'not there');
  assert.equal(marks.rename(A, 'QL1:5', ''), false, 'no new id');
  assert.equal(marks.rename(null, 'QL1:5', 'y'), false);
});
