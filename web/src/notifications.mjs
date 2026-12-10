// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Notifications for one account, derived from an Indexer snapshot: likes,
 * reCAWs and replies to its live posts, ❤ on its 42Channel topics and comments
 * (type 'boardLike'), 42Channel comments that anchor them (type 'boardReply'), mentions of its CAW NAME
 * (type 'mention', with `name`), and new followers. Actions by the
 * account itself are skipped. Newest first.
 * With `bells` ([{ ref, since }], bells.mjs): also the new posts (not replies) of the accounts
 * it follows and turned 🔔 on for, made since then, and the topics they start on 42Channel
 * (type 'topic'; from snapshot.boardTopics once withoutSpaces has taken them out of the posts)
 * (2026-12-06; the Indexer reads the same, indexer/src/page-views.mjs notificationsOf).
 */
import { createdPositions } from './social.mjs';
import { shortPostId } from './short-id.mjs';
import { mentionsIn } from '../../shared/mentions.mjs';

// 42Channel's place (bbs-data.mjs BBS_SPACE): a topic started there by an account with 🔔 is notified.
const BOARD = '42gram.bbs';

const lower = (value) => String(value).toLowerCase();
// An anchor as 42Channel records it: ">>" and a post's short id (bbs-data.mjs anchorText), in the order written.
const ANCHOR = />>([1-9A-HJ-NP-Za-km-z]{11})(?![0-9A-Za-z])/g;
export const anchorShorts = (text) => [...String(text ?? '').matchAll(ANCHOR)].map((m) => m[1]);
export const comparePosition = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

export function buildNotifications(snapshot, self, { bells = [], name = null } = {}) {
  if (!snapshot || !self) return [];
  const own = new Map((snapshot.posts || [])
    .filter((post) => post.accountRef === self && !post.deleted)
    .map((post) => [lower(post.postId), post]));
  const positionOf = createdPositions(snapshot);
  const items = [];
  for (const like of snapshot.likes || []) {
    const post = own.get(lower(like.postId));
    if (post && like.accountRef !== self) items.push({ type: 'like', actor: like.accountRef, post, position: like.position });
  }
  for (const recaw of snapshot.recaws || []) {
    const post = own.get(lower(recaw.postId));
    if (post && recaw.accountRef !== self) items.push({ type: 'recaw', actor: recaw.accountRef, post, position: recaw.position });
  }
  for (const reply of snapshot.posts || []) {
    const post = reply.replyTo && own.get(lower(reply.replyTo));
    const position = positionOf(reply);
    if (post && reply.accountRef !== self && !reply.deleted && position) {
      items.push({ type: 'reply', actor: reply.accountRef, post, reply, position });
    }
  }
  // 42Channel: a ❤ on your topic or comment (snapshot.boardPosts / boardLikes, kept aside by
  // withoutSpaces; 2026-12-09, the owner: 「掲示板でいいねされたけど通知が来なかった」).
  const ownBoard = new Map((snapshot.boardPosts || [])
    .filter((post) => post.accountRef === self && !post.deleted)
    .map((post) => [lower(post.postId), post]));
  for (const like of snapshot.boardLikes || []) {
    const post = ownBoard.get(lower(like.postId));
    if (post && like.accountRef !== self) items.push({ type: 'boardLike', actor: like.accountRef, post, position: like.position });
  }
  // 42Channel: someone's comment that anchors yours (>>N, recorded as ">>" and its short id; >>1 is the
  // topic), or answers your comment directly (another screen's 返信), 2026-12-09, the owner. One per
  // comment: the first of yours it names. A plain comment under your topic is not notified.
  const boardReplied = new Set();
  if (ownBoard.size) {
    const byShort = new Map();
    for (const post of ownBoard.values()) { try { byShort.set(shortPostId(post.postId), post); } catch { /* not a post id */ } }
    for (const reply of snapshot.boardPosts || []) {
      if (reply.accountRef === self || reply.deleted) continue;
      const targets = anchorShorts(reply.text).map((short) => byShort.get(short)).filter(Boolean);
      const parent = reply.replyTo && ownBoard.get(lower(reply.replyTo));
      if (parent && parent.replyTo) targets.push(parent);
      const position = positionOf(reply);
      if (!targets.length || !position) continue;
      boardReplied.add(lower(reply.postId));
      items.push({ type: 'boardReply', actor: reply.accountRef, post: targets[0], reply, position });
    }
  }
  // メンション (2026-12-09): posts and 42Channel comments by others that write @<this CAW NAME>
  // (shared/mentions.mjs). A reply to your own post is notified as the reply only.
  if (name) {
    const me = String(name).toLowerCase();
    const posts = new Map([...(snapshot.posts || []), ...(snapshot.boardPosts || [])].map((post) => [lower(post.postId), post]));
    const board = new Set((snapshot.boardPosts || []).map((post) => lower(post.postId)));
    for (const [id, post] of posts) {
      if (post.accountRef === self || post.deleted || !mentionsIn(post.text).includes(me)) continue;
      if (!board.has(id) && post.replyTo && posts.get(lower(post.replyTo))?.accountRef === self) continue;
      if (boardReplied.has(id)) continue; // a 42Channel comment that anchors yours: notified as that only
      const position = positionOf(post);
      if (position) items.push({ type: 'mention', actor: post.accountRef, post, board: board.has(id), position });
    }
  }
  for (const follow of snapshot.follows || []) {
    if (follow.target === self) items.push({ type: 'follow', actor: follow.accountRef, position: follow.position });
  }
  if (bells.length) {
    const followed = new Set((snapshot.follows || []).filter((f) => f.accountRef === self).map((f) => f.target));
    const since = new Map(bells.filter((bell) => bell.ref !== self && followed.has(bell.ref)).map((bell) => [bell.ref, bell.since]));
    const done = new Set();
    for (const post of [...(snapshot.posts || []), ...(snapshot.boardTopics || [])]) {
      if (!since.has(post.accountRef) || post.deleted || post.replyTo || done.has(lower(post.postId))) continue;
      const type = !post.space ? 'post' : post.space === BOARD ? 'topic' : null;
      const position = positionOf(post);
      if (!type || !position || !(Number(post.anchoredAt) >= since.get(post.accountRef))) continue;
      done.add(lower(post.postId));
      items.push({ type, actor: post.accountRef, post, position });
    }
  }
  return items.filter((item) => Array.isArray(item.position))
    .sort((a, b) => comparePosition(b.position, a.position));
}

/** How many notifications are newer than the last position the account has seen. */
export function countUnread(items, seen) {
  if (!Array.isArray(seen)) return items.length;
  return items.filter((item) => comparePosition(item.position, seen) > 0).length;
}
