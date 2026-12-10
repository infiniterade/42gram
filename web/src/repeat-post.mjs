// SPDX-License-Identifier: AGPL-3.0-or-later
// Before a new post: whether it repeats this account's newest post (the same
// words and the same photos), so the screen can ask once more before signing.
// Each post costs CAW (caw.is: 5,000 and the tip), so a post sent twice by
// mistake is worth a warning. Replies are not compared. Reads only.
import { formatMediaCid } from './protocol.mjs';
import { T } from './i18n/index.mjs';

const lower = (value) => String(value ?? '').toLowerCase();
const cids = (media) => (Array.isArray(media) ? media : []).map((entry) => {
  try { return entry?.cid || formatMediaCid(entry?.cidBytes); } catch { return '?'; }
}).join(',');

/**
 * posts: the snapshot's posts; accountRef: the account about to post;
 * body: the post.create body (text, media with cidBytes, replyTo).
 * True when the account's newest post (by the time the chain recorded it) is
 * not deleted and has the same text (spaces at the ends ignored) and photos.
 */
export function repeatsLastPost({ posts, accountRef, body }) {
  if (body?.kind !== 'post.create' || body.replyTo) return false;
  let last = null;
  for (const post of Array.isArray(posts) ? posts : []) {
    if (lower(post?.accountRef) !== lower(accountRef) || post.replyTo) continue;
    if (!last || Number(post.anchoredAt ?? 0) >= Number(last.anchoredAt ?? 0)) last = post;
  }
  if (!last || last.deleted) return false;
  return String(last.text ?? '').trim() === String(body.text ?? '').trim() && cids(last.media) === cids(body.media);
}

export const REPEAT_WARNING = T('【注意】直前のあなたの投稿と、まったく同じ内容です。同じ投稿をもう一度しますか？');
