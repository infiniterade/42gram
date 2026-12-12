// SPDX-License-Identifier: AGPL-3.0-or-later
// CAWGRAM: the ID and QL1 CAW posts on one timeline. Read only.
// Where it reads from is fixed in the page's HTML (data-id-state, data-id-chain, data-ql1):
// the ID side is the 42 Chain Testnet's 42GRAM until production (2026-12-12).
//   #/                 home (#/?tab=ID, #/?tab=QL1)
//   #/search?q=<text>  search both
//   #/post/QL1/<seq>   a QL1 post and its replies
//   #/post/ID/<postId> an ID post and its replies
//   #/u/<name>@<chain> a name's page
import './public.css';
import './cawgram.css';
import './theme.mjs';
import { decorateNav } from './shell.mjs';
import { icon } from './icons.mjs';
import { makeCardOpenable } from './conversation.mjs';
import { EXPLORERS, acceptCards, cardKey, cardRequests, handle, idModel, idNetwork, linkParts, mergeTimeline, parseNameRoute, ql1Items, relativeTime, sortItems } from './cawgram-data.mjs';

const root = document.documentElement;
const ID_STATE = root.dataset.idState;
const ID_NET = idNetwork(root.dataset.idChain);
// The words in the HTML that name the 42 side follow the network the page was built for.
for (const node of document.querySelectorAll('[data-id-label]')) node.textContent = ID_NET.label;
for (const node of document.querySelectorAll('[data-id-tab]')) node.textContent = ID_NET.tab;
for (const node of document.querySelectorAll('a[data-id-site]')) node.href = ID_NET.site;
for (const node of document.querySelectorAll('[data-testnet-only]')) node.hidden = !ID_NET.testnet;
document.title = 'CAWGRAM｜42GRAM（' + ID_NET.label + '）と QL1 の CAW を見る';
const QL1 = root.dataset.ql1;
const $ = (id) => document.getElementById(id);
const feed = $('feed');
const moreBtn = $('more-btn');
const PAGE = 30;

// Each name's CAW NAME NFT picture comes from the reader of its chain (the 42 Indexer's cards,
// the QL1 reader's cards), next to where each reads its records.
const CARDS = { ID: new URL('cards', ID_STATE).href, QL1: QL1 + 'cards' };
const CARD_PARAM = { ID: 'accounts', QL1: 'ids' };

const state = {
  id: null, idError: null,
  cards: new Map(), // card key -> picture, or null (asked: none to show)
  ql1: { items: [], next: null, done: false, error: null, status: null },
  route: { view: 'home', tab: 'all' },
  token: 0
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

async function getJson(url) {
  const res = await fetch(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!res.ok) { const e = new Error('HTTP ' + res.status); e.status = res.status; throw e; }
  return res.json();
}
const ql1 = (path) => getJson(QL1 + path);

// ---------- loading ----------
async function loadId() {
  try { state.id = idModel(await getJson(ID_STATE), { chainId: ID_NET.chainId }); state.idError = null; }
  catch { state.idError = ID_NET.label + ' の記録を読み込めませんでした。'; }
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
  } catch { state.ql1.error = 'QL1 の記録を読み込めませんでした。'; state.ql1.done = true; }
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
  box.title = (author?.chain === 'QL1' ? 'CawName' : 'CAW NAME') + ' の NFT の絵';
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
      let found = new Map();
      try {
        found = acceptCards(request, await getJson(CARDS[request.chain] + '?' + new URLSearchParams({ [CARD_PARAM[request.chain]]: request.values.join(',') })));
      } catch { // not now: asked again on the next drawing
        for (const v of request.values) state.cards.delete(request.chain + ':' + v);
        return;
      }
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
  for (const part of linkParts(text)) p.append(part.url ? link(part.url, 'post-link', part.url, true) : document.createTextNode(part.text));
  return p;
}
function count(name, label, n) {
  const span = el('span', 'act cg-count');
  span.append(icon(name), el('span', 'label', label));
  if (n) span.append(el('span', 'count', String(n)));
  span.setAttribute('aria-label', label + ' ' + (n || 0));
  return span;
}
function badge(chain) {
  const b = el('span', 'cg-chain cg-chain-' + chain.toLowerCase(), chain === 'ID' ? ID_NET.badge : chain);
  b.title = chain === 'ID' ? ID_NET.label + ' の投稿' : 'QL1 の投稿';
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
    ctx.append(icon('recaw'), el('span', '', handle(item.author) + ' がReCAWしました'));
    article.append(ctx);
  }
  article.append(tile(post.author));
  const main = el('div', 'post-main');
  const head = el('div', 'post-head');
  const href = nameHref(post.author);
  head.append(href ? link(href, 'post-name', handle(post.author)) : el('span', 'post-name', handle(post.author)), badge(post.chain));
  const time = el('span', 'post-time', relativeTime(post.time) + (post.edited ? '（編集済み）' : ''));
  time.title = 'チェーンに記録された日時：' + new Date(post.time * 1000).toLocaleString('ja-JP');
  head.append(time);
  main.append(head);
  if (post.parentKey) {
    const ref = el('p', 'reply-ref');
    ref.append(link(parentHref(post.parentKey), '', post.kind === 'quote' ? '引用元の投稿' : '返信先の投稿'));
    main.append(ref);
  } else if (post.kind === 'reply' || post.kind === 'quote') {
    main.append(el('p', 'reply-ref', post.kind === 'quote' ? '引用（元の投稿は見つかりません）' : '返信（元の投稿は見つかりません）'));
  }
  main.append(textWithLinks(post.text));
  if (post.media) main.append(el('p', 'cg-note', '画像 ' + post.media + ' 枚（この画面では表示しません）'));
  const actions = el('div', 'post-actions');
  actions.append(count('reply', '返信', post.counts.replies), count('like', 'いいね', post.counts.likes), count('recaw', 'ReCAW', post.counts.recaws));
  if (post.tx) {
    const rec = link((post.chain === 'ID' ? ID_NET.explorer : EXPLORERS[post.chain]) + '/tx/' + post.tx, 'act act-text act-quiet', '記録', true);
    rec.title = 'チェーンの記録を開く';
    actions.append(rec);
  }
  main.append(actions);
  article.append(main);
  return article;
}
function showItems(items, emptyText) {
  feed.replaceChildren(...items.map((x) => card(x)));
  if (!items.length) feed.append(el('p', 'empty', emptyText));
}
function sourcesLine(extra = '') {
  const parts = [];
  if (state.idError) parts.push(state.idError);
  else if (state.id) parts.push(ID_NET.label + '：ブロック #' + (state.id.asOfBlock ?? '—').toLocaleString('ja-JP') + ' まで');
  if (state.ql1.error) parts.push(state.ql1.error);
  const s = state.ql1.status;
  if (s && s.cursor) {
    const ago = s.updatedAt ? relativeTime(Math.floor(s.updatedAt / 1000)) : '';
    parts.push('QL1：ブロック #' + Number(s.cursor).toLocaleString('ja-JP') + ' まで' + (ago ? '（' + (ago === 'たった今' ? 'たった今' : ago + 'に') + '更新）' : '') +
      (s.status === 'HALTED' ? '・読み取りを止めています' : s.head && s.head - s.cursor > 100 ? '・追いついている途中です' : ''));
  }
  const line = $('sources');
  line.textContent = parts.join('　') + (extra ? '　' + extra : '');
  line.classList.toggle('error', Boolean(state.idError || state.ql1.error));
}
function setView(view, title) {
  $('main').dataset.view = view;
  $('view-title').textContent = title;
  $('home-tabs').hidden = view !== 'home';
  $('search-form').hidden = view !== 'search';
  for (const a of document.querySelectorAll('.rail-link[data-nav]')) {
    const on = a.dataset.nav === view;
    a.classList.toggle('current', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

// ---------- views ----------
function renderHome() {
  const tab = state.route.tab;
  setView('home', 'ホーム');
  for (const a of document.querySelectorAll('#home-tabs [data-tab]')) {
    const on = a.dataset.tab === tab;
    a.classList.toggle('selected', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  $('view-top').replaceChildren();
  const { items, more } = mergeTimeline({ id: state.id?.items || [], ql1: state.ql1.items, ql1More: !state.ql1.done, tab });
  showItems(items, 'まだ投稿がありません。');
  moreBtn.hidden = !more;
  sourcesLine();
}
async function renderPost(chain, id) {
  setView('post', '投稿');
  moreBtn.hidden = true;
  $('view-top').replaceChildren(link('#/', 'text-link', '← ホームへ'));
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
  if (!post) { feed.replaceChildren(el('p', 'empty', 'この投稿は見つかりませんでした。')); sourcesLine(); return; }
  feed.replaceChildren(card(post, { focus: true }));
  if (replies.length) {
    feed.append(el('h2', 'cg-section', '返信（' + replies.length + '）'));
    for (const r of replies) feed.append(card(r));
  }
  sourcesLine();
}
async function renderName(name, chain) {
  setView('name', handle({ chain, name }));
  moreBtn.hidden = true;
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
  if (!info) {
    $('view-top').replaceChildren(link('#/', 'text-link', '← ホームへ'));
    feed.replaceChildren(el('p', 'empty', 'この CAW NAME は見つかりませんでした。'));
    sourcesLine();
    return;
  }
  const head = el('div', 'profile-top');
  head.append(iconBox({ chain, name, id: info.id, ref: info.ref }, 'tile tile-large'));
  const who = el('div');
  who.append(el('h2', 'profile-name', handle({ chain, name })),
    el('p', 'muted', (chain === 'ID' ? 'CAW NAME' : 'CawName') + ' #' + info.id + '　' + (chain === 'ID' ? ID_NET.label : 'QL1')));
  head.append(who);
  const stats = el('p', 'follow-summary');
  stats.append(el('span', 'follow-count'), el('span', 'follow-count'), el('span', 'follow-count'));
  stats.children[0].append(el('b', '', String(info.posts)), document.createTextNode(' 投稿'));
  stats.children[1].append(el('b', '', String(info.following)), document.createTextNode(' フォロー中'));
  stats.children[2].append(el('b', '', String(info.followers)), document.createTextNode(' フォロワー'));
  top.append(head, stats);
  $('view-top').replaceChildren(link('#/', 'text-link', '← ホームへ'), top);
  showItems(items, 'まだ投稿がありません。');
  sourcesLine(chain === 'QL1' && items.length >= 50 ? '新しい 50 件を表示しています。' : '');
}
async function renderSearch(query) {
  setView('search', '検索');
  moreBtn.hidden = true;
  $('view-top').replaceChildren();
  $('search-input').value = query;
  if (!query.trim()) { feed.replaceChildren(el('p', 'empty', '本文や CAW NAME を入れて探せます。\n' + ID_NET.label + ' と QL1 の両方から探します。')); sourcesLine(); return; }
  const fromId = state.id ? state.id.search(query) : [];
  let fromQl1 = [];
  try { fromQl1 = ql1Items((await ql1('search?' + new URLSearchParams({ q: query, limit: '50' }))).items); } catch { /* shown in the line below */ }
  showItems(sortItems([...fromId, ...fromQl1]), '見つかりませんでした。');
  sourcesLine();
}

// ---------- routes ----------
function parse(hash) {
  if (!hash.startsWith('#/')) return { view: 'home', tab: state.route.tab || 'all' };
  const [path, query = ''] = hash.slice(2).split('?');
  const parts = path.split('/').filter(Boolean);
  const q = new URLSearchParams(query);
  try {
    if (!parts.length) return { view: 'home', tab: ['ID', 'QL1'].includes(q.get('tab')) ? q.get('tab') : 'all' };
    if (parts[0] === 'search' && parts.length === 1) return { view: 'search', query: (q.get('q') || '').slice(0, 100) };
    if (parts[0] === 'post' && parts.length === 3 && ['ID', 'QL1'].includes(parts[1])) return { view: 'post', chain: parts[1], id: decodeURIComponent(parts[2]) };
    if (parts[0] === 'u' && parts.length === 2) { const n = parseNameRoute(decodeURIComponent(parts[1])); if (n) return { view: 'name', ...n }; }
  } catch { /* a broken address goes home */ }
  return { view: 'home', tab: 'all' };
}
async function route() {
  const token = ++state.token;
  state.route = parse(location.hash);
  const r = state.route;
  const draw = async () => {
    if (r.view === 'post') await renderPost(r.chain, r.id);
    else if (r.view === 'name') await renderName(r.name, r.chain);
    else if (r.view === 'search') await renderSearch(r.query);
    else renderHome();
  };
  if (token === state.token) await draw();
  if (location.hash && !location.hash.startsWith('#/')) return; // an in-page anchor (#about)
  window.scrollTo({ top: 0 });
}

async function reload() {
  $('refresh-btn').disabled = true;
  $('sources').textContent = '読み込んでいます…';
  await Promise.all([loadId(), loadQl1Status(), loadQl1Page(true)]);
  $('refresh-btn').disabled = false;
  await route();
}
moreBtn.addEventListener('click', async () => {
  moreBtn.disabled = true;
  await loadQl1Page();
  moreBtn.disabled = false;
  if (state.route.view === 'home') renderHome();
});
$('refresh-btn').addEventListener('click', reload);
$('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  location.hash = '#/search?' + new URLSearchParams({ q: $('search-input').value.trim() });
});
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#/') || !location.hash) route(); });
decorateNav();
reload();
