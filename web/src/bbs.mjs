// SPDX-License-Identifier: AGPL-3.0-or-later
// 42GRAM BBS: the screen (bbs.html). It draws the board that bbs-data.mjs
// reads out of a snapshot and writes through a backend:
//   bbs-demo.mjs   the wallet-less demo (this browser only)
//   bbs-chain.mjs  42 Chain through 42GRAM's own writer, CAW NAME and validator
// A backend has:
//   host                      where board links point ("42g.pages.dev")
//   hosts                     every address whose board links are read (now and before)
//   load()                    → { snapshot, names: { ref: name }, profiles: { ref: { name } } }
//   account()                 → { ref, connected, canWrite, why, viaKey } (viaKey: this browser's posting key signs)
//   connect()                 (chain) asks the wallet
//   createPost({ text, replyTo, check })  → the new post's id; check(snapshot) may throw before signing
//   vote(kind, postId)        post.like / post.unlike / post.bad / post.unbad
//   remove(postId)            post.delete of your own topic or comment (42GRAM does not show them)
//   share(text, media)        「42GRAM に投稿する」: a normal 42GRAM post about what was just written
//   addImage(file)            a photo for a post box → { cid, mime, sizeBytes, src } (none: no photos)
//   imageSrc(cid)             where a post's photo is shown from (a string, or a Promise of one)
//   shareNote()               what that post costs, in plain words
//   writeNote(kind)           what a write costs, in plain words
//   notices()                 lines shown at the top
//   pendingNote()             a send whose result is not known yet (chain), or ''
//   links                     { social, mint, deposit } addresses on 42GRAM (minting and Withdraw are 42GRAM's screens)
//   depositInfo()             (chain) the Deposit window's words and balances → { ref, lead, walletLabel, name, wallet }
//   deposit(amount, { onStatus, confirm })  (chain) CAW Deposit into the CAW NAME in use → { hash, amountText } or null
//   loginAccounts()           「CAW NAME を切り替える」: [{ ref, tokenId, active }] of the wallet's CAW NAMEs
//   logInAs(tokenId)          use this CAW NAME (kept where 42GRAM keeps it, so 42GRAM uses it too)
//   loginNote()               (demo) a line under the CAW NAMEs
//   watchAccount(fn)          fn() when the CAW NAME was switched in another tab
//   watchWallet(fn)           fn({ text, kind }) when MetaMask changed its account or network
//   checkPending()            「前の送信結果を確認」 → { text, ok }
//   translatorUrl             the site's translation server (translator/), or none
//   translator                (tests, the demo) a translator to use instead (translate.mjs shape)
//   walletApp()               「MetaMask アプリで開く」 (in LINE 「ブラウザーで開く」) on a phone browser with no wallet: { href, label }, else null
//   switchChain()             「42 Chain に切り替える」; resolves to what to say
//   balanceText()             the Deposit of the CAW NAME in use ("12,345"), or null
//   reset()                   (demo) start again
//   poll                      seconds between quiet reloads (0: none)
import {
  ANCHOR_LENGTH, BBS_SPACE, COMMENT_LIMIT, TITLE_LIMIT, backLinks, buildBoard, closingNote, commentText, continuationDraft, heatTier,
  parseBbsRoute, photosOf, shareProblem, shareText, summarizeVotes, textLength, textParts, titleProblem, topicHref, topicRoom,
  topicProblem, topicText, TEXT_LIMIT
} from './bbs-data.mjs';
import { mentionParts } from '../../shared/mentions.mjs';
import { urlLink, urlParts } from './post-links.mjs';
import { shortPostId } from './short-id.mjs';
// The board's words are written in Japanese and shown in the language chosen on
// 42GRAM (設定), as 42GRAM's are (i18n/index.mjs; bbs.html is a data-i18n page).
import { T, language, locale, savedLanguage } from './i18n/index.mjs';
import { closeOnOutsideTap } from './dialog-dismiss.mjs';
import { createPullRefresh } from './pull-refresh.mjs';
// 表示言語: the same choice as 42GRAM's 設定 (same address, same key), so switching here switches 42GRAM too.
import { DEFAULT_TIME_ZONE, LANGUAGES, PREFERENCES_KEY, TIME_ZONES, createPreferences, isTimeZone } from './preferences.mjs';
// Photos: the same checks and limits as 42GRAM's (PNG / JPEG / WebP, made smaller, 4 per post).
import { MAX_IMAGES, useMediaWords } from './media.mjs';
// 「CAW NAME を切り替える」 is 42GRAM's own screen (name-views.mjs), shown on the board.
import { createLoginView } from './name-views.mjs';
// Minting and Withdraw are on 42GRAM; it then offers 「← 掲示板に戻る」 to this place.
// CAW Deposit opens in a window here (2026-12-02), with 42GRAM's own deposit box behind it.
import { keepBoardPlace } from './bbs-return.mjs';
// 翻訳する: shown translated for the reader, never recorded (docs/TRANSLATION.md).
import { applyTranslation, createTranslator, guessSourceLanguage, languageName, needsTranslation, translatablePieces } from './translate.mjs';
import { createBergamot } from './bergamot.mjs';
// 共有: the topic's address to copy or hand to another app, as 42GRAM's posts (2026-12-13).
import { shareMenu, shareUrl } from './share-link.mjs';

/**
 * The parts of a time in a time zone (42GRAM's 設定 → タイムゾーン, the same for both):
 * { year, month, day, hour, minute, second } as numbers, and the weekday in the screen's language.
 */
function timeParts(seconds, timeZone) {
  const zone = isTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE;
  const date = new Date(Number(seconds) * 1000);
  const parts = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' }).formatToParts(date)) parts[type] = Number(value);
  parts.week = new Intl.DateTimeFormat(locale(), { timeZone: zone, weekday: 'short' }).format(date);
  return parts;
}
const pad = (n) => String(n).padStart(2, '0');
/** 2ch style: 2026/11/30(月) 12:34:56, in the time zone chosen on 42GRAM (or here). */
export function bbsTime(seconds, timeZone = DEFAULT_TIME_ZONE) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return '';
  const p = timeParts(n, timeZone);
  return p.year + '/' + pad(p.month) + '/' + pad(p.day) + '(' + p.week + ') ' + pad(p.hour) + ':' + pad(p.minute) + ':' + pad(p.second);
}
/** "3分前", "5時間前", "11/28 21:04" (the date in the chosen time zone). */
export function agoText(seconds, now = Date.now() / 1000, timeZone = DEFAULT_TIME_ZONE) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return '';
  const gap = Math.max(0, now - n);
  if (gap < 60) return T('たった今');
  if (gap < 3600) return T('{n}分前', { n: Math.floor(gap / 60) });
  if (gap < 86400) return T('{n}時間前', { n: Math.floor(gap / 3600) });
  const p = timeParts(n, timeZone);
  return p.month + '/' + p.day + ' ' + pad(p.hour) + ':' + pad(p.minute);
}
// The topic list shows this many, then 「もっと見る」 for as many more (2026-12-02, the owner chose it).
export const TOPIC_PAGE = 50;
const fold = (text) => String(text ?? '').normalize('NFKC').toLowerCase();
const clip = (text, size) => ([...text].length > size ? [...text].slice(0, size).join('') + '…' : text);

export function startBoard({ backend, root = document.getElementById('bbs'), doc = document, win = window, bergamotUrl = null }) {
  const state = {
    data: null, board: null, votes: null, route: parseBbsRoute(win.location.hash),
    back: '#/', timeZone: DEFAULT_TIME_ZONE, busy: false, echo: null, drafts: new Map(), newDrafts: new Map(), photos: new Map(), photoBusy: false, query: '', listShown: TOPIC_PAGE, status: { text: T('記録を読み込んでいます…'), kind: '' },
    scroll: 'top'
  };
  // The time zone chosen in 42GRAM's 設定 (or here): every time on the board is shown in it.
  state.timeZone = readTimeZone();
  let zoneSelect = null; // the footer's タイムゾーン, set by timeZonePick()
  // 自動で翻訳する and 翻訳する言語 (shared with 42GRAM's 設定), and the page's translator.
  state.autoTranslate = readAutoTranslate();
  state.translateTo = readTranslateTo();
  // Bergamot (translation in this browser, any browser): the site's /bergamot/ files, when the
  // build put them there (bbs-entry.mjs, data-bergamot).
  const translator = backend.translator || createTranslator({
    serviceUrl: backend.translatorUrl || null, win,
    bergamot: bergamotUrl ? createBergamot({ base: bergamotUrl, win }) : null
  });
  // Whether this browser's own translation works here (asked once); the buttons follow. Nothing is
  // offered before that answer: the languages it translates into (翻訳する言語) are not known yet.
  let trReady = !translator.probe;
  translator.probe?.().catch(() => false).then(() => { trReady = true; renderFoot(); redraw(); });
  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };
  const link = (href, cls, text) => Object.assign(el('a', cls, text), { href });
  const button = (cls, text, onClick, { write = false } = {}) => {
    const node = el('button', cls, text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    if (write) node.dataset.write = '';
    return node;
  };

  // The page: bar, status line, view, foot.
  const bar = el('header', 'bbs-bar');
  const barIn = el('div', 'bbs-bar-in');
  // The board's name (2026-12-01: 42GRAM BBS → 42Channel). Its records keep space 42gram.bbs.
  const wordmark = link('#/', 'bbs-wordmark', '42Channel');
  const nav = el('nav', 'bbs-nav');
  nav.setAttribute('aria-label', T('メニュー'));
  const navTopics = link('#/', '', T('トピック'));
  const navNew = link('#/new', '', T('トピックを立てる'));
  nav.append(navTopics, navNew);
  // The way back to 42GRAM stands out from the board's own items (bold, 2026-12-06, the owner).
  if (backend.links?.social) nav.append(link(backend.links.social, 'bbs-nav-gram', '42GRAM'));
  const me = el('div', 'bbs-me');
  barIn.append(wordmark, nav, me);
  bar.append(barIn);
  const main = el('main', 'bbs-main');
  main.id = 'bbs-main';
  main.tabIndex = -1;
  const status = el('p', 'bbs-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const view = el('div', 'bbs-view');
  const foot = el('footer', 'bbs-foot');
  const prefs = el('div', 'bbs-prefs');
  prefs.append(languagePick(), timeZonePick());
  // 自動で翻訳する: only where posts can be translated (it may become known a moment later).
  const autoSlot = el('span', 'bbs-auto-slot');
  prefs.append(autoSlot);
  // 翻訳する言語: what this page can translate into (known once the translator has been asked).
  let targetList = [];
  function renderFoot() {
    const can = trReady && translator.available;
    targetList = can ? (translator.targets?.() || []) : [];
    autoSlot.replaceChildren(...(can ? [translateToPick(), autoTranslatePick()] : []));
  }
  renderFoot();
  foot.append(prefs, el('p', '', T('42Channel — CAWDBProtocol の上の掲示板。アカウントは 42GRAM の CAW NAME と共通です。')));
  // 不具合を報告 ↗: the site's report form (the testnet), in a new tab.
  if (backend.reportForm) {
    const report = el('a', '', T('不具合を報告 ↗'));
    report.href = backend.reportForm;
    report.target = '_blank';
    report.rel = 'noreferrer';
    const line = el('p', 'bbs-report');
    line.append(report);
    foot.append(line);
  }
  main.append(status, view, foot);
  const pop = el('div', 'bbs-pop');
  pop.hidden = true;
  pop.setAttribute('role', 'tooltip');
  root.replaceChildren(bar, main);
  doc.body.append(pop);

  // 「42GRAM に投稿する」: shown after a topic or a comment is written. The board's own
  // posts are not on 42GRAM (bbs-data.mjs withoutSpaces); this is how 42GRAM hears of them.
  // ポストする records the words as a normal 42GRAM post; 閉じる (or Esc) sends nothing.
  const share = el('dialog', 'bbs-share');
  share.setAttribute('aria-labelledby', 'bbs-share-title');
  const shareTitle = el('h2', '', T('42GRAM に投稿する'));
  shareTitle.id = 'bbs-share-title';
  const shareLead = el('p', 'bbs-share-lead');
  const shareLabel = el('label', 'sr-only', T('42GRAM に投稿する文'));
  shareLabel.htmlFor = 'bbs-share-text';
  const shareArea = el('textarea');
  shareArea.id = 'bbs-share-text';
  shareArea.rows = 4;
  // Locked while it is being sent (what is sent was read when ポストする was pressed).
  shareArea.dataset.write = '';
  const shareCount = el('span', 'bbs-counter');
  const shareProblemLine = el('span', 'bbs-problem');
  shareProblemLine.setAttribute('role', 'status');
  const shareNote = el('p', 'bbs-hint');
  const sharePost = button('bbs-button', T('ポストする'), () => sharePostClick(), { write: true });
  // While sending it stays open (as Esc and a tap outside): a failure after it closed would go unseen
  // (audit 2026-12-02). data-write greys it out meanwhile.
  const shareClose = button('bbs-button quiet', T('閉じる'), () => { if (!state.busy) share.close(); }, { write: true });
  // 「次からこの窓を出さない」: kept in this browser (the same on 42GRAM's address); the
  // post boxes say so and can turn it back on.
  const SHARE_OFF_KEY = 'idgram.bbs.share-window.v1';
  let shareOffHere = false;
  const shareOff = () => {
    try { return win.localStorage.getItem(SHARE_OFF_KEY) === 'off'; } catch { return shareOffHere; }
  };
  const setShareOff = (off) => {
    shareOffHere = off;
    try { if (off) win.localStorage.setItem(SHARE_OFF_KEY, 'off'); else win.localStorage.removeItem(SHARE_OFF_KEY); } catch { /* this visit only */ }
  };
  const shareSkipBox = el('input');
  shareSkipBox.type = 'checkbox';
  shareSkipBox.id = 'bbs-share-skip';
  shareSkipBox.addEventListener('change', () => setShareOff(shareSkipBox.checked));
  const shareSkip = el('label', 'bbs-share-skip');
  shareSkip.htmlFor = 'bbs-share-skip';
  shareSkip.append(shareSkipBox, T('次からこの窓を出さない'));
  const shareBar = el('div', 'bbs-form-bar');
  shareBar.append(shareProblemLine, el('span', 'grow'), shareCount);
  // The photos of what was written may go along (the same CIDs; nothing is stored again).
  const sharePhotosBox = el('input');
  sharePhotosBox.type = 'checkbox';
  sharePhotosBox.id = 'bbs-share-photos';
  const sharePhotos = el('label', 'bbs-share-skip bbs-share-photos');
  sharePhotos.htmlFor = 'bbs-share-photos';
  let shareMedia = [];
  const shareActions = el('div', 'bbs-share-actions');
  shareActions.append(shareSkip, el('span', 'grow'), sharePost, shareClose);
  // How the post goes, and why it stopped (2026-12-02: a failure was wiped at once by the text check,
  // so ポストする seemed to do nothing). Its own line, not touched by the text check.
  const shareProgress = progressLine('bbs-progress-share');
  const shareSay = (text, kind = '') => { shareProgress.replaceChildren(...messageNodes(text)); shareProgress.className = 'bbs-progress ' + kind; };
  share.append(shareTitle, shareLead, shareLabel, shareArea, shareBar, sharePhotos, shareNote, shareProgress, shareActions);
  const updateShare = () => {
    const length = textLength(shareArea.value);
    shareCount.textContent = length + ' / ' + TEXT_LIMIT;
    shareCount.classList.toggle('over', length > TEXT_LIMIT);
    const problem = shareProblem(shareArea.value);
    shareProblemLine.textContent = problem;
    shareProblemLine.classList.remove('error');
    sharePost.dataset.off = String(Boolean(problem));
    sharePost.disabled = state.busy || Boolean(problem);
  };
  shareArea.addEventListener('input', updateShare);
  share.addEventListener('cancel', (event) => { if (state.busy) event.preventDefault(); });
  // A tap outside it is 閉じる (nothing is sent), except while sending.
  closeOnOutsideTap(share, { canClose: () => !state.busy });
  // Closed with 「次からこの窓を出さない」 checked: the post boxes now say how to bring it back.
  share.addEventListener('close', () => { if (shareSkipBox.checked) redraw(); });
  doc.body.append(share);
  function openShare(lead, text, media = []) {
    if (!backend.share || shareOff()) return;
    shareSkipBox.checked = false;
    shareMedia = media;
    sharePhotosBox.checked = media.length > 0;
    sharePhotos.replaceChildren(sharePhotosBox, T('写真 {n} 枚も付ける', { n: media.length }));
    sharePhotos.hidden = !media.length;
    shareLead.textContent = lead;
    shareSay('');
    shareArea.value = text;
    shareNote.textContent = backend.shareNote?.() || '';
    updateShare();
    if (typeof share.showModal === 'function') share.showModal(); else share.setAttribute('open', '');
    shareArea.focus();
    shareArea.setSelectionRange(0, 0);
  }
  async function sharePostClick() {
    if (state.busy) return;
    const text = shareArea.value;
    const problem = shareProblem(text);
    if (problem) { shareProblemLine.textContent = problem; return; }
    const account = backend.account();
    if (!account.canWrite) { shareSay(account.why, 'error'); return; }
    setBusy(true);
    shareProblemLine.textContent = '';
    shareSay('');
    // The steps (checking the chain, the validator's tip, MetaMask) show in the window, not only behind it.
    state.echo = shareProgress;
    try {
      const result = await backend.share(text, sharePhotosBox.checked ? shareMedia : []);
      if (result === false) { shareSay(T('やめました。42GRAM には何も送信していません。')); return; }
      share.close();
      tell(result?.demo ? T('（デモ）42GRAM には送っていません。本番では、この文が 42GRAM のふつうの投稿として記録されます。')
        : T('42GRAM に投稿しました。'), 'ok');
      try { await reload(); } catch { /* shown at the next reload */ }
    } catch (error) {
      shareSay(error.shortMessage || error.message || T('42GRAM に投稿できませんでした。'), 'error');
    } finally {
      state.echo = null;
      setBusy(false);
      if (share.open) updateShare();
    }
  }

  // CAW Deposit (2026-12-02, the owner: 「デポジットもモーダルウィンドウでできるようにすべき」): put CAW
  // into the CAW NAME in use without leaving the board. The backend uses 42GRAM's own deposit box
  // (caw-deposit.mjs), so the checks and the MetaMask steps are 42GRAM's. Withdraw stays on 42GRAM.
  const dep = el('dialog', 'bbs-share bbs-deposit');
  dep.setAttribute('aria-labelledby', 'bbs-deposit-title');
  const depTitle = el('h2', '', 'CAW Deposit');
  depTitle.id = 'bbs-deposit-title';
  const depLead = el('p', 'bbs-share-lead');
  const depRows = el('dl', 'bbs-deposit-rows');
  const depLabel = el('label', 'bbs-deposit-label', T('Deposit する枚数（CAW）'));
  depLabel.htmlFor = 'bbs-deposit-amount';
  const depAmount = el('input');
  depAmount.id = 'bbs-deposit-amount';
  depAmount.inputMode = 'numeric';
  depAmount.autocomplete = 'off';
  depAmount.placeholder = '100000';
  depAmount.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); depositClick(); } });
  const depNote = el('p', 'bbs-hint');
  const depStatus = el('p', 'bbs-deposit-status');
  depStatus.setAttribute('role', 'status');
  const depGo = button('bbs-button', 'Deposit', () => depositClick(), { write: true });
  const depClose = button('bbs-button quiet', T('閉じる'), () => { if (!state.busy) dep.close(); }, { write: true });
  const depActions = el('div', 'bbs-share-actions');
  const depWithdraw = backend.links?.deposit ? toSocial(backend.links.deposit, 'bbs-deposit-withdraw', T('Withdraw は 42GRAM で')) : null;
  depActions.append(...(depWithdraw ? [depWithdraw] : []), el('span', 'grow'), depGo, depClose);
  dep.append(depTitle, depLead, depRows, depLabel, depAmount, depNote, depStatus, depActions);
  dep.addEventListener('cancel', (event) => { if (state.busy) event.preventDefault(); });
  closeOnOutsideTap(dep, { canClose: () => !state.busy });
  doc.body.append(dep);
  const depSay = (text, kind = '') => { depStatus.textContent = text; depStatus.className = 'bbs-deposit-status ' + kind; };
  const depRow = (term, value) => [el('dt', '', term), el('dd', '', value)];
  /** Reads what the CAW NAME and the wallet hold again (only reads). */
  // Each read is numbered: an older one that answers late does not write over a newer one
  // (opened twice quickly, or the read after a Deposit; audit 2026-12-02).
  let depositRead = 0;
  async function fillDeposit() {
    const mine = ++depositRead;
    const ref = backend.account().ref;
    const who = ref ? [...depRow('CAW NAME', nameOf(ref) + ' ' + handleOf(ref))] : [];
    depRows.replaceChildren(...who, ...depRow(T('いまの Deposit'), T('読み込み中…')));
    try {
      const info = await backend.depositInfo();
      if (mine !== depositRead) return;
      depLead.textContent = info.lead;
      depRows.replaceChildren(...who, ...depRow(T('いまの Deposit'), info.name + ' CAW'),
        ...depRow(info.walletLabel, info.wallet === null ? T('（ウォレット未接続）') : info.wallet + ' CAW'));
    } catch (error) {
      if (mine !== depositRead) return;
      depRows.replaceChildren(...who, ...depRow(T('いまの Deposit'), T('読み取れません')));
      depSay(error.shortMessage || error.message || T('読み取れません'), 'error');
    }
  }
  /** 「CAW Deposit」 (the bar's 「Deposit N CAW」, or 「CAW Deposit」 in a message saying CAW is short). */
  function openDeposit() {
    if (!backend.deposit || dep.open) return;
    const account = backend.account();
    if (!account.ref) { tell(account.why || T('先にウォレットをつなぎ、CAW NAME を選んでください。'), 'error'); return; }
    depAmount.value = '';
    depLead.textContent = '';
    depSay('');
    depNote.textContent = backend.writeNote?.() || '';
    depGo.disabled = state.busy;
    if (typeof dep.showModal === 'function') dep.showModal(); else dep.setAttribute('open', '');
    depAmount.focus();
    fillDeposit();
  }
  async function depositClick() {
    if (state.busy || !backend.deposit) return;
    setBusy(true);
    try {
      depSay(T('チェーンと残高を確かめています…'));
      const result = await backend.deposit(depAmount.value, {
        onStatus: (text, hash) => depSay(hash ? T('{text}（取引 {short}）', { text, short: hash.slice(0, 10) + '…' }) : text),
        confirm: (message) => win.confirm(message)
      });
      if (!result) { depSay(T('やめました。何も送信していません。')); return; }
      depAmount.value = '';
      await fillDeposit();
      depSay(T('{done}（取引 {short}）', { done: T('{amountText} Deposit しました。', { amountText: result.amountText }), short: result.hash.slice(0, 10) + '…' }), 'ok');
      // The bar's 「Deposit N CAW」 and a message saying CAW was short are out of date now.
      if (state.status?.kind === 'error' && DEPOSIT_MARK.test(state.status.text)) tell('');
      renderMe();
    } catch (error) {
      depSay(error.shortMessage || error.message || T('Deposit できませんでした。'), 'error');
    } finally { setBusy(false); }
  }
  // 「CAW Deposit」 in a message (CAW is short: trial-writer.mjs) opens the window, as it scrolls to
  // the deposit box on 42GRAM (message-links.mjs). 「」 in Japanese, “” in English.
  const DEPOSIT_MARK = /([「“])(CAW Deposit)([」”])/;
  function messageNodes(text) {
    const value = String(text ?? '');
    const match = backend.deposit ? DEPOSIT_MARK.exec(value) : null;
    if (!match) return [doc.createTextNode(value)];
    const at = match.index + match[1].length;
    return [doc.createTextNode(value.slice(0, at)), button('bbs-link-button', match[2], () => openDeposit()),
      doc.createTextNode(value.slice(at + match[2].length))];
  }

  function tell(text, kind = '') {
    state.status = { text, kind };
    status.replaceChildren(...messageNodes(text));
    status.className = 'bbs-status ' + kind;
    if (state.echo?.isConnected) {
      state.echo.replaceChildren(...messageNodes(text));
      state.echo.className = 'bbs-progress ' + kind;
    }
  }
  // The photo checks speak the screen's language too (media.mjs is shared with the photo server).
  useMediaWords(T);
  // The steps of a write (checking, signing, handing to the validator) show in the status line.
  if ('onStatus' in backend) backend.onStatus = (text) => tell(text);
  const names = () => state.data?.names || {};
  const profiles = () => state.data?.profiles || {};
  const tokenOf = (ref) => String(ref ?? '').split(':').at(-1);
  const handleOf = (ref) => (names()[ref] ? '@' + names()[ref] : '#' + tokenOf(ref));
  const nameOf = (ref) => profiles()[ref]?.name || (names()[ref] ? names()[ref] : 'CAW NAME #' + tokenOf(ref));
  // 42GRAM blocks: a topic started by a CAW NAME you block (or that blocks you) keeps its place, not its title.
  const hidden = (ref) => Boolean(backend.hides?.(ref));
  const titleOf = (topic) => (hidden(topic.accountRef) ? T('（ブロックしている CAW NAME が立てたトピック）') : topic.title);

  // The Indexer's views (2026-12-06): the list reads 50 topics at a time (the search, too), a topic
  // reads itself whole. Pages without a list (login, a new topic) show whatever was read last.
  const viewsOn = () => Boolean(backend.views?.());
  function viewFor(route) {
    if ((route.view === 'topic' || route.view === 'anchor') && route.short) return { view: 'topic', t: route.short };
    if (route.view === 'new' && route.from) return { view: 'topic', t: route.from };
    if (route.view === 'topics') {
      const q = state.query.trim();
      return { view: 'board', limit: String(state.listShown), ...(q ? { q } : {}) };
    }
    return null;
  }
  const viewName = (params) => (params ? JSON.stringify(params) : null);
  /** The records this page needs are not the ones read last. */
  const needsView = (route = state.route) => viewsOn() && viewFor(route) !== null && viewName(viewFor(route)) !== state.loadedView;
  let viewLoading = null;
  function loadView() {
    const name = viewName(viewFor(state.route));
    if (viewLoading === name) return;
    viewLoading = name;
    reload().then(() => { if (viewName(viewFor(state.route)) === name) render(); })
      .catch((error) => tell(error.message || T('記録を読み込めませんでした。'), 'error'))
      .finally(() => { if (viewLoading === name) viewLoading = null; });
  }

  async function reload() {
    const params = viewFor(state.route);
    if (params) backend.setView?.(params);
    state.data = await backend.load();
    if (viewsOn()) state.loadedView = viewName(params) ?? state.loadedView;
    state.board = buildBoard(state.data.snapshot, { hosts: backend.hosts });
    state.ref = backend.account().ref;
    state.votes = summarizeVotes(state.data.snapshot, state.ref);
  }
  /** Keeps the place on the page across a redraw (after a vote or a quiet reload). */
  function redraw() {
    const y = win.scrollY;
    state.scroll = 'keep';
    render();
    win.scrollTo(0, y);
  }

  // The account in the bar. ミント (and Withdraw, from the Deposit window) open 42GRAM's own
  // screens (the same address, so what is chosen there is used here too; docs/BBS.md).
  // 「Deposit N CAW」 opens the Deposit window here.
  function renderMe() {
    const account = backend.account();
    const parts = [];
    const L = backend.links || {};
    if (account.connected && account.ref) {
      const who = el('span', 'who', nameOf(account.ref) + ' ');
      who.append(el('small', '', handleOf(account.ref)));
      parts.push(who);
      const balance = backend.balanceText?.();
      if (balance !== null && balance !== undefined && backend.deposit) {
        const deposit = button('bbs-balance', T('Deposit {balance} CAW', { balance }), () => openDeposit());
        deposit.title = T('この CAW NAME に CAW を Deposit する');
        parts.push(deposit);
      } else if (balance !== null && balance !== undefined && L.deposit) {
        const deposit = toSocial(L.deposit, 'bbs-balance', T('Deposit {balance} CAW', { balance }));
        deposit.title = T('Deposit は 42GRAM で（同じ CAW NAME）');
        parts.push(deposit);
      }
      if (backend.loginAccounts) parts.push(link('#/login', '', T('CAW NAME を切り替える')));
    } else if (account.connected) {
      // A wallet, but no CAW NAME to use here yet.
      if (account.needsName && L.mint) parts.push(toSocial(L.mint, 'bbs-chip solid', T('CAW NAME をミントする')));
      else if (backend.loginAccounts) parts.push(link('#/login', 'bbs-chip solid', T('CAW NAME を切り替える')));
    } else if (backend.connect) {
      const app = backend.walletApp?.();
      // A phone browser cannot sign: open the page in the MetaMask app instead.
      if (app) parts.push(link(app.href, 'bbs-chip solid', app.label));
      else {
        parts.push(button('bbs-chip solid', T('ウォレットをつなぐ'), connectClick));
        if (backend.switchChain) parts.push(button('bbs-chip', backend.switchLabel || T('42 Chain に切り替える'), switchClick));
      }
      // Or a posting key made in this browser (42GRAM's 「この端末で投稿する」): no MetaMask.
      if (L.key) parts.push(toSocial(L.key, 'bbs-chip', T('MetaMask なしで書き込む')));
    }
    if (backend.reset) parts.push(button('bbs-chip', T('デモをはじめから'), resetClick));
    me.replaceChildren(...parts);
  }
  /** A link to 42GRAM's own screen (minting, Withdraw): 42GRAM then offers 「← 掲示板に戻る」 to here. */
  function toSocial(href, cls, text) {
    const node = link(href, cls, text);
    node.addEventListener('click', () => {
      let storage = null;
      try { storage = win.sessionStorage; } catch { /* no way back offered */ }
      if (storage) keepBoardPlace(storage, state.route.view === 'login' ? state.back : (win.location.hash || '#/'));
    });
    return node;
  }
  async function checkPendingClick() {
    if (state.busy) return;
    setBusy(true);
    try {
      tell(T('前の送信の結果を、チェーンとIndexerで確かめています…（何も送信しません）'));
      const result = await backend.checkPending();
      try { await reload(); } catch { /* shown at the next reload */ }
      tell(result.text, result.ok ? 'ok' : '');
    } catch (error) {
      tell(error.shortMessage || error.message || T('確認できませんでした。'), 'error');
    } finally { setBusy(false); redraw(); }
  }
  async function switchClick() {
    if (state.busy) return;
    setBusy(true);
    try {
      tell(T('MetaMask の返事を待っています… 小窓が出ないときは、ブラウザー右上の MetaMask のマークを押してください。'));
      tell(await backend.switchChain() + T('「ウォレットをつなぐ」を押してください。'), 'ok');
    } catch (error) {
      tell(error.shortMessage || error.message || T('切り替えられませんでした。'), 'error');
    } finally { setBusy(false); }
  }
  async function connectClick() {
    if (state.busy) return;
    setBusy(true);
    try {
      tell(T('MetaMask の返事を待っています…'));
      await backend.connect();
      await reload();
      const account = backend.account();
      tell(account.canWrite ? T('{name}（{handle}）で書き込めます。', { name: nameOf(account.ref), handle: handleOf(account.ref) }) : account.why,
        account.canWrite ? 'ok' : 'error');
    } catch (error) {
      tell(error.message || T('つなげませんでした。'), 'error');
    } finally { setBusy(false); redraw(); }
  }
  // Two presses (no confirm(): it is not available in every frame the demo runs in).
  let resetArmed = 0;
  async function resetClick(event) {
    if (state.busy) return;
    if (Date.now() - resetArmed > 4000) {
      resetArmed = Date.now();
      event.currentTarget.textContent = T('もう一度押すと消えます');
      tell(T('このブラウザーに保存したデモの書き込み・❤・👎を消して、はじめからにします。4 秒以内にもう一度押してください。'));
      return;
    }
    resetArmed = 0;
    backend.reset();
    await reload();
    state.drafts.clear();
    state.newDrafts.clear();
    tell(T('デモをはじめからにしました。'), 'ok');
    render();
  }
  function setBusy(value) {
    state.busy = value;
    for (const node of doc.querySelectorAll('[data-write]')) node.disabled = value || node.dataset.off === 'true';
  }

  /**
   * The line under a form's button where a write started there says how it goes (the steps
   * before the confirmation take a while, and the status line at the top is out of sight on a
   * phone, 2026-12-02), and where it stopped.
   */
  function progressLine(id) {
    const line = el('p', 'bbs-progress');
    line.id = id;
    line.setAttribute('role', 'status');
    line.setAttribute('aria-live', 'polite');
    return line;
  }
  /** A write: check the account, run, read again, say how it went (also under the button: echo, a progressLine id). */
  async function write(task, done, echo = null) {
    if (state.busy) return null;
    state.echo = echo ? doc.getElementById(echo) : null;
    const account = backend.account();
    if (!account.canWrite) { tell(account.why || T('書き込めません。'), 'error'); state.echo = null; return null; }
    setBusy(true);
    try {
      const result = await task();
      if (result === false) return null;
      await reload();
      tell(typeof done === 'function' ? done(result) : done, 'ok');
      return result;
    } catch (error) {
      tell(error.shortMessage || error.message || T('書き込めませんでした。'), 'error');
      return null;
    } finally { setBusy(false); state.echo = null; }
  }

  // ---- Text with anchors ----
  function anchorNode(part, here) {
    const { topic, no } = part;
    // Comment 1 of another topic: that topic, by its title (前のトピック in a continuation).
    if (part.head && !part.here) return link(topicHref(topic), 'bbs-anchor other', '『' + clip(titleOf(topic), 30) + '』');
    const range = part.to ? '-' + part.to : '';
    const a = link(topicHref(topic, no), 'bbs-anchor' + (part.here ? '' : ' other'), '>>' + no + range + (part.here ? '' : T('（{title}）', { title: clip(titleOf(topic), 16) })));
    a.dataset.topic = topic.short;
    a.dataset.no = String(no);
    // A range (>>2-6): the pop-up shows comments 2 to 6; pressing it goes to the first.
    if (part.to) a.dataset.to = String(part.to);
    if (here && part.here) a.addEventListener('click', (event) => { event.preventDefault(); jumpTo(no); });
    return a;
  }
  function textNodes(text, topic) {
    return textParts(text, state.board, topic).flatMap((part) => (part.type === 'text' ? urlNodes(part.text) : [anchorNode(part, true)]));
  }
  /** Words with each web address a link (ours open, another site asks first: post-links.mjs, 2026-12-09). */
  function urlNodes(text) {
    return urlParts(text).flatMap((part) => (part.url
      ? [urlLink(doc, part, { own: backend.ownHosts || [], ask: (message) => win.confirm(message), T })]
      : mentionNodes(part.text)));
  }
  /** Words with each @CAW NAME that exists made a link to its 42GRAM page (メンション, 2026-12-09). */
  function mentionNodes(text) {
    const byName = new Map(Object.entries(names()).map(([ref, name]) => [String(name).toLowerCase(), ref]));
    return mentionParts(text).map((part) => {
      const ref = part.name ? byName.get(part.name) : null;
      if (!ref || !backend.links?.social) return doc.createTextNode(part.text);
      return toSocial(backend.links.social + '#/u/' + encodeURIComponent(ref), 'bbs-mention', part.text);
    });
  }

  // ---- The preview of an anchored comment (or of a range, up to POP_RANGE of them) ----
  const POP_RANGE = 10;
  let popFor = null;
  function showPop(anchor) {
    const topic = state.board?.topic(anchor.dataset.topic);
    const no = Number(anchor.dataset.no);
    const to = Number(anchor.dataset.to || no);
    const comments = (topic?.comments || []).slice(no - 1, Math.min(to, no + POP_RANGE - 1));
    if (!comments.length) return;
    popFor = anchor;
    const nodes = comments.map((comment) => commentNode(topic, comment, { preview: true }));
    if (to - no + 1 > comments.length) nodes.push(el('p', 'bbs-pop-more', T('ほか {n} 件（{from}〜{to} 番）', { n: to - no + 1 - comments.length, from: no + comments.length, to })));
    pop.replaceChildren(...nodes);
    pop.hidden = false;
    const box = anchor.getBoundingClientRect();
    const width = Math.min(560, win.innerWidth - 24);
    const left = Math.max(12, Math.min(box.left + win.scrollX, win.scrollX + win.innerWidth - width - 12));
    pop.style.left = left + 'px';
    pop.style.top = (box.bottom + win.scrollY + 6) + 'px';
    const popBox = pop.getBoundingClientRect();
    if (popBox.bottom > win.innerHeight && box.top > popBox.height + 12) {
      pop.style.top = (box.top + win.scrollY - popBox.height - 6) + 'px';
    }
  }
  function hidePop() { popFor = null; pop.hidden = true; }
  doc.addEventListener('pointerover', (event) => {
    const anchor = event.target.closest?.('.bbs-anchor[data-no]');
    if (anchor && anchor !== popFor && !pop.contains(anchor)) showPop(anchor);
    else if (!anchor && popFor && !pop.contains(event.target)) hidePop();
  });
  doc.addEventListener('focusin', (event) => {
    const anchor = event.target.closest?.('.bbs-anchor[data-no]');
    if (anchor) showPop(anchor); else hidePop();
  });
  doc.addEventListener('keydown', (event) => { if (event.key === 'Escape') hidePop(); });

  // ---- A comment ----
  function commentNode(topic, comment, { preview = false, backs = null } = {}) {
    const item = el(preview ? 'div' : 'li', 'bbs-comment');
    if (!preview) item.id = 'c-' + comment.no;
    const head = el('div', 'bbs-comment-head');
    const no = preview ? el('span', 'bbs-no', String(comment.no)) : button('bbs-no', String(comment.no), () => quote(topic, comment.no));
    if (!preview) {
      no.title = T('>>{no} を書き込み欄に入れる', { no: comment.no });
      no.setAttribute('aria-label', T('{no}番。押すと >>{no} を書き込み欄に入れます', { no: comment.no }));
    }
    const name = el('span', '', T('名前：'));
    name.append(el('span', 'bbs-name', nameOf(comment.accountRef)));
    // The @CAW NAME opens its page on 42GRAM (2026-12-06; with 「掲示板に戻る」 there, like the other links to it).
    const handle = backend.links?.social
      ? toSocial(backend.links.social + '#/u/' + encodeURIComponent(comment.accountRef), 'bbs-handle bbs-handle-link', handleOf(comment.accountRef))
      : el('span', 'bbs-handle', handleOf(comment.accountRef));
    if (backend.links?.social) handle.title = T('42GRAM のプロフィールを開く');
    head.append(no, name, handle, el('span', 'bbs-time', bbsTime(comment.post.anchoredAt, state.timeZone)));
    if (comment.edited && !comment.deleted) head.append(el('span', 'bbs-edited', T('（編集済み）')));
    // 「チェーンの記録」: the transaction that recorded it, on the chain's explorer (a new tab), as on 42GRAM.
    // Deleted ones keep it: the record stays on the chain (2026-12-06).
    const recordUrl = preview ? null : backend.recordUrl?.(comment.postId);
    if (recordUrl) {
      const record = el('a', 'bbs-record', T('チェーンの記録'));
      record.href = recordUrl;
      record.target = '_blank';
      record.rel = 'noopener noreferrer';
      head.append(record);
    }
    if (!preview && !comment.deleted) {
      const remove = removeButton(comment.post, comment.head ? 'topic' : 'comment');
      if (remove) head.append(remove);
    }
    item.append(head);
    if (comment.deleted) {
      item.append(el('div', 'bbs-text deleted', comment.head ? T('このトピックは、立てた人が削除しました。') : T('このコメントは書いた人が削除しました。')));
      return item;
    }
    // 42GRAM blocks: the number stays, the words do not show.
    if (backend.hides?.(comment.accountRef)) {
      item.append(el('div', 'bbs-text deleted', T('ブロックしている（またはブロックされている）CAW NAME のコメントです。')));
      return item;
    }
    // Comment 1 is the topic post: its words are the text under the title (or the title, when there is none).
    item.append(textBlock(topic, comment, preview));
    // Photos (up to 4), as 42GRAM shows them.
    const photos = photosOf(comment.post);
    if (photos.length) item.append(photoGrid(photos, preview));
    if (preview) return item;
    const footer = el('div', 'bbs-comment-foot');
    const pointers = backs?.get(comment.no) || [];
    if (pointers.length) {
      const line = el('span', 'bbs-backlinks', T('返信 {n}件', { n: pointers.length }));
      for (const from of pointers) line.append(anchorNode({ topic, no: from, here: true }, true));
      footer.append(line);
    }
    footer.append(votesNode(comment));
    item.append(footer);
    return item;
  }
  function votesNode(comment) {
    const box = el('div', 'bbs-votes');
    const id = comment.postId;
    const liked = state.votes.liked(id), badded = state.votes.badded(id);
    const like = button('bbs-vote like', '', () => voteClick(liked ? 'post.unlike' : 'post.like', comment), { write: true });
    // ❤️ (the emoji form, U+2764 U+FE0F) in colour like 👎; bbs.css colours it where it shows as text (2026-12-05, the owner).
    like.append(el('span', 'mark', '\u2764\uFE0F'), el('b', '', String(state.votes.likeCount(id))));
    like.setAttribute('aria-pressed', String(liked));
    like.setAttribute('aria-label', (liked ? T('いいねを取り消す（いま {n}）', { n: state.votes.likeCount(id) })
      : T('いいね（いま {n}）', { n: state.votes.likeCount(id) })));
    like.title = liked ? T('❤ を取り消す') : badded ? T('👎 を取り消してから押せます') : T('❤ いいね');
    if (badded && !liked) like.dataset.off = 'true';
    const bad = button('bbs-vote bad', '', () => voteClick(badded ? 'post.unbad' : 'post.bad', comment), { write: true });
    bad.append(el('span', 'mark', '👎'), el('b', '', String(state.votes.badCount(id))));
    bad.setAttribute('aria-pressed', String(badded));
    bad.setAttribute('aria-label', (badded ? T('Bad を取り消す（いま {n}）', { n: state.votes.badCount(id) })
      : T('Bad（いま {n}）', { n: state.votes.badCount(id) })));
    bad.title = !state.votes.bads ? T('この Indexer はまだ 👎 に対応していません') : badded ? T('👎 を取り消す')
      : liked ? T('❤ を取り消してから押せます') : T('👎 Bad');
    if ((liked && !badded) || !state.votes.bads) bad.dataset.off = 'true';
    for (const node of [like, bad]) node.disabled = state.busy || node.dataset.off === 'true';
    // No 「❤した人」 list on the board (2026-12-09, the owner: 「掲示板はいいねした人一覧の表示しないようにする」);
    // the one written to still hears who pressed it (42GRAM's notifications).
    box.append(bad, like); // 👎 on the left, ❤ on the right (2026-12-04, the owner)
    return box;
  }
  const VOTE_DONE = () => ({ 'post.like': T('❤ を記録しました。'), 'post.unlike': T('❤ を取り消しました。'),
    'post.bad': T('👎 を記録しました。'), 'post.unbad': T('👎 を取り消しました。') });
  async function voteClick(kind, comment) {
    const done = await write(() => backend.vote(kind, comment.postId), VOTE_DONE()[kind]);
    if (done !== null) redraw();
  }

  // ---- Photos ----
  /** Sets an <img> (and its link) from a string or a Promise of one. */
  function showPhoto(img, frame, src) {
    const set = (url) => { if (!url) { img.dispatchEvent(new Event('error')); return; } img.src = url; if (frame) frame.href = url; };
    if (src && typeof src.then === 'function') src.then(set, () => set(null)); else set(src);
  }
  /** A post's photos, as 42GRAM shows them: 1 large, or 2 – 4 in a grid; each opens full size. */
  function photoGrid(photos, small = false) {
    const grid = el('div', 'bbs-media count-' + photos.length + (small ? ' small' : ''));
    photos.forEach((photo, i) => {
      const frame = el('a', 'bbs-media-frame');
      frame.target = '_blank';
      frame.rel = 'noopener';
      frame.setAttribute('aria-label', T('画像 {x} を大きく表示', { x: i + 1 }));
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', () => frame.replaceWith(el('span', 'bbs-media-missing', T('写真を表示できません'))), { once: true });
      frame.append(img);
      showPhoto(img, frame, backend.imageSrc ? backend.imageSrc(photo.cid) : null);
      grid.append(frame);
    });
    return grid;
  }
  /**
   * The photos of a post box (key: 'c:<topic>' or 'n:<draft>'): 「画像」 picks files; a
   * paste or a drop on the box adds them too. Up to 4; × takes one off.
   */
  function photoPicker(key, onChange) {
    const box = el('div', 'bbs-photos');
    const input = el('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp';
    input.multiple = true;
    input.hidden = true;
    const add = button('bbs-photo-add', T('画像'), () => input.click(), { write: true });
    add.title = T('写真を付ける（{n}枚まで）', { n: MAX_IMAGES });
    const count = el('span', 'bbs-counter');
    const list = el('ul', 'bbs-photo-list');
    const photos = () => state.photos.get(key) || [];
    const draw = () => {
      list.replaceChildren(...photos().map((photo, i) => {
        const item = el('li', 'bbs-photo-item');
        const img = el('img');
        img.alt = '';
        showPhoto(img, null, photo.src || backend.imageSrc?.(photo.cid));
        const remove = button('bbs-photo-remove', '×', () => { state.photos.set(key, photos().filter((_, j) => j !== i)); draw(); onChange(); });
        remove.setAttribute('aria-label', T('写真 {n} を外す', { n: i + 1 }));
        item.append(img, remove);
        return item;
      }));
      count.textContent = photos().length ? photos().length + ' / ' + MAX_IMAGES : '';
      add.dataset.off = String(photos().length >= MAX_IMAGES || state.photoBusy);
      add.disabled = state.busy || add.dataset.off === 'true';
    };
    async function addFiles(files) {
      const picked = [...(files || [])];
      if (!picked.length || state.photoBusy) return;
      state.photoBusy = true;
      draw(); onChange();
      let added = 0;
      try {
        for (const file of picked) {
          if (photos().length >= MAX_IMAGES) { tell(T('写真は{n}枚までです。', { n: MAX_IMAGES }), 'error'); break; }
          tell(T('写真を準備しています…'));
          const photo = await backend.addImage(file);
          if (photos().some((p) => p.cid === photo.cid)) continue;
          state.photos.set(key, [...photos(), photo]);
          added += 1;
          draw();
        }
        if (added) tell(T('写真を付けました（{n}枚）。', { n: photos().length }), 'ok');
      } catch (error) {
        tell(error.message || T('写真を付けられませんでした。'), 'error');
      } finally {
        state.photoBusy = false;
        // The page was drawn again meanwhile (a quiet reload): the post box on screen is a new one.
        if (list.isConnected) { draw(); onChange(); } else redraw();
      }
    }
    input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
    const bar = el('div', 'bbs-photo-bar');
    bar.append(add, count);
    box.append(bar, list, input);
    draw();
    /** Drops on `form` and pastes in `area` add photos too. */
    const accept = (form, area) => {
      form.addEventListener('dragover', (event) => { if ([...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault(); });
      form.addEventListener('drop', (event) => {
        if (!event.dataTransfer?.files?.length) return;
        event.preventDefault();
        addFiles(event.dataTransfer.files);
      });
      for (const node of [area].flat()) node.addEventListener('paste', (event) => {
        const files = [...(event.clipboardData?.files || [])];
        if (files.length) { event.preventDefault(); addFiles(files); }
      });
    };
    return { node: box, accept, photos };
  }

  /** Under the post boxes while the window is turned off: say so, with a way to bring it back. */
  function shareOffNote() {
    if (!backend.share || !shareOff()) return null;
    const note = el('p', 'bbs-hint', T('書き込んだあとの「42GRAM に投稿する」の窓は出さない設定です。'));
    note.append(button('bbs-remove', T('出すように戻す'), () => {
      setShareOff(false);
      tell(T('書き込んだあとに「42GRAM に投稿する」の窓を出すように戻しました。'), 'ok');
      redraw();
    }));
    return note;
  }

  // ---- 削除 (your own topic or comment; its number stays) ----
  // Two presses: the first arms it for 4 seconds (confirm() is not in every frame the demo runs in).
  let removeArmed = { id: null, at: 0 };
  /** what: 'comment' (削除) or 'topic' (トピックを削除, on comment 1). */
  function removeButton(post, what = 'comment') {
    const account = backend.account();
    if (!backend.remove || !account.ref || post.accountRef !== account.ref) return null;
    const node = button('bbs-remove', what === 'topic' ? T('トピックを削除') : T('削除'), (event) => removeClick(post, event.currentTarget, what), { write: true });
    node.disabled = state.busy;
    return node;
  }
  async function removeClick(post, node, what) {
    if (state.busy) return;
    if (removeArmed.id !== post.postId || Date.now() - removeArmed.at > 4000) {
      removeArmed = { id: post.postId, at: Date.now() };
      node.textContent = T('もう一度押すと削除');
      tell(T('削除しても、番号は残り、元の記録はチェーンに残ります（「削除しました」が足されるだけです）。4 秒以内にもう一度押すと削除します。'));
      return;
    }
    removeArmed = { id: null, at: 0 };
    const done = await write(() => backend.remove(post.postId), what === 'topic' ? T('トピックを削除しました。') : T('コメントを削除しました。'));
    if (done !== null) redraw();
  }

  // ---- The post box under a topic ----
  let box = null;
  function quote(topic, no) {
    if (topic.closed || !box) { tell(T('このトピックは終了しているので、書き込めません。')); return; }
    const area = box.area;
    const at = area.selectionStart ?? area.value.length;
    const before = area.value.slice(0, at), after = area.value.slice(area.selectionEnd ?? at);
    const insert = (before && !/\s$/.test(before) ? '\n' : '') + '>>' + no + ' ';
    area.value = before + insert + after;
    state.drafts.set(topic.short, area.value);
    area.focus();
    const caret = (before + insert).length;
    area.setSelectionRange(caret, caret);
    box.update();
  }
  function commentForm(topic) {
    const form = el('section', 'bbs-form');
    form.setAttribute('aria-labelledby', 'bbs-form-title');
    const title = el('h2', '', T('このトピックに書き込む'));
    title.id = 'bbs-form-title';
    const label = el('label', 'sr-only', T('コメント'));
    label.htmlFor = 'bbs-comment-text';
    const area = el('textarea');
    area.id = 'bbs-comment-text';
    area.rows = 4;
    area.placeholder = T('コメント（番号を押すか >>番号 と書くとアンカーになります）');
    area.value = state.drafts.get(topic.short) || '';
    // Locked while a write runs (what is sent was read when 書き込む was pressed).
    area.dataset.write = '';
    const counter = el('span', 'bbs-counter');
    const problem = el('span', 'bbs-problem');
    const send = button('bbs-button', T('書き込む'), () => sendComment(topic), { write: true });
    // Photos (where the backend can store them): a comment may be photos only.
    let picker = null;
    const update = () => {
      state.drafts.set(topic.short, area.value);
      const photos = picker ? picker.photos().length : 0;
      let length = textLength(area.value), message = '';
      try { if (area.value.trim()) length = textLength(commentText(area.value, topic, backend.host, { photos }).text); }
      catch (error) { message = error.message; }
      counter.textContent = length + ' / ' + TEXT_LIMIT;
      counter.classList.toggle('over', length > TEXT_LIMIT);
      problem.textContent = message;
      send.dataset.off = String((!area.value.trim() && !photos) || Boolean(message) || state.photoBusy);
      send.disabled = state.busy || send.dataset.off === 'true';
    };
    if (backend.addImage) picker = photoPicker('c:' + topic.short, update);
    area.addEventListener('input', update);
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (!send.disabled) sendComment(topic); }
    });
    const formBar = el('div', 'bbs-form-bar');
    formBar.append(...(picker ? [picker.node] : []), problem, el('span', 'grow'), counter, send);
    if (picker) picker.accept(form, area);
    const hint = el('p', 'bbs-hint');
    hint.append(T('アンカー >>3 は、記録では >> とそのコメントの短い ID（例 >>QxUuzHreFFB、1つ {n} 文字）になり、本文の {limit} 文字に入ります。',
      { n: ANCHOR_LENGTH, limit: TEXT_LIMIT }) + T('>>2-6 と書くと 2〜6 番をまとめて指します（記録では {n} 文字）。', { n: ANCHOR_LENGTH * 2 + 1 }) +
      (backend.writeNote('post.create') || ''));
    form.append(title, label, area, formBar, progressLine('bbs-progress-comment'), hint);
    const off = shareOffNote();
    if (off) form.append(off);
    box = { area, update };
    update();
    return form;
  }
  async function sendComment(topic) {
    if (state.photoBusy) return;
    const draft = state.drafts.get(topic.short) || '';
    const media = state.photos.get('c:' + topic.short) || [];
    let prepared;
    try { prepared = commentText(draft, topic, backend.host, { photos: media.length }); }
    catch (error) { tell(error.message, 'error'); return; }
    const short = topic.short;
    const id = await write(() => backend.createPost({
      text: prepared.text, replyTo: topic.postId, media,
      label: T('「{title}」へのコメント', { title: clip(titleOf(topic), 40) }),
      // Checked against the snapshot the event is signed against: a full topic takes no more.
      check: (snapshot) => {
        const fresh = buildBoard(snapshot, { hosts: backend.hosts }).topic(short);
        if (!fresh || fresh.deleted) throw new Error(T('このトピックは見つからないか、削除されました。何も送信していません。'));
        if (fresh.closed) throw new Error(T('このトピックは {limit} コメントに達して終了しました。何も送信していません。', { limit: COMMENT_LIMIT }));
      }
    }), T('書き込みました。'), 'bbs-progress-comment');
    if (!id) return;
    state.drafts.delete(short);
    state.photos.delete('c:' + short);
    const at = state.board.locate(id);
    if (at && at.no) {
      tell(T('書き込みました（{no}番）。', { no: at.no }), 'ok');
      goTo(topicHref(at.topic, at.no));
      openShare(T('書き込みました（{no}番）。42GRAM にも知らせますか？', { no: at.no }),
        shareText({ kind: 'comment', topic: at.topic, postId: id, body: draft }, backend.host), media);
    } else {
      tell(T('書き込みましたが、{limit} 番より後になったため、このトピックには表示されません。', { limit: COMMENT_LIMIT }), 'error');
      redraw();
    }
  }

  // ---- Views ----
  function renderTopics() {
    const head = el('div', 'bbs-head');
    head.append(el('h1', '', T('トピック一覧')), el('span', 'spacer'));
    const search = el('input', 'bbs-search');
    search.type = 'search';
    search.placeholder = T('タイトルで探す');
    search.setAttribute('aria-label', T('タイトルで探す'));
    search.value = state.query;
    const listButton = listTranslateButton();
    if (listButton) head.append(listButton);
    head.append(search, link('#/new', 'bbs-button', T('トピックを立てる')));
    const list = el('ol', 'bbs-topics');
    // The first TOPIC_PAGE (of the search's results), then 「もっと見る」 for TOPIC_PAGE more. How many are
    // shown is kept while the board is read again and while a topic is open (back to the same list);
    // a new search starts from the first TOPIC_PAGE again.
    // With the Indexer's views, a search and 「もっと見る」 read the list again (the Indexer searched
    // every title); the list stays on screen meanwhile.
    let searchTimer = null;
    const readList = () => {
      if (!viewsOn()) { fill(); return; }
      const name = viewName(viewFor(state.route));
      reload().then(() => { if (state.route.view === 'topics' && viewName(viewFor(state.route)) === name) fill(); })
        .catch((error) => tell(error.message || T('記録を読み込めませんでした。'), 'error'));
    };
    const more = button('bbs-button quiet bbs-more', '', () => { state.listShown += TOPIC_PAGE; more.disabled = true; readList(); });
    const fill = () => {
      const terms = fold(state.query).split(/\s+/).filter(Boolean);
      const topics = state.board.topics.filter((t) => terms.every((term) => fold(titleOf(t)).includes(term)));
      const shown = topics.slice(0, state.listShown);
      list.replaceChildren(...shown.map((topic, i) => topicRow(topic, i + 1)));
      if (!topics.length) list.append(el('li', 'bbs-empty', state.board.topics.length || terms.length ? T('見つかりません。') : T('まだトピックがありません。最初のトピックを立ててみましょう。')));
      // A view: how many there are in all comes from the Indexer.
      const total = viewsOn() && Number.isSafeInteger(state.data?.snapshot?.view?.total) ? state.data.snapshot.view.total : topics.length;
      more.hidden = shown.length >= total;
      more.disabled = false;
      more.textContent = T('もっと見る（残り {n} 件）', { n: total - shown.length });
    };
    search.addEventListener('input', () => {
      state.query = search.value; state.listShown = TOPIC_PAGE;
      if (!viewsOn()) { fill(); return; }
      clearTimeout(searchTimer);
      searchTimer = setTimeout(readList, 250);
    });
    fill();
    const notes = noticeNodes({ site: true });
    view.replaceChildren(head, downloadOffer((key) => key.startsWith('title:')), ...notes, list, more);
  }
  function topicRow(topic, rank) {
    const row = el('li', 'bbs-topic-row');
    const titleBox = el('div');
    if (topic.closed) titleBox.append(el('span', 'bbs-tag closed', T('終了')));
    const title = link(topicHref(topic), 'bbs-topic-title', titleOf(topic));
    // 自動で翻訳する / タイトルを翻訳: the title in the reader's language (the original on hover).
    if (!hidden(topic.accountRef) && (state.autoTranslate || trList)) {
      const key = 'title:' + topic.short;
      const done = tr.get(key);
      if (done?.status === 'done' && !done.same) {
        title.textContent = applyTranslation(topic.title, done.map);
        title.title = T('機械翻訳。原文：{title}', { title: topic.title });
        title.classList.add('translated');
      } else if (!done && offers(topic.title, null, titleHint(topic))) {
        queueTranslate(key, { text: topic.title, hint: titleHint(topic) }, {});
      }
    }
    titleBox.append(title, el('span', 'bbs-count', '(' + topic.count + ')'));
    const sub = el('div', 'bbs-topic-sub');
    // The newest comment's words, but not from a CAW NAME you block (or that blocks you).
    const last = topic.comments.findLast((c) => !c.deleted && !c.head && !hidden(c.accountRef));
    // 「〇分前」 (the last comment's time) at the end of this line, on every screen (2026-12-02, the owner:
    // 「@〇〇 が立てたトピック　最新 N：名前「…」」 then the time).
    const when = el('span', 'bbs-when', agoText(topic.lastAt, Date.now() / 1000, state.timeZone));
    when.title = T('最後の書き込み {time}', { time: bbsTime(topic.lastAt, state.timeZone) });
    // The gap is after the words (not before the time), so a time that goes to the next line starts at its edge.
    sub.append(el('span', 'bbs-topic-words', T('{handle} が立てたトピック', { handle: handleOf(topic.accountRef) }) + (last
      ? T('　最新 {no}：{name}「{text}」', { no: last.no, name: nameOf(last.accountRef), text: clip(plainText(last.post.text, topic), 40) }) : '')), when);
    row.append(el('span', 'bbs-rank', String(rank)), titleBox, sub);
    return row;
  }
  /** A comment's text with its anchors written as >>N (for one-line excerpts). */
  function plainText(text, topic) {
    return textParts(text, state.board, topic).map((part) => (part.type === 'text' ? part.text
      : part.head && !part.here ? '『' + titleOf(part.topic) + '』' : '>>' + part.no + (part.to ? '-' + part.to : '')))
      .join('').replace(/\s+/g, ' ').trim();
  }
  /** The waiting send's note (every page); with `site`, the site's own lines too (the topic list only, one quiet line). */
  function noticeNodes({ site = false } = {}) {
    const nodes = [];
    if (site) for (const line of backend.notices?.() || []) nodes.push(el('p', 'bbs-site-line', line));
    const pending = backend.pendingNote?.();
    if (pending) {
      const note = el('p', 'bbs-notice', pending + ' ');
      // 「前の送信結果を確認」 here; 自分で送る / 送るのをやめる are 42GRAM's (with 「← 掲示板に戻る」).
      if (backend.checkPending) note.append(button('bbs-chip', T('前の送信結果を確認'), checkPendingClick), ' ');
      if (backend.links?.social) note.append(toSocial(backend.links.social, '', T('42GRAM を開く')));
      nodes.push(note);
    }
    return nodes;
  }
  function renderTopic(route) {
    box = null;
    const topic = state.board.topic(route.short);
    if (!topic) {
      view.replaceChildren(el('p', 'bbs-empty', T('このトピックは見つかりません。まだ記録が読み込まれていないか、アドレスが違います。')), link('#/', '', T('トピック一覧へ')));
      return;
    }
    const head = el('header', 'bbs-topic-head');
    head.append(titleBlock(topic));
    const meta = el('p', 'bbs-topic-meta');
    meta.textContent = T('立てた人 {name}（{handle}）・{time}・{count} / {limit} コメント', {
      name: nameOf(topic.accountRef), handle: handleOf(topic.accountRef), time: bbsTime(topic.post.anchoredAt, state.timeZone), count: topic.count, limit: COMMENT_LIMIT
    });
    head.append(meta);
    // 共有 (2026-12-13, the owner): this topic's address (<site>/bbs/#/t/<short id>). Not for a deleted topic.
    if (!topic.deleted) head.append(shareMenu(shareUrl(win.location, topicHref(topic)), { face: 'chip', buttonClass: 'bbs-chip', doc, win }));
    const whole = topicTranslateButton(topic);
    if (whole) head.append(whole);
    // (A comment pressed by itself asks on its own row; asked by itself, here once.)
    head.append(downloadOffer((key, what) => what.auto && (key === 'title:' + topic.short || what.topic?.short === topic.short)));
    const parts = [head, ...noticeNodes()];
    if (topic.deleted) parts.push(el('p', 'bbs-notice', T('このトピックは、立てた人が削除しました。コメントは残っていますが、一覧には出ません。')));
    const backs = backLinks(topic, state.board);
    const list = el('ol', 'bbs-comments');
    list.setAttribute('aria-label', T('コメント'));
    for (const comment of topic.comments) list.append(commentNode(topic, comment, { backs }));
    if (topic.comments.length === 1) list.append(el('li', 'bbs-empty', T('まだ返信はありません。2 番目のコメントを書き込めます。')));
    if (topic.closed) list.append(closingNode(topic));
    parts.push(list);
    if (topic.overflow) parts.push(el('p', 'bbs-overflow', T('{limit} 番より後の返信が {n} 件あります（このトピックには表示しません。CAWGRAM では見られます）。', { limit: COMMENT_LIMIT, n: topic.overflow })));
    if (!topic.closed && !topic.deleted) parts.push(commentForm(topic));
    view.replaceChildren(...parts);
  }
  function closingNode(topic) {
    const note = closingNote();
    const item = el('li', 'bbs-comment bbs-closing');
    item.id = 'c-' + note.no;
    const head = el('div', 'bbs-comment-head');
    const name = el('span', '', T('名前：'));
    name.append(el('span', 'bbs-name', note.name));
    head.append(el('span', 'bbs-no', String(note.no)), name, el('span', 'bbs-handle', T('（自動のお知らせ・チェーンには記録されません）')));
    const text = el('div', 'bbs-text heat-2', note.text);
    const go = el('div', 'bbs-comment-foot');
    go.append(link('#/new/' + topic.short, 'bbs-button', T('続きのトピックを立てる')));
    item.append(head, text, go);
    return item;
  }
  function renderNew(route) {
    const from = route.from ? state.board.topic(route.from) : null;
    const key = route.from || '';
    // The continuation of a topic whose starter is blocked: its title is not copied.
    const start = !from ? { title: '', body: '' } : hidden(from.accountRef) ? { ...continuationDraft(from), title: '' } : continuationDraft(from);
    if (!state.newDrafts.has(key)) state.newDrafts.set(key, start);
    const draft = state.newDrafts.get(key);
    const head = el('div', 'bbs-head');
    head.append(el('h1', '', from ? T('続きのトピックを立てる') : T('トピックを立てる')));
    const form = el('section', 'bbs-form');
    if (from) form.append(el('p', 'bbs-hint', T('「{title}」の続きです。タイトルと本文は変えられます。', { title: titleOf(from) })));
    const titleLabel = el('label', '', T('タイトル（{n}文字まで）', { n: TITLE_LIMIT }));
    titleLabel.htmlFor = 'bbs-new-title';
    const title = el('input');
    title.type = 'text';
    title.id = 'bbs-new-title';
    title.autocomplete = 'off';
    title.value = draft.title;
    title.dataset.write = '';
    const titleCount = el('span', 'bbs-counter');
    const bodyLabel = el('label', '', T('最初の投稿の本文'));
    bodyLabel.htmlFor = 'bbs-new-body';
    const body = el('textarea');
    body.id = 'bbs-new-body';
    body.rows = 5;
    body.value = draft.body;
    // Locked while a write runs (what is sent was read when トピックを立てる was pressed).
    body.dataset.write = '';
    const bodyCount = el('span', 'bbs-counter');
    const problem = el('span', 'bbs-problem');
    const send = button('bbs-button', T('トピックを立てる'), () => createTopic(key), { write: true });
    let picker = null;
    const update = () => {
      draft.title = title.value;
      draft.body = body.value;
      const titleLength = textLength(title.value.trim());
      titleCount.textContent = titleLength + ' / ' + TITLE_LIMIT;
      titleCount.classList.toggle('over', titleLength > TITLE_LIMIT);
      const room = topicRoom(title.value);
      const bodyLength = textLength(body.value.trim());
      bodyCount.textContent = bodyLength + ' / ' + room;
      bodyCount.classList.toggle('over', bodyLength > room);
      let message = title.value.trim() ? titleProblem(title.value) : '';
      if (!message) { try { if (title.value.trim()) topicText(draft); } catch (error) { message = error.message; } }
      problem.textContent = message;
      // A topic needs words in its first post too (topicProblem), so the button waits for them.
      send.dataset.off = String(!title.value.trim() || !body.value.trim() || Boolean(message) || state.photoBusy);
      send.disabled = state.busy || send.dataset.off === 'true';
    };
    // Photos go with the topic post (comment 1).
    if (backend.addImage) picker = photoPicker('n:' + key, update);
    title.addEventListener('input', update);
    body.addEventListener('input', update);
    const titleBar = el('div', 'bbs-form-bar');
    titleBar.append(el('span', 'grow'), titleCount);
    const formBar = el('div', 'bbs-form-bar');
    formBar.append(...(picker ? [picker.node] : []), problem, el('span', 'grow'), bodyCount, send);
    const hint = el('p', 'bbs-hint');
    hint.append(T('記録では、タイトルが1行目、そのあとに本文が入り、場所（space）として {space} が付きます（これで 42Channel のトピックだと分かります）。トピックもコメントも 42GRAM のタイムラインには出ません（CAWGRAM には出ます）。コメントは {limit} 件で終了します。',
      { space: BBS_SPACE, limit: COMMENT_LIMIT }) + (backend.writeNote('post.create') || ''));
    form.append(titleLabel, title, titleBar, bodyLabel, body, formBar, progressLine('bbs-progress-new'), hint);
    if (picker) picker.accept(form, [title, body]);
    const off = shareOffNote();
    if (off) form.append(off);
    view.replaceChildren(head, ...noticeNodes(), form);
    update();
  }
  async function createTopic(key) {
    const draft = state.newDrafts.get(key);
    const problem = topicProblem(draft);
    if (problem) { tell(problem, 'error'); return; }
    const text = topicText(draft);
    if (state.photoBusy) return;
    const media = state.photos.get('n:' + key) || [];
    const id = await write(() => backend.createPost({ text, replyTo: null, media, label: T('トピック「{title}」', { title: clip(draft.title.trim(), 40) }) }), T('トピックを立てました。'), 'bbs-progress-new');
    if (!id) return;
    state.newDrafts.delete(key);
    state.photos.delete('n:' + key);
    goTo('#/t/' + shortPostId(id));
    const topic = state.board.topic(shortPostId(id));
    if (topic) openShare(T('トピックを立てました。42GRAM にも知らせますか？'), shareText({ kind: 'topic', topic }, backend.host), media);
  }

  // ---- 表示言語 ----
  // Every word is chosen when the page is read (i18n/index.mjs), so a new language reads the page
  // again, as 42GRAM's 設定 does. What is being typed (and the photos picked) goes across the reload.
  function languagePick() {
    const pick = el('label', 'bbs-lang');
    pick.append(T('表示言語') + ' ');
    const select = el('select');
    for (const entry of LANGUAGES) {
      const option = el('option', '', entry.label);
      option.value = entry.id;
      option.lang = entry.id;
      select.append(option);
    }
    select.value = language();
    // Not while a write is on its way (a reload would leave it unfinished).
    select.dataset.write = '';
    select.addEventListener('change', () => {
      const chosen = select.value;
      if (chosen === language() || state.busy) { select.value = language(); return; }
      let storage = null;
      try { storage = win.localStorage; createPreferences(storage).set({ language: chosen }); } catch { /* checked below */ }
      if (!storage || savedLanguage(storage) !== chosen) {
        select.value = language();
        tell(T('このブラウザーは保存できないため、言語を切り替えられません。'), 'error');
        return;
      }
      carryOver();
      win.location.reload();
    });
    pick.append(select);
    return pick;
  }
  // タイムゾーン: the same choice as 42GRAM's 設定 (idgram.preferences.v1); the times change at once.
  function readTimeZone() {
    try { return createPreferences(win.localStorage).timeZone; } catch { return state.timeZone; }
  }
  function timeZonePick() {
    const pick = el('label', 'bbs-lang');
    pick.append(T('タイムゾーン') + ' ');
    const select = el('select');
    for (const zone of TIME_ZONES) {
      const option = el('option', '', zone);
      option.value = zone;
      select.append(option);
    }
    select.value = state.timeZone;
    select.addEventListener('change', () => {
      const chosen = select.value;
      if (!isTimeZone(chosen) || chosen === state.timeZone) return;
      let saved = false;
      try {
        const store = createPreferences(win.localStorage);
        saved = store.set({ timeZone: chosen }).timeZone === chosen && createPreferences(win.localStorage).timeZone === chosen;
      } catch { /* checked below */ }
      // Not kept (a browser that cannot save): used for this visit only.
      state.timeZone = chosen;
      if (!saved) tell(T('このブラウザーは保存できないため、選んだタイムゾーンはこのページを閉じるまでです。'));
      redraw();
    });
    zoneSelect = select;
    pick.append(select);
    return pick;
  }
  // Chosen on 42GRAM (or another board tab) meanwhile: the times follow.
  win.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== PREFERENCES_KEY) return;
    const zone = readTimeZone(), auto = readAutoTranslate(), to = readTranslateTo();
    if (zone === state.timeZone && auto === state.autoTranslate && to === state.translateTo) return;
    state.timeZone = zone;
    state.autoTranslate = auto;
    if (zoneSelect) zoneSelect.value = zone;
    const autoBox = doc.querySelector('.bbs-auto-tr input');
    if (autoBox) autoBox.checked = auto;
    if (to !== state.translateTo) { setTranslateTo(to); renderFoot(); return; }
    redraw();
  });
  const CARRY_KEY = 'idgram.bbs.carry.v1';
  /** Before reading the page again: the drafts and picked photos, for this tab (sessionStorage). */
  function carryOver() {
    const photos = [...state.photos].map(([key, list]) => [key, list.map(({ cid, mime, sizeBytes }) => ({ cid, mime, sizeBytes }))]);
    try { win.sessionStorage.setItem(CARRY_KEY, JSON.stringify({ drafts: [...state.drafts], newDrafts: [...state.newDrafts], photos })); }
    catch { /* typed text is not kept */ }
  }
  function takeCarried() {
    let data = null;
    try {
      data = JSON.parse(win.sessionStorage.getItem(CARRY_KEY) || 'null');
      win.sessionStorage.removeItem(CARRY_KEY);
    } catch { return; }
    const pairs = (list) => (Array.isArray(list) ? list.filter((pair) => Array.isArray(pair) && typeof pair[0] === 'string') : []);
    for (const [key, text] of pairs(data?.drafts)) if (typeof text === 'string') state.drafts.set(key, text);
    for (const [key, draft] of pairs(data?.newDrafts)) {
      if (draft && typeof draft.title === 'string' && typeof draft.body === 'string') state.newDrafts.set(key, { title: draft.title, body: draft.body });
    }
    for (const [key, list] of pairs(data?.photos)) {
      const photos = (Array.isArray(list) ? list : []).filter((p) => p && typeof p.cid === 'string').slice(0, MAX_IMAGES);
      if (photos.length) state.photos.set(key, photos);
    }
  }
  takeCarried();
  // Reloading the page (更新, F5, pull to refresh) keeps what was typed too: the tab's sessionStorage is
  // written as the page goes away and read back once above (2026-12-09, the owner).
  win.addEventListener?.('pagehide', () => {
    if (state.drafts.size || state.newDrafts.size || state.photos.size) carryOver();
  });

  // ---- 翻訳 (docs/TRANSLATION.md) ----
  // A key per thing translated: a post's id, or 'title:' + a topic's short id. What is shown is
  // the original unless the key is in `shown`; translations are never written anywhere.
  const tr = new Map();     // key → { status: 'busy' | 'done' | 'failed', map, source, same, error }
  const shown = new Set();
  const trTopics = new Set(); // topics with 「このトピックを翻訳」 on
  let trList = false;         // 「タイトルを翻訳」 on in the list (this visit only)
  let trGen = 0;              // goes up when 翻訳する言語 changes: what was on its way is dropped
  /** The language posts are translated into: 翻訳する言語 when this page can, else the display language. */
  const target = () => (state.translateTo && targetList.includes(state.translateTo) ? state.translateTo : language());
  function readAutoTranslate() {
    try { return createPreferences(win.localStorage).autoTranslate; } catch { return false; }
  }
  function readTranslateTo() {
    try { return createPreferences(win.localStorage).translateTo; } catch { return state.translateTo ?? null; }
  }
  /** 翻訳する言語 changed (here or in another tab): the translations into the old one are dropped. */
  function setTranslateTo(chosen) {
    const before = target();
    state.translateTo = chosen;
    if (target() === before) return;
    trGen++;
    tr.clear();
    shown.clear();
    waiting.length = 0;
    redraw();
  }
  /** The words of a recorded text (its anchors and board links left out), to tell its language. */
  const wordsOf = (text, topic) => (topic ? textParts(text, state.board, topic).filter((p) => p.type === 'text').map((p) => p.text).join('\n') : text);
  const offers = (text, topic, hint = null) => trReady && translator.available && (translator.offers
    ? translator.offers(wordsOf(text, topic), target(), hint) : needsTranslation(wordsOf(text, topic), target()));
  /**
   * The topic's language (its body's), for a title or comment that does not tell by itself
   * ("【雑談】42GRAM BBS 総合 Part1"; 「名言」, which could be Chinese, in a Japanese topic).
   */
  const titleHint = (topic) => (topic ? guessSourceLanguage(topic.body || '') || null : null);
  // Models that finished loading so far (a translation that began before one arrived tries again).
  let arrivals = 0;
  const piecesOf = (text, topic) => [...new Set(topic
    ? textParts(text, state.board, topic).filter((p) => p.type === 'text').flatMap((p) => translatablePieces(p.text))
    : translatablePieces(text))];
  // A few at a time, so a long topic does not flood the translation server; one language
  // after another (Bergamot keeps two languages' models in memory, and loads the others again).
  const waiting = []; // { run, lang }
  let working = 0, lastLang = null;
  function queueTranslate(key, what, options = {}) {
    const lang = guessSourceLanguage(wordsOf(what.text, what.topic), what.hint) || '';
    waiting.push({ run: () => translateKey(key, what, options), lang });
    pump();
  }
  function pump() {
    while (working < 2 && waiting.length) {
      const same = waiting.findIndex((w) => w.lang === lastLang);
      const { run, lang } = waiting.splice(same >= 0 ? same : 0, 1)[0];
      lastLang = lang;
      working++;
      Promise.resolve().then(run).catch(() => {}).finally(() => { working--; pump(); });
    }
  }
  // `pageNotice`: pressed by 「このトピックを翻訳」, so a needed download is asked in the page's one
  // notice (under that button), not again on this row.
  async function translateKey(key, { text, topic = null, hint = null }, { userAction = false, download = false, bytes = 0, pageNotice = false } = {}) {
    const have = tr.get(key);
    if (have?.status === 'busy') return;
    if (have?.status === 'done') { shown.add(key); refresh(key); return; }
    const pieces = piecesOf(text, topic);
    if (!pieces.length) return;
    tr.set(key, { status: 'busy', loading: download ? bytes : 0 });
    shown.add(key);
    refresh(key);
    const seen = arrivals, gen = trGen;
    let out = null, error = null;
    try { out = await translator.translate(pieces, target(), { userAction, download, hint }); } catch (thrown) { error = thrown || new Error(); }
    // 翻訳する言語 changed meanwhile: this was for the old one.
    if (gen !== trGen) return;
    if (out) {
      tr.set(key, { status: 'done', map: new Map(pieces.map((piece, i) => [piece, out.results[i].text])), source: out.source, same: out.same });
    } else {
      // Bergamot's model for this language is not in this browser yet: ask first (it is big).
      // A model arrived while this one was asking: try again (it is likely the same one).
      if (error?.code === 'download' && !download && arrivals !== seen) {
        tr.delete(key);
        queueTranslate(key, { text, topic, hint }, { userAction });
        return;
      }
      // Asked by 自動で翻訳する / このトピックを翻訳 (auto): one notice for the page (downloadOffer).
      if (error?.code === 'download') tr.set(key, { status: 'download', bytes: error.bytes, text, topic, hint, auto: !userAction || pageNotice });
      // Started by itself (自動で翻訳する) and could not be done: nothing is said; 「翻訳する」
      // stays, and pressing it says why.
      else if (!userAction) tr.set(key, { status: 'skipped' });
      else tr.set(key, { status: 'failed', error: error.message || T('翻訳できませんでした。') });
    }
    refresh(key);
    refresh('offer');
    // The model is here now: the others that waited for it are translated too.
    if (download && tr.get(key)?.status === 'done') {
      arrivals++;
      for (const [other, what] of [...tr]) {
        if (what.status !== 'download') continue;
        tr.delete(other);
        queueTranslate(other, { text: what.text, topic: what.topic, hint: what.hint });
      }
      // 「このトピックを翻訳」・「自動で翻訳する」: the ones not tried yet start on the redraw.
      if (trTopics.size || trList || state.autoTranslate) redraw();
    }
  }
  /** "約 38 MB" */
  const sizeText = (bytes) => T('約 {mb} MB', { mb: String(Math.max(1, Math.round(bytes / 1e6))) });
  /** Draws again what shows `key` (comments, the topic's title, the list's titles). */
  function refresh(key) {
    if (key.startsWith('title:') && state.route.view === 'topics') { redraw(); return; }
    for (const node of doc.querySelectorAll('[data-tr-key]')) {
      if (node.dataset.trKey === key && blocks.has(node)) node.replaceWith(blocks.get(node)());
    }
  }
  const blocks = new WeakMap(); // a drawn block → how to draw it again
  function keep(node, draw) { blocks.set(node, draw); return node; }
  /** The words shown for a recorded text: translated when the reader chose to (anchors stay links). */
  function wordsNodes(key, text, topic) {
    const done = tr.get(key);
    if (!shown.has(key) || done?.status !== 'done' || done.same) return textNodes(text, topic);
    return textParts(text, state.board, topic).flatMap((part) => (part.type === 'text'
      ? urlNodes(applyTranslation(part.text, done.map)) : [anchorNode(part, true)]));
  }
  /** 「翻訳する」 / 「翻訳しています…」 / 「機械翻訳（英語 → 日本語） 原文を表示」 … for `key`, or null. */
  function translateRow(key, text, topic, hint = null) {
    const done = tr.get(key)?.status === 'skipped' ? null : tr.get(key);
    if (!done && !offers(text, topic, hint)) return null;
    const row = el('div', 'bbs-tr');
    const name = (code) => languageName(code, locale());
    if (!done) {
      row.append(button('bbs-tr-button', T('翻訳する'), () => translateKey(key, { text, topic, hint }, { userAction: true })));
    } else if (done.status === 'busy') {
      row.append(el('span', 'bbs-tr-note', done.loading ? T('翻訳データを読み込んでいます…（{size}）', { size: sizeText(done.loading) }) : T('翻訳しています…')));
    } else if (done.status === 'download') {
      // Once per language on this device: the model comes from this site, then stays in the browser.
      // Pressed here: the whole sentence; asked by itself: the sentence is once at the top.
      const load = () => { tr.delete(key); translateKey(key, { text, topic, hint }, { userAction: true, download: true, bytes: done.bytes }); };
      if (done.auto) row.append(button('bbs-tr-button', T('読み込んで翻訳（{size}）', { size: sizeText(done.bytes) }), load));
      else {
        row.append(el('span', 'bbs-tr-note', T('訳すには、翻訳データ（{size}）をこの端末に一度読み込みます。次からはすぐに訳せます。', { size: sizeText(done.bytes) }) + ' '),
          button('bbs-tr-button', T('読み込んで翻訳'), load));
      }
    } else if (done.status === 'failed') {
      row.append(el('span', 'bbs-tr-note error', done.error + ' '),
        button('bbs-tr-button', T('もう一度'), () => { tr.delete(key); translateKey(key, { text, topic, hint }, { userAction: true }); }));
    } else if (done.same) {
      row.append(el('span', 'bbs-tr-note', done.source ? T('{lang}の文なので、翻訳はありません。', { lang: name(done.source) }) : T('翻訳はありません。')));
    } else if (shown.has(key)) {
      row.append(el('span', 'bbs-tr-note', done.source ? T('機械翻訳（{from} → {to}）', { from: name(done.source), to: name(target()) }) : T('機械翻訳')),
        button('bbs-tr-button', T('原文を表示'), () => { shown.delete(key); refresh(key); }));
    } else {
      row.append(button('bbs-tr-button', T('翻訳を表示'), () => { shown.add(key); refresh(key); }));
    }
    return row;
  }
  /** A comment's words with its translation row (comment 1: the text under the topic's title). */
  function textBlock(topic, comment, preview) {
    const key = comment.postId;
    const text = comment.head ? (topic.body || topic.title) : comment.post.text;
    const draw = () => {
      const block = el('div', 'bbs-textblock');
      block.dataset.trKey = key;
      const body = el('div', 'bbs-text heat-' + heatTier(state.votes.likeCount(comment.postId)));
      if (comment.parentNo) body.append(anchorNode({ topic, no: comment.parentNo, here: true }, !preview), doc.createTextNode(' '));
      body.append(...wordsNodes(key, text, topic));
      if (shown.has(key) && tr.get(key)?.status === 'done' && !tr.get(key).same) {
        body.classList.add('translated');
        body.lang = target();
      }
      block.append(body);
      // The preview of an anchor shows the translation if there is one, without buttons.
      const row = preview ? null : translateRow(key, text, topic, titleHint(topic));
      if (row) block.append(row);
      return keep(block, draw);
    };
    if (!preview && !tr.has(key) && (state.autoTranslate || trTopics.has(topic.short)) && offers(text, topic, titleHint(topic))) {
      queueTranslate(key, { text, topic, hint: titleHint(topic) });
    }
    return draw();
  }
  /** The topic's title (h1), translated with the topic when the reader chose to. */
  function titleBlock(topic) {
    const key = 'title:' + topic.short;
    const draw = () => {
      const block = el('div', 'bbs-textblock');
      block.dataset.trKey = key;
      const done = tr.get(key);
      const translated = !hidden(topic.accountRef) && shown.has(key) && done?.status === 'done' && !done.same;
      const h1 = el('h1', translated ? 'translated' : '', translated ? applyTranslation(topic.title, done.map) : titleOf(topic));
      if (translated) h1.lang = target();
      block.append(h1);
      if (!hidden(topic.accountRef) && done && done.status !== 'busy') {
        const row = translateRow(key, topic.title, null, titleHint(topic));
        if (row) block.append(row);
      }
      return keep(block, draw);
    };
    if (!hidden(topic.accountRef) && !tr.has(key) && (state.autoTranslate || trTopics.has(topic.short)) && offers(topic.title, null, titleHint(topic))) {
      queueTranslate(key, { text: topic.title, hint: titleHint(topic) });
    }
    return draw();
  }
  /**
   * The notice for 自動で翻訳する / このトピックを翻訳 when Bergamot's model is not in this browser
   * yet: once at the top of the page (the comments have a short button), for the comments and
   * titles `mine` picks. Empty when nothing waits.
   */
  function downloadOffer(mine) {
    const draw = () => {
      const box = el('div', 'bbs-tr bbs-tr-offer');
      box.dataset.trKey = 'offer';
      const first = [...tr].find(([key, what]) => what.status === 'download' && mine(key, what));
      if (first) {
        const [key, what] = first;
        box.append(el('span', 'bbs-tr-note', T('訳すには、翻訳データ（{size}）をこの端末に一度読み込みます。次からはすぐに訳せます。', { size: sizeText(what.bytes) }) + ' '),
          button('bbs-tr-button', T('読み込んで翻訳'), () => {
            tr.delete(key);
            translateKey(key, { text: what.text, topic: what.topic, hint: what.hint }, { userAction: true, download: true, bytes: what.bytes });
          }));
      }
      return keep(box, draw);
    };
    return draw();
  }
  /**
   * 「タイトルを翻訳」 / 「翻訳をやめる」 above the list, when some title is in another language and
   * 自動で翻訳する is off (on, they are translated already). For this visit only, not saved.
   */
  function listTranslateButton() {
    if (!translator.available || state.autoTranslate) return null;
    if (trList) {
      return button('bbs-chip', T('翻訳をやめる'), () => { trList = false; redraw(); });
    }
    const offered = state.board.topics.filter((t) => !hidden(t.accountRef) && offers(t.title, null, titleHint(t)));
    if (!offered.length) return null;
    const chip = button('bbs-chip', T('タイトルを翻訳'), () => {
      trList = true;
      // The first with the press (a language pack may be fetched, or the download asked once
      // at the top of the list); the rest when the list is drawn again.
      const [first] = offered;
      translateKey('title:' + first.short, { text: first.title, hint: titleHint(first) }, { userAction: true }).then(() => redraw());
      redraw();
    });
    chip.title = T('ほかの言語のタイトルを「翻訳する言語」に訳します（機械翻訳。記録は原文のまま）。');
    return chip;
  }
  /**
   * 「このトピックを翻訳」 / 「翻訳をやめる」, when something in the topic is in another language and
   * 自動で翻訳する is off (on, the topic is translated already, as the list's titles are).
   */
  function topicTranslateButton(topic) {
    if (!translator.available || state.autoTranslate) return null;
    const visible = topic.comments.filter((c) => !c.deleted && !hidden(c.accountRef));
    const textOf = (c) => (c.head ? (topic.body || topic.title) : c.post.text);
    const titleOffered = !hidden(topic.accountRef) && offers(topic.title, null, titleHint(topic));
    const comments = visible.filter((c) => offers(textOf(c), topic, titleHint(topic)));
    if (!titleOffered && !comments.length) return null;
    if (trTopics.has(topic.short)) {
      return button('bbs-chip', T('翻訳をやめる'), () => {
        trTopics.delete(topic.short);
        shown.delete('title:' + topic.short);
        for (const c of visible) shown.delete(c.postId);
        redraw();
      });
    }
    return button('bbs-chip', T('このトピックを翻訳'), () => {
      trTopics.add(topic.short);
      // The first one with the press (a language pack may be fetched), the rest after it.
      const jobs = [];
      if (titleOffered) jobs.push(['title:' + topic.short, { text: topic.title, hint: titleHint(topic) }]);
      for (const c of comments) jobs.push([c.postId, { text: textOf(c), topic, hint: titleHint(topic) }]);
      const [first, ...rest] = jobs;
      translateKey(first[0], first[1], { userAction: true, pageNotice: true }).then(() => {
        // The first asks before a model is fetched; the rest follow once it is here.
        if (tr.get(first[0])?.status === 'download') return;
        for (const [key, what] of rest) queueTranslate(key, what);
      });
      redraw();
    });
  }
  function autoTranslatePick() {
    const pick = el('label', 'bbs-lang bbs-auto-tr');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = state.autoTranslate;
    box.addEventListener('change', () => {
      state.autoTranslate = box.checked;
      try { createPreferences(win.localStorage).set({ autoTranslate: box.checked }); } catch { /* this visit only */ }
      redraw();
    });
    pick.append(box, ' ' + T('自動で翻訳する'));
    pick.title = T('ほかの言語のコメントとタイトルを、押さなくても「翻訳する言語」に訳します（機械翻訳。記録は原文のまま）。');
    return pick;
  }
  /**
   * 翻訳する言語: the language comments and titles are translated into, apart from the display
   * language (the buttons and notes stay in that). Kept with 42GRAM's 設定 (translateTo).
   */
  function translateToPick() {
    const pick = el('label', 'bbs-lang bbs-tr-to');
    pick.append(T('翻訳する言語') + ' ');
    const select = el('select');
    const same = el('option', '', T('表示言語と同じ（{lang}）', { lang: languageName(language(), locale()) }));
    same.value = '';
    select.append(same);
    for (const code of targetList) {
      if (code === language()) continue;
      // In its own language (to be found by its readers), and in the screen's.
      const native = languageName(code, code), here = languageName(code, locale());
      const option = el('option', '', native === here ? native : T('{native}（{name}）', { native, name: here }));
      option.value = code;
      option.lang = code;
      select.append(option);
    }
    // (Drawn with the foot, before target() is set up: the same choice, worked out here.)
    const now = state.translateTo && targetList.includes(state.translateTo) && state.translateTo !== language() ? state.translateTo : '';
    select.value = now;
    select.addEventListener('change', () => {
      const chosen = select.value || null;
      try { createPreferences(win.localStorage).set({ translateTo: chosen }); } catch { /* this visit only */ }
      setTranslateTo(chosen);
    });
    pick.title = T('コメントとタイトルを訳す先の言語です。ボタンなどの画面の文は「表示言語」のままです。');
    pick.append(select);
    return pick;
  }

  // ---- CAW NAME ----
  /** A small round mark with the first letter of the name (the board shows no icons). */
  function tileOf(ref) {
    const tile = el('span', 'bbs-tile', [...nameOf(ref)][0] || '#');
    let hash = 0;
    for (const ch of String(ref)) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    tile.dataset.hue = String(hash % 6);
    tile.setAttribute('aria-hidden', 'true');
    return tile;
  }
  /** 「CAW NAME を切り替える」: 42GRAM's 「CAW NAME でログイン」 (name-views.mjs). The choice is kept where 42GRAM keeps it. */
  function renderLogin() {
    const account = backend.account();
    const page = el('div', 'bbs-login');
    page.append(link(state.back || '#/', 'bbs-back', T('← 戻る')));
    if (!backend.loginAccounts) {
      page.append(el('p', 'bbs-empty', T('ここでは CAW NAME を切り替えられません。')));
      view.replaceChildren(page);
      return;
    }
    const profileName = (ref) => profiles()[ref]?.name || '';
    const accounts = account.connected ? backend.loginAccounts().map(({ ref, tokenId, active }) => ({
      tokenId, active, handle: handleOf(ref), name: profileName(ref), tile: tileOf(ref)
    })) : [];
    const screen = createLoginView({ doc, accounts, adapter: {
      connected: account.connected, onConnect: connectClick, onLogin: (tokenId) => logInAs(tokenId),
      mintHref: backend.links?.mint || null
    } });
    // Minting is 42GRAM's screen; it then offers 「← 掲示板に戻る」.
    const mint = screen.querySelector('a.names-link');
    if (mint) mint.replaceWith(toSocial(mint.href, mint.className, mint.textContent));
    // A phone browser cannot sign: the same page in the MetaMask app instead.
    const app = !account.connected && backend.walletApp?.();
    const connect = screen.querySelector('button.post-button');
    if (app && connect) connect.replaceWith(link(app.href, 'post-button', app.label));
    page.append(screen);
    const note = backend.loginNote?.() || T('ここで選んだ CAW NAME は、42GRAM でもそのまま使われます（42GRAM で選んだものも、掲示板で使われます）。');
    page.append(el('p', 'bbs-hint', note));
    view.replaceChildren(page);
  }
  async function logInAs(tokenId) {
    if (state.busy) return;
    setBusy(true);
    try {
      await backend.logInAs(tokenId);
      await reload();
    } catch (error) {
      tell(error.message || T('切り替えられませんでした。'), 'error');
      return;
    } finally { setBusy(false); }
    const ref = backend.account().ref;
    tell(T('{ownNameWithHandle} でログインしました。', { ownNameWithHandle: nameOf(ref) + ' ' + handleOf(ref) }), 'ok');
    goTo(state.back || '#/');
  }
  // MetaMask changed its account or network: the bar, ❤ / 👎 and 削除 follow the wallet now in use.
  backend.watchWallet?.(async ({ text, kind }) => {
    try { await reload(); } catch { /* shown at the next reload */ }
    tell(text, kind);
    redraw();
  });
  // Switched in another tab (42GRAM or the board): show the CAW NAME in use now.
  backend.watchAccount?.(async () => {
    const before = state.ref;
    try { await reload(); } catch { return; }
    const now = state.ref;
    if (now !== before && now) tell(T('ほかの画面で CAW NAME が切り替わりました。いまは {who} で書き込みます。', { who: nameOf(now) + ' ' + handleOf(now) }), 'ok');
    redraw();
  });

  // ---- Routes ----
  function goTo(hash) {
    if (win.location.hash === hash) { state.route = parseBbsRoute(hash); state.scroll = 'route'; render(); return; }
    win.location.hash = hash;
  }
  function jumpTo(no) {
    const topic = state.route.view === 'topic' ? state.board.topic(state.route.short) : null;
    if (topic) goTo(topicHref(topic, no));
  }
  function render() {
    hidePop();
    renderMe();
    const route = state.route;
    navTopics.toggleAttribute('aria-current', route.view === 'topics');
    if (route.view === 'topics') navTopics.setAttribute('aria-current', 'page');
    navNew.toggleAttribute('aria-current', route.view === 'new');
    if (route.view === 'new') navNew.setAttribute('aria-current', 'page');
    if (!state.board) { view.replaceChildren(el('p', 'bbs-empty', T('読み込んでいます…'))); return; }
    // This page's records are read now (a view).
    if (needsView(route)) {
      view.replaceChildren(el('p', 'bbs-empty', T('読み込んでいます…')));
      loadView();
      return;
    }
    if (route.view === 'anchor') {
      const at = state.board.resolve(route.short);
      if (at) { win.location.replace(topicHref(at.topic, at.no)); return; }
      view.replaceChildren(el('p', 'bbs-empty', T('このアンカーの書き込みは見つかりません。')), link('#/', '', T('トピック一覧へ')));
      return;
    }
    if (route.view === 'topic') renderTopic(route);
    else if (route.view === 'new') renderNew(route);
    else if (route.view === 'login') renderLogin();
    else renderTopics();
    const how = state.scroll;
    state.scroll = 'top';
    if (how === 'keep') return;
    if (route.view === 'topic' && route.no) {
      const target = doc.getElementById('c-' + route.no);
      if (target) {
        target.classList.remove('target');
        void target.offsetWidth;
        target.classList.add('target');
        target.scrollIntoView({ block: 'center' });
        return;
      }
    }
    if (how === 'top' || how === 'route') win.scrollTo(0, 0);
  }
  win.addEventListener('hashchange', (event) => {
    const before = state.route;
    state.route = parseBbsRoute(win.location.hash);
    // 「CAW NAME を切り替える」 comes back to where it was opened from.
    if (state.route.view === 'login' && before.view !== 'login') {
      let from = '#/';
      try { from = new URL(event.oldURL).hash || '#/'; } catch { /* the topic list */ }
      state.back = from;
    }
    state.scroll = 'route';
    render();
  });

  async function start() {
    render();
    try {
      await reload();
      tell('');
    } catch (error) {
      tell(error.message || T('記録を読み込めませんでした。'), 'error');
    }
    render();
    // After a reload the wallet may still allow this site: no need to press 「ウォレットをつなぐ」 again.
    // Read again with the wallet: its Deposit and its CAW NAMEs' names show at once.
    if (backend.restore && state.board && (await backend.restore())) {
      try { await reload(); } catch { /* the next reload */ }
      redraw();
    }
    // Pull down at the top of the page (phones): read the records again now (as the quiet reload does).
    createPullRefresh({ doc, win, canRefresh: () => !state.busy && !state.photoBusy, refresh: async () => {
      try { await reload(); redraw(); } catch (error) { tell(error.message || T('記録を読み込めませんでした。'), 'error'); }
    } });
    if (backend.poll) {
      win.setInterval(async () => {
        const typing = doc.activeElement && ['TEXTAREA', 'INPUT'].includes(doc.activeElement.tagName);
        if (state.busy || state.photoBusy || typing || doc.visibilityState !== 'visible') return;
        try { await reload(); redraw(); } catch { /* the next round tries again */ }
      }, backend.poll * 1000);
    }
  }
  start();
  return { reload, render, state };
}
