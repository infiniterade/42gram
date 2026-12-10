// SPDX-License-Identifier: AGPL-3.0-or-later
// The Indexer's views (indexer/src/page-views.mjs, idgram-view) against the pages' own reading of
// the whole snapshot: a page that reads a view must show the same items, numbers and counts as
// the same page reading everything (idgram-state), only fewer at a time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, indexSnapshot, normalizeForSearch as serverNormalize, pageView, quoteTail, readViewQuery, shortPostId as serverShort } from '../../indexer/src/page-views.mjs';
import { pageSnapshot } from '../../indexer/src/page-state.mjs';
import { buildTimeline, followLists, replyCounter, summarizeSocial, withoutDeleted } from '../src/social.mjs';
import { buildNotifications, countUnread } from '../src/notifications.mjs';
import { backLinks, buildBoard, summarizeVotes, textParts, withoutSpaces } from '../src/bbs-data.mjs';
import { quoteIndex, splitQuote } from '../src/quote.mjs';
import { conversationEntries } from '../src/conversation.mjs';
import { matchesSearch, normalizeForSearch, searchTerms } from '../src/search.mjs';
import { accountHistory, deriveWriteContext } from '../src/protocol.mjs';
import { activeSenders } from '../src/validator-stats.mjs';
import { shortPostId } from '../src/short-id.mjs';
import { CHAIN, NFT, fakeSnapshot, refOf } from './fake-snapshot.mjs';

const lower = (v) => String(v).toLowerCase();
const stored = fakeSnapshot({ seed: 11, events: 2400 });
const index = indexSnapshot(stored);
const full = pageSnapshot(stored); // what idgram-state gives
const gram = withoutSpaces(full); // what 42GRAM reads from it
const view = (params) => pageView(index, readViewQuery(new URLSearchParams(params)));
const itemKey = (item) => item.type + ':' + (item.by || '') + ':' + lower(item.post.postId);
// 42GRAM's timeline items, as main.mjs renderFeed makes them (no posts declared deleted, the ReCAW
// a quote stands for left out).
const timelineOf = (snapshot) => {
  const quotes = quoteIndex(snapshot.posts);
  return withoutDeleted(buildTimeline(snapshot)).filter((item) => !(item.type === 'recaw' && quotes.merged(item.by, item.post.postId)));
};
const fullItems = timelineOf(gram);
const viewer = refOf(4);

test('the made-up snapshot has everything the views read', () => {
  assert.ok(stored.posts.length > 500 && stored.likes.length > 50 && stored.recaws.length > 30 && stored.follows.length > 10 && stored.bads.length > 10);
  assert.ok(stored.posts.some((p) => p.deleted) && stored.posts.some((p) => p.editedAt) && stored.posts.some((p) => p.space === '42gram.bbs'));
  assert.ok(stored.posts.some((p) => splitQuote(p.text)?.own) && stored.posts.some((p) => splitQuote(p.text) && !splitQuote(p.text).own));
  assert.ok(stored.anchors.some((a) => a.admission !== 'VALID_PENDING_FINALITY'));
  assert.ok(fullItems.length > 300);
});

test('the rules both sides use are the same (search, short ids, 引用 links)', () => {
  for (const text of ['ＡＢＣ カフェ', 'かふぇ', 'Hello  WORLD', '']) assert.equal(serverNormalize(text), normalizeForSearch(text));
  for (const post of stored.posts.slice(0, 50)) {
    assert.equal(serverShort(post.postId), shortPostId(post.postId));
    const split = splitQuote(post.text);
    assert.deepEqual(quoteTail(post.text), split ? { short: split.short, own: split.own } : null);
  }
});

test('home: the newest 30, then 30 more, the same items in the same order as the whole snapshot', () => {
  for (const limit of [30, 60, LIMITS.posts.max]) {
    const v = view({ view: 'home', limit: String(limit), viewer });
    assert.deepEqual(timelineOf(v).map(itemKey), fullItems.slice(0, limit).map(itemKey), 'limit ' + limit);
    assert.equal(v.view.total, fullItems.length);
    assert.equal(v.view.more, fullItems.length > limit);
    assert.equal(v.partial, true);
    assert.deepEqual(v.anchors, []);
    assert.equal(v.transfers.length, stored.transfers.length);
    assert.equal(v.asOfBlockNumber, stored.asOfBlockNumber);
  }
  // A view never carries a record's signed envelope.
  assert.equal(JSON.stringify(view({ view: 'home', viewer, write: viewer })).includes('envelopeHex'), false);
});

test('home: counts, the viewer\'s own ❤ / ReCAW / follows, replies and quotes are as with everything', () => {
  const v = view({ view: 'home', limit: '60', viewer });
  const mine = summarizeSocial(v, viewer), all = summarizeSocial(gram, viewer);
  const replies = replyCounter(v), allReplies = replyCounter(gram);
  const quotes = quoteIndex(v.posts), allQuotes = quoteIndex(gram.posts);
  assert.ok(v.posts.some((p) => p.context), 'a post shown only with another (a parent, a quoted one)');
  // The cards: the items, the posts their ReCAWs show, and the posts those quote.
  const cards = new Set(timelineOf(v).map((item) => lower(item.post.postId)));
  for (const id of [...cards]) { const q = quotes.quoteOf(v.posts.find((p) => lower(p.postId) === id)); if (q) cards.add(lower(q.quoted.postId)); }
  for (const post of v.posts) {
    const id = post.postId;
    assert.equal(mine.likes(id), all.likes(id), 'likes');
    assert.equal(mine.recaws(id), all.recaws(id), 'recaws');
    assert.equal(mine.liked(id), all.liked(id), 'liked');
    assert.equal(mine.recawed(id), all.recawed(id), 'recawed');
    assert.equal(replies(id), allReplies(id), 'replies');
    if (cards.has(lower(id))) {
      const q = quotes.quoteOf(post), allQ = allQuotes.quoteOf(gram.posts.find((p) => p.postId === id));
      assert.equal(q?.quoted.postId ?? null, allQ?.quoted.postId ?? null, 'quote');
    }
    // The transaction for 「チェーンの記録を見る」, without the anchors.
    assert.equal(post.txHash, stored.anchors.find((a) => a.eventCommitment === id).txHash);
  }
  // Every post a card points at is there: the post a reply answers, the quoted post.
  const ids = new Set(v.posts.map((p) => lower(p.postId)));
  for (const item of timelineOf(v)) {
    if (item.post.replyTo && gram.posts.some((p) => lower(p.postId) === lower(item.post.replyTo))) assert.ok(ids.has(lower(item.post.replyTo)));
  }
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) assert.equal(mine.follows(refOf(n)), all.follows(refOf(n)));
  assert.equal(mine.followerCount(viewer), all.followerCount(viewer));
  assert.equal(mine.followingCount(viewer), all.followingCount(viewer));
});

test('an account\'s page and its search; the pinned posts come along', () => {
  const ref = refOf(5);
  const all = fullItems.filter((item) => (item.type === 'recaw' ? item.by === ref : item.post.accountRef === ref));
  const own = gram.posts.filter((p) => p.accountRef === ref && !p.deleted);
  const pins = own.slice(0, 2).map((p) => p.postId);
  const v = view({ view: 'account', ref, limit: '30', viewer, pins: pins.join(',') });
  assert.deepEqual(timelineOf(v).map(itemKey), all.slice(0, 30).map(itemKey));
  assert.equal(v.counts.accounts[ref].items, all.length);
  const social = summarizeSocial(v, viewer), allSocial = summarizeSocial(gram, viewer);
  assert.equal(social.followerCount(ref), allSocial.followerCount(ref));
  assert.equal(social.followingCount(ref), allSocial.followingCount(ref));
  for (const id of pins) assert.ok(v.posts.some((p) => p.postId === id));
  const terms = searchTerms('返信');
  const found = view({ view: 'account', ref, q: '返信', limit: '30' });
  const expected = all.filter((item) => !item.post.deleted && matchesSearch(terms, item.post.text));
  assert.deepEqual(timelineOf(found).map(itemKey), expected.slice(0, 30).map(itemKey));
  assert.equal(found.view.total, expected.length);
});

test('search: posts with every word, newest first, 30 at a time', () => {
  for (const q of ['カフェ', 'hello', 'ひとこと 1', '編集']) {
    const terms = searchTerms(q);
    const expected = buildTimeline(gram).filter((item) => item.type === 'post' && !item.post.deleted && matchesSearch(terms, item.post.text));
    const v = view({ view: 'search', q, limit: '30' });
    const got = buildTimeline(v).filter((item) => item.type === 'post' && !item.post.deleted && matchesSearch(terms, item.post.text));
    assert.deepEqual(got.map(itemKey), expected.slice(0, 30).map(itemKey), q);
    assert.equal(v.view.total, expected.length);
  }
  assert.equal(view({ view: 'search', q: '' }).posts.length, 0);
  // 42Channel's comments are not 42GRAM's search results.
  assert.equal(view({ view: 'search', q: 'コメント', limit: '600' }).posts.filter((p) => !p.context).length, 0);
});

test('one post: the posts it answers, the post, every reply under it', () => {
  const byId = (snapshot) => new Map(snapshot.posts.map((p) => [lower(p.postId), p]));
  const entriesOf = (snapshot, focus) => conversationEntries(focus, {
    byId: byId(snapshot), order: buildTimeline(snapshot).filter((i) => i.type === 'post').map((i) => lower(i.post.postId)),
    idOf: (p) => lower(p.postId), parentOf: (p) => (p.replyTo ? lower(p.replyTo) : null), isDeleted: (p) => Boolean(p.deleted)
  }).entries.map((e) => [lower(e.item.post.postId), e.depth, Boolean(e.focus), Boolean(e.ancestor)]);
  const replied = gram.posts.filter((p) => p.replyTo && gram.posts.some((x) => lower(x.replyTo || '') === lower(p.postId)));
  assert.ok(replied.length > 3);
  for (const post of replied.slice(0, 6)) {
    const focus = lower(post.postId);
    assert.deepEqual(entriesOf(view({ view: 'post', id: focus }), focus), entriesOf(gram, focus));
  }
  // By a 引用 link's short id.
  const quoted = gram.posts.find((p) => splitQuote(p.text)?.own);
  const short = splitQuote(quoted.text).short;
  const v = view({ view: 'post', short });
  assert.equal(quoteIndex(v.posts).postOf(short).postId, quoteIndex(gram.posts).postOf(short).postId);
  assert.equal(view({ view: 'post', id: '0x' + '00'.repeat(32) }).view.focus, null);
});

test('declared deleted: not on ホーム or a profile; still above a reply, in its thread while a reply under it is there, and at its own address (2026-12-07)', () => {
  const deleted = gram.posts.filter((p) => p.deleted);
  assert.ok(deleted.length > 5);
  const home = view({ view: 'home', limit: String(LIMITS.posts.max), viewer });
  assert.equal(home.posts.some((p) => p.deleted && !p.context), false, 'no deleted post is an item');
  assert.equal(home.view.total, fullItems.length);
  assert.equal(fullItems.some((item) => item.type === 'post' && item.post.deleted), false);
  for (const ref of [refOf(1), refOf(2), refOf(3)]) {
    const v = view({ view: 'account', ref, limit: String(LIMITS.posts.max) });
    assert.equal(v.posts.some((p) => p.deleted && !p.context), false);
    assert.equal(v.counts.accounts[ref].items, fullItems.filter((item) => (item.type === 'recaw' ? item.by === ref : item.post.accountRef === ref)).length);
  }
  // A reply to a deleted post: the deleted post comes along, for 「削除された投稿への返信」.
  const orphan = timelineOf(home).find((item) => item.post.replyTo && deleted.some((p) => lower(p.postId) === lower(item.post.replyTo)));
  if (orphan) assert.ok(home.posts.some((p) => p.context && p.deleted && lower(p.postId) === lower(orphan.post.replyTo)));
  // Its own address: the trace.
  const one = deleted.find((p) => !p.space);
  const own = view({ view: 'post', id: lower(one.postId) });
  assert.equal(lower(own.view.focus), lower(one.postId));
  assert.ok(own.posts.some((p) => lower(p.postId) === lower(one.postId) && p.deleted));

  // A thread made for it: root ← a (deleted) ← b, root ← c (deleted, nothing under it), root ← d (deleted) ← e (deleted).
  const roots = gram.posts.filter((p) => !p.replyTo && !p.deleted && !p.space);
  const root = roots[0];
  const at = (id) => stored.posts.find((p) => lower(p.postId) === lower(id));
  const others = stored.posts.filter((p) => !p.space && lower(p.postId) !== lower(root.postId)).slice(0, 5);
  const [a, b, c, d, e] = others.map((p) => lower(p.postId));
  const made = { ...stored, posts: stored.posts.map((p) => {
    const id = lower(p.postId);
    if (id === a) return { ...p, replyTo: root.postId, deleted: true };
    if (id === b) return { ...p, replyTo: at(a).postId, deleted: false };
    if (id === c) return { ...p, replyTo: root.postId, deleted: true };
    if (id === d) return { ...p, replyTo: root.postId, deleted: true };
    if (id === e) return { ...p, replyTo: at(d).postId, deleted: true };
    if (p.replyTo && [a, b, c, d, e].includes(lower(p.replyTo))) return { ...p, replyTo: null };
    return p;
  }) };
  const madeIndex = indexSnapshot(made);
  const thread = pageView(madeIndex, readViewQuery(new URLSearchParams({ view: 'post', id: lower(root.postId) })));
  const items = new Set(thread.posts.filter((p) => !p.context).map((p) => lower(p.postId)));
  assert.ok(items.has(a) && items.has(b), 'a deleted reply with a reply under it stays');
  assert.ok(!items.has(c) && !items.has(d) && !items.has(e), 'deleted replies with nothing left under them go');
  // The page reads the same from the whole snapshot.
  const whole = withoutSpaces(pageSnapshot(made));
  const page = (snapshot) => conversationEntries(lower(root.postId), {
    byId: new Map(snapshot.posts.map((p) => [lower(p.postId), p])),
    order: buildTimeline(snapshot).filter((i) => i.type === 'post').map((i) => lower(i.post.postId)),
    idOf: (p) => lower(p.postId), parentOf: (p) => (p.replyTo ? lower(p.replyTo) : null), isDeleted: (p) => Boolean(p.deleted)
  }).entries.map((entry) => lower(entry.item.post.postId));
  assert.deepEqual(page(thread), page(whole));
  assert.ok(page(whole).includes(a) && !page(whole).includes(c));
  // And the deleted reply's own page shows it.
  assert.ok(conversationEntries(c, { byId: new Map(whole.posts.map((p) => [lower(p.postId), p])), order: [], idOf: (p) => lower(p.postId),
    parentOf: (p) => (p.replyTo ? lower(p.replyTo) : null), isDeleted: (p) => Boolean(p.deleted) }).found);
});

/**
 * A notifications view read as 42GRAM reads it: its newest `n` are the Indexer's newest `n`. 42Channel's
 * posts bring the posts above them (to their topic), and one of those can itself be a notification (a
 * comment that anchors the viewer's, or a mention): such extras are real and older, and come in order
 * after the `n` (2026-12-09, 「返信」 on the board).
 */
function sameNewest(fromView, all, n, message) {
  assert.deepEqual(fromView.slice(0, n), all.slice(0, n), message);
  const rest = new Set(all.slice(n));
  for (const extra of fromView.slice(n)) assert.ok(rest.has(extra), (message || '') + ' extra ' + extra);
}

test('notifications: the newest 30 of the viewer\'s, and how many are unread on every page', () => {
  const viewer = refOf(9);
  const all = buildNotifications(gram, viewer);
  assert.ok(all.length > 40);
  // ❤ on the viewer's 42Channel topics and comments are among them (2026-12-09), and none on others'.
  assert.ok(all.some((n) => n.type === 'boardLike'));
  assert.ok(all.filter((n) => n.type === 'boardLike').every((n) => n.post.accountRef === viewer && n.actor !== viewer &&
    gram.boardPosts.includes(n.post) && !gram.posts.some((p) => p.postId === n.post.postId)));
  const key = (n) => [n.type, n.actor, n.post ? lower(n.post.postId) : '', n.reply ? lower(n.reply.postId) : '', n.position.join('.')].join('|');
  const v = view({ view: 'notifications', limit: '30', viewer });
  sameNewest(buildNotifications(withoutSpaces(v), viewer).map(key), all.map(key), 30);
  const seen = all[12].position;
  const other = view({ view: 'home', viewer, seen: seen.join('.') });
  assert.equal(other.notes.unread, countUnread(all, seen));
  assert.deepEqual(other.notes.newest, all[0].position);
  assert.equal(view({ view: 'home', viewer }).notes.unread, all.length);
  assert.equal(view({ view: 'home' }).notes, undefined);
});

test('メンション: posts and 42Channel comments that write @<the viewer\'s name> are notified, the same on both sides (2026-12-09)', () => {
  const viewer = refOf(9);
  const name = 'viewernine';
  // Some posts of others now mention the viewer: a 42GRAM post, a 42Channel comment, and a reply to the
  // viewer's own post (notified as the reply only).
  const posts = stored.posts.map((p) => ({ ...p }));
  const byId = new Map(posts.map((p) => [lower(p.postId), p]));
  const common = withoutSpaces(pageSnapshot({ ...stored, posts })).posts.map((p) => lower(p.postId));
  const commonSet = new Set(common);
  const pick = (test) => posts.find((p) => !p.deleted && p.accountRef !== viewer && test(p));
  const plain = pick((p) => commonSet.has(lower(p.postId)) && !p.replyTo);
  const comment = pick((p) => !commonSet.has(lower(p.postId)) && p.replyTo);
  const reply = pick((p) => commonSet.has(lower(p.postId)) && p.replyTo && byId.get(lower(p.replyTo))?.accountRef === viewer);
  for (const p of [plain, comment, reply]) { assert.ok(p); p.text = 'hello @ViewerNine'; }
  const mod = { ...stored, posts };
  const gramMod = withoutSpaces(pageSnapshot(mod));
  const all = buildNotifications(gramMod, viewer, { name }).filter((n) => n.type === 'mention');
  const ids = all.map((n) => lower(n.post.postId));
  assert.ok(ids.includes(lower(plain.postId)) && ids.includes(lower(comment.postId)));
  assert.ok(!ids.includes(lower(reply.postId)), 'a reply to the viewer\'s post is the reply only');
  assert.equal(all.find((n) => lower(n.post.postId) === lower(comment.postId)).board, true);
  // Without the name, no mentions.
  assert.equal(buildNotifications(gramMod, viewer).filter((n) => n.type === 'mention').length, 0);
  // The Indexer's notifications view, read as 42GRAM reads it, has the same mentions.
  const query = readViewQuery(new URLSearchParams({ view: 'notifications', limit: '2000', viewer }));
  query.viewerName = name;
  const v = withoutSpaces(pageView(indexSnapshot(mod), query));
  const fromView = buildNotifications(v, viewer, { name }).filter((n) => n.type === 'mention').map((n) => lower(n.post.postId)).sort();
  assert.deepEqual(fromView, [...ids].sort());
});

test('42Channel 返信: a comment that anchors the viewer\'s topic or comment is notified once, the same on both sides (2026-12-09)', () => {
  const posts = stored.posts.map((p) => ({ ...p }));
  const boardIds = new Set(withoutSpaces(pageSnapshot({ ...stored, posts })).boardPosts.map((p) => lower(p.postId)));
  const onBoard = (p) => boardIds.has(lower(p.postId)) && !p.deleted;
  // A viewer with a topic and a comment of its own on the board.
  let viewer = null, topic = null, comment = null;
  for (let n = 1; n <= 40 && !viewer; n++) {
    const ref = refOf(n);
    topic = posts.find((p) => onBoard(p) && p.accountRef === ref && !p.replyTo);
    comment = posts.find((p) => onBoard(p) && p.accountRef === ref && p.replyTo);
    if (topic && comment) viewer = ref;
  }
  assert.ok(viewer, 'the fixture has a viewer with a topic and a comment');
  const name = 'boardviewer';
  // Others' comments that do not answer one of the viewer's comments directly (that is a 返信 too).
  const byId = new Map(posts.map((p) => [lower(p.postId), p]));
  const answersViewer = (p) => byId.get(lower(p.replyTo))?.accountRef === viewer && byId.get(lower(p.replyTo))?.replyTo;
  const others = posts.filter((p) => onBoard(p) && p.accountRef !== viewer && p.replyTo && !answersViewer(p));
  const [toComment, toTopic, deleted, plain] = others;
  assert.ok(plain);
  toComment.text = 'それな >>' + shortPostId(comment.postId);
  toTopic.text = '>>' + shortPostId(topic.postId) + ' 乙 @BoardViewer'; // an anchor and a mention: notified as the anchor only
  deleted.text = '>>' + shortPostId(comment.postId) + ' 消した';
  deleted.deleted = true;
  plain.text = 'ふつうの書き込み';
  const mod = { ...stored, posts };
  const gramMod = withoutSpaces(pageSnapshot(mod));
  const all = buildNotifications(gramMod, viewer, { name });
  const replies = all.filter((n) => n.type === 'boardReply');
  const of = (post) => replies.find((n) => lower(n.reply.postId) === lower(post.postId));
  assert.equal(lower(of(toComment).post.postId), lower(comment.postId));
  assert.equal(lower(of(toTopic).post.postId), lower(topic.postId));
  assert.equal(of(toComment).actor, toComment.accountRef);
  assert.ok(!of(deleted), 'a deleted comment is not notified');
  assert.ok(!of(plain), 'a plain comment is not notified');
  assert.ok(!all.some((n) => n.type === 'mention' && lower(n.post.postId) === lower(toTopic.postId)), 'the anchor only, not also the mention');
  assert.ok(replies.every((n) => n.actor !== viewer && n.post.accountRef === viewer && !n.reply.deleted));
  // The Indexer's notifications view, read as 42GRAM reads it, has the same.
  const query = readViewQuery(new URLSearchParams({ view: 'notifications', limit: '2000', viewer }));
  query.viewerName = name;
  const v = withoutSpaces(pageView(indexSnapshot(mod), query));
  const key = (n) => [n.type, lower(n.post.postId), lower(n.reply.postId), n.position.join('.')].join('|');
  assert.deepEqual(buildNotifications(v, viewer, { name }).filter((n) => n.type === 'boardReply').map(key).sort(), replies.map(key).sort());
  // None of these comments shows up on 42GRAM's own lists.
  assert.ok(![toComment, toTopic].some((p) => v.posts.some((q) => lower(q.postId) === lower(p.postId))));
});

test('ホーム → フォロー中: the viewer\'s own items and those of whom it follows, as the page filters everything (2026-12-06)', () => {
  const who = new Set([viewer, ...followLists(gram, viewer).following]);
  assert.ok(who.size > 2);
  const mine = fullItems.filter((item) => who.has(item.type === 'recaw' ? item.by : item.post.accountRef));
  assert.ok(mine.length > 30 && mine.length < fullItems.length);
  for (const limit of [30, 90]) {
    const v = view({ view: 'home', feed: 'following', limit: String(limit), viewer });
    assert.deepEqual(timelineOf(v).map(itemKey), mine.slice(0, limit).map(itemKey), 'limit ' + limit);
    assert.equal(v.view.total, mine.length);
    assert.equal(v.view.feed, 'following');
  }
  // Nobody logged in: nobody followed.
  assert.equal(view({ view: 'home', feed: 'following' }).view.total, 0);
});

test('🔔: the new posts of the accounts followed with the bell on, among the notifications and their count (2026-12-06)', () => {
  const viewer = refOf(9);
  const followed = followLists(gram, viewer).following;
  const notFollowed = [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12].map(refOf).find((ref) => !followed.includes(ref));
  assert.ok(followed.length >= 2 && notFollowed);
  const since = Number(gram.posts.find((p) => p.accountRef === followed[1] && !p.replyTo && !p.space)?.anchoredAt) + 2000;
  const bells = [{ ref: followed[0], since: 0 }, { ref: followed[1], since }, { ref: notFollowed, since: 0 }];
  const all = buildNotifications(gram, viewer, { bells });
  const posts = all.filter((n) => n.type === 'post');
  assert.ok(posts.some((n) => n.actor === followed[0]) && posts.some((n) => n.actor === followed[1]));
  assert.ok(posts.every((n) => !n.post.replyTo && !n.post.deleted && n.actor !== notFollowed));
  assert.ok(posts.filter((n) => n.actor === followed[1]).every((n) => Number(n.post.anchoredAt) >= since));
  assert.ok(posts.filter((n) => n.actor === followed[1]).length < gram.posts.filter((p) => p.accountRef === followed[1] && !p.replyTo && !p.deleted && !p.space).length);
  // The topics they start on 42Channel too (not its comments); the post is the topic itself.
  const topics = all.filter((n) => n.type === 'topic');
  const started = full.posts.filter((p) => p.space === '42gram.bbs' && !p.replyTo && !p.deleted && p.accountRef === followed[0]);
  assert.ok(started.length > 0);
  assert.deepEqual(topics.filter((n) => n.actor === followed[0]).map((n) => lower(n.post.postId)).sort(), started.map((p) => lower(p.postId)).sort());
  assert.ok(topics.every((n) => n.post.space === '42gram.bbs' && !n.post.replyTo && n.actor !== notFollowed));
  assert.ok(gram.posts.every((p) => !p.space) && gram.boardTopics.length > 0, '42GRAM keeps the topics aside, not among its posts');
  const key = (n) => [n.type, n.actor, n.post ? lower(n.post.postId) : '', n.reply ? lower(n.reply.postId) : '', n.position.join('.')].join('|');
  const param = bells.map((b) => b.ref.split(':').pop() + '@' + b.since).join(',');
  for (const limit of ['30', '120']) {
    const v = view({ view: 'notifications', limit, viewer, bells: param });
    sameNewest(buildNotifications(withoutSpaces(v), viewer, { bells }).map(key), all.map(key), Number(limit), 'limit ' + limit);
  }
  const seen = all[20].position;
  assert.equal(view({ view: 'home', viewer, seen: seen.join('.'), bells: param }).notes.unread, countUnread(all, seen));
  // Without the bells, as before.
  assert.equal(view({ view: 'home', viewer }).notes.unread, buildNotifications(gram, viewer).length);
});

test('follow lists: the list, newest first, with who of them follows the viewer', () => {
  const ref = refOf(7);
  for (const list of ['following', 'followers']) {
    const v = view({ view: 'follows', ref, list, viewer });
    assert.deepEqual(followLists(v, ref)[list], followLists(gram, ref)[list]);
    const followsMe = new Set(followLists(gram, viewer).followers);
    const viewFollowsMe = new Set(followLists(v, viewer).followers);
    for (const entry of followLists(gram, ref)[list]) assert.equal(viewFollowsMe.has(entry), followsMe.has(entry));
  }
});

test('いいねした人: who liked one post, newest first, the same as the whole snapshot (2026-12-09)', () => {
  const counts = new Map();
  for (const like of full.likes) counts.set(lower(like.postId), (counts.get(lower(like.postId)) || 0) + 1);
  const [id] = [...counts].sort((a, b) => b[1] - a[1])[0];
  const want = full.likes.filter((like) => lower(like.postId) === id)
    .sort((a, b) => b.position[0] - a.position[0] || b.position[1] - a.position[1] || b.position[2] - a.position[2]).map((like) => like.accountRef);
  assert.ok(want.length > 1);
  const v = view({ view: 'likers', id, limit: '50', viewer });
  assert.deepEqual(v.likes.map((like) => like.accountRef), want.slice(0, 50));
  assert.ok(v.posts.some((p) => lower(p.postId) === id), 'the post comes along');
  assert.equal(v.view.total, want.length);
  const one = view({ view: 'likers', id, limit: '1', viewer });
  assert.equal(one.likes.length, 1);
  assert.equal(one.view.more, want.length > 1);
});

test('ブックマーク: the posts asked for', () => {
  const ids = gram.posts.slice(0, 5).map((p) => p.postId);
  const v = view({ view: 'posts', ids: [...ids, '0x' + '11'.repeat(32)].join(',') });
  assert.deepEqual(v.posts.filter((p) => !p.context).map((p) => p.postId).sort(), [...ids].sort());
});

test('42Channel\'s list: 50 topics, newest activity first, with their counts and newest comment', () => {
  const board = buildBoard(full, { hosts: ['42g.pages.dev'] });
  assert.ok(board.topics.length > 20);
  const v = view({ view: 'board', limit: '50', viewer });
  const listed = buildBoard(v, { hosts: ['42g.pages.dev'] });
  assert.deepEqual(listed.topics.map((t) => t.postId), board.topics.slice(0, 50).map((t) => t.postId));
  assert.equal(v.view.total, board.topics.length);
  for (const [i, topic] of listed.topics.entries()) {
    const whole = board.topics[i];
    for (const field of ['count', 'closed', 'overflow', 'lastAt', 'title']) assert.deepEqual(topic[field], whole[field], field);
    assert.deepEqual(topic.lastPosition, whole.lastPosition);
    const last = topic.comments.at(-1), wholeLast = whole.comments.at(-1);
    assert.equal(last.no, wholeLast.no);
    assert.equal(last.postId, wholeLast.postId);
    // Its words with its anchors as >>N, as the list shows them.
    const parts = (b, t) => textParts(last.post.text, b, t).map((p) => (p.type === 'text' ? p.text : [p.no, p.here, p.head, p.topic.postId].join('/')));
    assert.deepEqual(parts(listed, topic), parts(board, whole));
  }
  // タイトルで探す (bbs.mjs): every word in the title.
  const fold = (text) => String(text ?? '').normalize('NFKC').toLowerCase();
  const terms = fold('ﾄﾋﾟｯｸ 1').split(/\s+/);
  const expected = board.topics.filter((t) => terms.every((term) => fold(t.title).includes(term)));
  const search = view({ view: 'board', q: 'ﾄﾋﾟｯｸ 1', limit: '1000' });
  assert.ok(expected.length > 3);
  assert.deepEqual(buildBoard(search).topics.map((t) => t.postId), expected.map((t) => t.postId));
});

test('one topic: every comment with its number, anchors, back links and votes', () => {
  const board = buildBoard(full, { hosts: ['42g.pages.dev'] });
  const busy = [...board.topics].sort((a, b) => b.count - a.count).slice(0, 4);
  for (const whole of busy) {
    const v = view({ view: 'topic', t: whole.short, viewer });
    const vb = buildBoard(v, { hosts: ['42g.pages.dev'] });
    const topic = vb.topic(whole.short);
    const list = (t) => t.comments.map((c) => [c.no, c.postId, c.parentNo, c.deleted]);
    assert.deepEqual(list(topic), list(whole));
    assert.equal(topic.count, whole.count);
    assert.deepEqual([...backLinks(topic, vb)], [...backLinks(whole, board)]);
    const parts = (b, t, c) => textParts(c.post.text, b, t).map((p) => (p.type === 'text' ? p.text : [p.no, p.here, p.head, p.topic.postId].join('/')));
    const votes = summarizeVotes(v, viewer), allVotes = summarizeVotes(full, viewer);
    topic.comments.forEach((c, i) => {
      assert.deepEqual(parts(vb, topic, c), parts(board, whole, whole.comments[i]));
      for (const fn of ['likeCount', 'badCount', 'liked', 'badded']) assert.equal(votes[fn](c.postId), allVotes[fn](c.postId), fn);
    });
  }
  assert.equal(view({ view: 'topic', t: '11111111111' }).view.focus, null);
  // An anchor link (#/r/<a comment's short id>) reads that comment's topic.
  const comment = busy[0].comments[5];
  const byComment = buildBoard(view({ view: 'topic', t: comment.short }), { hosts: ['42g.pages.dev'] });
  assert.equal(byComment.resolve(comment.short).no, comment.no);
  assert.equal(byComment.resolve(comment.short).topic.postId, busy[0].postId);
});

test('about to write: the CAW NAME\'s history at the same block, and the events asked about', () => {
  for (const n of [1, 4, 9]) {
    const ref = refOf(n);
    const owner = stored.transfers.find((t) => t.accountRef === ref).to;
    const asked = stored.anchors.filter((a) => a.accountRef === ref)[2].eventCommitment;
    const v = view({ view: 'home', viewer: ref, write: ref, events: asked });
    assert.equal(v.write, true);
    assert.deepEqual(accountHistory(v, ref), accountHistory(full, ref));
    const args = { chainId: Number(CHAIN), nftContract: NFT, tokenId: BigInt(n), owner, chainHead: stored.asOfBlockNumber, anchorVersion: 4 };
    assert.deepEqual(deriveWriteContext({ snapshot: v, ...args }), deriveWriteContext({ snapshot: full, ...args }));
    assert.ok(v.anchors.some((a) => a.eventCommitment === asked), 'the event asked about');
    assert.ok(v.anchors.some((a) => a.eventCommitment === accountHistory(full, ref).last), 'the last one');
    // V2 numbers only the valid events: the same verdict either way.
    const v2 = (snapshot) => { try { return deriveWriteContext({ snapshot, ...args, anchorVersion: 2 }); } catch (e) { return e.message; } };
    assert.deepEqual(v2(v), v2(full));
  }
});

test('設定 → 送り役 from the Indexer, as the page counted it', () => {
  const senders = view({ view: 'none' }).senders;
  assert.deepEqual(senders, activeSenders(full.anchors).map((s) => ({ ...s, tipsCaw: s.tipsCaw.toString() })));
});

test('a view is a small part of the whole', () => {
  const whole = JSON.stringify({ snapshot: full }).length;
  const home = JSON.stringify(view({ view: 'home', viewer })).length;
  const topics = JSON.stringify(view({ view: 'board', viewer })).length;
  assert.ok(home < whole / 8, home + ' / ' + whole);
  assert.ok(topics < whole / 4, topics + ' / ' + whole);
});

test('a request that cannot be read is refused', () => {
  const bad = (params) => assert.throws(() => readViewQuery(new URLSearchParams(params)), (e) => e.status === 400);
  bad({ view: 'everything' });
  bad({ view: 'account' });
  bad({ view: 'account', ref: 'cawdbp:eip155:1:0xabc:1' });
  bad({ view: 'post' });
  bad({ view: 'topic', t: 'short' });
  const q = readViewQuery(new URLSearchParams({ view: 'home', limit: '100000', viewer: refOf(2).toUpperCase(), seen: '1.x.3' }));
  assert.equal(q.limit, LIMITS.posts.max);
  assert.equal(q.viewer, refOf(2));
  assert.equal(q.seen, null);
  assert.equal(readViewQuery(new URLSearchParams({ view: 'home', limit: '-3' })).limit, LIMITS.posts.first);
  const many = Array.from({ length: 400 }, (_, i) => '0x' + String(i).padStart(64, '0')).join(',');
  assert.equal(readViewQuery(new URLSearchParams({ view: 'posts', ids: many })).ids.length, LIMITS.ids);
  assert.equal(readViewQuery(new URLSearchParams({ view: 'home', write: [1, 2, 3, 4, 5].map(refOf).join(',') })).write.accounts.length, 4);
});
