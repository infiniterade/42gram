// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { threadItems } from '../src/threads.mjs';

const post = (id, replyTo = null) => ({ type: 'post', post: { id, replyTo } });
const opts = { idOf: (p) => p.id, parentOf: (p) => p.replyTo };
const view = (entries) => entries.map((e) => e.item.post.id + ':' + e.depth + (e.hasReplies ? '+' : '') + (e.continues ? '>' : ''));

test('replies sit under the post they answer, oldest first, deep ones capped', () => {
  // Newest first, like the timeline.
  const items = [
    post('r3', 'a'), post('c'), post('rr1', 'r1'), post('rrr', 'rr1'), post('deep', 'rrr'),
    post('b'), post('r1', 'a'), post('a')
  ];
  // rrr replies to rr1 but is listed before it: still nested under it.
  assert.deepEqual(view(threadItems(items, opts)), [
    'c:0', 'b:0', 'a:0+>', 'r1:1+>', 'rr1:2+>', 'rrr:3>', 'deep:3>', 'r3:1'
  ]);
});

test('replies whose post is not shown, and ReCAWs, stand on their own', () => {
  const items = [
    { type: 'recaw', post: { id: 'a' } }, post('x', 'gone'), post('r', 'a'), post('a')
  ];
  assert.deepEqual(view(threadItems(items, opts)), ['a:0', 'x:0', 'a:0+>', 'r:1']);
  assert.deepEqual(view(threadItems([], opts)), []);
  // A self-reply or a loop never hides a post.
  assert.deepEqual(view(threadItems([post('s', 's')], opts)), ['s:0']);
  assert.deepEqual(view(threadItems([post('p', 'q'), post('q', 'p')], opts)).sort(), ['p:0+>', 'q:1'].sort());
});

test('tree lines: elbows to each reply, lines passing to later replies, lines down to replies', () => {
  const items = [post('r2', 'a'), post('rr', 'r1'), post('r1', 'a'), post('a')];
  const lines = (entries) => entries.map((e) => e.item.post.id + ' ' + e.lines.map((l) => l.kind + l.level).join(','));
  // a
  // ├ r1
  // │ └ rr
  // └ r2
  assert.deepEqual(lines(threadItems(items, opts)), ['a down0', 'r1 elbow0,full0,down1', 'rr full0,elbow1', 'r2 elbow0']);
});

test('folded threads hide every reply below and say how many', async () => {
  const { createFoldStore } = await import('../src/threads.mjs');
  const items = [post('r2', 'a'), post('rr', 'r1'), post('b'), post('r1', 'a'), post('a')];
  const all = threadItems(items, opts);
  assert.deepEqual(all.map((e) => e.item.post.id + ':' + e.replyTotal), ['b:0', 'a:3', 'r1:1', 'rr:0', 'r2:0']);
  const folded = threadItems(items, { ...opts, collapsed: new Set(['a']) });
  assert.deepEqual(view(folded), ['b:0', 'a:0']);
  assert.equal(folded[1].collapsed, true);
  assert.deepEqual(folded[1].lines, []);
  // Folding a reply keeps its parent's other replies.
  assert.deepEqual(view(threadItems(items, { ...opts, collapsed: new Set(['r1']) })), ['b:0', 'a:0+>', 'r1:1>', 'r2:1']);
  // A folded post without replies stays as it is.
  assert.equal(threadItems(items, { ...opts, collapsed: new Set(['b']) })[0].collapsed, false);
  // The store remembers, survives a reload, and copes with broken storage.
  const memory = new Map();
  const storage = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v) };
  const store = createFoldStore('k', storage);
  assert.equal(store.toggle('a'), true);
  assert.deepEqual([...createFoldStore('k', storage).ids()], ['a']);
  store.open('a');
  assert.deepEqual([...createFoldStore('k', storage).ids()], []);
  memory.set('k', '{not json');
  assert.deepEqual([...createFoldStore('k', storage).ids()], []);
});
