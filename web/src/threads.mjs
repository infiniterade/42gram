// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Reply trees for the home timeline: each reply is shown right under the post
 * it answers (indented, with tree lines), instead of as its own entry
 * somewhere else. Pure: works on the demo's and the local SNS's items.
 *
 * items: timeline entries, newest first, { type: 'post' | 'recaw', post }.
 * collapsed: ids of posts whose replies are folded away (their replies are
 *            left out, and the post says how many are hidden).
 * Returns [{ item, depth, hasReplies, continues, lines, replyTotal, collapsed }]:
 *   depth       0 for a thread start, 1..maxDepth for replies (deeper ones stay at maxDepth)
 *   hasReplies  a reply follows right under it
 *   continues   the next entry belongs to the same thread
 *   replyTotal  how many replies (at any depth) hang under this post
 *   collapsed   its replies are folded away
 *   lines       tree lines to draw on this card: { level, kind } with kind
 *               'elbow' (from the post above to this icon), 'full' (passes
 *               through to a later reply) or 'down' (to this post's replies)
 * Threads keep the place of their first post; replies inside run oldest first.
 * A reply whose parent is not in the list (or a ReCAW) starts its own entry.
 */
import { T } from './i18n/index.mjs';
export const MAX_THREAD_DEPTH = 3;

export function threadItems(items, { idOf, parentOf, maxDepth = MAX_THREAD_DEPTH, collapsed = new Set() }) {
  const index = new Map();
  items.forEach((item, i) => { if (item.type === 'post') index.set(idOf(item.post), i); });
  const children = new Map();
  const nested = new Set();
  items.forEach((item, i) => {
    if (item.type !== 'post') return;
    const parent = parentOf(item.post);
    if (!parent || parent === idOf(item.post) || !index.has(parent)) return;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(i);
    nested.add(i);
  });
  const out = [];
  const seen = new Set();
  const totals = new Map();
  const total = (id, path = new Set()) => {
    if (totals.has(id)) return totals.get(id);
    if (path.has(id)) return 0;
    path.add(id);
    let count = 0;
    for (const kid of children.get(id) || []) count += 1 + total(idOf(items[kid].post), path);
    totals.set(id, count);
    return count;
  };
  const visit = (i, depth) => {
    const item = items[i];
    const id = idOf(item.post);
    if (seen.has(id)) return;
    seen.add(id);
    const replyTotal = total(id);
    const folded = replyTotal > 0 && collapsed.has(id);
    const entry = { item, depth: Math.min(depth, maxDepth), hasReplies: false, continues: false, replyTotal, collapsed: folded };
    out.push(entry);
    if (folded) { markHidden(id); return; }
    // Oldest reply first: later index = older in a newest-first list.
    const kids = (children.get(id) || []).slice().sort((a, b) => b - a);
    for (const kid of kids) visit(kid, depth + 1);
  };
  // Replies under a folded post are neither shown nor promoted to their own entries.
  const markHidden = (id) => {
    for (const kid of children.get(id) || []) {
      const kidId = idOf(items[kid].post);
      if (seen.has(kidId)) continue;
      seen.add(kidId);
      markHidden(kidId);
    }
  };
  items.forEach((item, i) => {
    if (item.type !== 'post') { out.push({ item, depth: 0, hasReplies: false, continues: false, replyTotal: 0, collapsed: false }); return; }
    if (!nested.has(i)) visit(i, 0);
  });
  // Replies caught in a loop of parents (not possible on chain) still show up.
  items.forEach((item, i) => { if (item.type === 'post' && !seen.has(idOf(item.post))) visit(i, 0); });
  out.forEach((entry, n) => {
    const next = out[n + 1];
    entry.continues = Boolean(next && next.depth > 0);
    entry.hasReplies = Boolean(next && next.depth > entry.depth);
  });
  // Does the line at `level` go on below entry n (another reply at level+1 follows in that branch)?
  const goesOn = (n, level) => {
    for (let m = n + 1; m < out.length && out[m].depth > level; m += 1) if (out[m].depth === level + 1) return true;
    return false;
  };
  out.forEach((entry, n) => {
    const lines = [];
    const d = entry.depth;
    for (let level = 0; level < d - 1; level += 1) if (goesOn(n, level)) lines.push({ level, kind: 'full' });
    if (d > 0) {
      lines.push({ level: d - 1, kind: 'elbow' });
      if (goesOn(n, d - 1)) lines.push({ level: d - 1, kind: 'full' });
    }
    if (entry.hasReplies) lines.push({ level: d, kind: 'down' });
    entry.lines = lines;
  });
  return out;
}

/** CSS classes for a timeline card in a thread. */
export function threadClasses(entry) {
  const classes = [];
  if (entry.depth) classes.push('thread-reply', 'thread-depth-' + entry.depth);
  if (entry.continues) classes.push('thread-continues');
  return classes;
}
/** The tree lines of a card, as decorative elements. */
export function threadLines(entry, doc = document) {
  return (entry.lines || []).map(({ level, kind }) => {
    const line = doc.createElement('span');
    line.className = 'thread-line lv-' + level + ' ' + kind;
    line.setAttribute('aria-hidden', 'true');
    return line;
  });
}

/**
 * Which threads are folded, remembered in this browser (localStorage), so a
 * redraw or a reload keeps them closed.
 */
export function createFoldStore(key, storage = globalThis.localStorage) {
  let ids = new Set();
  try {
    const saved = JSON.parse(storage?.getItem(key) || '[]');
    if (Array.isArray(saved)) ids = new Set(saved.filter((id) => typeof id === 'string' && id.length <= 200).slice(-500));
  } catch { /* storage off or broken: start open */ }
  const save = () => { try { storage?.setItem(key, JSON.stringify([...ids].slice(-500))); } catch { /* keep in memory */ } };
  return {
    ids: () => ids,
    toggle(id) { if (ids.has(id)) ids.delete(id); else ids.add(id); save(); return ids.has(id); },
    open(id) { if (ids.delete(id)) save(); }
  };
}

/** 「返信を隠す（N件）」 / 「返信を表示（N件）」 under a post that has replies. */
export function threadToggle(entry, onToggle, doc = document) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'thread-toggle';
  button.textContent = (entry.collapsed ? T('▸ 返信を表示') : T('▾ 返信を隠す')) + T('（{n}件）', { n: entry.replyTotal });
  button.setAttribute('aria-expanded', String(!entry.collapsed));
  button.addEventListener('click', onToggle);
  return button;
}
