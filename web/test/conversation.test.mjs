// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationEntries } from '../src/conversation.mjs';

const posts = [
  { id: 'a' }, { id: 'b', replyTo: 'a' }, { id: 'c', replyTo: 'b' }, { id: 'd', replyTo: 'c' },
  { id: 'e', replyTo: 'b' }, { id: 'x' }
];
const byId = new Map(posts.map((p) => [p.id, p]));
const order = ['x', 'e', 'd', 'c', 'b', 'a']; // newest first
const opts = { byId, order, idOf: (p) => p.id, parentOf: (p) => p.replyTo || null };
const show = (r) => r.entries.map((e) => e.item.post.id + ':' + e.depth + (e.focus ? '*' : '') + (e.ancestor ? '^' : '') +
  ' ' + e.lines.map((l) => l.kind + l.level).join(','));

test('a post page: the posts above, the post, then its replies as a tree', () => {
  assert.deepEqual(show(conversationEntries('b', opts)), [
    'a:0^ down0', 'b:0* up0,down0', 'c:1 elbow0,full0,down1', 'd:2 full0,elbow1', 'e:1 elbow0'
  ]);
  assert.deepEqual(show(conversationEntries('d', opts)), ['a:0^ down0', 'b:0^ up0,down0', 'c:0^ up0,down0', 'd:0* up0']);
  assert.deepEqual(show(conversationEntries('x', opts)), ['x:0* ']);
  assert.deepEqual(conversationEntries('nope', opts), { found: false, entries: [] });
  // Folding works on the page too.
  assert.deepEqual(show(conversationEntries('b', { ...opts, collapsed: new Set(['c']) })), [
    'a:0^ down0', 'b:0* up0,down0', 'c:1 elbow0,full0', 'e:1 elbow0'
  ]);
});

test('declared deleted: the post and the posts above it show the trace; a deleted reply only while a reply under it is there (2026-12-07)', () => {
  const gone = new Set(['c', 'e']);
  const isDeleted = (p) => gone.has(p.id);
  // c is deleted but d answers it, so c stays (the thread stays joined); e is deleted with nothing under it.
  assert.deepEqual(conversationEntries('b', { ...opts, isDeleted }).entries.map((e) => e.item.post.id), ['a', 'b', 'c', 'd']);
  // d deleted too: nothing is left under c, so both go.
  const more = new Set(['c', 'd', 'e']);
  assert.deepEqual(conversationEntries('b', { ...opts, isDeleted: (p) => more.has(p.id) }).entries.map((e) => e.item.post.id), ['a', 'b']);
  // Opened by its own address, a deleted post is there, with the posts above it.
  assert.deepEqual(conversationEntries('e', { ...opts, isDeleted }).entries.map((e) => e.item.post.id), ['a', 'b', 'e']);
  assert.deepEqual(conversationEntries('d', { ...opts, isDeleted: (p) => more.has(p.id) }).entries.map((e) => e.item.post.id), ['a', 'b', 'c', 'd']);
});
