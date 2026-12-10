// SPDX-License-Identifier: AGPL-3.0-or-later
// Which part of the snapshot a 42GRAM page asks the Indexer for (idgram-view, 2026-12-06,
// indexer/src/page-views.mjs): the page now open, newest first, 30 at a time (「もっと見る」 asks for
// 30 more). An Indexer older than idgram-view answers 404; the page then reads the whole snapshot
// (idgram-state) as before.
// ホーム has two lists (2026-12-06): すべて (#/) and フォロー中 (#/following, route.feed).
// 🔔 (bells.mjs) goes with every view of a CAW NAME, so its unread count has them.
import { bellsParam } from './bells.mjs';

export const PAGE = 30;
export const FOLLOW_PAGE = 50;
// Bookmarks are asked for by their ids, in the address: at most this many at once.
export const MAX_IDS = 150;

/** The views that show a list read from the Indexer (the others need only the CAW NAMEs and keys). */
export const LIST_VIEWS = Object.freeze(['home', 'account', 'follows', 'likes', 'post', 'search', 'notifications', 'bookmarks']);

/** One name per list on screen (its 「もっと見る」 is kept under it): view, account, words searched, … */
export function viewKey(route) {
  switch (route?.view) {
    case 'home': return route.feed === 'following' ? 'home|following' : 'home';
    case 'notifications': case 'bookmarks': return route.view;
    case 'account': return 'account|' + route.id + '|' + (route.query || '');
    case 'follows': return 'follows|' + route.id + '|' + route.list;
    case 'likes': return 'likes|' + String(route.id).toLowerCase();
    case 'post': return 'post|' + (route.id ? String(route.id).toLowerCase() : 'q:' + route.short);
    case 'search': return 'search|' + (route.query || '');
    case 'settings': return 'settings';
    default: return 'none';
  }
}

/** How many a list shows at first, and how many more each 「もっと見る」 adds. */
export const pageOf = (route) => (route?.view === 'follows' || route?.view === 'likes' ? FOLLOW_PAGE : PAGE);

/**
 * The query (URLSearchParams) for the page now open.
 *   viewer   the CAW NAME in use (its ❤ / ReCAW / follows, its notifications), or null
 *   seen     the position of its newest notification seen ([block, tx, log]), or null
 *   limit    how many of the list (PAGE, then more)
 *   pins     post ids the account pinned (its page shows them first)
 *   bookmarks  post ids bookmarked on this browser, newest first
 *   write    { accounts, events }: about to write (the history of these CAW NAMEs at the same block)
 *   bells    [{ ref, since }]: the accounts the viewer turned 🔔 on for (its notifications)
 */
export function viewQuery(route, { viewer = null, seen = null, limit = null, pins = [], bookmarks = [], write = null, bells = [] } = {}) {
  const q = new URLSearchParams();
  const view = route?.view;
  if (view === 'home') { q.set('view', 'home'); if (route.feed === 'following') q.set('feed', 'following'); }
  else if (view === 'account') {
    q.set('view', 'account'); q.set('ref', route.id);
    if (route.query) q.set('q', route.query);
    if (pins.length) q.set('pins', pins.join(','));
  } else if (view === 'follows') { q.set('view', 'follows'); q.set('ref', route.id); q.set('list', route.list); }
  else if (view === 'likes') { q.set('view', 'likers'); q.set('id', String(route.id).toLowerCase()); }
  else if (view === 'post') { q.set('view', 'post'); if (route.id) q.set('id', route.id); else q.set('short', route.short); }
  else if (view === 'search') { q.set('view', 'search'); q.set('q', route.query || ''); }
  else if (view === 'notifications') q.set('view', 'notifications');
  else if (view === 'bookmarks') { q.set('view', 'posts'); q.set('ids', bookmarks.slice(0, Math.min(limit || PAGE, MAX_IDS)).join(',')); }
  else { q.set('view', 'none'); if (view === 'settings') q.set('senders', '1'); }
  if (limit && view !== 'bookmarks' && q.get('view') !== 'none') q.set('limit', String(limit));
  if (viewer) q.set('viewer', viewer);
  if (Array.isArray(seen) && seen.length === 3) q.set('seen', seen.join('.'));
  if (viewer && bells.length) q.set('bells', bellsParam(viewer, bells));
  if (write?.accounts?.length) {
    q.set('write', write.accounts.join(','));
    if (write.events?.length) q.set('events', write.events.join(','));
  }
  return q;
}

/** Unread notifications from a view (notes), with what this browser has seen since it was read. */
export function unreadOf(notes, seen) {
  if (!notes || !Number.isSafeInteger(notes.unread)) return null;
  const newest = notes.newest;
  const after = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  if (Array.isArray(newest) && Array.isArray(seen) && after(newest, seen) <= 0) return 0;
  return notes.unread;
}
