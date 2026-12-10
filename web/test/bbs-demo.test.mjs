// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMENT_LIMIT, buildBoard as build, commentText, heatTier, photosOf, summarizeVotes } from '../src/bbs-data.mjs';
import { DEMO_ME, DEMO_SUB, createDemoBackend, sampleSnapshot, seedId } from '../src/bbs-demo.mjs';
import { shortPostId } from '../src/short-id.mjs';

// The demo writes topics as the production site does (42g.pages.dev/bbs/).
const buildBoard = (snapshot) => build(snapshot, { hosts: ['42g.pages.dev'] });
const memory = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
};

test('the sample board: the same every time, with a closed topic and one at 998', () => {
  const { snapshot } = sampleSnapshot(1_800_000_000);
  assert.deepEqual(sampleSnapshot(1_800_000_000).snapshot.posts.map((p) => p.postId), snapshot.posts.map((p) => p.postId));
  const shorts = new Set(snapshot.posts.map((p) => shortPostId(p.postId)));
  assert.equal(shorts.size, snapshot.posts.length);
  const board = buildBoard(snapshot);
  assert.equal(board.topics[0].title, '【雑談】42Channel 総合 Part1');
  const closed = board.topics.find((t) => t.closed);
  assert.equal(closed.count, COMMENT_LIMIT);
  assert.equal(closed.comments.length, COMMENT_LIMIT);
  assert.equal(closed.comments[0].head, true);
  assert.equal(closed.overflow, 2);
  assert.equal(board.topics.at(-1), closed);
  assert.equal(board.topics.find((t) => t.title.startsWith('1000 まで')).count, COMMENT_LIMIT - 2);
  // Each vote from a different account, and every heat step appears.
  for (const list of [snapshot.likes, snapshot.bads]) {
    const keys = list.map((v) => v.accountRef + '|' + v.postId);
    assert.equal(new Set(keys).size, keys.length);
  }
  const votes = summarizeVotes(snapshot);
  const steps = new Set(board.topics[0].comments.map((c) => heatTier(votes.likeCount(c.postId))));
  assert.deepEqual([...steps].sort(), [0, 1, 2, 3, 4, 5]);
});

test('the demo backend keeps your comments and votes in storage, and stops a full topic', async () => {
  const storage = memory();
  const demo = createDemoBackend({ storage, now: () => 1_800_000_000 });
  let { snapshot } = await demo.load();
  let topic = buildBoard(snapshot).topics.find((t) => t.title.startsWith('1000 まで'));
  const check = (s) => { if (buildBoard(s).topic(topic.short).closed) throw new Error('closed'); };
  for (let i = 0; i < 2; i++) {
    await demo.createPost({ text: commentText('>>1 うめ', topic, demo.host).text, replyTo: topic.postId, check });
  }
  ({ snapshot } = await demo.load());
  topic = buildBoard(snapshot).topic(topic.short);
  assert.equal(topic.closed, true);
  assert.equal(topic.comments.at(-1).accountRef, DEMO_ME);
  await assert.rejects(demo.createPost({ text: 'もう一つ', replyTo: topic.postId, check }), /closed/);
  await demo.vote('post.like', topic.comments[0].postId);
  await assert.rejects(demo.vote('post.like', topic.comments[0].postId), /すでに/);
  await demo.vote('post.bad', topic.comments[1].postId);
  // A new page in the same browser sees the same.
  const again = createDemoBackend({ storage, now: () => 1_800_000_100 });
  const votes = summarizeVotes((await again.load()).snapshot, DEMO_ME);
  assert.equal(votes.liked(topic.comments[0].postId), true);
  assert.equal(votes.badded(topic.comments[1].postId), true);
  // A comment with a photo: the snapshot keeps it as the Indexer does (cidBytes).
  const photo = { cid: 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku', mime: 'image/webp', sizeBytes: 10 };
  const other = buildBoard((await again.load()).snapshot).topics.find((t) => !t.closed);
  const withPhoto = await again.createPost({ text: '', replyTo: other.postId, media: [photo] });
  const shown = buildBoard((await again.load()).snapshot).locate(withPhoto);
  assert.deepEqual(photosOf(shown.topic.comments[shown.no - 1].post), [photo]);
  // Deleting: only your own; the number stays.
  const mine = topic.comments.at(-1);
  await again.remove(mine.postId);
  const after = buildBoard((await again.load()).snapshot).topic(topic.short);
  assert.equal(after.comments.at(-1).deleted, true);
  assert.equal(after.count, COMMENT_LIMIT);
  await assert.rejects(again.remove(mine.postId), /もう削除/);
  await assert.rejects(again.remove(topic.comments[0].postId), /あなたの書き込みだけ/);
  again.reset();
  assert.equal(buildBoard((await again.load()).snapshot).topic(topic.short).count, COMMENT_LIMIT - 2);
});

test('sample ids come from each sample name, so changing other samples moves no id', () => {
  const board = buildBoard(sampleSnapshot(1_800_000_000).snapshot);
  const near = board.topics.find((t) => t.title.startsWith('1000 まで'));
  assert.equal(near.postId, seedId('near'));
  assert.equal(near.comments[1].postId, seedId('near:1'));
  assert.equal(board.topics.find((t) => t.closed).postId, seedId('done'));
});

test('the demo forgets what an older demo kept (its ids pointed elsewhere)', async () => {
  const storage = memory();
  storage.setItem('idgram.bbs.demo.v1', JSON.stringify({ version: 1, posts: [{ postId: '0x' + '1'.repeat(64), text: 'old', replyTo: null, at: 1 }], likes: [], bads: [] }));
  const demo = createDemoBackend({ storage, now: () => 1_800_000_000 });
  const { snapshot } = await demo.load();
  assert.equal(snapshot.posts.some((p) => p.text === 'old'), false);
  assert.equal(storage.getItem('idgram.bbs.demo.v1'), null);
});

test('the demo wallet has two CAW NAMEs: what each writes, ❤ and deletes is its own, and the choice is kept', async () => {
  const storage = memory();
  const demo = createDemoBackend({ storage, now: () => 1_800_000_000 });
  assert.deepEqual(demo.loginAccounts().map((a) => [a.ref, a.active]), [[DEMO_ME, true], [DEMO_SUB, false]]);
  const topic = buildBoard((await demo.load()).snapshot).topics.find((t) => !t.closed);
  const mine = await demo.createPost({ text: '@you です', replyTo: topic.postId });
  await demo.vote('post.like', topic.postId);
  await demo.logInAs('4243');
  assert.equal(demo.account().ref, DEMO_SUB);
  const sub = await demo.createPost({ text: '@you2 です', replyTo: topic.postId });
  // @you2 has not pressed ❤ yet (the same post: @you's ❤ is not @you2's).
  await demo.vote('post.like', topic.postId);
  await assert.rejects(demo.remove(mine), /あなたの書き込みだけ/);
  const snap = (await demo.load()).snapshot;
  assert.equal(snap.posts.find((p) => p.postId === mine).accountRef, DEMO_ME);
  assert.equal(snap.posts.find((p) => p.postId === sub).accountRef, DEMO_SUB);
  assert.equal(snap.likes.filter((l) => l.postId === topic.postId && [DEMO_ME, DEMO_SUB].includes(l.accountRef)).length, 2);
  await assert.rejects(demo.logInAs('9999'), /使えません/);
  // Kept: a new page opens with @you2.
  const again = createDemoBackend({ storage, now: () => 1_800_000_100 });
  assert.equal(again.account().ref, DEMO_SUB);
  await again.remove(sub);
});

test('what the demo kept before two CAW NAMEs (no `by`, bare ids) is read as @you', async () => {
  const storage = memory();
  const topic = buildBoard(sampleSnapshot(1_800_000_000).snapshot).topics.find((t) => !t.closed);
  const postId = '0x' + 'ab'.repeat(32);
  storage.setItem('idgram.bbs.demo.v2', JSON.stringify({ version: 1, posts: [{ postId, text: 'old', replyTo: topic.postId, at: 1 }], likes: [topic.postId], bads: [] }));
  const demo = createDemoBackend({ storage, now: () => 1_800_000_000 });
  const snap = (await demo.load()).snapshot;
  assert.equal(snap.posts.find((p) => p.postId === postId).accountRef, DEMO_ME);
  assert.ok(snap.likes.some((l) => l.postId === topic.postId && l.accountRef === DEMO_ME));
  assert.equal(demo.account().ref, DEMO_ME);
});
