// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { HIDDEN_KEY, createHiddenList } from '../src/hidden-list.mjs';

const fakeStorage = (seed = {}) => {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    map
  };
};
const REF_A = 'cawdbp:eip155:421018:0xabc:1';
const REF_B = 'cawdbp:eip155:421018:0xabc:2';
const post = (postId, accountRef = REF_A) => ({ type: 'post', post: { postId, accountRef } });

test('hiding an account and a post, then unhiding them', () => {
  const hidden = createHiddenList(fakeStorage(), () => 1000);
  assert.equal(hidden.isAccountHidden(REF_A), false);
  assert.equal(hidden.hideAccount(REF_A, 'alice'), true);
  assert.equal(hidden.hideAccount(REF_A), false); // already there: no duplicate
  assert.equal(hidden.isAccountHidden(REF_A), true);
  assert.equal(hidden.isAccountHidden(REF_A.toUpperCase()), true); // ids compare loosely
  hidden.hidePost('0xPOST1', 'a post');
  assert.equal(hidden.isPostHidden('0xpost1'), true);
  assert.deepEqual(hidden.list().map((e) => e.kind), ['post', 'account']); // newest first
  assert.equal(hidden.unhidePost('0xPOST1'), true);
  assert.equal(hidden.isPostHidden('0xPOST1'), false);
  assert.equal(hidden.unhideAccount(REF_A), true);
  assert.equal(hidden.unhideAccount(REF_A), false);
  assert.deepEqual(hidden.list(), []);
});

test('the list persists in storage and survives a new store', () => {
  const storage = fakeStorage();
  const hidden = createHiddenList(storage, () => 42);
  hidden.hideAccount(REF_B, 'bob');
  hidden.hidePost('0xP9');
  const saved = JSON.parse(storage.map.get(HIDDEN_KEY));
  assert.equal(saved.length, 2);
  assert.equal(saved[0].at, 42);
  const again = createHiddenList(storage);
  assert.equal(again.isAccountHidden(REF_B), true);
  assert.equal(again.isPostHidden('0xP9'), true);
  // Broken saved data starts empty instead of throwing.
  const broken = createHiddenList(fakeStorage({ [HIDDEN_KEY]: '[{"kind":"x"},null,5]' }));
  assert.deepEqual(broken.list(), []);
});

test('hidesItem: by post, by author, and a recaw by a hidden account', () => {
  const hidden = createHiddenList(fakeStorage());
  const mine = post('0x1', REF_A);
  const theirs = post('0x2', REF_B);
  const recawByB = { type: 'recaw', by: REF_B, post: theirs.post };
  const recawOfA = { type: 'recaw', by: REF_B, post: mine.post };
  assert.equal(hidden.hidesItem(mine), false);
  hidden.hidePost('0x1');
  assert.equal(hidden.hidesItem(mine), true);
  assert.equal(hidden.hidesItem(recawOfA), true); // the post itself is hidden
  hidden.unhidePost('0x1');
  hidden.hideAccount(REF_A);
  assert.equal(hidden.hidesItem(mine), true); // author hidden
  assert.equal(hidden.hidesItem(recawOfA), true); // author of the recawed post hidden
  assert.equal(hidden.hidesItem(theirs), false);
  assert.equal(hidden.hidesItem(recawByB), false);
  hidden.hideAccount(REF_B);
  assert.equal(hidden.hidesItem(recawByB), true); // the recawer is hidden
  assert.equal(hidden.hidesItem(null), false);
  assert.equal(hidden.hidesItem({ type: 'post' }), false);
});

test('filterItems takes the hidden ones out, keeps the order of the rest', () => {
  const hidden = createHiddenList(fakeStorage());
  hidden.hideAccount(REF_B);
  const items = [post('0x1', REF_A), post('0x2', REF_B), post('0x3', REF_A)];
  assert.deepEqual(hidden.filterItems(items).map((i) => i.post.postId), ['0x1', '0x3']);
  assert.deepEqual(hidden.filterItems([]), []);
  assert.deepEqual(hidden.filterItems(null), []);
});
