// SPDX-License-Identifier: AGPL-3.0-or-later
// CAWGRAM: the ID and QL1 CAW posts on one timeline. Read only.
// Where it reads from is fixed in the page's HTML (data-id-state, data-id-chain, data-ql1):
// the ID side is the 42 Chain Testnet's 42GRAM until production (2026-12-12).
//   #/                 home (#/?tab=ID, #/?tab=QL1)
//   #/search?q=<text>  search both
//   #/post/QL1/<seq>   a QL1 post and its replies
//   #/post/ID/<postId> an ID post and its replies (?net=<chainId>: the 42 network of a shared link)
//   #/u/<name>@<chain> a name's page (/following, /followers: its follows, 2026-12-12)
//   #/post/<chain>/<id>/likes, /recaws  who liked / ReCAWed a post
//   #/bookmarks        ブックマーク (this browser only)
//   #/settings         設定 (2026-12-12, as 42GRAM's): 表示言語, タイムゾーン, 文字の大きさ, 配色,
//                      翻訳する言語, 自動で翻訳する. Kept in this browser only (this site's own storage,
//                      apart from 42GRAM's).
import './public.css';
import './cawgram.css';
import { THEMES, TEXT_SIZES, currentTextSize, currentTheme, setTextSize, setTheme } from './theme.mjs';
import { decorateNav } from './shell.mjs';
import { icon } from './icons.mjs';
import { makeCardOpenable } from './conversation.mjs';
import { LANGUAGES, PREFERENCES_KEY, T, captureStaticText, language, locale } from './i18n/index.mjs';
import { TIME_ZONES, createPreferences, formatFullTime } from './preferences.mjs';
import { createPostTranslation } from './post-translation.mjs';
import { createBookmarks } from './bookmarks.mjs';
import { EXPLORERS, ID_NETWORKS, acceptCards, boardUrl, bookmarkId, bookmarkKey, cardKey, cardRequests, gramPostUrl, handle, historyModel, idModel, nftUrl, pendingCards, ql1Accounts, sharedNetwork, sharedPostHash, socialFiPostUrl, idNetwork, linkParts, mergeTimeline, parseNameRoute, ql1Items, relativeTime, sortItems, upgradeBookmark } from './cawgram-data.mjs';

const root = document.documentElement;
// The words written in the page's HTML, in the chosen 表示言語 (i18n/index.mjs), before anything is drawn.
captureStaticText().apply();
const ID_STATE = root.dataset.idState;
const ID_NET = idNetwork(root.dataset.idChain);
const NET = { network: ID_NET.label };
const QL1_APP = 'https://ql1-infinite42-guppy-histoire.github.io/caw-social-ql1/';
const QL1_SOURCE = 'https://github.com/QL1-Infinite42-Guppy-Histoire/caw-social-ql1';
/** A sentence with one {link} in it, as text and a link that opens elsewhere. */
function withLink(sentence, href, text) {
  const [before, after = ''] = sentence.split('{link}');
  const a = document.createElement('a');
  a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = text;
  return [document.createTextNode(before), a, document.createTextNode(after)];
}
// The words that name the 42 side follow the network the page was built for (data-id-chain).
const NET_TEXT = {
  tagline: () => T('42GRAM（{network}）と QL1 の CAW を見る（見るだけ）', NET),
  chip: () => ID_NET.tab + ' · QL1',
  tab: () => ID_NET.tab,
  lead: () => T('42GRAM（{network}）と QL1 にある CAW の投稿を、新しい順に1つのタイムラインに並べます。見るだけの画面で、ウォレットの接続も署名もしません。', NET),
  'write-ql1': () => withLink(T('QL1 で書くには {link} を使います。'), QL1_APP, 'CAW SocialFi (QL1)'),
  'write-42': () => withLink(T('{network} で書くには {link} を使います。', NET), ID_NET.site, '42GRAM'),
  sources: () => T('{network} は 42GRAM の Indexer、QL1 は CAWGRAM の QL1 Indexer が、チェーンの記録を読んでいます。', NET),
  'ql1-credit': () => withLink(T('QL1 の記録の読み方は、コミュニティの {link} の解析を参考にしました。'), QL1_SOURCE, 'CAW SocialFi (MIT)')
};
for (const node of document.querySelectorAll('[data-net-text]')) {
  const made = NET_TEXT[node.dataset.netText]?.();
  if (Array.isArray(made)) node.replaceChildren(...made); else if (made) node.textContent = made;
}
for (const node of document.querySelectorAll('[data-testnet-only]')) node.hidden = !ID_NET.testnet;
document.title = T('CAWGRAM｜42GRAM（{network}）と QL1 の CAW を見る', NET);
const QL1 = root.dataset.ql1;
const $ = (id) => document.getElementById(id);
const feed = $('feed');
// The next QL1 page is read when the end of the home list comes near (2026-12-13, the owner: no
// 「もっと見る」 button; it loads as you scroll). #more sits under the list; while a page is read it
// says 読み込んでいます….
const moreBox = $('more');
const moreStatus = $('more-status');
const moreState = { on: false, busy: false };
const PAGE = 30;

// Each name's CAW NAME NFT picture comes from the reader of its chain (the 42 Indexer's cards,
// the QL1 reader's cards), next to where each reads its records.
const CARDS = { ID: new URL('cards', ID_STATE).href, QL1: QL1 + 'cards' };
const CARD_PARAM = { ID: 'accounts', QL1: 'ids' };
// A post's versions and its deletion, as the chain keeps them (the 42 Indexer's post-history).
const HISTORY = new URL('post-history', ID_STATE).href;

// 設定 (preferences.mjs): read fresh each time, so a change made by the translation part (or in
// another tab) is never written back over.
let storage = null;
try { storage = window.localStorage; } catch { /* the defaults, for this visit */ }
const prefs = () => createPreferences(storage);
let timeZone = prefs().timeZone;
const timeOf = (seconds) => relativeTime(seconds, Date.now(), { timeZone, locale: locale() });
// 翻訳: the same engines and choices as 42GRAM (post-translation.mjs): the browser's own translation,
// Bergamot in the page when the build ships it (data-bergamot), no translation server.
// ブックマーク: kept in this browser only (bookmarks.mjs, as on 42GRAM); one list, keyed by
// "ID@<chainId>:<postId>" (the 42 network kept) / "QL1:<seq>" (cawgram-data.mjs bookmarkId).
const bookmarks = createBookmarks(storage);
const BOOKMARKS = 'cawgram';
// Bookmarks kept as "ID:<postId>" before the network was written are the testnet's: renamed where they stand.
for (const entry of bookmarks.list(BOOKMARKS)) {
  const renamed = upgradeBookmark(entry.postId);
  if (renamed) bookmarks.rename(BOOKMARKS, entry.postId, renamed);
}
const translation = createPostTranslation({ bergamotUrl: root.dataset.bergamot || null, serviceUrl: null, onRedraw: () => redraw() });

const state = {
  id: null, idError: null,
  cards: new Map(), // card key -> picture, or null (asked: none to show)
  // CAWGRAM shows the CAWDBP record (2026-12-12): deleted posts' words when asked, edits as an archive.
  histories: new Map(), // post id -> { status: 'busy' | 'done' | 'failed', data }
  revealed: new Set(),  // keys of deleted posts whose words are shown
  archives: new Set(),  // keys of posts whose 編集の記録 is open
  ql1: { items: [], next: null, done: false, error: null, status: null },
  route: { view: 'home', tab: 'all' },
  token: 0,
  drawn: null // the route last drawn (draw(): a new one empties the list while it is read)
};

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function link(href, cls, text, external = false) {
  const a = el('a', cls, text);
  a.href = href;
  if (external) { a.target = '_blank'; a.rel = 'noopener noreferrer nofollow'; }
  return a;
}
const nameHref = (author) => (author?.name ? '#/u/' + encodeURIComponent(author.name + '@' + author.chain) : null);
const postHref = (item) => '#/post/' + item.chain + '/' + encodeURIComponent(item.chain === 'QL1' ? String(item.seq) : item.id);
const parentHref = (key) => {
  const [chain, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  return '#/post/' + chain + '/' + encodeURIComponent(rest);
};

async function getJson(url, { cache = 'no-store' } = {}) {
  const res = await fetch(url, { cache, credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!res.ok) { const e = new Error('HTTP ' + res.status); e.status = res.status; throw e; }
  return res.json();
}
const ql1 = (path) => getJson(QL1 + path);

// ---------- loading ----------
async function loadId() {
  try { state.id = idModel(await getJson(ID_STATE), { chainId: ID_NET.chainId }); state.idError = null; }
  catch { state.idError = T('{network} の記録を読み込めませんでした。', NET); }
}
async function loadQl1Status() {
  try { state.ql1.status = await ql1('status'); } catch { state.ql1.status = null; }
}
async function loadQl1Page(reset = false) {
  if (reset) Object.assign(state.ql1, { items: [], next: null, done: false, error: null });
  if (state.ql1.done) return;
  try {
    const q = new URLSearchParams({ limit: String(PAGE) });
    if (state.ql1.next != null) q.set('before', String(state.ql1.next));
    const page = await ql1('feed?' + q);
    state.ql1.items.push(...ql1Items(page.items));
    state.ql1.next = Number.isSafeInteger(page.next) ? page.next : null;
    state.ql1.done = state.ql1.next == null;
    state.ql1.error = null;
  } catch { state.ql1.error = T('QL1 の記録を読み込めませんでした。'); state.ql1.done = true; }
}

// ---------- drawing ----------
// ---------- icons (the CAW NAME NFT's picture; the first letter until it is read, or when there is none) ----------
function letterTile(author, cls = 'tile') {
  return el('div', cls + ' tone-' + (author?.chain === 'QL1' ? 'blue' : 'green'), (author?.name || '?').slice(0, 1).toUpperCase());
}
function setPicture(box, image, author) {
  const img = document.createElement('img');
  img.src = image;
  img.alt = '';
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', () => { // a picture the browser cannot draw: the letter again
    box.classList.remove('tile-img');
    box.removeAttribute('title');
    box.replaceChildren((author?.name || '?').slice(0, 1).toUpperCase());
  });
  box.classList.add('tile-img');
  box.title = T('{kind} の NFT の絵', { kind: author?.chain === 'QL1' ? 'CawName' : 'CAW NAME' });
  box.replaceChildren(img);
}
function iconBox(author, cls = 'tile') {
  const box = letterTile(author, cls);
  const key = cardKey(author);
  if (!key) return box;
  box.dataset.card = key;
  const image = state.cards.get(key);
  if (image) setPicture(box, image, author);
  else if (image === undefined) wantCards();
  box.cardAuthor = author;
  return box;
}
let cardsQueued = false;
/** Reads the pictures of the icons now on screen that have not been asked for (once each). */
function wantCards() {
  if (cardsQueued) return;
  cardsQueued = true;
  queueMicrotask(async () => {
    cardsQueued = false;
    const keys = [...document.querySelectorAll('[data-card]')].map((n) => n.dataset.card).filter((k) => !state.cards.has(k));
    if (!keys.length) return;
    for (const k of keys) state.cards.set(k, null);
    await Promise.all(cardRequests(keys).map(async (request) => {
      let found = new Map(), body = null;
      try {
        // The browser may keep what the reader says it may (2026-12-13): the QL1 reader's cards for a
        // day when every card was read (a card never changes), nothing when one is pending; the 42
        // Indexer's never (no-store). Everything else is read fresh (no-store).
        body = await getJson(CARDS[request.chain] + '?' + new URLSearchParams({ [CARD_PARAM[request.chain]]: request.values.join(',') }), { cache: 'default' });
        found = acceptCards(request, body);
      } catch { // not now: asked again on the next drawing
        for (const v of request.values) state.cards.delete(request.chain + ':' + v);
        return;
      }
      // Not read now (the node was slow or down): asked again on the next drawing, not taken as "none".
      for (const key of pendingCards(request, body)) state.cards.delete(key);
      for (const [key, image] of found) {
        state.cards.set(key, image);
        for (const box of document.querySelectorAll('[data-card]')) {
          if (box.dataset.card === key && !box.classList.contains('tile-img')) setPicture(box, image, box.cardAuthor);
        }
      }
    }));
  });
}
function tile(author) {
  const box = iconBox(author);
  const href = nameHref(author);
  if (!href) return box;
  const a = link(href, 'tile-link');
  a.setAttribute('aria-hidden', 'true');
  a.tabIndex = -1;
  a.append(box);
  return a;
}
function textWithLinks(text) {
  const p = el('p', 'post-text');
  // An address written without https:// is shown as written (part.shown) and opens with it.
  for (const part of linkParts(text)) p.append(part.url ? link(part.url, 'post-link', part.shown ?? part.url, true) : document.createTextNode(part.text));
  return p;
}
// ---------- the record: deleted posts and earlier versions (42 side; QL1 posts are never edited or deleted) ----------
/** Reads a post's history once; draws the boxes waiting for it again when it arrives. */
function wantHistory(id) {
  if (state.histories.has(id)) return state.histories.get(id);
  const entry = { status: 'busy', data: null };
  state.histories.set(id, entry);
  getJson(HISTORY + '?' + new URLSearchParams({ id }))
    .then((body) => { entry.data = historyModel(body, id); entry.status = 'done'; })
    .catch(() => { entry.status = 'failed'; }) // kept: asked again only when the reader opens it again
    .finally(() => {
      for (const node of document.querySelectorAll('[data-history]')) if (node.dataset.history === id && node.redraw) node.replaceWith(node.redraw());
    });
  return entry;
}
function timeNode(seconds) {
  const node = el('span', 'cg-when', seconds ? timeOf(seconds) : '—');
  if (seconds) node.title = formatFullTime(seconds, { language: language(), timeZone });
  return node;
}
function recordLink(tx) {
  const a = link(ID_NET.explorer + '/tx/' + tx, 'cg-record-link', T('記録'), true);
  a.title = T('チェーンの記録を開く');
  return a;
}
/** 編集の記録: every version of the words, oldest first (the last is what is shown now). */
function archiveBox(post) {
  const draw = () => {
    const box = el('div', 'cg-archive');
    box.dataset.history = post.id;
    box.redraw = draw;
    box.append(el('p', 'cg-archive-title', T('編集の記録')));
    const entry = wantHistory(post.id);
    if (entry.status === 'busy') { box.append(el('p', 'cg-note', T('記録を読み込んでいます…'))); return box; }
    if (entry.status !== 'done') { box.append(el('p', 'cg-note error', T('編集の記録を読み込めませんでした。'))); return box; }
    const list = el('ol', 'cg-versions');
    entry.data.versions.forEach((v, i) => {
      const item = el('li', 'cg-version');
      const head = el('p', 'cg-version-head');
      head.append(el('b', '', i === 0 ? T('最初の投稿') : T('編集 {n}', { n: i })), ' · ', timeNode(v.time));
      if (i === entry.data.versions.length - 1 && !entry.data.deleted) head.append(' ', el('span', 'cg-now', T('（いまの内容）')));
      if (v.tx) head.append(' · ', recordLink(v.tx));
      item.append(head);
      item.append(v.text === null ? el('p', 'cg-note', T('（この版の内容は読み出せませんでした）')) : textWithLinks(v.text));
      if (v.media) item.append(el('p', 'cg-note', T('画像 {n} 枚（この画面では表示しません）', { n: v.media })));
      list.append(item);
    });
    box.append(list);
    return box;
  };
  return draw();
}
/** A deleted post: said so; its words (the last version) when 「内容を表示」 is pressed. */
function deletedBox(post, main) {
  const box = el('div', 'cg-deleted');
  if (!state.revealed.has(post.key)) {
    box.append(el('span', 'cg-deleted-note', T('この投稿は削除されました。')), ' ');
    const show = el('button', 'post-tr-button', T('内容を表示'));
    show.type = 'button';
    show.addEventListener('click', () => {
      if (state.histories.get(post.id)?.status === 'failed') state.histories.delete(post.id);
      state.revealed.add(post.key);
      box.replaceWith(deletedBox(post, main));
    });
    box.append(show);
    return box;
  }
  const note = () => {
    const line = el('p', 'cg-deleted-note');
    line.dataset.history = post.id;
    line.redraw = note;
    const entry = wantHistory(post.id);
    const d = entry.status === 'done' ? entry.data.deletion : null;
    line.append(T('削除された投稿です。CAWDBP の記録に残っている内容を表示しています。'));
    if (d?.time) line.append(' ', T('削除：'), timeNode(d.time));
    if (d?.tx) line.append(' · ', recordLink(d.tx));
    return line;
  };
  box.append(note(), textWithLinks(post.text));
  const hide = el('button', 'post-tr-button', T('隠す'));
  hide.type = 'button';
  hide.addEventListener('click', () => { state.revealed.delete(post.key); box.replaceWith(deletedBox(post, main)); });
  box.append(hide);
  return box;
}
function editedButton(post, main) {
  const button = el('button', 'cg-edited', T('編集済み'));
  button.type = 'button';
  button.title = T('編集の記録を見る');
  button.setAttribute('aria-expanded', String(state.archives.has(post.key)));
  button.addEventListener('click', () => {
    const open = !state.archives.has(post.key);
    if (open) state.archives.add(post.key); else state.archives.delete(post.key);
    if (open && state.histories.get(post.id)?.status === 'failed') state.histories.delete(post.id);
    button.setAttribute('aria-expanded', String(open));
    const old = main.querySelector(':scope > .cg-archive');
    if (old) old.remove();
    if (open) main.querySelector(':scope > .post-actions')?.before(archiveBox(post));
  });
  return button;
}

function count(name, label, n, href = null) {
  const span = href ? link(href, 'act cg-count cg-count-link') : el('span', 'act cg-count');
  span.append(icon(name), el('span', 'label', label));
  if (n) span.append(el('span', 'count', String(n)));
  span.setAttribute('aria-label', label + ' ' + (n || 0));
  if (href) span.title = name === 'like' ? T('いいねした人') : T('ReCAWした人');
  return span;
}
/** A short note at the bottom of the screen (「リンクをコピーしました」). */
function toast(text) {
  let box = document.querySelector('.cg-toast');
  if (!box) {
    box = el('p', 'cg-toast');
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    document.body.append(box);
  }
  box.textContent = text;
  box.classList.add('show');
  clearTimeout(box.hideTimer);
  box.hideTimer = setTimeout(() => box.classList.remove('show'), 2600);
}
/**
 * CAWGRAM's own address of a post to share: this site's #/post/<chain>/<id>, a 42 post with its
 * network (?net=<chainId>), so the link still finds it once CAWGRAM shows another 42 network.
 */
const shareUrl = (post) => location.origin + location.pathname + (sharedPostHash(post, ID_NET.chainId) || postHref(post));
/** When the browser would not copy (some in-app browsers): the address in a box, selected, to copy by hand. */
function copyByHand(url) {
  document.querySelector('.cg-copy-box')?.remove();
  const box = el('div', 'cg-copy-box');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', T('リンクをコピー'));
  const input = el('input', 'cg-copy-input');
  input.type = 'text';
  input.readOnly = true;
  input.value = url;
  input.setAttribute('aria-label', T('リンクをコピー'));
  input.addEventListener('focus', () => input.setSelectionRange(0, url.length));
  const close = el('button', 'outline-chip', T('閉じる'));
  close.type = 'button';
  close.addEventListener('click', () => box.remove());
  box.append(el('p', 'cg-copy-note', T('コピーできませんでした。下の住所を選んでコピーしてください。')), input, close);
  document.body.append(box);
  input.focus();
  input.setSelectionRange(0, url.length);
}
/** 共有: 「リンクをコピー」, and the device's own sharing where there is one (phones, some PCs). */
function shareMenu(post, links = []) {
  const box = el('details', 'post-more cg-share');
  const summary = el('summary', 'act post-more-button');
  summary.append(icon('share'), el('span', 'label', T('共有')));
  summary.setAttribute('aria-label', T('共有'));
  summary.title = T('共有');
  const list = el('div', 'post-more-menu');
  list.setAttribute('role', 'menu');
  const item = (label, run) => {
    const b = el('button', 'act', label);
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.addEventListener('click', async () => { box.open = false; await run(); });
    list.append(b);
  };
  item(T('リンクをコピー'), async () => {
    try { await navigator.clipboard.writeText(shareUrl(post)); toast(T('リンクをコピーしました。')); }
    catch { copyByHand(shareUrl(post)); }
  });
  if (typeof navigator.share === 'function') {
    item(T('ほかのアプリで共有'), () => navigator.share({ url: shareUrl(post) }).catch(() => {}));
  }
  // 記録 and the app's own page: shown here on phones only (cawgram.css), where the row has no room.
  for (const [href, label] of links) {
    const a = link(href, 'act cg-menu-link', label, true);
    a.setAttribute('role', 'menuitem');
    a.addEventListener('click', () => { box.open = false; });
    list.append(a);
  }
  box.append(summary, list);
  // Only one menu open at a time.
  box.addEventListener('toggle', () => {
    if (box.open) for (const other of document.querySelectorAll('details.post-more[open]')) if (other !== box) other.open = false;
  });
  return box;
}
// A click outside an open 共有 menu, or Esc, closes it, as 42GRAM's 「…」 menus (main.mjs moreMenu).
// Esc also closes the box for copying by hand.
document.addEventListener('click', (event) => {
  for (const open of document.querySelectorAll('details.post-more[open]')) if (!open.contains(event.target)) open.open = false;
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  for (const open of document.querySelectorAll('details.post-more[open]')) { open.open = false; open.querySelector('summary')?.focus(); }
  document.querySelector('.cg-copy-box')?.remove();
});
/** ブックマーク: an icon at the right of the row, as on 42GRAM. */
function bookmarkButton(post) {
  const entry = bookmarkId(post, ID_NET.chainId);
  if (!entry) return null;
  const button = el('button', 'act act-bookmark');
  button.type = 'button';
  const show = () => {
    const marked = bookmarks.has(BOOKMARKS, entry);
    button.classList.toggle('active', marked);
    button.replaceChildren(icon('bookmark', { filled: marked }), el('span', 'label', marked ? T('ブックマーク済み') : T('ブックマーク')));
    button.title = marked ? T('ブックマークから外す') : T('ブックマークに追加');
    button.setAttribute('aria-pressed', String(marked));
  };
  button.addEventListener('click', (event) => {
    // Its icon is drawn again below: stop here, or the card would take the click for itself.
    event.stopPropagation();
    bookmarks.toggle(BOOKMARKS, entry);
    // The same post shown twice (a post and its ReCAW): both buttons follow.
    for (const other of document.querySelectorAll('.act-bookmark')) if (other.bookmarkShow && other.bookmarkKey === entry) other.bookmarkShow();
  });
  button.bookmarkShow = show;
  button.bookmarkKey = entry;
  show();
  return button;
}
/** One account in a list (follows, likers): its icon and name, opening its page. */
function accountRow(author) {
  const row = el('div', 'cg-account');
  row.append(tile(author));
  const href = nameHref(author);
  const who = el('div', 'cg-account-who');
  who.append(href ? link(href, 'post-name', handle(author)) : el('span', 'post-name', handle(author)), ' ', badge(author.chain));
  row.append(who);
  return row;
}
function showAccounts(accounts, emptyText) {
  feed.replaceChildren(...accounts.map(accountRow));
  if (!accounts.length) feed.append(el('p', 'empty', emptyText));
}
/** Tabs between two lists of the same page (フォロー中 / フォロワー, いいね / ReCAW). */
function listTabs(items, current) {
  const tabs = el('div', 'filters cg-tabs cg-list-tabs');
  for (const [id, label, href] of items) {
    const a = link(href, 'filter' + (id === current ? ' selected' : ''), label);
    if (id === current) a.setAttribute('aria-current', 'page');
    tabs.append(a);
  }
  return tabs;
}
function badge(chain) {
  const b = el('span', 'cg-chain cg-chain-' + chain.toLowerCase(), chain === 'ID' ? ID_NET.badge : chain);
  b.title = chain === 'ID' ? T('{network} の投稿', NET) : T('QL1 の投稿');
  return b;
}
function card(item, { focus = false } = {}) {
  const post = item.kind === 'recaw' ? item.target : item;
  const article = el('article', 'post-card' + (post.kind !== 'post' ? ' reply' : ''));
  article.dataset.itemKey = item.key;
  if (focus) article.classList.add('post-focus');
  else makeCardOpenable(article, () => { location.hash = postHref(post); });
  if (item.kind === 'recaw') {
    const ctx = el('p', 'post-context recaw-ref');
    ctx.append(icon('recaw'), el('span', '', T('{name} がReCAWしました', { name: handle(item.author) })));
    article.append(ctx);
  }
  article.append(tile(post.author));
  const main = el('div', 'post-main');
  const head = el('div', 'post-head');
  const href = nameHref(post.author);
  head.append(href ? link(href, 'post-name', handle(post.author)) : el('span', 'post-name', handle(post.author)), badge(post.chain));
  // 42Channel (掲示板) and any other CAWDBP place: marked next to the chain.
  if (post.board) {
    const chip = el('span', 'cg-chain cg-board', '42Channel');
    chip.title = T('42Channel（掲示板）の書き込み');
    head.append(chip);
  } else if (post.place) head.append(el('span', 'cg-chain cg-board', post.place));
  const time = el('span', 'post-time', timeOf(post.time));
  time.title = T('チェーンに記録された日時：{time}', { time: formatFullTime(post.time, { language: language(), timeZone }) });
  head.append(time);
  // 編集済み: the earlier versions on a click (42 side); a QL1 post is never edited.
  if (post.edited && post.chain === 'ID') head.append(editedButton(post, main));
  else if (post.edited) time.append(T('（編集済み）'));
  main.append(head);
  if (post.board) {
    const line = el('p', 'reply-ref cg-board-ref');
    const title = post.board.title ?? T('（タイトルなし）');
    const topic = post.board.kind === 'topic';
    // A deleted topic's title is not shown (cawgram-data.mjs idModel): only that it was deleted.
    const words = post.board.deleted
      ? (topic ? T('42Channel の削除されたトピック') : T('42Channel の削除されたトピックへのコメント'))
      : (topic ? T('42Channel のトピック「{title}」', { title }) : T('42Channel「{title}」へのコメント', { title }));
    if (topic) line.textContent = words;
    else line.append(link(parentHref(post.board.topicKey), '', words));
    main.append(line);
  }
  // A comment on the topic itself says so above; 「返信先の投稿」 only for a reply to another comment or post.
  if (post.parentKey) {
    if (post.parentKey !== post.board?.topicKey) {
      const ref = el('p', 'reply-ref');
      ref.append(link(parentHref(post.parentKey), '', post.kind === 'quote' ? T('引用元の投稿') : T('返信先の投稿')));
      main.append(ref);
    }
  } else if (post.kind === 'reply' || post.kind === 'quote') {
    main.append(el('p', 'reply-ref', post.kind === 'quote' ? T('引用（元の投稿は見つかりません）') : T('返信（元の投稿は見つかりません）')));
  }
  // The words, with 「翻訳する」 under them when they are in another language than 翻訳する言語.
  // A deleted post (42GRAM): said so, and its words only when asked.
  if (post.deleted) {
    article.classList.add('cg-is-deleted');
    main.append(deletedBox(post, main));
  } else {
    let words;
    try { words = translation.block(post.key, post.text, textWithLinks); } catch { words = textWithLinks(post.text); }
    main.append(words);
  }
  if (post.media) main.append(el('p', 'cg-note', T('画像 {n} 枚（この画面では表示しません）', { n: post.media })));
  const actions = el('div', 'post-actions');
  // いいね・ReCAW: the counts open who did it (#/post/…/likes, /recaws).
  actions.append(count('reply', T('返信'), post.counts.replies),
    count('like', T('いいね'), post.counts.likes, post.counts.likes ? postHref(post) + '/likes' : null),
    count('recaw', 'ReCAW', post.counts.recaws, post.counts.recaws ? postHref(post) + '/recaws' : null));
  // 記録 (the chain's record) and the post on the app it was written for (42GRAM, CAW SocialFi
  // for QL1, the board for 42Channel): at the right of the row on wide screens; on phones in the
  // 共有 menu instead, so the row keeps to five icons as on 42GRAM (2026-12-13, the owner's phone).
  const record = post.tx ? (post.chain === 'ID' ? ID_NET.explorer : EXPLORERS[post.chain]) + '/tx/' + post.tx : null;
  const [elsewhere, appName, appTitle] = post.board ? [boardUrl(ID_NET.site, post), '42Channel', T('42Channel で開く')]
    : post.chain === 'ID' ? [gramPostUrl(ID_NET.site, post.id), '42GRAM', T('42GRAM で開く')]
      : [socialFiPostUrl(post.cawId, language()), 'CAW SocialFi', T('CAW SocialFi（QL1）で開く')];
  const menuLinks = [];
  if (record) menuLinks.push([record, T('チェーンの記録を開く')]);
  if (elsewhere) menuLinks.push([elsewhere, appTitle]);
  actions.append(shareMenu(post, menuLinks));
  const mark = bookmarkButton(post);
  if (mark) actions.append(mark);
  if (record) {
    const rec = link(record, 'act act-text act-quiet cg-row-link', T('記録'), true);
    rec.title = T('チェーンの記録を開く');
    actions.append(rec);
  }
  if (elsewhere) {
    const open = link(elsewhere, 'act act-text act-quiet cg-open cg-row-link', appName, true);
    open.title = appTitle;
    actions.append(open);
  }
  main.append(actions);
  if (state.archives.has(post.key) && post.edited && post.chain === 'ID') actions.before(archiveBox(post));
  article.append(main);
  return article;
}
function showItems(items, emptyText) {
  // The one notice when 自動で翻訳する waits for translation data to be read (empty otherwise).
  const offer = translation.available ? [translation.offerNode()] : [];
  feed.replaceChildren(...offer, ...items.map((x) => card(x)));
  if (!items.length) feed.append(el('p', 'empty', emptyText));
}
function sourcesLine(extra = '') {
  const parts = [];
  if (state.idError) parts.push(state.idError);
  else if (state.id) parts.push(T('{network}：ブロック #{block} まで', { ...NET, block: (state.id.asOfBlock ?? '—').toLocaleString(locale()) }));
  if (state.ql1.error) parts.push(state.ql1.error);
  const s = state.ql1.status;
  if (s && s.cursor) {
    const ago = s.updatedAt ? timeOf(Math.floor(s.updatedAt / 1000)) : '';
    parts.push(T('QL1：ブロック #{block} まで', { block: Number(s.cursor).toLocaleString(locale()) }) +
      (ago ? (ago === T('たった今') ? T('（たった今更新）') : T('（{ago}に更新）', { ago })) : '') +
      (s.status === 'HALTED' ? T('・読み取りを止めています') : s.head && s.head - s.cursor > 100 ? T('・追いついている途中です') : ''));
  }
  const line = $('sources');
  // One piece per network, each kept whole when the line wraps on a phone (2026-12-13).
  line.replaceChildren(...[...parts, ...(extra ? [extra] : [])].map((text) => el('span', 'cg-source', text)));
  line.classList.toggle('error', Boolean(state.idError || state.ql1.error));
}
function setView(view, title) {
  $('main').dataset.view = view;
  $('view-title').textContent = title;
  $('home-tabs').hidden = view !== 'home';
  $('search-form').hidden = view !== 'search';
  $('sources').hidden = view === 'settings';
  for (const a of document.querySelectorAll('.rail-link[data-nav]')) {
    const on = a.dataset.nav === view;
    a.classList.toggle('current', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

// ---------- views ----------
function renderHome() {
  const tab = state.route.tab;
  setView('home', T('ホーム'));
  for (const a of document.querySelectorAll('#home-tabs [data-tab]')) {
    const on = a.dataset.tab === tab;
    a.classList.toggle('selected', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  $('view-top').replaceChildren();
  const { items, more } = mergeTimeline({ id: state.id?.items || [], ql1: state.ql1.items, ql1More: !state.ql1.done, tab });
  showItems(items, T('まだ投稿がありません。'));
  moreState.on = more;
  sourcesLine();
  // A short list (or a tall screen): the end is already in sight, so the next page is read now.
  queueMicrotask(moreIfNear);
}
/** No more to read on this view. */
function moreOff() { moreState.on = false; moreStatus.hidden = true; }
/** Whether the end of the list is within a screen and a half of the bottom of the window. */
function nearEnd() {
  const r = moreBox.getBoundingClientRect();
  return r.top < (window.innerHeight || 0) * 2.5;
}
/** Reads the next QL1 page when there is one, none is being read, and the end is near. */
async function moreIfNear() {
  if (!moreState.on || moreState.busy || state.route.view !== 'home' || !nearEnd()) return;
  moreState.busy = true;
  moreStatus.hidden = false;
  try { await loadQl1Page(); } finally { moreState.busy = false; moreStatus.hidden = true; }
  if (state.route.view === 'home') renderHome(); // draws the longer list, then checks the end again
}
async function renderPost(chain, id, live, net = null) {
  setView('post', T('投稿'));
  moreOff();
  $('view-top').replaceChildren(link('#/', 'text-link', T('← ホームへ')));
  // A shared link to another 42 network's post (the testnet's, once CAWGRAM shows production): said so,
  // and opened on that network's 42GRAM, as a bookmark of it is (2026-12-12 audit).
  if (chain === 'ID' && net !== null && net !== ID_NET.chainId) {
    const other = ID_NETWORKS[net];
    const note = el('p', 'empty', T('{network} の投稿です（いまは {current} を表示しています）。', { network: other.label, current: ID_NET.label }));
    const open = gramPostUrl(other.site, String(id).toLowerCase());
    if (open) note.append(' ', link(open, 'text-link', T('42GRAM で開く'), true));
    feed.replaceChildren(note);
    sourcesLine();
    return;
  }
  let post = null, replies = [];
  if (chain === 'ID' && state.id) {
    const key = 'ID:' + String(id).toLowerCase();
    post = state.id.post(key);
    replies = post ? state.id.repliesOf(key) : [];
  } else if (chain === 'QL1' && /^\d{1,16}$/.test(id)) {
    try {
      const found = await ql1('post/' + id);
      [post] = ql1Items([found.post]);
      replies = ql1Items(found.replies);
    } catch { post = null; }
  }
  if (!live()) return;
  if (!post) { feed.replaceChildren(el('p', 'empty', T('この投稿は見つかりませんでした。'))); sourcesLine(); return; }
  feed.replaceChildren(card(post, { focus: true }));
  if (replies.length) {
    feed.append(el('h2', 'cg-section', T('返信（{n}）', { n: replies.length })));
    for (const r of replies) feed.append(card(r));
  }
  sourcesLine();
}
async function renderName(name, chain, live) {
  setView('name', handle({ chain, name }));
  moreOff();
  const top = el('section', 'profile-panel cg-name');
  let info = null, items = [];
  if (chain === 'ID' && state.id) {
    info = state.id.nameInfo(name);
    items = info ? state.id.byAuthor(name) : [];
  } else if (chain === 'QL1') {
    try {
      info = await ql1('name/' + encodeURIComponent(name));
      items = ql1Items((await ql1('feed?' + new URLSearchParams({ name, limit: '50' }))).items);
    } catch { info = null; }
  }
  if (!live()) return;
  if (!info) {
    $('view-top').replaceChildren(link('#/', 'text-link', T('← ホームへ')));
    feed.replaceChildren(el('p', 'empty', T('この CAW NAME は見つかりませんでした。')));
    sourcesLine();
    return;
  }
  const head = el('div', 'profile-top');
  head.append(iconBox({ chain, name, id: info.id, ref: info.ref }, 'tile tile-large'));
  const who = el('div');
  who.append(el('h2', 'profile-name', handle({ chain, name })),
    el('p', 'muted', (chain === 'ID' ? 'CAW NAME' : 'CawName') + ' #' + info.id + '　' + (chain === 'ID' ? ID_NET.label : 'QL1')));
  // The name NFT on the explorer, as 42GRAM links it.
  const nft = nftUrl({ chain, id: info.id, ref: info.ref }, ID_NET.explorer);
  if (nft) who.lastChild.append('　', link(nft, 'text-link cg-nft-link', T('エクスプローラーで見る'), true));
  head.append(who);
  const stats = el('p', 'follow-summary');
  const followHref = (list) => '#/u/' + encodeURIComponent(name + '@' + chain) + '/' + list;
  stats.append(el('span', 'follow-count'), link(followHref('following'), 'follow-count'), link(followHref('followers'), 'follow-count'));
  stats.children[0].append(el('b', '', String(info.posts)), document.createTextNode(' ' + T('feed::投稿')));
  stats.children[1].append(el('b', '', String(info.following)), document.createTextNode(' ' + T('フォロー中')));
  stats.children[2].append(el('b', '', String(info.followers)), document.createTextNode(' ' + T('フォロワー')));
  top.append(head, stats);
  $('view-top').replaceChildren(link('#/', 'text-link', T('← ホームへ')), top);
  showItems(items, T('まだ投稿がありません。'));
  sourcesLine(chain === 'QL1' && items.length >= 50 ? T('新しい 50 件を表示しています。') : '');
}
async function renderSearch(query, live) {
  setView('search', T('検索'));
  moreOff();
  $('view-top').replaceChildren();
  $('search-input').value = query;
  if (!query.trim()) { feed.replaceChildren(el('p', 'empty', T('本文や CAW NAME を入れて探せます。\n{network} と QL1 の両方から探します。', NET))); sourcesLine(); return; }
  const fromId = state.id ? state.id.search(query) : [];
  let fromQl1 = [];
  try { fromQl1 = ql1Items((await ql1('search?' + new URLSearchParams({ q: query, limit: '50' }))).items); } catch { /* shown in the line below */ }
  if (!live()) return;
  showItems(sortItems([...fromId, ...fromQl1]), T('見つかりませんでした。'));
  sourcesLine();
}

/** フォロー中 / フォロワー of a name (2026-12-12). */
async function renderFollows(name, chain, list, live) {
  setView('follows', handle({ chain, name }));
  moreOff();
  const base = '#/u/' + encodeURIComponent(name + '@' + chain);
  $('view-top').replaceChildren(link(base, 'text-link', T('← {name} へ', { name: handle({ chain, name }) })),
    listTabs([['following', T('フォロー中'), base + '/following'], ['followers', T('フォロワー'), base + '/followers']], list));
  let accounts = null;
  if (chain === 'ID' && state.id) {
    const info = state.id.nameInfo(name);
    if (info) accounts = state.id.followsOf(info.ref, list);
  } else if (chain === 'QL1') {
    try {
      const info = await ql1('name/' + encodeURIComponent(name));
      accounts = ql1Accounts((await ql1('follows/' + info.id + '?' + new URLSearchParams({ list }))).items);
    } catch { accounts = null; }
  }
  if (!live()) return;
  if (!accounts) { feed.replaceChildren(el('p', 'empty', T('この CAW NAME は見つかりませんでした。'))); sourcesLine(); return; }
  showAccounts(accounts, list === 'following' ? T('まだ誰もフォローしていません。') : T('まだフォロワーはいません。'));
  sourcesLine();
}
/** Who liked / ReCAWed a post, under the post (2026-12-12). */
async function renderActors(chain, id, kind, live) {
  setView('actors', kind === 'recaw' ? T('ReCAWした人') : T('いいねした人'));
  moreOff();
  let post = null, accounts = null;
  if (chain === 'ID' && state.id) {
    post = state.id.post('ID:' + String(id).toLowerCase());
    if (post) accounts = state.id.actorsOf(post.id, kind);
  } else if (chain === 'QL1' && /^\d{1,16}$/.test(id)) {
    try {
      [post] = ql1Items([(await ql1('post/' + id)).post]);
      accounts = ql1Accounts((await ql1('actors/' + id + '?' + new URLSearchParams({ kind }))).items);
    } catch { post = null; }
  }
  if (!live()) return;
  const base = '#/post/' + chain + '/' + encodeURIComponent(id);
  $('view-top').replaceChildren(link(base, 'text-link', T('← 投稿へ')));
  if (!post || !accounts) { feed.replaceChildren(el('p', 'empty', T('この投稿は見つかりませんでした。'))); sourcesLine(); return; }
  feed.replaceChildren(card(post, { focus: true }), listTabs([['like', T('いいね'), base + '/likes'], ['recaw', 'ReCAW', base + '/recaws']], kind));
  for (const a of accounts) feed.append(accountRow(a));
  if (!accounts.length) feed.append(el('p', 'empty', kind === 'recaw' ? T('まだReCAWした人はいません。') : T('まだいいねした人はいません。')));
  sourcesLine();
}
/** ブックマーク: the posts kept in this browser, newest kept first (2026-12-12). */
async function renderBookmarks(live) {
  setView('bookmarks', T('ブックマーク'));
  moreOff();
  $('view-top').replaceChildren(el('p', 'cg-note cg-bookmarks-note', T('ブックマークは、このブラウザーにだけ保存されます。チェーンには記録されず、ほかの人には見えません。')));
  const keys = bookmarks.list(BOOKMARKS).map((entry) => entry.postId);
  const found = new Map();
  for (const key of keys) {
    const at = bookmarkKey(key);
    if (at?.chain === 'ID' && at.chainId === ID_NET.chainId && state.id) { const post = state.id.post('ID:' + at.id); if (post) found.set(key, post); }
  }
  const seqs = keys.map(bookmarkKey).filter((at) => at?.chain === 'QL1').map((at) => at.id);
  let failed = false;
  for (let i = 0; i < seqs.length; i += 50) {
    try {
      for (const post of ql1Items((await ql1('posts?' + new URLSearchParams({ seqs: seqs.slice(i, i + 50).join(',') }))).items)) found.set(post.key, post);
    } catch { failed = true; }
  }
  if (!live()) return;
  const items = [];
  for (const key of keys) {
    if (found.has(key)) { items.push(card(found.get(key))); continue; }
    const gone = el('div', 'cg-gone');
    const at = bookmarkKey(key);
    if (at?.chain === 'ID' && at.chainId !== ID_NET.chainId) {
      // Another 42 network's post (the testnet's, once CAWGRAM shows production): opened on that network's 42GRAM.
      const net = ID_NETWORKS[at.chainId];
      gone.append(el('span', 'cg-note', T('{network} の投稿です（いまは {current} を表示しています）。', { network: net.label, current: ID_NET.label })), ' ');
      const open = gramPostUrl(net.site, at.id);
      if (open) gone.append(link(open, 'text-link', T('42GRAM で開く'), true), ' ');
    } else {
      // Not found now (not read yet, or the reader is down): it stays in the list, and can be taken out.
      gone.append(el('span', 'cg-note', T('この投稿を読み込めませんでした（{key}）。', { key })), ' ');
    }
    const remove = el('button', 'post-tr-button', T('ブックマークから外す'));
    remove.type = 'button';
    remove.addEventListener('click', () => { bookmarks.remove(BOOKMARKS, key); gone.remove(); });
    gone.append(remove);
    items.push(gone);
  }
  feed.replaceChildren(...items);
  if (!keys.length) feed.append(el('p', 'empty', T('まだブックマークはありません。投稿の右下のしおりで追加できます。')));
  sourcesLine(failed ? T('QL1 のブックマークを読み込めませんでした。') : '');
}

// 設定: the same choices as 42GRAM's 設定 (this site keeps its own).
function renderSettings() {
  setView('settings', T('設定'));
  moreOff();
  feed.replaceChildren();
  const box = el('section', 'settings-view cg-settings');
  box.setAttribute('aria-label', T('設定'));
  const pick = (labelText, options, value, onChange) => {
    const row = el('label', 'settings-row');
    row.append(el('span', 'settings-label', labelText));
    const select = el('select', 'settings-select');
    for (const option of options) {
      const node = el('option', '', option.label);
      node.value = option.id;
      select.append(node);
    }
    select.value = value;
    select.addEventListener('change', () => onChange(select.value));
    row.append(select);
    return row;
  };
  // Every word is chosen when the page is read, so a new language reads the page again (#/settings stays).
  box.append(pick(T('表示言語'), LANGUAGES, language(), (id) => {
    if (id === language()) return;
    prefs().set({ language: id });
    location.reload();
  }));
  box.append(pick(T('タイムゾーン'), TIME_ZONES.map((zone) => ({ id: zone, label: zone })), timeZone, (zone) => {
    timeZone = prefs().set({ timeZone: zone }).timeZone;
  }));
  // 文字の大きさ and 配色 (theme.mjs): the page changes at once.
  const inLanguage = (list) => list.map((one) => ({ id: one.id, label: T(one.label) }));
  box.append(pick(T('文字の大きさ'), inLanguage(TEXT_SIZES), currentTextSize(), setTextSize));
  box.append(pick(T('配色'), inLanguage(THEMES), currentTheme(), setTheme));
  // 翻訳する言語 and 自動で翻訳する: where posts can be translated in this browser.
  if (translation.available) {
    const choice = translation.settings();
    const toRow = pick(T('翻訳する言語'), choice.options, choice.value, (code) => translation.setTarget(code || null));
    toRow.title = T('投稿を訳す先の言語です。ボタンなどの画面の文は「表示言語」のままです。');
    box.append(toRow);
    const autoRow = el('label', 'settings-row');
    autoRow.append(el('span', 'settings-label', T('自動で翻訳する')));
    const autoBox = el('input', 'settings-check');
    autoBox.type = 'checkbox';
    autoBox.checked = choice.auto;
    autoBox.addEventListener('change', () => translation.setAuto(autoBox.checked));
    autoRow.append(autoBox);
    autoRow.title = T('ほかの言語の投稿を、押さなくても「翻訳する言語」に訳します（機械翻訳。記録は原文のまま）。');
    box.append(autoRow);
  } else {
    box.append(el('p', 'settings-note', T('このブラウザーでは、投稿の翻訳を使えません。')));
  }
  box.append(el('p', 'settings-note', T('言語・タイムゾーン・翻訳・文字の大きさ・配色は、このブラウザーにだけ保存されます（42GRAM の設定とは別です）。投稿の時刻は、選んだタイムゾーンで表示されます。')));
  $('view-top').replaceChildren(box);
}

// ---------- routes ----------
function parse(hash) {
  if (!hash.startsWith('#/')) return { view: 'home', tab: state.route.tab || 'all' };
  const [path, query = ''] = hash.slice(2).split('?');
  const parts = path.split('/').filter(Boolean);
  const q = new URLSearchParams(query);
  try {
    if (!parts.length) return { view: 'home', tab: ['ID', 'QL1'].includes(q.get('tab')) ? q.get('tab') : 'all' };
    if (parts[0] === 'settings' && parts.length === 1) return { view: 'settings' };
    if (parts[0] === 'bookmarks' && parts.length === 1) return { view: 'bookmarks' };
    if (parts[0] === 'post' && parts.length === 4 && ['ID', 'QL1'].includes(parts[1]) && ['likes', 'recaws'].includes(parts[3])) {
      return { view: 'actors', chain: parts[1], id: decodeURIComponent(parts[2]), kind: parts[3] === 'recaws' ? 'recaw' : 'like' };
    }
    if (parts[0] === 'u' && parts.length === 3 && ['following', 'followers'].includes(parts[2])) {
      const n = parseNameRoute(decodeURIComponent(parts[1]));
      if (n) return { view: 'follows', ...n, list: parts[2] };
    }
    if (parts[0] === 'search' && parts.length === 1) return { view: 'search', query: (q.get('q') || '').slice(0, 100) };
    if (parts[0] === 'post' && parts.length === 3 && ['ID', 'QL1'].includes(parts[1])) {
      return { view: 'post', chain: parts[1], id: decodeURIComponent(parts[2]), net: parts[1] === 'ID' ? sharedNetwork(q.get('net')) : null };
    }
    if (parts[0] === 'u' && parts.length === 2) { const n = parseNameRoute(decodeURIComponent(parts[1])); if (n) return { view: 'name', ...n }; }
  } catch { /* a broken address goes home */ }
  return { view: 'home', tab: 'all' };
}
// The views that wait for a reader before they draw.
const READ_VIEWS = new Set(['post', 'name', 'search', 'follows', 'actors', 'bookmarks']);
/**
 * Draws a view. Each drawing takes a new number; one that waited for a reader (QL1, a list)
 * writes nothing when a newer drawing began meanwhile (the reader moved on), so a slow
 * answer never lands on another view (audit, 2026-12-12).
 */
async function draw(r) {
  const token = ++state.token;
  const live = () => token === state.token;
  // Moving to another view that waits for a reader: the last view's list is taken away at once, so it
  // is not left under the new title, where a press would open one of its posts (2026-12-12 audit).
  // The same view drawn again (更新, a translation) keeps what it shows until the new one is ready.
  const key = JSON.stringify(r);
  if (key !== state.drawn && READ_VIEWS.has(r.view)) {
    $('view-top').replaceChildren();
    feed.replaceChildren(el('p', 'status cg-loading', T('読み込んでいます…')));
    moreOff();
  }
  state.drawn = key;
  if (r.view === 'post') await renderPost(r.chain, r.id, live, r.net ?? null);
  else if (r.view === 'name') await renderName(r.name, r.chain, live);
  else if (r.view === 'search') await renderSearch(r.query, live);
  else if (r.view === 'settings') renderSettings();
  else if (r.view === 'follows') await renderFollows(r.name, r.chain, r.list, live);
  else if (r.view === 'actors') await renderActors(r.chain, r.id, r.kind, live);
  else if (r.view === 'bookmarks') await renderBookmarks(live);
  else renderHome();
}
async function route() {
  state.route = parse(location.hash);
  await draw(state.route);
  if (location.hash && !location.hash.startsWith('#/')) return; // an in-page anchor (#about)
  window.scrollTo({ top: 0 });
}
/** The same view drawn again where it is (a translation became possible, 翻訳 settings changed). */
function redraw() { draw(state.route); }

async function reload() {
  $('refresh-btn').disabled = true;
  $('sources').textContent = T('読み込んでいます…');
  await Promise.all([loadId(), loadQl1Status(), loadQl1Page(true)]);
  $('refresh-btn').disabled = false;
  await route();
}
// The end of the list coming into sight (and scrolling, for browsers without IntersectionObserver).
if (typeof IntersectionObserver === 'function') {
  new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) moreIfNear(); }, { rootMargin: '0px 0px 150% 0px' }).observe(moreBox);
} else {
  window.addEventListener('scroll', () => moreIfNear(), { passive: true });
}
$('refresh-btn').addEventListener('click', reload);
$('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  location.hash = '#/search?' + new URLSearchParams({ q: $('search-input').value.trim() });
});
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#/') || !location.hash) route(); });
// 設定 changed in another tab of this site: the translation follows, and the times.
window.addEventListener('storage', (event) => {
  if (event.key !== PREFERENCES_KEY) return;
  timeZone = prefs().timeZone;
  translation.follow();
});
decorateNav();
reload();
translation.probe();
