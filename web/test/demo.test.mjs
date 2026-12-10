// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoStore, parseSaved, validateDemoText, STORAGE_KEY } from '../src/demo-store.mjs';
import { assertLocalOrigin } from '../src/runtime-policy.mjs';
function memory() {
  const data = new Map([['unrelated.app', 'keep']]);
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
}
test('create, reload, edit, remove and reset retain only this demo namespace', () => {
  const storage = memory();
  let id = 0;
  const store = createDemoStore({ storage, makeId: () => 'demo-' + ++id, now: () => 1000 });
  store.create('こんにちは 🌱');
  store.create('次の投稿');
  assert.equal(store.list()[0].text, '次の投稿');
  const reload = createDemoStore({ storage });
  assert.equal(reload.list().length, 2);
  reload.update('demo-1', '編集しました');
  assert.equal(createDemoStore({ storage }).list()[1].edited, true);
  reload.remove('demo-2');
  assert.equal(createDemoStore({ storage }).list().length, 1);
  reload.reset();
  assert.deepEqual(createDemoStore({ storage }).list(), []);
  assert.equal(storage.getItem('unrelated.app'), 'keep');
});
test('sample IDs, unknown IDs and blank edits are rejected', () => {
  const store = createDemoStore({ storage: memory(), makeId: () => 'demo-1' });
  store.create('original');
  assert.throws(() => store.update('sample-welcome', 'fake'));
  assert.throws(() => store.remove('sample-welcome'));
  assert.throws(() => store.update('demo-1', '  '));
  assert.equal(store.list()[0].text, 'original');
});
test('Unicode length, empty input, controls and capacity are enforced', () => {
  for (const value of ['', ' \n ', 'a'.repeat(421), '🌱'.repeat(421), '\u0000']) {
    assert.throws(() => validateDemoText(value));
  }
  assert.equal(validateDemoText('🌱'.repeat(420)).length, 840);
  assert.equal(validateDemoText('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>');
  let id = 0;
  const store = createDemoStore({ storage: memory(), makeId: () => 'demo-' + ++id });
  for (let n = 0; n < 100; n++) store.create('post ' + n);
  assert.throws(() => store.create('overflow'));
  assert.equal(store.list().length, 100);
});
test('blocked storage and quota failure keep the UI usable without claiming persistence', () => {
  const store = createDemoStore({ storage: { getItem() { throw Error('blocked'); }, setItem() { throw Error('quota'); } }, makeId: () => 'demo-1' });
  assert.equal(store.persistence(), 'unavailable');
  store.create('ephemeral');
  assert.equal(store.list()[0].text, 'ephemeral');
  assert.equal(store.persistence(), 'unavailable');
  store.remove('demo-1');
  assert.deepEqual(store.list(), []);
});
test('stale tabs refuse to overwrite newer posts and retain their input', () => {
  const storage = memory();
  const a = createDemoStore({ storage, makeId: () => 'demo-a' });
  const b = createDemoStore({ storage, makeId: () => 'demo-b' });
  a.assertUnchanged(); a.create('first');
  assert.throws(() => { b.assertUnchanged(); b.create('second'); }, /別のタブ/);
  assert.deepEqual(createDemoStore({ storage }).list().map(post => post.text), ['first']);
  const refreshed = createDemoStore({ storage, makeId: () => 'demo-c' });
  refreshed.assertUnchanged(); refreshed.create('second');
  assert.deepEqual(createDemoStore({ storage }).list().map(post => post.text), ['second', 'first']);
  assert.throws(() => { a.assertUnchanged(); a.reset(); }, /別のタブ/);
});
test('unreadable or corrupted storage is never overwritten by a temporary post', () => {
  const data = memory(); data.setItem(STORAGE_KEY, '{broken');
  const store = createDemoStore({ storage: data, makeId: () => 'demo-a' });
  store.assertUnchanged(); store.create('temporary');
  assert.equal(data.getItem(STORAGE_KEY), '{broken');
  assert.equal(store.persistence(), 'unavailable');
});
test('corrupt or forged stored records cannot become a sample or chain post', () => {
  for (const raw of ['{', 'null', '{"version":2,"posts":[]}', '{"version":1,"posts":[{"id":"sample-admin"}]}']) {
    assert.throws(() => parseSaved(raw));
    const storage = memory(); storage.setItem(STORAGE_KEY, raw);
    assert.deepEqual(createDemoStore({ storage }).list(), []);
  }
  const p = { id: 'demo-1', text: 'valid', createdAt: 1, edited: false, wallet: 'forged' };
  assert.equal(parseSaved(JSON.stringify({ version: 1, posts: [p] }))[0].wallet, undefined);
  assert.throws(() => parseSaved(JSON.stringify({ version: 1, posts: [p, p] })));
});
test('replies persist with their target, survive reload and reject forged targets', () => {
  const storage = memory();
  let id = 0;
  const store = createDemoStore({ storage, makeId: () => 'demo-' + ++id, now: () => 1000 });
  store.create('親投稿');
  store.create('返信です', 'demo-1');
  store.create('サンプルへの返信', 'sample-welcome');
  const reloaded = createDemoStore({ storage });
  assert.equal(reloaded.list()[0].replyTo, 'sample-welcome');
  assert.equal(reloaded.list()[1].replyTo, 'demo-1');
  assert.equal(reloaded.list()[2].replyTo, null);
  assert.throws(() => store.create('bad', 'chain-1'));
  assert.throws(() => store.create('bad', 42));
  const legacy = JSON.stringify({ version: 1, posts: [
    { id: 'demo-9', text: '旧形式の保存', createdAt: 1, edited: false }
  ] });
  assert.equal(parseSaved(legacy)[0].replyTo, null);
  assert.throws(() => parseSaved(JSON.stringify({ version: 1, posts: [
    { id: 'demo-9', text: 'x', createdAt: 1, edited: false, replyTo: 'https://evil.example' }
  ] })));
});
test('media attachments persist, survive reload and reject forged entries', () => {
  const storage = memory();
  let id = 0;
  const cid = 'bafkreih32aunsdivcz6yvgrxzdkyvqgayipfc65u65uiniow3idpuostzi';
  const store = createDemoStore({ storage, makeId: () => 'demo-' + ++id, now: () => 1000 });
  store.create('画像つき投稿', null, [{ cid, mime: 'image/webp', sizeBytes: 2048 }]);
  const reloaded = createDemoStore({ storage });
  assert.deepEqual(reloaded.list()[0].media, [{ cid, mime: 'image/webp', sizeBytes: 2048 }]);
  reloaded.update('demo-1', '編集でメディアを外す', []);
  assert.deepEqual(createDemoStore({ storage }).list()[0].media, []);
  assert.throws(() => store.create('bad', null, [{ cid: 'Qm123', mime: 'image/png', sizeBytes: 1 }]));
  assert.throws(() => store.create('bad', null, [{ cid, mime: 'image/gif', sizeBytes: 1 }]));
  assert.throws(() => parseSaved(JSON.stringify({ version: 1, posts: [
    { id: 'demo-9', text: 'x', createdAt: 1, edited: false, media: [{ cid: 'bad', mime: 'image/png', sizeBytes: 1 }] }
  ] })));
  const legacy = JSON.stringify({ version: 1, posts: [
    { id: 'demo-9', text: '旧形式の保存', createdAt: 1, edited: false }
  ] });
  assert.deepEqual(parseSaved(legacy)[0].media, []);
});
test('wallet entry only permits explicit loopback hosts and web protocols', () => {
  for (const hostname of ['localhost', '127.0.0.1', '[::1]']) assert.doesNotThrow(() => assertLocalOrigin({ hostname, protocol: 'http:' }));
  for (const hostname of ['iidam.example', 'localhost.evil.test', '192.168.1.1', '0.0.0.0', '']) assert.throws(() => assertLocalOrigin({ hostname, protocol: 'https:' }));
  assert.throws(() => assertLocalOrigin({ hostname: 'localhost', protocol: 'file:' }));
});
