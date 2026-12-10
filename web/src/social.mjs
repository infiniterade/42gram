// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure helpers that turn an Indexer snapshot into what the timeline shows:
// like / reCAW counts, the viewer's own state and follow counts. Snapshots from
// Indexers older than the social actions have no likes / recaws / follows.
// A view of the snapshot (idgram-view, indexer/src/page-views.mjs; partial: true) has only the
// posts of one page: its counts come with it (snapshot.counts), its likes / reCAWs / follows are
// the viewer's own, and a post or reCAW marked context: true is there only to be shown with
// another one (the post a reply answers, a quoted or ReCAWed post), not as an item itself.
const lower = (value) => String(value).toLowerCase();
const comparePosition = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

export function summarizeSocial(snapshot, self = null) {
  const likes = snapshot?.likes || [];
  const recaws = snapshot?.recaws || [];
  const follows = snapshot?.follows || [];
  const likeCount = new Map(), recawCount = new Map();
  const likedBySelf = new Set(), recawedBySelf = new Set(), following = new Set();
  const followers = new Map(), followingCount = new Map();
  for (const like of likes) {
    const id = lower(like.postId);
    likeCount.set(id, (likeCount.get(id) || 0) + 1);
    if (self && like.accountRef === self) likedBySelf.add(id);
  }
  for (const recaw of recaws) {
    const id = lower(recaw.postId);
    recawCount.set(id, (recawCount.get(id) || 0) + 1);
    if (self && recaw.accountRef === self) recawedBySelf.add(id);
  }
  for (const follow of follows) {
    followers.set(follow.target, (followers.get(follow.target) || 0) + 1);
    followingCount.set(follow.accountRef, (followingCount.get(follow.accountRef) || 0) + 1);
    if (self && follow.accountRef === self) following.add(follow.target);
  }
  // A view's counts (the Indexer counted everything); a list's when there are none.
  const postCount = (postId, field, map) => {
    const counted = snapshot?.counts?.posts?.[lower(postId)]?.[field];
    return Number.isSafeInteger(counted) ? counted : map.get(lower(postId)) || 0;
  };
  const accountCount = (ref, field, map) => {
    const counted = snapshot?.counts?.accounts?.[ref]?.[field];
    return Number.isSafeInteger(counted) ? counted : map.get(ref) || 0;
  };
  return {
    likes: (postId) => postCount(postId, 'likes', likeCount),
    recaws: (postId) => postCount(postId, 'recaws', recawCount),
    liked: (postId) => likedBySelf.has(lower(postId)),
    recawed: (postId) => recawedBySelf.has(lower(postId)),
    follows: (ref) => following.has(ref),
    followerCount: (ref) => accountCount(ref, 'followers', followers),
    followingCount: (ref) => accountCount(ref, 'following', followingCount)
  };
}

/** Replies (not deleted) to each post, by post id (lower case): a view's counts, else counted here. */
export function replyCounter(snapshot) {
  const counted = new Map();
  for (const p of snapshot?.posts || []) {
    if (p.replyTo && !p.deleted) {
      const parentId = lower(p.replyTo);
      counted.set(parentId, (counted.get(parentId) || 0) + 1);
    }
  }
  return (postId) => {
    const given = snapshot?.counts?.posts?.[lower(postId)]?.replies;
    return Number.isSafeInteger(given) ? given : counted.get(lower(postId)) || 0;
  };
}

/** Where a post was created on the chain: its own position (a view), else its create anchor's. */
export function createdPositions(snapshot) {
  const created = new Map();
  for (const anchor of snapshot?.anchors || []) {
    if (anchor.admission === 'VALID_PENDING_FINALITY' && anchor.kind === 'post.create' &&
        anchor.eventCommitment) created.set(lower(anchor.eventCommitment), anchor.position);
  }
  return (post) => (Array.isArray(post?.position) ? post.position : created.get(lower(post?.postId)) || null);
}

/**
 * 42GRAM's lists (ホーム・フォロー中・プロフィール) without the posts declared deleted
 * (2026-12-07, the owner): their trace 「この投稿は削除されました」 is shown only where something
 * points at it (a reply's 返信先, a quote, the post's own page, a bookmark), not on a list.
 * indexer/src/page-views.mjs leaves them out of its timeline the same way.
 */
/**
 * The accounts a snapshot shows, whose profiles (icon, display name) the page reads: authors,
 * 42Channel topic authors (snapshot.boardTopics), and whoever liked, reCAWed or followed, with the
 * followed. Likes were missing until 2026-12-08: an account that had only liked kept its letter
 * tile in the notifications and in search (it had a picture on its own page).
 */
export function accountsShown(snapshot) {
  const refs = new Set();
  for (const post of snapshot?.posts || []) refs.add(post.accountRef);
  for (const topic of snapshot?.boardTopics || []) refs.add(topic.accountRef);
  for (const list of [snapshot?.likes, snapshot?.recaws]) for (const entry of list || []) refs.add(entry.accountRef);
  for (const follow of snapshot?.follows || []) { refs.add(follow.accountRef); refs.add(follow.target); }
  refs.delete(undefined); refs.delete(null);
  return [...refs];
}
export const withoutDeleted = (items) => items.filter((item) => !(item.type === 'post' && item.post.deleted));

/**
 * Newest-first timeline: posts at the position of their create event, and each
 * reCAW as its own entry at the reCAW's position. The snapshot's post list is
 * ordered by hash, so the anchor positions supply the chronology.
 */
export function buildTimeline(snapshot) {
  const positionOf = createdPositions(snapshot);
  const items = [];
  for (const post of snapshot?.posts || []) {
    if (post.context) continue;
    items.push({ type: 'post', post, position: positionOf(post) || [0, 0, 0] });
  }
  const byId = new Map((snapshot?.posts || []).map((post) => [lower(post.postId), post]));
  for (const recaw of snapshot?.recaws || []) {
    if (recaw.context) continue;
    const post = byId.get(lower(recaw.postId));
    if (post && !post.deleted) items.push({ type: 'recaw', post, by: recaw.accountRef, position: recaw.position });
  }
  return items.sort((a, b) => comparePosition(b.position, a.position));
}

/**
 * Who an account follows and who follows it, newest follow first (follows are
 * ordered by the position of their follow event).
 */
export function followLists(snapshot, ref) {
  const follows = [...(snapshot?.follows || [])].sort((a, b) =>
    comparePosition(b.position || [0, 0, 0], a.position || [0, 0, 0]));
  return {
    following: follows.filter((f) => f.accountRef === ref).map((f) => f.target),
    followers: follows.filter((f) => f.target === ref).map((f) => f.accountRef)
  };
}
