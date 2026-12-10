// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProfileStore, validateProfile, PROFILE_KEY_PREFIX } from '../src/profile-store.mjs';

function memory() {
  const data = new Map();
  return {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: k => data.delete(k),
    data
  };
}
const CID = 'bafkreih32aunsdivcz6yvgrxzdkyvqgayipfc65u65uiniow3idpuostzi';

test('profiles save, load and clear per account within the SNS namespace', () => {
  const storage = memory();
  const store = createProfileStore({ storage });
  assert.equal(store.load('acct-a'), null);
  assert.equal(store.save('acct-a', { name: 'ごま', bio: 'よろしく\nお願いします', avatarCid: CID }), true);
  assert.deepEqual(store.load('acct-a'), { name: 'ごま', bio: 'よろしく\nお願いします', avatarCid: CID });
  assert.equal(store.load('acct-b'), null);
  assert.ok(storage.data.has(PROFILE_KEY_PREFIX + 'acct-a'));
  store.save('acct-b', { name: 'ハル', bio: '', avatarCid: null });
  store.clear('acct-a');
  assert.equal(store.load('acct-a'), null);
  assert.equal(store.load('acct-b').name, 'ハル');
});

test('profile fields are validated with SNS-side limits', () => {
  assert.deepEqual(validateProfile({}), { name: '', bio: '', avatarCid: null });
  assert.throws(() => validateProfile({ name: 'a'.repeat(51) }), /表示名/);
  assert.throws(() => validateProfile({ name: '改行\n禁止' }), /表示名/);
  assert.throws(() => validateProfile({ bio: 'a'.repeat(281) }), /自己紹介/);
  assert.throws(() => validateProfile({ bio: 'ok\t\n改行は可'.replace('ok', 'x') + '\u0007' }), /自己紹介/);
  assert.throws(() => validateProfile({ avatarCid: 'Qm123' }), /アイコンの写真/);
  assert.equal(validateProfile({ bio: '1行目\n2行目\tタブ可' }).bio, '1行目\n2行目\tタブ可');
});

test('corrupted or unavailable storage never breaks the UI', () => {
  const storage = memory();
  const store = createProfileStore({ storage });
  storage.setItem(PROFILE_KEY_PREFIX + 'acct', '{broken');
  assert.equal(store.load('acct'), null);
  storage.setItem(PROFILE_KEY_PREFIX + 'acct', JSON.stringify({ name: 'a'.repeat(99) }));
  assert.equal(store.load('acct'), null);
  const blocked = createProfileStore({
    storage: { getItem() { throw Error('blocked'); }, setItem() { throw Error('quota'); }, removeItem() { throw Error('blocked'); } }
  });
  assert.equal(blocked.load('acct'), null);
  assert.equal(blocked.save('acct', { name: 'x' }), false);
  blocked.clear('acct');
});
