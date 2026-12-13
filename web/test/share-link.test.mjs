// SPDX-License-Identifier: AGPL-3.0-or-later
// 共有 (2026-12-13): a 42GRAM post's or a 42Channel topic's address to copy or hand to another app (share-link.mjs).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { copyLink, shareMenu, shareUrl } from '../src/share-link.mjs';

// A small page: just what share-link.mjs uses (elements, classes, attributes, click and key listeners,
// and selectors of the form tag.class[attr], comma-separated).
class Node {
  constructor(doc, tag) { Object.assign(this, { doc, tagName: tag.toUpperCase(), children: [], parent: null, attrs: {}, listeners: {}, textContent: '', className: '' }); }
  get classList() {
    const node = this;
    return {
      add: (c) => { if (!node.className.split(' ').includes(c)) node.className = (node.className + ' ' + c).trim(); },
      remove: (c) => { node.className = node.className.split(' ').filter((x) => x !== c).join(' '); },
      contains: (c) => node.className.split(' ').includes(c)
    };
  }
  get open() { return 'open' in this.attrs; }
  set open(value) {
    const was = this.open;
    if (value) this.attrs.open = ''; else delete this.attrs.open;
    if (was !== Boolean(value)) this.fire('toggle', {});
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type, event) { for (const fn of this.listeners[type] || []) fn({ target: this, ...event }); }
  click() { for (let n = this; n; n = n.parent) n.fire('click', { target: this }); this.doc.fire('click', { target: this }); }
  focus() { this.doc.focused = this; }
  setSelectionRange(a, b) { this.selected = [a, b]; }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  matches(selector) {
    return selector.split(',').some((one) => {
      const m = /^\s*([a-z]*)((?:\.[\w-]+)*)(\[(\w+)\])?\s*$/.exec(one);
      if (!m) throw new Error('selector ' + one);
      return (!m[1] || this.tagName === m[1].toUpperCase()) &&
        m[2].split('.').filter(Boolean).every((c) => this.classList.contains(c)) && (!m[4] || m[4] in this.attrs);
    });
  }
  querySelectorAll(selector) { return [...this.walk()].filter((n) => n.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
function page({ clipboard = true, share = false } = {}) {
  const listeners = {};
  const doc = {
    focused: null,
    createElement: (tag) => new Node(doc, tag),
    createElementNS: (ns, tag) => new Node(doc, tag),
    addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
    fire: (type, event) => { for (const fn of listeners[type] || []) fn(event); },
    querySelector: (s) => doc.body.querySelector(s),
    querySelectorAll: (s) => doc.body.querySelectorAll(s)
  };
  doc.body = new Node(doc, 'body');
  const calls = { copied: [], shared: [] };
  const navigator = {};
  if (clipboard === true) navigator.clipboard = { writeText: (text) => { calls.copied.push(text); return Promise.resolve(); } };
  if (clipboard === 'refused') navigator.clipboard = { writeText: (text) => { calls.copied.push(text); return Promise.reject(new Error('NotAllowed')); } };
  if (share) navigator.share = (data) => { calls.shared.push(data); return Promise.reject(new Error('AbortError')); };
  const win = { navigator, setTimeout: () => 1, clearTimeout: () => {} };
  return { doc, win, calls };
}
const URL_ = 'https://42g-testnet.pages.dev/#/post/0xabc';
const items = (menu) => menu.querySelectorAll('button.share-item');

test('the address is this site\'s page with the post\'s or topic\'s #…, never a query or another hash', () => {
  assert.equal(shareUrl({ origin: 'https://42g-testnet.pages.dev', pathname: '/' }, '#/post/0xab'), 'https://42g-testnet.pages.dev/#/post/0xab');
  assert.equal(shareUrl({ origin: 'https://42g.pages.dev', pathname: '/bbs/', search: '?x=1', hash: '#/new' }, '#/t/AbCdEfGhJkL'),
    'https://42g.pages.dev/bbs/#/t/AbCdEfGhJkL');
  for (const bad of ['', '#', '#/', 'https://elsewhere.example/', 'javascript:alert(1)']) assert.throws(() => shareUrl({ origin: 'https://a.b', pathname: '/' }, bad));
});

test('リンクをコピー: asked of the browser inside the click (phones allow it only there), then the note', async () => {
  const { doc, win, calls } = page();
  const menu = shareMenu(URL_, { doc, win });
  doc.body.append(menu);
  menu.open = true;
  assert.deepEqual(items(menu).map((b) => b.textContent), ['リンクをコピー']); // no device sharing here
  items(menu)[0].click();
  assert.deepEqual(calls.copied, [URL_]);       // already asked, before anything is awaited
  assert.equal(menu.open, false);
  await new Promise((done) => setImmediate(done));
  const toast = doc.querySelector('.share-toast');
  assert.equal(toast.textContent, 'リンクをコピーしました。');
  assert.ok(toast.classList.contains('show'));
  assert.equal(doc.querySelector('.share-copy-box'), null);
});

test('when the browser would not copy, the address is shown selected to copy by hand; 閉じる and Esc take it away', async () => {
  for (const clipboard of ['refused', false]) {
    const { doc, win } = page({ clipboard });
    assert.equal(await copyLink(URL_, { doc, win }), false);
    const box = doc.querySelector('.share-copy-box');
    const input = box.querySelector('input.share-copy-input');
    assert.equal(input.value, URL_);
    assert.equal(input.readOnly, true);
    assert.deepEqual(input.selected, [0, URL_.length]);
    assert.equal(doc.focused, input);
    assert.equal(box.querySelector('p.share-copy-note').textContent, 'コピーできませんでした。下の住所を選んでコピーしてください。');
    box.querySelector('button.share-copy-close').click();
    assert.equal(doc.querySelector('.share-copy-box'), null);
  }
  const { doc, win } = page({ clipboard: false });
  doc.body.append(shareMenu(URL_, { doc, win }));    // the menu puts in the closers (Esc)
  await copyLink(URL_, { doc, win });
  doc.fire('keydown', { key: 'Escape' });
  assert.equal(doc.querySelector('.share-copy-box'), null);
});

test('ほかのアプリで共有 only where the device has its own sharing; a closed sheet says nothing', async () => {
  const { doc, win, calls } = page({ share: true });
  const menu = shareMenu(URL_, { doc, win });
  doc.body.append(menu);
  assert.deepEqual(items(menu).map((b) => b.textContent), ['リンクをコピー', 'ほかのアプリで共有']);
  items(menu)[1].click();
  assert.deepEqual(calls.shared, [{ url: URL_ }]);
  await new Promise((done) => setImmediate(done));
  assert.equal(doc.querySelector('.share-copy-box'), null);
});

test('the menu: one open at a time (with 42GRAM\'s 「…」), closed by a click outside or Esc; the button says 共有', () => {
  const { doc, win } = page();
  const a = shareMenu(URL_, { doc, win }), b = shareMenu(URL_, { doc, win, face: 'chip', buttonClass: 'bbs-chip' });
  const more = doc.createElement('details');
  more.className = 'post-more';
  const outside = doc.createElement('p');
  doc.body.append(a, b, more, outside);
  more.open = true;
  a.open = true;
  assert.equal(more.open, false);
  b.open = true;
  assert.equal(a.open, false);
  outside.click();
  assert.equal(b.open, false);
  a.open = true;
  doc.fire('keydown', { key: 'Escape' });
  assert.equal(a.open, false);
  // 42GRAM: the icon, the word for screen readers; 42Channel: the icon and the word, in its chip
  const [sa, sb] = [a, b].map((m) => m.querySelector('summary'));
  assert.equal(sa.className, 'act share-button');
  assert.equal(sa.getAttribute('aria-label'), '共有');
  assert.equal(sa.querySelector('span.label').textContent, '共有');
  assert.equal(sb.className, 'bbs-chip share-button');
  assert.equal(sb.querySelector('span.share-word').textContent, '共有');
  assert.ok(b.classList.contains('share-chip'));
});

test('42GRAM\'s posts and 42Channel\'s topics have 共有 (not when deleted); both pages load its styles', async () => {
  const read = (file) => readFile(new URL('../src/' + file, import.meta.url), 'utf8');
  const [main, bbs, entry, local] = await Promise.all(['main.mjs', 'bbs.mjs', 'bbs-entry.mjs', 'local.css'].map(read));
  assert.match(main, /if \(!post\.deleted\) actions\.append\(shareMenu\(shareUrl\(location, routeHref\('post', String\(post\.postId\)\.toLowerCase\(\)\)\)\)\);/);
  assert.match(bbs, /if \(!topic\.deleted\) head\.append\(shareMenu\(shareUrl\(win\.location, topicHref\(topic\)\), \{ face: 'chip', buttonClass: 'bbs-chip', doc, win \}\)\);/);
  // share.css before local.css on 42GRAM (local.css lifts the note above the phone's tab bar)
  assert.ok(main.indexOf("import './share.css';") > 0 && main.indexOf("import './share.css';") < main.indexOf("import './local.css';"));
  assert.match(local, /\.share-toast, \.share-copy-box \{ bottom: calc\(146px/);
  assert.ok(entry.indexOf("import './share.css';") > entry.indexOf("import './bbs.css';"));
});
