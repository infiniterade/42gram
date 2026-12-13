// SPDX-License-Identifier: AGPL-3.0-or-later
// 共有 (2026-12-13, the owner): the address of a 42GRAM post or a 42Channel topic, to copy or to hand
// to another app, as CAWGRAM's 共有 (cawgram.mjs). A button with a short menu under it:
//   リンクをコピー        copies the address; 「リンクをコピーしました。」 shows at the bottom for a moment
//   ほかのアプリで共有    the device's own sharing (phones, some PCs), only where there is one
// When the browser would not copy (some in-app browsers), the address is shown in a box at the
// bottom, already selected, to copy by hand (「閉じる」 or Esc takes it away).
// The address is this site's own (the page's origin and path) with the post's or topic's #…; the
// site only runs on its own address (runtime-policy.mjs), and a 42GRAM site is one network.
// The menu's styles: share.css (loaded by main.mjs and bbs-entry.mjs).
import { T } from './i18n/index.mjs';
import { icon } from './icons.mjs';

/** The address to share: this page's origin and path (no query, no #) with `hash` (#/post/…, #/t/…). */
export function shareUrl(where, hash) {
  if (!/^#\/./.test(String(hash))) throw new Error('not a page of this site: ' + hash);
  return String(where.origin) + String(where.pathname) + hash;
}

const closersOn = new WeakSet();
// A click outside an open 共有 menu, or Esc, closes it (as 42GRAM's 「…」 menus); Esc also takes
// away the box for copying by hand. Once per page.
function installClosers(doc) {
  if (closersOn.has(doc)) return;
  closersOn.add(doc);
  doc.addEventListener('click', (event) => {
    for (const open of doc.querySelectorAll('details.share-menu[open]')) if (!open.contains(event.target)) open.open = false;
  });
  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    for (const open of doc.querySelectorAll('details.share-menu[open]')) { open.open = false; open.querySelector('summary')?.focus(); }
    doc.querySelector('.share-copy-box')?.remove();
  });
}

function maker(doc) {
  return (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };
}

/** 「リンクをコピーしました。」 at the bottom of the screen for a moment. */
export function shareToast(text, { doc = document, win = window } = {}) {
  let box = doc.querySelector('.share-toast');
  if (!box) {
    box = maker(doc)('p', 'share-toast');
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    doc.body.append(box);
  }
  box.textContent = text;
  box.classList.add('show');
  win.clearTimeout(box.hideTimer);
  box.hideTimer = win.setTimeout(() => box.classList.remove('show'), 2600);
}

/** When the browser would not copy: the address in a box at the bottom, selected, to copy by hand. */
export function copyByHand(url, { doc = document } = {}) {
  const el = maker(doc);
  doc.querySelector('.share-copy-box')?.remove();
  const box = el('div', 'share-copy-box');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', T('リンクをコピー'));
  const input = el('input', 'share-copy-input');
  input.type = 'text';
  input.readOnly = true;
  input.value = url;
  input.setAttribute('aria-label', T('リンクをコピー'));
  input.addEventListener('focus', () => input.setSelectionRange(0, url.length));
  const close = el('button', 'share-copy-close', T('閉じる'));
  close.type = 'button';
  close.addEventListener('click', () => box.remove());
  box.append(el('p', 'share-copy-note', T('コピーできませんでした。下の住所を選んでコピーしてください。')), input, close);
  doc.body.append(box);
  input.focus();
  input.setSelectionRange(0, url.length);
  return box;
}

/**
 * Copies `url`: asked of the browser at once (inside the click, so phones allow it), then the note;
 * when it would not, the box to copy by hand. Resolves to true when it was copied.
 */
export function copyLink(url, { doc = document, win = window } = {}) {
  let asked;
  try { asked = win.navigator.clipboard.writeText(url); } catch (error) { asked = Promise.reject(error); }
  return Promise.resolve(asked).then(
    () => { shareToast(T('リンクをコピーしました。'), { doc, win }); return true; },
    () => { copyByHand(url, { doc }); return false; });
}

/**
 * The 共有 button and its menu, for `url` (shareUrl). face: 'icon' (42GRAM's row of actions: the
 * icon, the word kept for screen readers) or 'chip' (42Channel: the icon and the word).
 * buttonClass: the page's own class for the button (42GRAM 'act', 42Channel 'bbs-chip').
 */
export function shareMenu(url, { face = 'icon', buttonClass = 'act', doc = document, win = window } = {}) {
  installClosers(doc);
  const el = maker(doc);
  const box = el('details', 'share-menu' + (face === 'chip' ? ' share-chip' : ''));
  const summary = el('summary', buttonClass + ' share-button');
  summary.append(icon('share', { doc }), el('span', face === 'chip' ? 'share-word' : 'label', T('共有')));
  if (face !== 'chip') summary.setAttribute('aria-label', T('共有'));
  summary.title = T('共有');
  const list = el('div', 'share-list');
  list.setAttribute('role', 'menu');
  const item = (label, run) => {
    const b = el('button', 'share-item', label);
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    // Run inside the click (not after an await): browsers allow copying and sharing only there.
    b.addEventListener('click', () => { box.open = false; run(); });
    list.append(b);
  };
  item(T('リンクをコピー'), () => copyLink(url, { doc, win }));
  if (typeof win.navigator?.share === 'function') {
    item(T('ほかのアプリで共有'), () => { win.navigator.share({ url }).catch(() => { /* closed without sharing */ }); });
  }
  box.append(summary, list);
  // Only one menu open at a time (42GRAM's 「…」 menus too).
  box.addEventListener('toggle', () => {
    if (box.open) for (const other of doc.querySelectorAll('details.share-menu[open], details.post-more[open]')) if (other !== box) other.open = false;
  });
  return box;
}
