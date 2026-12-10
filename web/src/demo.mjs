// SPDX-License-Identifier: AGPL-3.0-or-later
import './public.css';
import './theme.mjs';
import { createDemoStore, validateDemoContent, validateDemoText, STORAGE_KEY } from './demo-store.mjs';
import { MAX_IMAGES, checkImage, prepareImage } from './media.mjs';
import { clearImages, imageUrl, putImage } from './demo-media.mjs';
import { createDemoSocial, SOCIAL_KEY } from './demo-social.mjs';
import { closeOnOutsideTap } from './dialog-dismiss.mjs';
import { createProfileStore } from './profile-store.mjs';
import { createReplyBox, createSentNotice, flashCard } from './inline-reply.mjs';
import { icon } from './icons.mjs';
import { parseRoute, routeHref } from './router.mjs';
import { matchesSearch, searchTerms } from './search.mjs';
import { captureTimelineAnchor, decorateNav, markNav, restoreTimelineAnchor } from './shell.mjs';
import { emptyFollowText, followSummary, followTabs } from './follow-list.mjs';
import { createLoginView, createMintView } from './name-views.mjs';
import { createComposeDialog } from './compose-dialog.mjs';
import { createCropDialog } from './crop-dialog.mjs';
import { createFoldStore, threadClasses, threadItems, threadLines, threadToggle } from './threads.mjs';
import { conversationEntries, makeCardOpenable, postPageHead } from './conversation.mjs';

// Reply trees folded with 「返信を隠す」, remembered in this browser.
const folds = createFoldStore('idgram.demo.folded.v1');

// Profiles belong to the SNS layer (IDGRAM), not to the on-chain protocol.
const profileStore = createProfileStore({
  storage: {
    getItem: key => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
    removeItem: key => window.localStorage.removeItem(key)
  }
});
const DEMO_ACCOUNT = 'demo-self';
let profile = profileStore.load(DEMO_ACCOUNT);
const ownName = () => profile?.name || 'あなた';
const $ = id => document.getElementById(id);
const node = (tag, className, text) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
// No wallet, RPC, Indexer, credentials, signing or network API in this entry.
const storage = { getItem: key => window.localStorage.getItem(key), setItem: (key, value) => window.localStorage.setItem(key, value) };
const store = createDemoStore({ storage });
const social = createDemoSocial({ storage });
async function safelyChange(action) {
  if (!navigator.locks?.request) throw new Error('このブラウザーでは安全な同時編集に対応していません。別のブラウザーでお試しください。');
  return navigator.locks.request(STORAGE_KEY, { mode: 'exclusive' }, () => {
    store.assertUnchanged();
    social.assertUnchanged();
    return action();
  });
}
const samples = [
  { id: 'sample-welcome', author: 'iidam', handle: '@idgram', name: '42GRAM', initial: 'id', bio: '42GRAM の公式アカウント（見本）。', text: 'ようこそ、42GRAMへ。\nまだ小さなテスト版ですが、ここから一緒に育てていきましょう。まずは、あなたのひとことを。', tone: 'green' },
  { id: 'sample-idea', author: 'sora', handle: '@sora', name: 'ソラ', initial: 'S', bio: '新しいSNSを試すのが好き（見本のアカウント）。', text: '自分のアカウントを、自分で持てる。\nそんなこれからのSNSに、少しわくわくしています。', tone: 'orange' },
  { id: 'sample-start', author: 'haru', handle: '@haru', name: 'ハル', initial: 'H', bio: '散歩と写真（見本のアカウント）。', text: '散歩の途中で、いつもと違う道へ。\n小さな発見も、ここに残していけたらいいな。', tone: 'blue' }
];
let filter = 'all', editId = null, draftMedia = [], pendingAction = null;
// Which page is shown: ホーム, an account page, 検索 or 通知 (hash routes).
const ME = 'me';
let route = parseRoute(location.hash);
// Inline reply box: the timeline item it opened under (a post and a reCAW of
// it are separate items), the post it answers, and what has been typed.
let replyKey = null, replyTarget = null, replyDraft = '', replyMedia = [], replyMediaBusy = false, focusReply = false, lastSent = null;
const itemKey = item => (item.type === 'recaw' ? 'recaw:' : 'post:') + item.post.id;
const formatSize = bytes => bytes >= 1024 ? (bytes / 1024).toFixed(1) + ' KB' : bytes + ' B';
function tell(message, error = false) {
  $('activity-status').textContent = message;
  $('activity-status').classList.toggle('error', error);
}
function persistenceMessage() {
  const saved = store.persistence() === 'saved';
  $('composer-note').textContent = saved ? '保存先：このブラウザー' :
    'このブラウザーに保存できません。再読み込みすると投稿が消える場合があります。';
  $('composer-note').classList.toggle('error', !saved);
  return saved;
}
function composer() {
  const text = $('post-text').value;
  $('char-count').textContent = [...text].length + ' / 420';
  let valid = true;
  try { validateDemoContent(text, draftMedia); } catch { valid = false; }
  $('publish-btn').disabled = !valid || mediaBusy;
  $('char-count').classList.toggle('error', [...text].length > 420);
  $('publish-btn').textContent = editId ? '保存する' : '投稿する';
  $('edit-hint').hidden = !editId;
  const list = $('media-list');
  list.replaceChildren();
  draftMedia.forEach((entry, index) => {
    const item = node('li', 'media-thumb');
    const img = node('img');
    img.alt = '添付する画像 ' + (index + 1);
    img.dataset.cid = entry.cid;
    const remove = button('×', 'thumb-remove', () => { draftMedia.splice(index, 1); composer(); });
    remove.setAttribute('aria-label', '画像 ' + (index + 1) + ' を外す');
    item.append(img, remove);
    list.append(item);
  });
  $('media-toggle').disabled = draftMedia.length >= MAX_IMAGES || mediaBusy;
  hydrateImages(list);
}
/** Fill <img data-cid> with the image saved in this browser, or a note when it is missing. */
function hydrateImages(root) {
  for (const img of root.querySelectorAll('img[data-cid]:not([src])')) {
    imageUrl(img.dataset.cid).then((url) => {
      if (url) { img.src = url; return; }
      img.replaceWith(node('span', 'media-missing', 'この画像はこのブラウザーにありません'));
    });
  }
}
let mediaBusy = false;
/** Add picked / dropped / pasted photos: check them, compute their CIDs, keep them in this browser. */
async function addImages(files) {
  const list = [...files].filter(Boolean);
  if (!list.length) return;
  const room = MAX_IMAGES - draftMedia.length;
  if (room <= 0) { tell('画像は4枚までです。', true); return; }
  mediaBusy = true; composer();
  try {
    for (const file of list.slice(0, room)) {
      const image = await prepareImage(file);
      if (draftMedia.some((entry) => entry.cid === image.cid)) continue;
      await putImage(image.cid, image.bytes, image.mime);
      draftMedia.push({ cid: image.cid, mime: image.mime, sizeBytes: image.sizeBytes });
    }
    tell(list.length > room ? '画像は4枚までです。最初の ' + room + ' 枚を追加しました。' : '画像を追加しました。', list.length > room);
  } catch (error) {
    tell(error.message, true);
  } finally {
    mediaBusy = false; composer();
  }
}
function cancelEdit() { editId = null; draftMedia = []; $('post-text').value = ''; composer(); }
function closeReply() { replyKey = null; replyTarget = null; replyDraft = ''; replyMedia = []; }
/**
 * 「返信」 opens a reply box right under the card that was pressed (a reCAW
 * card included), so the page never jumps; pressing it again closes it.
 */
function toggleReply(post, key) {
  if (replyKey === key) { closeReply(); render(); return; }
  replyKey = key; replyTarget = post.id; replyDraft = ''; replyMedia = []; focusReply = true;
  render();
}
/** Photos for the open reply: checked, kept in this browser like post photos. */
async function addReplyImages(files) {
  const room = MAX_IMAGES - replyMedia.length;
  if (room <= 0) { tell('画像は4枚までです。', true); return; }
  replyMediaBusy = true; render();
  try {
    for (const file of files.slice(0, room)) {
      const image = await prepareImage(file);
      if (replyMedia.some((entry) => entry.cid === image.cid)) continue;
      await putImage(image.cid, image.bytes, image.mime);
      replyMedia.push({ cid: image.cid, mime: image.mime, sizeBytes: image.sizeBytes });
    }
    tell(files.length > room ? '画像は4枚までです。最初の ' + room + ' 枚を返信に付けました。' : '返信に画像を付けました。', files.length > room);
  } catch (error) {
    tell(error.message, true);
  } finally {
    replyMediaBusy = false; focusReply = true; render();
  }
}
function sendReply(parent, text, key) {
  folds.open(parent.id); // show the new reply even if that thread was folded
  return safelyChange(() => {
    const media = replyMedia.map((entry) => ({ ...entry }));
    store.create(text, parent.id, media);
    const created = store.list().find(entry => entry.replyTo === parent.id && entry.text === text &&
      (entry.media || []).length === media.length);
    closeReply();
    lastSent = { key, id: created?.id };
    render();
    tell(store.persistence() === 'saved' ? '返信しました（このブラウザーに保存）。' :
      '画面に反映しましたが、ブラウザーへの保存に失敗しました。再読み込みで失われます。', store.persistence() !== 'saved');
  }).catch(error => tell(error.message, true));
}
const cardWith = (field, value) => [...document.querySelectorAll('#feed article.post-card')]
  .find(entry => entry.dataset[field] === value);
function button(text, className, action) {
  const b = node('button', className, text); b.type = 'button'; b.addEventListener('click', action); return b;
}
function confirmAction(title, description, label, action) {
  $('dialog-title').textContent = title;
  $('dialog-description').textContent = description;
  $('confirm-action').textContent = label;
  pendingAction = action;
  $('confirm-dialog').returnValue = 'cancel';
  $('confirm-dialog').showModal();
}
/**
 * Timeline items for the home tabs:
 *   すべて       your posts and ReCAWs (newest first), then the sample accounts
 *   フォロー中   only posts by the accounts you follow
 *   自分の投稿   only your posts and ReCAWs
 */
function timelineItems(own, byId) {
  if (filter === 'following') {
    return samples.filter(sample => social.follows(sample.author)).map(post => ({ type: 'post', post }));
  }
  const mine = [
    ...own.map(post => ({ type: 'post', post, at: post.createdAt })),
    ...social.recaws().flatMap(entry => byId.has(entry.id) ?
      [{ type: 'recaw', post: byId.get(entry.id), at: entry.at }] : [])
  ].sort((a, b) => b.at - a.at);
  return filter === 'all' ? [...mine, ...samples.map(post => ({ type: 'post', post }))] : mine;
}
const FILTER_NOTES = {
  all: 'すべての投稿（あなたと見本アカウント）',
  following: 'フォローしているアカウントの投稿',
  mine: 'あなたの投稿と ReCAW'
};
function socialChange(action) {
  return safelyChange(() => {
    const message = action();
    render();
    tell(social.persistence() === 'saved' ? message :
      '画面に反映しましたが、ブラウザーへの保存に失敗しました。再読み込みで失われます。', social.persistence() !== 'saved');
  }).catch(error => tell(error.message, true));
}
const initialOf = name => [...(name || 'あ')][0];
const shortTime = at => new Date(at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
/** A timeline action: icon, label, optional count. */
function act(name, label, { count = 0, filled = false, active = false, onClick }) {
  const b = node('button', 'act' + (active ? ' active' : ''));
  b.type = 'button';
  b.append(icon(name, { filled }), node('span', 'label', label));
  if (count) b.append(node('span', 'count', String(count)));
  b.setAttribute('aria-label', label + (count ? ' ' + count : ''));
  b.addEventListener('click', onClick);
  return b;
}
/** Your tile: the photo you chose as your icon (kept in this browser), or your initial. */
function fillOwnTile(tile, cid = profile?.avatarCid) {
  tile.textContent = initialOf(profile?.name);
  tile.dataset.avatar = cid || '';
  if (!cid) return tile;
  imageUrl(cid).then((url) => {
    // Missing in this browser, or the tile was redrawn with another icon meanwhile.
    if (!url || tile.dataset.avatar !== cid) return;
    const img = node('img');
    img.alt = '';
    img.src = url;
    tile.replaceChildren(img);
  });
  return tile;
}
/** The tile of a demo account: your photo / initial, or the sample's colour and letter. */
function accountTile(account, className = 'tile') {
  if (account.self) return fillOwnTile(node('span', className));
  return node('span', className + (account.tone ? ' tone-' + account.tone : ''), account.initial);
}
/** A link to an account page (the tile is hidden from screen readers; the name carries it). */
function accountLink(className, id, text, decorative = false) {
  const link = node('a', className, text);
  link.href = routeHref('account', id);
  if (decorative) { link.setAttribute('aria-hidden', 'true'); link.tabIndex = -1; }
  return link;
}
/** Accounts in the demo: yours ("me") and the fictional sample accounts. */
function demoAccounts() {
  const sampleAccounts = samples.map(sample => ({
    id: sample.author, name: sample.name, handle: sample.handle, initial: sample.initial,
    tone: sample.tone, bio: sample.bio, self: false
  }));
  return [{ id: ME, name: ownName(), handle: 'このブラウザー', initial: initialOf(profile?.name),
    tone: null, bio: profile?.bio || '', self: true }, ...sampleAccounts];
}
// Whether this tab has moved between pages, so 「← 戻る」 can go back.
let navigated = false;
const openPost = (id) => { location.hash = routeHref('post', id); };
function renderItems(items, byId, replyCounts, preset = null) {
  const feed = $('feed');
  let replyBox = null;
  feed.replaceChildren();
  // Home: replies hang under the post they answer (a tree); a post's page
  // brings its own entries; other pages stay flat.
  const entries = preset || (route.view === 'home' ? threadItems(items, { idOf: p => p.id, parentOf: p => p.replyTo || null, collapsed: folds.ids() }) :
    items.map(item => ({ item, depth: 0 })));
  for (const entry of entries) {
    const item = entry.item;
    const post = item.post;
    const sample = post.id.startsWith('sample-');
    const card = node('article', 'post-card' + (post.replyTo && item.type === 'post' ? ' reply' : ''));
    card.classList.add(...threadClasses(entry));
    card.append(...threadLines(entry));
    // Tap a post to open its page (the post you are on is not a link).
    if (entry.focus) card.classList.add('post-focus');
    else makeCardOpenable(card, () => openPost(post.id));
    card.dataset.postId = post.id;
    const key = itemKey(item);
    card.dataset.itemKey = key;
    if (item.type === 'recaw') {
      const context = node('p', 'post-context recaw-ref');
      context.append(icon('recaw'), node('span', '', ownName() + 'がReCAWしました'));
      card.append(context);
    }
    const author = sample ? post.author : ME;
    const tileLink = accountLink('tile' + (sample ? ' tone-' + post.tone : ''), author, sample ? post.initial : initialOf(profile?.name), true);
    if (!sample) fillOwnTile(tileLink);
    card.append(tileLink);
    const main = node('div', 'post-main');
    const head = node('div', 'post-head');
    head.append(accountLink('post-name', author, sample ? post.name : ownName()),
      node('span', 'post-handle', sample ? post.handle : 'このブラウザー'));
    if (sample) head.append(node('span', 'post-tag', '見本'));
    else {
      const time = node('a', 'post-time', shortTime(post.createdAt) + (post.edited ? '（編集済み）' : ''));
      time.href = routeHref('post', post.id);
      time.setAttribute('aria-label', 'この投稿のページを開く（' + shortTime(post.createdAt) + '）');
      head.append(time);
    }
    main.append(head);
    if (post.replyTo) {
      const parent = byId.get(post.replyTo);
      const parentName = parent && (parent.id.startsWith('sample-') ? parent.name : ownName());
      // In a tree the post answered is right above, so its name is enough.
      main.append(node('p', 'reply-ref', !parent ? '削除された投稿への返信' :
        entry.depth || entry.focus ? '返信先：' + parentName :
        parentName + ' さんへの返信「' + [...parent.text].slice(0, 40).join('') + ([...parent.text].length > 40 ? '…' : '') + '」'));
    }
    if (post.text) main.append(node('p', 'post-text', post.text));
    if (post.media?.length) {
      const mediaBox = node('div', 'post-media count-' + post.media.length);
      post.media.forEach((entry, index) => {
        const frame = node('a', 'media-frame');
        frame.target = '_blank';
        frame.rel = 'noopener';
        frame.setAttribute('aria-label', '画像 ' + (index + 1) + ' を大きく表示');
        const img = node('img');
        img.alt = '';
        img.loading = 'lazy';
        img.dataset.cid = entry.cid;
        img.addEventListener('load', () => { frame.href = img.src; }, { once: true });
        frame.append(img);
        mediaBox.append(frame);
      });
      main.append(mediaBox);
    }
    const actions = node('div', 'post-actions');
    const replyOpenHere = replyKey === key && !replyBox;
    const reply = act('reply', '返信', { count: replyCounts.get(post.id) || 0, active: replyOpenHere, onClick: () => toggleReply(post, key) });
    reply.setAttribute('aria-expanded', String(replyOpenHere));
    // caw.is LIKE / RECAW / FOLLOW, kept only in this browser.
    const liked = social.liked(post.id);
    const like = act('like', liked ? 'いいね済み' : 'いいね', { filled: liked, active: liked,
      onClick: () => socialChange(() => social.toggleLike(post.id) ? 'いいねしました。' : 'いいねを取り消しました。') });
    like.setAttribute('aria-pressed', String(liked));
    const recawed = social.recawed(post.id);
    // Pressing 「ReCAW済み」 withdraws the reCAW (IDGRAM extension).
    const recaw = act('recaw', recawed ? 'ReCAW済み' : 'ReCAW', { active: recawed,
      onClick: () => socialChange(() => {
        if (recawed) { social.unrecaw(post.id); return 'ReCAWを取り消しました。'; }
        social.recaw(post.id); return 'ReCAWしました。';
      }) });
    recaw.setAttribute('aria-pressed', String(recawed));
    actions.append(reply, like, recaw);
    if (sample) {
      const following = social.follows(post.author);
      const follow = act(following ? 'following' : 'follow', following ? 'フォロー中' : 'フォロー', { active: following,
        onClick: () => socialChange(() => social.toggleFollow(post.author) ?
          post.name + 'さんをフォローしました。' : post.name + 'さんのフォローを解除しました。') });
      follow.setAttribute('aria-pressed', String(following));
      actions.append(follow);
    }
    if (!sample && item.type === 'post') {
      const edit = button('編集', 'act act-text act-quiet', () => {
        editId = post.id; draftMedia = (post.media || []).map(entry => ({ ...entry }));
        $('post-text').value = post.text; composer(); $('post-text').focus();
        $('compose-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
        tell('投稿を編集しています。');
      });
      const remove = button('削除', 'act act-text', () => confirmAction('この投稿を削除しますか？', 'このブラウザーに保存した投稿を削除します。元に戻せません。', '削除する', () => safelyChange(() => {
        store.remove(post.id); social.forgetPost(post.id); if (editId === post.id) cancelEdit(); if (replyTarget === post.id) closeReply(); render(); persistenceMessage();
        tell(store.persistence() === 'saved' ? '投稿を削除しました。' : '画面からは消しましたが、保存に失敗しました。再読み込みすると戻る場合があります。'); $('post-text').focus();
      })));
      actions.append(edit, remove);
    }
    main.append(actions);
    if (entry.replyTotal) {
      main.append(threadToggle(entry, () => {
        folds.toggle(post.id);
        render();
        cardWith('itemKey', key)?.querySelector('.thread-toggle')?.focus({ preventScroll: true });
      }));
    }
    card.append(main);
    if (replyOpenHere) {
      replyBox = createReplyBox({
        parentName: sample ? post.name : ownName(),
        draft: replyDraft,
        submitLabel: '返信する',
        isValid: (text, media) => { try { validateDemoContent(text, media); return true; } catch { return false; } },
        media: replyMedia,
        mediaBusy: replyMediaBusy,
        onAddFiles: files => addReplyImages(files),
        onRemoveMedia: index => { replyMedia.splice(index, 1); focusReply = true; render(); },
        showThumb: (img, entry) => { imageUrl(entry.cid).then(url => { if (url) img.src = url; }); },
        onInput: text => { replyDraft = text; },
        onSubmit: text => sendReply(post, text, key),
        onCancel: () => { closeReply(); render(); }
      });
      card.append(replyBox.element);
    }
    feed.append(card);
  }
  hydrateImages(feed);
  restoreTimelineAnchor(anchor, viewKey());
  anchor = null;
  if (focusReply && replyBox) replyBox.focus();
  focusReply = false;
  if (lastSent) {
    const sent = lastSent; lastSent = null;
    cardWith('itemKey', sent.key)?.append(createSentNotice({ onShow: () => flashCard(cardWith('postId', sent.id)) }));
  }
}
function accountHeader(account) {
  const head = node('section', 'account-head');
  head.setAttribute('aria-label', account.name + ' のプロフィール');
  const top = node('div', 'account-top');
  top.append(accountTile(account, 'tile tile-xl'));
  const actions = node('div', 'account-actions');
  if (account.self) {
    actions.append(button('プロフィールを編集', 'outline-chip', () => {
      $('profile-edit-btn').click();
      $('profile-name').scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('profile-name').focus({ preventScroll: true });
    }));
  } else {
    const following = social.follows(account.id);
    const follow = button(following ? 'フォロー中' : 'フォローする', following ? 'outline-chip' : 'post-button',
      () => socialChange(() => social.toggleFollow(account.id) ?
        account.name + 'さんをフォローしました。' : account.name + 'さんのフォローを解除しました。'));
    follow.setAttribute('aria-pressed', String(following));
    actions.append(follow);
  }
  top.append(actions);
  head.append(top, node('h2', 'account-name', account.name), node('p', 'account-handle', account.handle));
  if (account.bio) head.append(node('p', 'account-bio', account.bio));
  const lists = followListsOf(account);
  head.append(followSummary({ id: account.id, following: lists.following.length, followers: lists.followers.length }));
  if (!account.self) head.append(node('p', 'muted small', '見本のアカウントです。投稿は固定で、いいねやフォローはこのブラウザーにだけ保存されます。'));
  return head;
}
let searchTimer = null;
function searchBox(query) {
  const form = node('form', 'search-box');
  form.setAttribute('role', 'search');
  const label = node('label', 'sr-only', '投稿とアカウントを検索');
  label.htmlFor = 'search-input';
  const input = node('input');
  input.id = 'search-input';
  input.type = 'search';
  input.placeholder = '投稿・名前・@ハンドルを検索';
  input.autocomplete = 'off';
  input.value = query;
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      history.replaceState(null, '', routeHref('search', input.value.trim()));
      route = parseRoute(location.hash);
      render();
    }, 200);
  });
  form.addEventListener('submit', event => event.preventDefault());
  form.prepend(icon('search'));
  form.append(label, input);
  return form;
}
/**
 * Follow lists in the demo: you follow sample accounts; a sample account's only
 * possible follower is you (the samples themselves follow no one).
 */
function followListsOf(account) {
  const accounts = demoAccounts();
  if (account.self) {
    return { following: social.followed().flatMap(id => accounts.filter(entry => entry.id === id)), followers: [] };
  }
  return { following: [], followers: social.follows(account.id) ? accounts.filter(entry => entry.self) : [] };
}
function followRow(account) {
  const row = node('div', 'account-row follow-row');
  const link = node('a', 'follow-row-link');
  link.href = routeHref('account', account.id);
  const text = node('span', 'account-row-text');
  const line = node('span', 'follow-row-line');
  line.append(node('span', 'post-handle', account.handle));
  text.append(node('span', 'post-name', account.name), line);
  if (account.bio) text.append(node('span', 'account-row-bio', account.bio));
  link.append(accountTile(account), text);
  row.append(link);
  if (!account.self) {
    const following = social.follows(account.id);
    const follow = button(following ? 'フォロー中' : 'フォローする', (following ? 'outline-chip' : 'post-button') + ' small-chip',
      () => socialChange(() => social.toggleFollow(account.id) ?
        account.name + 'さんをフォローしました。' : account.name + 'さんのフォローを解除しました。'));
    follow.setAttribute('aria-pressed', String(following));
    follow.setAttribute('aria-label', (following ? 'フォロー中: ' : 'フォローする: ') + account.name);
    row.append(follow);
  }
  return row;
}
function accountRow(account) {
  const row = node('a', 'account-row');
  row.href = routeHref('account', account.id);
  row.append(accountTile(account));
  const text = node('span', 'account-row-text');
  text.append(node('span', 'post-name', account.name), node('span', 'post-handle', account.handle));
  row.append(text);
  return row;
}
let topKey = null, demoMintView = null;
let anchor = null;
const viewKey = () => JSON.stringify(route) + '|' + filter;
function render() {
  // Where the timeline is on screen now, to keep it there after the redraw.
  anchor = captureTimelineAnchor(viewKey());
  const own = store.list();
  const byId = new Map([...own, ...samples].map(post => [post.id, post]));
  const replyCounts = new Map();
  for (const post of own) if (post.replyTo) replyCounts.set(post.replyTo, (replyCounts.get(post.replyTo) || 0) + 1);
  const view = route.view;
  $('main').dataset.view = view;
  $('home-top').hidden = view !== 'home';
  $('home-filters').hidden = view !== 'home';
  $('filter-note').hidden = view !== 'home';
  markNav(route, ME);
  const top = $('view-top');
  let items = [], empty = '';
  if (view === 'home') {
    $('view-title').textContent = 'ホーム';
    top.replaceChildren(); topKey = null;
    items = timelineItems(own, byId);
    empty = filter === 'following' ? 'まだ誰もフォローしていません。\n見本の投稿の「フォロー」から試せます。' :
      'まだ投稿がありません。\n上の欄から、最初のひとことをどうぞ。';
    $('filter-note').textContent = FILTER_NOTES[filter] + '・' + items.length + ' 件';
  } else if (view === 'account') {
    const account = demoAccounts().find(entry => entry.id === route.id);
    $('view-title').textContent = account ? account.name : 'アカウント';
    top.replaceChildren(); topKey = null;
    if (!account) {
      top.append(node('p', 'empty', 'このアカウントは見つかりませんでした。'));
    } else {
      top.append(accountHeader(account));
      items = account.self ? timelineItems(own, byId).filter(item => !item.post.id.startsWith('sample-') || item.type === 'recaw') :
        samples.filter(sample => sample.author === account.id).map(post => ({ type: 'post', post }));
      empty = 'まだ投稿がありません。';
    }
  } else if (view === 'mint' || view === 'login') {
    // Previews only: the public demo has no wallet, so nothing is minted or switched.
    $('view-title').textContent = view === 'mint' ? 'CAW NAME をミント' : 'CAW NAME でログイン';
    top.replaceChildren(); topKey = null;
    $('feed').replaceChildren();
    $('post-count').textContent = '';
    if (view === 'mint') {
      demoMintView ??= createMintView({ adapter: {
        demo: true, label: 'ID',
        // Only the sample accounts' names are known to be taken here.
        availability: async (name) => samples.some((sample) => sample.handle === '@' + name) ? 'taken' : 'unknown',
        balance: async () => null
      } });
      top.append(demoMintView.element);
    } else {
      const me = demoAccounts().find((entry) => entry.self);
      top.append(createLoginView({ accounts: [{ tokenId: null, handle: me.name, name: 'このブラウザーのデモアカウント',
        active: true, tile: accountTile(me) }], adapter: { demo: true } }));
    }
    finishRender();
    return;
  } else if (view === 'follows') {
    const account = demoAccounts().find(entry => entry.id === route.id);
    $('view-title').textContent = account ? account.name : 'アカウント';
    top.replaceChildren(); topKey = null;
    $('feed').replaceChildren();
    $('post-count').textContent = '';
    if (!account) {
      $('feed').append(node('p', 'empty', 'このアカウントは見つかりませんでした。'));
    } else {
      top.append(followTabs({ id: account.id, list: route.list, name: account.name }));
      const accounts = followListsOf(account)[route.list];
      const list = node('div', 'follow-list');
      list.setAttribute('aria-label', route.list === 'following' ? 'フォロー中のアカウント' : 'フォロワー');
      for (const entry of accounts) list.append(followRow(entry));
      $('feed').append(accounts.length ? list : node('p', 'empty', emptyFollowText(route.list, account.self) +
        (account.self && route.list === 'followers' ? '\nこのデモは自分だけが使う見本なので、フォロワーは増えません。' : '')));
    }
    finishRender();
    return;
  } else if (view === 'post') {
    $('view-title').textContent = 'ポスト';
    top.replaceChildren(postPageHead({ onBack: () => { if (navigated) history.back(); else location.hash = '#/'; } })); topKey = null;
    const conversation = conversationEntries(route.id, {
      byId, order: [...own.map(post => post.id), ...samples.map(post => post.id)],
      idOf: post => post.id, parentOf: post => post.replyTo || null, collapsed: folds.ids()
    });
    items = conversation.entries.map(entry => entry.item);
    $('post-count').textContent = '';
    renderItems(items, byId, replyCounts, conversation.entries);
    if (!conversation.found) $('feed').append(node('p', 'empty', 'この投稿は見つかりませんでした（削除されたか、このブラウザーにありません）。'));
    finishRender();
    return;
  } else if (view === 'search') {
    $('view-title').textContent = '検索';
    if (topKey !== 'search') { top.replaceChildren(searchBox(route.query), node('div', 'search-accounts')); topKey = 'search'; }
    const terms = searchTerms(route.query);
    const accounts = demoAccounts().filter(account => matchesSearch(terms, account.name, account.handle));
    const results = top.querySelector('.search-accounts');
    results.replaceChildren();
    if (accounts.length) {
      results.append(node('h2', 'section-title', 'アカウント'));
      for (const account of accounts) results.append(accountRow(account));
    }
    items = [...own, ...samples].filter(post => matchesSearch(terms, post.text))
      .map(post => ({ type: 'post', post }));
    if (items.length) results.append(node('h2', 'section-title', '投稿'));
    empty = !terms.length ? '投稿の文章や、名前・@ハンドルで探せます。' :
      accounts.length ? '' : '「' + route.query + '」に一致する投稿・アカウントは見つかりませんでした。';
  } else {
    $('view-title').textContent = '通知';
    top.replaceChildren(); topKey = null;
    empty = 'まだ通知はありません。\nこのデモは自分だけが使う見本なので、ほかの人からのいいね・ReCAW・返信・フォローは届きません。本番では、自分の投稿への反応や新しいフォロワーがここに表示されます。';
  }
  $('post-count').textContent = items.length + ' 件';
  renderItems(items, byId, replyCounts);
  if (!items.length && empty) $('feed').append(node('p', 'empty', empty));
  finishRender();
}
/** The parts of the page every view refreshes: reset button, side counts, save state. */
function finishRender() {
  $('reset-btn').disabled = store.list().length === 0 && social.isEmpty();
  $('follow-summary').replaceChildren(...followSummary({ id: ME, following: social.followingCount(), followers: 0 }).childNodes);
  persistenceMessage();
}
$('compose-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await safelyChange(() => {
    const editing = Boolean(editId);
    if (editing) store.update(editId, $('post-text').value, draftMedia); else store.create($('post-text').value, null, draftMedia);
    cancelEdit(); render();
    const saved = persistenceMessage();
    tell(saved ? (editing ? '編集を保存しました。' : '投稿しました（このブラウザーに保存）。') :
      '画面に反映しましたが、ブラウザーへの保存に失敗しました。再読み込みで失われます。', !saved);
    });
  } catch (error) { tell(error.message, true); }
});
$('post-text').addEventListener('input', composer);
$('cancel-edit').addEventListener('click', () => { cancelEdit(); tell('編集をやめました。'); });
$('media-toggle').prepend(icon('image'));
$('media-toggle').addEventListener('click', () => $('media-file').click());
$('media-file').addEventListener('change', (event) => { addImages(event.target.files); event.target.value = ''; });
// Photos can also be dropped onto the composer or pasted into the text box.
const composeArea = document.querySelector('.composer');
composeArea.addEventListener('dragover', (event) => {
  if ([...event.dataTransfer.types].includes('Files')) { event.preventDefault(); composeArea.classList.add('dropping'); }
});
composeArea.addEventListener('dragleave', () => composeArea.classList.remove('dropping'));
composeArea.addEventListener('drop', (event) => {
  composeArea.classList.remove('dropping');
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  addImages(event.dataTransfer.files);
});
$('post-text').addEventListener('paste', (event) => {
  const files = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'));
  if (files.length) { event.preventDefault(); addImages(files); }
});
function renderProfile() {
  $('compose-title').textContent = profile?.name || 'あなたのデモアカウント';
  $('profile-heading').textContent = ownName();
  $('profile-summary').textContent = profile?.name ? 'このブラウザーのデモアカウント' : 'プロフィールは未設定です';
  fillOwnTile($('compose-avatar'));
  fillOwnTile($('profile-tile'));
  $('profile-bio').textContent = profile?.bio || '';
  $('profile-bio').hidden = !profile?.bio;
}
// The icon chosen in the editor, not saved until 「保存する」.
let draftAvatar = null;
function renderAvatarPreview() {
  fillOwnTile($('avatar-preview'), draftAvatar);
  $('avatar-clear').hidden = !draftAvatar;
  $('avatar-pick').textContent = draftAvatar ? '写真を変える' : '写真を選ぶ';
}
$('profile-edit-btn').addEventListener('click', () => {
  $('profile-name').value = profile?.name || '';
  $('profile-bio-input').value = profile?.bio || '';
  draftAvatar = profile?.avatarCid || null;
  renderAvatarPreview();
  $('profile-form').hidden = false;
  $('profile-edit-btn').hidden = true;
});
$('profile-cancel').addEventListener('click', () => {
  $('profile-form').hidden = true;
  $('profile-edit-btn').hidden = false;
});
$('profile-save').addEventListener('click', () => {
  try {
    const saved = profileStore.save(DEMO_ACCOUNT, {
      name: $('profile-name').value.trim(),
      bio: $('profile-bio-input').value,
      avatarCid: draftAvatar
    });
    profile = profileStore.load(DEMO_ACCOUNT);
    $('profile-form').hidden = true;
    $('profile-edit-btn').hidden = false;
    renderProfile(); render();
    tell(saved ? 'プロフィールを保存しました。' :
      'プロフィールを表示しましたが、ブラウザーへの保存に失敗しました。', !saved);
  } catch (error) { tell(error.message, true); }
});
$('avatar-pick').addEventListener('click', () => $('avatar-file').click());
$('avatar-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    await checkImage(file); // the same checks as post photos, before showing it
    // Choose the square to use, like X; the icon is the cropped 512×512 image.
    const cropped = await cropDialog.crop(file);
    if (!cropped) { tell('アイコンの写真はそのままです。'); return; }
    const image = await prepareImage(cropped);
    await putImage(image.cid, image.bytes, image.mime);
    draftAvatar = image.cid;
    renderAvatarPreview();
    tell('アイコンの写真を選びました。「保存する」で決まります。');
  } catch (error) { tell(error.message, true); }
});
const cropDialog = createCropDialog();
$('avatar-clear').addEventListener('click', () => { draftAvatar = null; renderAvatarPreview(); });
for (const value of ['all', 'following', 'mine']) $('filter-' + value).addEventListener('click', () => {
  filter = value;
  for (const key of ['all', 'following', 'mine']) {
    $('filter-' + key).classList.toggle('selected', key === filter);
    $('filter-' + key).setAttribute('aria-pressed', String(key === filter));
  }
  tell('');
  render();
  // Show the top of the chosen timeline, so the change is visible right away.
  window.scrollTo(0, 0);
});
$('reset-btn').addEventListener('click', () => confirmAction('自分のデモ投稿をリセットしますか？', 'このブラウザーの42GRAMデモ投稿と、いいね・ReCAW・フォローをすべて削除します。元に戻せません。他のサイトのデータは変更しません。', 'リセットする', () => safelyChange(() => {
  store.reset(); social.reset(); clearImages({ keep: profile?.avatarCid ? [profile.avatarCid] : [] }).catch(() => {}); cancelEdit(); closeReply(); render(); tell(store.persistence() === 'saved' ? '自分のデモ投稿をリセットしました。' : '画面はリセットしましたが、保存領域の更新に失敗しました。'); $('post-text').focus();
})));
// A tap outside the question is やめる (its returnValue stays 'cancel').
closeOnOutsideTap($('confirm-dialog'));
$('confirm-dialog').addEventListener('close', async () => {
  const action = pendingAction; pendingAction = null;
  if ($('confirm-dialog').returnValue === 'confirm') {
    try { await action?.(); } catch (error) { tell(error.message, true); }
  }
});
window.addEventListener('storage', event => {
  if (event.key === STORAGE_KEY || event.key === SOCIAL_KEY || event.key === null) tell('別のタブで保存内容が変更されました。入力中の文章を控え、再読み込みしてください。');
});
decorateNav();
// 「投稿」 in the menu: a post window over the page, like X.
const composeDialog = createComposeDialog({
  avatar: () => fillOwnTile(node('span', 'tile tile-you')),
  isValid: (text, media) => { try { validateDemoContent(text, media); return true; } catch { return false; } },
  async prepareFile(file) {
    const image = await prepareImage(file);
    await putImage(image.cid, image.bytes, image.mime);
    return { cid: image.cid, mime: image.mime, sizeBytes: image.sizeBytes };
  },
  showThumb: (img, entry) => { imageUrl(entry.cid).then(url => { if (url) img.src = url; }); },
  note: '保存先：このブラウザー（チェーンには送信されません）',
  async submit({ text, media }) {
    await safelyChange(() => { store.create(text, null, media); render(); });
    const saved = persistenceMessage();
    tell(saved ? '投稿しました（このブラウザーに保存）。' :
      '画面に反映しましたが、ブラウザーへの保存に失敗しました。再読み込みで失われます。', !saved);
    return true;
  }
});
$('rail-post').addEventListener('click', () => composeDialog.open());
window.addEventListener('hashchange', () => {
  const next = parseRoute(location.hash);
  const pageChange = location.hash.startsWith('#/') || next.view !== route.view;
  route = next;
  navigated = true;
  if (pageChange) { closeReply(); topKey = null; tell(''); }
  render();
  // Real page changes start at the top; in-page anchors (#about) keep the browser's scroll.
  if (location.hash.startsWith('#/')) {
    window.scrollTo(0, 0);
    if (route.view === 'search') $('search-input')?.focus({ preventScroll: true });
  }
});
renderProfile();
composer(); render();
