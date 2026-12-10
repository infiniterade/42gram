// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The page of one post (#/post/<id>), like X: the posts it answers above
 * (joined by a line), the post itself, then its replies as a tree. Also the
 * small pieces that open that page from a timeline card.
 */
import { threadItems } from './threads.mjs';
import { T } from './i18n/index.mjs';

/**
 * byId: Map id -> post; order: post ids, newest first (for the reply order).
 * isDeleted: whether a post was declared deleted. The post itself and the posts above it are
 * always shown (the trace 「この投稿は削除されました」); a deleted reply below it only while a
 * reply under that one (at any depth) is not deleted, so the thread stays joined (2026-12-07,
 * the owner; indexer/src/page-views.mjs inThread).
 * Returns { found, entries } for the shared timeline card renderer.
 */
export function conversationEntries(focusId, { byId, order, idOf, parentOf, isDeleted = () => false, collapsed = new Set(), maxAncestors = 30 }) {
  const focus = byId.get(focusId);
  if (!focus) return { found: false, entries: [] };
  const ancestors = [];
  const seen = new Set([focusId]);
  for (let parent = parentOf(focus); parent && byId.has(parent) && !seen.has(parent) && ancestors.length < maxAncestors; ) {
    seen.add(parent);
    ancestors.unshift(byId.get(parent));
    parent = parentOf(byId.get(parent));
  }
  // Everything that hangs under the post, in timeline order.
  const children = new Map();
  for (const id of order) {
    const post = byId.get(id);
    const parent = post && parentOf(post);
    if (!parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(id);
  }
  const subtree = new Set([focusId]);
  const queue = [focusId];
  while (queue.length) for (const kid of children.get(queue.shift()) || []) if (!subtree.has(kid)) { subtree.add(kid); queue.push(kid); }
  const liveBelow = new Set();
  for (const post of byId.values()) {
    if (isDeleted(post)) continue;
    for (let parent = parentOf(post), n = 0; parent && !liveBelow.has(parent) && n < 4096; n++) {
      liveBelow.add(parent);
      parent = byId.has(parent) ? parentOf(byId.get(parent)) : null;
    }
  }
  const shown = (id) => id === focusId || !isDeleted(byId.get(id)) || liveBelow.has(id);
  const ids = order.filter((id) => subtree.has(id) && shown(id));
  if (!ids.includes(focusId)) ids.push(focusId);
  const tree = threadItems(ids.map((id) => ({ type: 'post', post: byId.get(id) })), { idOf, parentOf: (p) => (idOf(p) === focusId ? null : parentOf(p)), collapsed });
  const lead = ancestors.map((post, i) => ({
    item: { type: 'post', post }, depth: 0, hasReplies: true, continues: true, replyTotal: 0, collapsed: false, ancestor: true,
    lines: [...(i ? [{ level: 0, kind: 'up' }] : []), { level: 0, kind: 'down' }]
  }));
  const [head, ...rest] = tree;
  const focusEntry = { ...head, focus: true, lines: [...(ancestors.length ? [{ level: 0, kind: 'up' }] : []), ...head.lines] };
  return { found: true, entries: [...lead, focusEntry, ...rest] };
}

/**
 * Tapping a timeline card (not its buttons, links, photos or reply box, and
 * not while selecting text) opens the post's page; Enter does it from the
 * keyboard when the card itself has focus.
 */
export function makeCardOpenable(card, open) {
  card.tabIndex = 0;
  card.classList.add('openable');
  card.addEventListener('click', (event) => {
    if (event.target.closest('a, button, input, textarea, select, label, form, details, .media-frame, .reply-box')) return;
    if (String(card.ownerDocument.defaultView?.getSelection?.() || '').trim()) return;
    open();
  });
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target === card) { event.preventDefault(); open(); }
  });
}

/** 「← 戻る」 at the top of a post's page: back where you came from, or home. */
export function postPageHead({ onBack, doc = document }) {
  const head = doc.createElement('div');
  head.className = 'post-page-head';
  const back = doc.createElement('button');
  back.type = 'button';
  back.className = 'back-link';
  back.textContent = T('← 戻る');
  back.addEventListener('click', onBack);
  head.append(back);
  return head;
}
