// SPDX-License-Identifier: AGPL-3.0-or-later
/** The left rail (bottom bar on phones): icons, the current page, the unread badge. */
import { icon } from './icons.mjs';
import { T } from './i18n/index.mjs';

const NAV_ICONS = { home: 'home', search: 'search', notifications: 'bell', bbs: 'board', maker: 'avatar', bookmarks: 'bookmark', account: 'user', login: 'switch', mint: 'addUser', about: 'info', settings: 'settings' };

export function decorateNav(doc = document) {
  for (const link of doc.querySelectorAll('.rail-link[data-nav]')) {
    const name = NAV_ICONS[link.dataset.nav];
    if (name && !link.querySelector('svg')) link.prepend(icon(name, { doc }));
  }
  const post = doc.getElementById('rail-post');
  if (post && !post.querySelector('svg')) post.prepend(icon('compose', { doc }));
}

/** Mark the link of the current view; 「プロフィール」 only on your own page (and its follow lists). */
export function markNav(route, ownAccountId, doc = document) {
  const onAccount = route.view === 'account' || route.view === 'follows';
  const current = onAccount ? (route.id === ownAccountId ? 'account' : null) : route.view;
  for (const link of doc.querySelectorAll('.rail-link[data-nav]')) {
    const on = link.dataset.nav === current;
    link.classList.toggle('current', on);
    if (on) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
}

export function setBadge(count, doc = document) {
  const badge = doc.getElementById('notification-badge');
  if (!badge) return;
  badge.hidden = !count;
  badge.textContent = count > 99 ? '99+' : String(count);
  const link = badge.closest('.rail-link');
  if (link) link.setAttribute('aria-label', count ? T('通知（未読 {count} 件）', { count }) : T('通知'));
}

/**
 * Keep the timeline still when it is redrawn (reply box opened, like, a new
 * post arriving): remember the topmost visible card before the redraw and put
 * it back at the same place on screen afterwards. At the very top of the page
 * nothing is pinned, so a new post you just made shows up there.
 */
export function captureTimelineAnchor(viewKey, doc = document) {
  const win = doc.defaultView;
  if (!win || win.scrollY < 8) return null;
  for (const card of doc.querySelectorAll('#feed article.post-card')) {
    const rect = card.getBoundingClientRect();
    if (rect.bottom > 0) return { viewKey, key: card.dataset.itemKey, top: rect.top };
  }
  return null;
}
export function restoreTimelineAnchor(anchor, viewKey, doc = document) {
  if (!anchor || anchor.viewKey !== viewKey) return;
  const card = [...doc.querySelectorAll('#feed article.post-card')].find((c) => c.dataset.itemKey === anchor.key);
  if (!card) return;
  const shift = card.getBoundingClientRect().top - anchor.top;
  if (Math.abs(shift) >= 1) doc.defaultView.scrollBy(0, shift);
}
