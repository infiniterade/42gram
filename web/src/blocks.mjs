// SPDX-License-Identifier: AGPL-3.0-or-later
// 42GRAM blocks: a feature of this screen, not of CAWDBProtocol. The block
// lists come signed from the profile service (profile-schema.mjs); here they
// only decide what this screen shows and lets you do. Nothing is removed from
// the chain, the validators send as before, and other screens may differ.
//
// When A blocks B (on 42GRAM):
//   - A does not see B at all (posts, replies, ReCAWs, notifications);
//   - B, while using B's CAW NAME here, does not see A's posts, and cannot
//     reply to, ReCAW, like or follow A from this screen;
//   - everyone else still sees what B already replied or ReCAWed (decision
//     2026-11-22): a block changes only what A and B see and do here.
import { T } from './i18n/index.mjs';
const lower = (value) => String(value ?? '').toLowerCase();

/** lists: { [blockerRef]: [blockedRef, ...] } (already checked on chain by the service). */
export function createBlocks(lists = {}) {
  const map = new Map();
  for (const [blocker, blocked] of Object.entries(lists || {})) {
    if (Array.isArray(blocked)) map.set(lower(blocker), new Set(blocked.map(lower)));
  }
  /** Whether `a` blocks `b`. */
  const blocks = (a, b) => Boolean(a && b && map.get(lower(a))?.has(lower(b)));
  /** One of the two blocks the other. */
  const apart = (a, b) => blocks(a, b) || blocks(b, a);
  return {
    blocks,
    /** The accounts `account` blocks (lowercase refs, as stored). */
    listOf: (account) => [...(map.get(lower(account)) || [])],
    /**
     * Whether a timeline item ({ type: 'post' | 'recaw', post, by? }) is left
     * out for `viewer` (the CAW NAME in use here, or null). authorOf(postId)
     * gives the account that wrote a post (for the post a reply answers).
     */
    hidesItem(item, viewer, authorOf = () => null) {
      const post = item?.post;
      if (!post) return false;
      const author = post.accountRef;
      const by = item.type === 'recaw' ? item.by : null;
      const parentAuthor = post.replyTo ? authorOf(post.replyTo) : null;
      return Boolean(viewer && (apart(viewer, author) || (by && apart(viewer, by)) || (parentAuthor && apart(viewer, parentAuthor))));
    },
    /** Whether a notification ({ actor }) is left out for `viewer`. */
    hidesNote: (note, viewer) => Boolean(viewer && note?.actor && apart(viewer, note.actor)),
    /** Whether `other` blocks `viewer`, so this screen does not let viewer reply, ReCAW, like or follow them. */
    stops: (viewer, other) => blocks(other, viewer)
  };
}

export const BLOCKED_BY_TEXT = (name) => T('{name} さんにブロックされているため、42GRAM からは返信・ReCAW・いいね・フォローができません。', { name });
