// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoSocial, parseSocial, SOCIAL_KEY, MAX_SOCIAL } from '../src/demo-social.mjs';
import { STORAGE_KEY } from '../src/demo-store.mjs';

function memory(initial = {}) {
  const data = new Map(Object.entries({ 'unrelated.app': 'keep', ...initial }));
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
}

test('like / unlike, one reCAW per post, follow / unfollow survive reload', () => {
  const storage = memory();
  let clock = 1000;
  const social = createDemoSocial({ storage, now: () => clock++ });
  assert.equal(social.toggleLike('sample-welcome'), true);
  assert.equal(social.toggleLike('demo-abc'), true);
  assert.equal(social.toggleLike('demo-abc'), false);
  social.recaw('sample-idea');
  assert.throws(() => social.recaw('sample-idea'), /すでにReCAW/);
  social.recaw('demo-abc');
  assert.equal(social.toggleFollow('sora'), true);
  assert.equal(social.toggleFollow('haru'), true);
  assert.equal(social.toggleFollow('haru'), false);
  const reloaded = createDemoSocial({ storage });
  assert.equal(reloaded.liked('sample-welcome'), true);
  assert.equal(reloaded.liked('demo-abc'), false);
  assert.deepEqual(reloaded.recaws(), [{ id: 'demo-abc', at: 1001 }, { id: 'sample-idea', at: 1000 }]);
  assert.equal(reloaded.follows('sora'), true);
  assert.equal(reloaded.followingCount(), 1);
  // Deleting a demo post drops its likes / reCAWs; samples are unaffected.
  reloaded.forgetPost('demo-abc');
  assert.deepEqual(createDemoSocial({ storage }).recaws(), [{ id: 'sample-idea', at: 1000 }]);
  reloaded.reset();
  assert.equal(createDemoSocial({ storage }).isEmpty(), true);
  // A reCAW can be withdrawn (IDGRAM extension) and made again later.
  const again = createDemoSocial({ storage, now: () => clock++ });
  assert.throws(() => again.unrecaw('sample-idea'), /ReCAWしていません/);
  again.recaw('sample-idea');
  again.unrecaw('sample-idea');
  assert.equal(createDemoSocial({ storage }).recawed('sample-idea'), false);
  again.recaw('sample-idea');
  assert.equal(createDemoSocial({ storage }).recawed('sample-idea'), true);
  assert.equal(storage.getItem('unrelated.app'), 'keep');
  assert.equal(storage.getItem(STORAGE_KEY), null, 'post storage key is untouched');
});

test('forged or oversized social storage is rejected without breaking the demo', () => {
  for (const raw of [
    '{"version":2,"likes":[],"recaws":[],"follows":[]}',
    '{"version":1,"likes":["<img>"],"recaws":[],"follows":[]}',
    '{"version":1,"likes":["demo-a","demo-a"],"recaws":[],"follows":[]}',
    '{"version":1,"likes":[],"recaws":[{"id":"demo-a","at":-1}],"follows":[]}',
    '{"version":1,"likes":[],"recaws":[{"id":"demo-a","at":1},{"id":"demo-a","at":2}],"follows":[]}',
    '{"version":1,"likes":[],"recaws":[],"follows":["Sora!"]}',
    JSON.stringify({ version: 1, likes: Array.from({ length: MAX_SOCIAL + 1 }, (_, i) => 'demo-' + i), recaws: [], follows: [] }),
    'not json'
  ]) {
    assert.throws(() => parseSocial(raw));
    const social = createDemoSocial({ storage: memory({ [SOCIAL_KEY]: raw }) });
    assert.equal(social.persistence(), 'unavailable');
    social.toggleLike('sample-welcome');
    assert.equal(social.liked('sample-welcome'), true, 'works in memory only');
    assert.equal(social.persistence(), 'unavailable');
  }
  const social = createDemoSocial({ storage: memory() });
  assert.throws(() => social.toggleLike('javascript:alert(1)'), /投稿/);
  assert.throws(() => social.toggleFollow('../x'), /フォロー先/);
});

test('changes from another tab are detected before writing', () => {
  const storage = memory();
  const social = createDemoSocial({ storage });
  social.toggleLike('sample-welcome');
  createDemoSocial({ storage }).toggleFollow('sora');
  assert.throws(() => social.assertUnchanged(), /別のタブ/);
});

test('blocked storage keeps social actions usable without claiming persistence', () => {
  const social = createDemoSocial({ storage: { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } } });
  assert.equal(social.toggleFollow('iidam'), true);
  assert.equal(social.persistence(), 'unavailable');
});
