// SPDX-License-Identifier: AGPL-3.0-or-later
import './public.css';
import './local.css';
import { TEXT_SIZES, THEMES, currentTextSize, currentTheme, setTextSize, setTheme } from './theme.mjs';
import {
  BrowserProvider, Contract, JsonRpcProvider, getAddress, hexlify, keccak256
} from 'ethers';
import {
  ACCOUNT_ACTION_KINDS, CLIENT_42GRAM, POST_ACTION_KINDS, accountRef, createBody, deriveWriteContext, formatMediaCid, parseAccountRef,
  signEnvelope, validateText, withClient
} from './protocol.mjs';
import { accountsShown, buildTimeline, followLists, replyCounter, summarizeSocial, withoutDeleted } from './social.mjs';
import { LIST_VIEWS, pageOf, unreadOf, viewKey, viewQuery } from './page-view.mjs';
import { emptyFollowText, followSummary, followTabs } from './follow-list.mjs';
import { chainLabel, formatHandle, labelMeans, parseFollowInput, parseHandle } from './handles.mjs';
import { fetchBlockLists, fetchOwnedNfts, fetchPinLists, fetchProfiles, saveBlockList, savePinList, saveProfile as storeProfile } from './profile-client.mjs';
import { BLOCKED_BY_TEXT, createBlocks } from './blocks.mjs';
import { createReplyBox, createSentNotice, flashCard } from './inline-reply.mjs';
import { icon } from './icons.mjs';
import { accountHref, parseRoute, routeHref } from './router.mjs';
import { findOwnedNft, parseIconLink } from './icon-link.mjs';
import { matchesSearch, searchTerms } from './search.mjs';
import { captureTimelineAnchor, decorateNav, markNav, restoreTimelineAnchor, setBadge } from './shell.mjs';
import { buildNotifications, countUnread } from './notifications.mjs';
import { MAX_IMAGES, checkImage, useMediaWords } from './media.mjs';
import { createCropDialog } from './crop-dialog.mjs';
import { mediaUrl, missingImages, releaseImages, uploadImage } from './media-upload.mjs';
import { formatCaw, nameProblem, ownedAccounts, wholeCaw } from './caw-names.mjs';
import { createLoginView, createMintView } from './name-views.mjs';
import { createComposeDialog } from './compose-dialog.mjs';
import { REPEAT_WARNING, repeatsLastPost } from './repeat-post.mjs';
import { createFoldStore, threadClasses, threadItems, threadLines, threadToggle } from './threads.mjs';
import { conversationEntries, makeCardOpenable, postPageHead } from './conversation.mjs';
import { SIGN_REJECTED, createTrialWriter, isRejection, pendingMessage } from './trial-writer.mjs';
import { createNamesMinter, mintPendingMessage } from './names-mint.mjs';
import { mintConfirmText, mintNotice } from './mint-words.mjs';
import { cawText, createDepositBox, depositConfirmText, depositWords, parseWholeCaw, withdrawConfirmText } from './caw-deposit.mjs';
import { PREFERENCES_KEY, TIME_ZONES, createPreferences, formatFullTime, formatPostTime } from './preferences.mjs';
import { createPostTranslation } from './post-translation.mjs';
import { guessSourceLanguage } from './translate.mjs';
import { createHiddenList } from './hidden-list.mjs';
import { createBookmarks } from './bookmarks.mjs';
import { MAX_BELLS, createBells } from './bells.mjs';
import { createSideDrawer } from './side-drawer.mjs';
import { BUY_GUIDE_LINK, writeMessage as writeMessageTo } from './message-links.mjs';
import { softCapWarningText } from './deposit-guard.mjs';
import { checkValidator, readChoice, saveChoice, validatorBase } from './validator-choice.mjs';
import { sendersOf, validatorNameRef } from './validator-stats.mjs';
import { selectInfiniteDrive } from './trial-wallet-network.mjs';
import { modeOf, pickViewer, stateMatches, syncToHead, viewerTokens } from './view-mode.mjs';
import { SITES, ownSiteHosts } from './site-config.mjs';
import { dropExternalBrowserMark, isLineBrowser, walletAppLink } from './mobile-wallet.mjs';
import { closeOnOutsideTap } from './dialog-dismiss.mjs';
import { createPullRefresh } from './pull-refresh.mjs';
import { fastScrollIntoView } from './fast-scroll.mjs';
import { commentLimit, halfQuoteText, quoteIndex, quoteText, splitQuote } from './quote.mjs';
import { boardLinkParts, siteBoardHosts, withoutSpaces } from './bbs-data.mjs';
import { urlLink, urlParts } from './post-links.mjs';
import { shortPostId } from './short-id.mjs';
import { boardReturnBar } from './bbs-return.mjs';
import { LANGUAGES, T, captureStaticText, language, locale } from './i18n/index.mjs';
import { BOUND_FORMATS } from '../../shared/bound-envelope.mjs';
import { mentionParts } from '../../shared/mentions.mjs';
// Posting keys (bound-v3, docs/DELEGATION.md): 「この端末で投稿する」.
import { indexedStatus, keysOfName, makeKey, openKeyStore, parsePermit, permitData, permitHash, revokeAllData, revokeData, signerOf } from './posting-key.mjs';
import { createPermitView, createPostingKeyView } from './posting-key-view.mjs';
import { coversProfile } from './profile-schema.mjs';
// The page's own words (production.html), read before anything is drawn and shown in the chosen language.
const staticText = captureStaticText();
staticText.apply();
useMediaWords(T);
// Opened from LINE with 「ブラウザーで開く」 (?openExternalBrowser=1): the mark is not kept in the address.
dropExternalBrowserMark();

// local.html works with the local test chain. mainnet.html (data-mode
// "mainnet-read") shows Infinite Drive records and cannot sign or send anything.
const MODE = modeOf(document.documentElement.dataset.mode);
// 引用 ReCAW links point at the site's own address (a custom domain later; old links still work).
const QUOTE_HOST = (MODE.site && SITES[MODE.site]?.host) || location.host;
// 42Channel (/bbs/ of this site): links to its topics and comments in a post open the board
// (postTextNode). None on pages with no board (the trial and local views).
const BOARD_HOSTS = MODE.site ? siteBoardHosts(SITES[MODE.site]) : [];
// Our own sites: their addresses in posts open without asking (post-links.mjs, 2026-12-09).
const OWN_HOSTS = ownSiteHosts();
const quoteIndexes = new WeakMap();
/** The quotes of the snapshot shown now (quote.mjs). */
function quotes() {
  const snapshot = state.snapshot;
  if (!snapshot) return quoteIndex([]);
  if (!quoteIndexes.has(snapshot)) quoteIndexes.set(snapshot, quoteIndex(snapshot.posts || []));
  return quoteIndexes.get(snapshot);
}
const READ_ONLY = !MODE.canWrite;
// Anchor V4 Bound (bound-v1, and bound-v3 with posting keys): every record is signed twice in
// MetaMask, the content (CAWDBEvent) and then a seal over its exact bytes (EnvelopeSeal), so a
// validator cannot change or swap what is sent. The words before signing say so.
const BOUND = BOUND_FORMATS.includes(MODE.contracts?.anchorFormat);
const SIGNS = BOUND ? T('「署名」2回（内容と、その封）') : T('「署名」');
// mainnet-names.html ("names-trial"): reads and writes on Infinite Drive (the
// names trial). Every event goes through trial-writer.mjs: checked against the
// chain before signing and again before sending, signed and sent by the owner
// in their own wallet, and a send with an unknown result stops new sends.
const MAINNET = MODE.canWrite && Boolean(MODE.mainnet);
// Pages that ask the Indexer on this PC to read the chain before showing it.
const SYNCED_READS = READ_ONLY || MAINNET;
// Photos: on, off (MODE.media false), or 'check' (mainnet-names.html): only
// when this PC's server can reach a photo server (checkPhotos, at start).
let photosReady = MODE.media !== false && MODE.media !== 'check';
// A site where nobody uploads pictures (the testnet, site-config.mjs uploads: false): profiles
// (names, bios, NFT icons) still come from the photo server, but no photo or icon is uploaded.
const uploadsOn = () => photosReady && MODE.uploads !== false;
// The testnet site (chains.mjs): its own chain in the wallet switch and its own words.
const TESTNET = Boolean(MODE.chain?.testnet);
const CHAIN_CHOICE = MODE.chain ? { chain: MODE.chain } : {};
// Shared profiles: on (local), off, or 'check' — on once the photo server
// (which also keeps profiles) answers for this chain.
const profilesOn = () => MODE.profiles === true || (MODE.profiles === 'check' && photosReady);
const photosOn = () => uploadsOn();
document.documentElement.dataset.photos = uploadsOn() ? 'on' : 'off';
const writer = MAINNET ? createTrialWriter({ ethereum: window.ethereum, contracts: MODE.contracts, pendingKey: MODE.pendingKey,
  readUrl: new URL(MODE.chainUrl, location.href).href,
  // Anchor V3 (names-v3): the owner signs; the validator sends and pays.
  validatorUrl: MODE.validatorUrl ? new URL(MODE.validatorUrl, location.href).href.replace(/\/$/, '') : null,
  kinds: ['post.create', 'post.update', 'post.delete', ...POST_ACTION_KINDS, ...ACCOUNT_ACTION_KINDS] }) : null;
// The validator (送り役) this browser chose in 設定 (validator-choice.mjs): the
// page's own, another one, or none (V4: 「自分で送る」 from the start). Audit 10.
let validatorChoice = { kind: 'default' };
// The sender in use does not answer (or not for this site): what is wrong, in plain words, or null (checkSender).
let senderDown = null;
if (writer?.v3) {
  try { validatorChoice = readChoice(window.localStorage, MODE.id); } catch { /* the page's own */ }
  if (validatorChoice.kind === 'self' && !writer.v4) validatorChoice = { kind: 'default' };
  if (validatorChoice.kind === 'custom') writer.useValidator(validatorChoice.url);
  if (validatorChoice.kind === 'self') writer.useValidator(null);
}
// Minting a name on Infinite Drive (testCAW in the trials, use permission, mint): names-mint.mjs.
const minter = writer && MODE.contracts?.token ? createNamesMinter({ ethereum: window.ethereum, writer, contracts: MODE.contracts,
  pendingKey: MODE.mintPendingKey }) : null;
// Anchor V4 (names-v4): CAW deposited in the name pays for each event (caw-deposit.mjs).
const depositBox = writer?.v4 ? createDepositBox({ ethereum: window.ethereum, writer, contracts: MODE.contracts }) : null;
// Posting keys (bound-v3, docs/DELEGATION.md): a key this browser keeps signs for the CAW NAME
// once its holder has permitted it in MetaMask (設定 →「この端末で投稿する」, posting-key-view.mjs).
// Then no MetaMask opens for a record the key was given; the validator sends it.
const KEYS = Boolean(writer?.delegating);
let keyStore = KEYS ? openKeyStore() : null;
/** This browser's keys for this chain, anchor and collection, by token id. */
const deviceKeys = new Map();
async function loadDeviceKeys() {
  if (!KEYS) return;
  let list;
  try { list = await keyStore.all(); } catch { keyStore = openKeyStore({ indexedDB: null }); list = []; }
  deviceKeys.clear();
  const C = MODE.contracts;
  for (const record of list) {
    if (record.chainId === String(C.chainId) && equals(record.anchor, C.anchor) && equals(record.nft, C.nft)) deviceKeys.set(record.tokenId, record);
  }
}
const deviceKeyOf = (tokenId) => (KEYS && tokenId !== null && tokenId !== undefined ? deviceKeys.get(String(tokenId)) || null : null);
/** The Indexer's record (snapshot.delegations) of this browser's key for a CAW NAME, or null. */
function deviceKeyEntry(tokenId) {
  const record = deviceKeyOf(tokenId);
  if (!record || !state.config) return null;
  const ref = accountRef(state.config.chainId, state.config.nftContract, tokenId);
  return (state.snapshot?.delegations || []).find((d) => d.accountRef === ref && equals(d.key, record.address)) || null;
}
const nowSeconds = () => Math.floor(Date.now() / 1000);
/** This browser signs with its own key for the CAW NAME in use: live as the Indexer shows it, and a sender chosen. */
function keyWriting() {
  if (!KEYS || writer.direct) return false;
  const token = activeTokenId();
  return token !== null && indexedStatus(deviceKeyEntry(token), nowSeconds()).state === 'live';
}
/** Records can be signed now: in the wallet, or with this browser's posting key. */
const writable = () => Boolean(state.wallet && state.signer) || keyWriting();
// A post or a mint whose result is not known yet stops every new send.
const sendStopped = () => Boolean(writer?.pending() || minter?.pending());
// V3: the stopped event is waiting at the validator, so 「自分で送る」 can send it.
// One a posting key signed (lock.key) needs the holder's wallet for that (it signs again with the holder's name).
const ownSendable = () => Boolean(writer?.v3 && writer.pending()?.via === 'validator' && !minter?.pending() &&
  (state.wallet || !writer.pending()?.key));
/** 「送るのをやめる」: an event waiting at the validator (no wallet needed: nothing is signed or sent). */
const cancelable = () => Boolean(writer?.v3 && writer.pending()?.via === 'validator');
/**
 * When the signature of the event waiting at the validator runs out, in plain
 * words ('' when nothing waits there). After that it can no longer be recorded.
 */
function pendingDeadline() {
  const lock = cancelable() ? writer.pending() : null;
  if (!/^\d+$/.test(String(lock?.expiresAt || ''))) return '';
  const at = new Date(Number(lock.expiresAt) * 1000);
  const time = at.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', timeZone: prefs.timeZone });
  return Date.now() < at.getTime()
    ? T('この記録の署名の期限は {time} です。それまでに送られなければ、送られずに終わります。このページを開いていれば、そのとき自動で確かめて、止めているのを解きます。', { time })
    : T('この記録の署名の期限（{time}）を過ぎました。もう記録されることはありません。「前の送信結果を確認」を押すと、結果を確かめて、止めているのを解きます。', { time });
}
const readOnlyStop = () => { throw new Error(T('この画面は読み取り専用です。投稿や署名はできません。')); };

// Profiles belong to the SNS layer (IDGRAM), not to the on-chain protocol. They
// are shared through the profile Worker (profiles/), signed by the account
// owner, and re-checked against the chain on every read.
// This PC's pages ask their own origin (/profiles-api/, passed on by the PC's
// server); the published trial page asks the photo Worker itself (MODE.profileService).
const PROFILE_SERVICE = MODE.profileService || '/profiles-api';
// Reply trees folded with 「返信を隠す」, remembered in this browser.
const folds = createFoldStore('idgram.local.folded.v1');
// Display preferences (language / timezone) and the hide list: both live
// in this browser only (preferences.mjs / hidden-list.mjs). Hiding is a
// display filter — the chain's public records are not changed by it.
const prefs = createPreferences();
// 翻訳 (docs/TRANSLATION.md 「42GRAM」): posts in another language, translated for reading, as on
// 42GRAM BBS. Bergamot's files are where the build put them (data-bergamot); the site's
// translation server, if it has one. Drawn again once known what this browser can do.
const translation = createPostTranslation({
  doc: document, win: window,
  bergamotUrl: document.documentElement.dataset.bergamot || null,
  serviceUrl: (MODE.site && SITES[MODE.site]?.translator) || null,
  onRedraw: () => { if (state.snapshot) renderFeed(); }
});
const hidden = createHiddenList();
const bookmarks = createBookmarks();
// 🔔: whose new posts each CAW NAME wants among its notifications (this browser only).
const bells = createBells();
const bellsOf = (key) => (key ? bells.list(key) : []);
// 42GRAM blocks (blocks.mjs): signed lists from the profile service, applied by this screen only.
let blockLists = {}, blockView = createBlocks({});
function setBlockLists(lists) { blockLists = lists || {}; blockView = createBlocks(blockLists); }
async function loadBlockLists() {
  if (!profilesOn()) { setBlockLists({}); return; }
  try { setBlockLists(await fetchBlockLists(PROFILE_SERVICE)); } catch { /* keep the lists read before */ }
}
// 固定された投稿 (42GRAM screen feature, like X): up to two of an account's own posts first on
// its page, a list signed by the owner (no gas) and kept by the profile service.
const PIN_MAX = 2;
let pinLists = {};
async function loadPinLists() {
  if (!profilesOn()) { pinLists = {}; return; }
  try { pinLists = await fetchPinLists(PROFILE_SERVICE); } catch { /* keep the lists read before */ }
}
const pinIdsOf = (ref) => pinLists[ref] || [];
/** The posts `ref` pinned that are its own and not deleted, in pin order (the first at the top). */
function pinnedPosts(ref) {
  const ids = pinIdsOf(ref);
  if (!ids.length || !state.snapshot) return [];
  const byId = new Map((state.snapshot.posts || []).map((p) => [String(p.postId).toLowerCase(), p]));
  return ids.map((id) => byId.get(id)).filter((p) => p && p.accountRef === ref && !p.deleted);
}
const SIGN_NOTE = T('このあと MetaMask で「署名」の確認が1回出ます（手数料はかかりません）。');
/** プロフィールに固定する / 固定を外す: the whole pin list of the CAW NAME in use, signed again (no gas). */
async function pinClick(post, pin) {
  if (state.busy) return;
  const me = accountKey();
  const who = profileSigner();
  if (!me || !who) { tell(cannotSignProfile(), 'error'); return; }
  const id = String(post.postId).toLowerCase();
  const plan = (list) => {
    const rest = list.filter((x) => x !== id);
    const next = pin ? [id, ...rest] : rest;
    return { next: next.slice(0, PIN_MAX), dropped: next.slice(PIN_MAX) };
  };
  const { dropped } = plan(pinIdsOf(me));
  const droppedText = dropped.map((x) => {
    const text = (state.snapshot?.posts || []).find((p) => String(p.postId).toLowerCase() === x)?.text || '';
    return '「' + ([...text].length > 20 ? [...text].slice(0, 20).join('') + '…' : text) + '」';
  }).join('');
  const message = pin
    ? T('この投稿をプロフィールに固定します。あなたのページのいちばん上に表示されます（{max}件まで）。', { max: PIN_MAX }) +
      (dropped.length ? '\n\n' + T('すでに{max}件固定しているので、先に固定した投稿{posts}の固定は外れます。', { max: PIN_MAX, posts: droppedText }) : '') +
      '\n\n' + T('42GRAM の画面の機能です。チェーンの記録は変わりません。') + '\n\n' + signNote(who)
    : T('この投稿の固定を外します。\n\n{SIGN_NOTE}', { SIGN_NOTE: signNote(who) });
  if (!window.confirm(message)) return;
  setBusy(true);
  try {
    tell(signingNow(who));
    await loadPinLists();
    const { next } = plan(pinIdsOf(me));
    const saved = await savePinList(PROFILE_SERVICE, who.signer, { account: me, owner: who.owner, pinned: next });
    pinLists = { ...pinLists, [me]: saved };
    tell(pin ? T('投稿をプロフィールに固定しました。') : T('投稿の固定を外しました。'), 'ok');
  } catch (error) {
    if (error?.code === 'ACTION_REJECTED' || error?.code === 4001 || error?.info?.error?.code === 4001) tell(T('やめました。何も変わっていません。'));
    else tell(error.shortMessage || error.message || T('固定を保存できませんでした。'), 'error');
  } finally { setBusy(false); renderFeed(); }
}
// Post -> the account that wrote it (for the post a reply answers).
const postAuthors = new WeakMap();
function authorOfPost(postId) {
  const snapshot = state.snapshot;
  if (!snapshot || !postId) return null;
  let map = postAuthors.get(snapshot);
  if (!map) {
    map = new Map((snapshot.posts || []).map((p) => [String(p.postId).toLowerCase(), p.accountRef]));
    postAuthors.set(snapshot, map);
  }
  return map.get(String(postId).toLowerCase()) || null;
}
/** The account a reply, like, ReCAW or follow is aimed at (what a block stops), or null. */
function blockTarget(body) {
  try {
    if (body.kind === 'post.create' && body.replyTo) return authorOfPost(hexlify(body.replyTo));
    if (body.kind === 'post.create') { const split = splitQuote(body.text); if (split) return quotes().postOf(split.short)?.accountRef || null; }
    if (body.kind === 'post.like' || body.kind === 'post.recaw') return authorOfPost(hexlify(body.target));
    if (body.kind === 'account.follow') {
      return accountRef(state.config.chainId, getAddress(hexlify(body.targetContract)), BigInt(hexlify(body.targetTokenId)));
    }
  } catch { /* not one of these */ }
  return null;
}
const BLOCK_CONFIRM = (name, note) => T('{name} をブロックします。\n\n・あなたの画面に、{name} の投稿・返信・ReCAW・通知が出なくなります。\n・{name} が 42GRAM でその CAW NAME を使っているあいだは、あなたの投稿が見えず、返信・ReCAW・いいね・フォローもできません。\n・{name} がすでにつけた返信や ReCAW は、ほかの人にはそのまま見えます。\n\n42GRAM の画面の機能です。チェーンの記録は消えず、CAWGRAM などほかの画面では見えます。ブロックしたことは、調べればほかの人にも分かります。\n\n{note}', { name, note });
const UNBLOCK_CONFIRM = (name, note) => T('{name} のブロックを解除します。\n\n{note}', { name, note });
// Signed by this browser's posting key (given 「プロフィール・固定・ブロック」): no MetaMask.
const KEY_SIGN_NOTE = T('この端末の鍵で署名します（MetaMask は開きません。手数料はかかりません）。');
const signNote = (who) => (who?.viaKey ? KEY_SIGN_NOTE : SIGN_NOTE);
const signingNow = (who) => (who?.viaKey ? T('この端末の鍵で署名しています…') : T('MetaMaskで署名を確認してください（手数料はかかりません）。'));
/** Why a profile, pin or block cannot be signed now. */
const cannotSignProfile = () => (!state.wallet ? T('先にウォレットをつなぐか、この端末の鍵に「プロフィール・固定・ブロック」を任せてください。')
  : T('{NOT_OWNER_NOTE}「CAW NAME を切り替える」から、このウォレットの CAW NAME を選んでください。', { NOT_OWNER_NOTE }));
/** ブロック / ブロックを解除: the whole list of the CAW NAME in use, signed again (no gas). */
async function blockClick(ref, block) {
  if (state.busy) return;
  const me = accountKey();
  const who = profileSigner();
  if (!me || !who) { tell(cannotSignProfile(), 'error'); return; }
  const name = nameWithHandle(ref);
  if (!window.confirm(block ? BLOCK_CONFIRM(name, signNote(who)) : UNBLOCK_CONFIRM(name, signNote(who)))) return;
  setBusy(true);
  try {
    tell(signingNow(who));
    await loadBlockLists();
    const current = blockView.listOf(me);
    const target = String(ref).toLowerCase();
    const next = block ? [...new Set([...current, target])] : current.filter((r) => r !== target);
    const saved = await saveBlockList(PROFILE_SERVICE, who.signer, { account: me, owner: who.owner, blocked: next });
    setBlockLists({ ...blockLists, [me]: saved });
    tell(block ? T('{name} をブロックしました。', { name }) : T('{name} のブロックを解除しました。', { name }), 'ok');
  } catch (error) {
    if (error?.code === 'ACTION_REJECTED' || error?.code === 4001 || error?.info?.error?.code === 4001) tell(T('やめました。何も変わっていません。'));
    else tell(error.shortMessage || error.message || T('ブロックを保存できませんでした。'), 'error');
  } finally { setBusy(false); renderFeed(); renderFollowStats(); }
}

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const result = document.createElement(tag);
  if (cls) result.className = cls;
  if (text !== undefined && text !== null) result.textContent = text;
  return result;
};
const short = (value) => value ? value.slice(0, 8) + '…' + value.slice(-6) : '—';
/** A chain time (Unix seconds) for a post card, in the picked timezone and language. */
const postTime = (seconds) => formatPostTime(seconds, prefs);
const fullTime = (seconds) => formatFullTime(seconds, prefs);
const equals = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const CONTRACT_ABI = [
  'function ownerOf(uint256 tokenId) view returns (address)'
];
const NAMES_ABI = [
  'function caw() view returns (address)',
  'function isAvailable(string name) view returns (bool)',
  'function priceOf(uint256 length) view returns (uint256)',
  'function mint(string name) returns (uint256)',
  'event NameMinted(uint256 indexed tokenId, address indexed owner, string name, uint256 burnedCaw)'
];
const CAW_ABI = [
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  // MockCAW on the local test chain only: anyone may mint test CAW.
  'function mint(address to, uint256 amount)'
];
const ANCHOR_ABI = [
  'function publishEvent(address nftContract,uint256 tokenId,uint64 expectedCommitIndex,bytes32 eventCommitment,bytes envelopeBytes)',
  'function nextCommitIndex(address nftContract,uint256 tokenId) view returns (uint64)'
];
/**
 * A post's words. Links to 42GRAM BBS (「42GRAM に投稿する」 from the board:
 * "…/bbs/#/t/<id>", "…/bbs/#/r/<id>") open this site's own board, whatever host
 * the words name; anything else stays text (docs/BBS.md).
 */
function postTextNode(text) {
  const node = el('p', 'post-text');
  for (const part of boardLinkParts(text, BOARD_HOSTS)) {
    if (!part.link) { node.append(...urlNodes(part.text)); continue; }
    const link = el('a', 'board-link', part.text);
    link.href = 'bbs/#/' + part.link.kind + '/' + part.link.short;
    node.append(link);
  }
  return node;
}
/** Words with each web address a link (ours open, another site asks first: post-links.mjs), the rest as mentionNodes. */
function urlNodes(text) {
  return urlParts(text).flatMap((part) => (part.url
    ? [urlLink(document, part, { own: OWN_HOSTS, ask: (message) => window.confirm(message), T })]
    : mentionNodes(part.text)));
}
/** The account of a CAW NAME ("elonmusk" → its ref) among the names read with the records; null if not known. */
const refsByName = new WeakMap();
function refOfName(name) {
  const names = state.names || {};
  if (!refsByName.has(names)) refsByName.set(names, new Map(Object.entries(names).map(([ref, one]) => [String(one).toLowerCase(), ref])));
  return refsByName.get(names).get(String(name).toLowerCase()) || null;
}
/** Words with each @CAW NAME that exists made a link to its page (メンション, 2026-12-09); other text stays text. */
function mentionNodes(text) {
  return mentionParts(text).map((part) => {
    const ref = part.name ? refOfName(part.name) : null;
    if (!ref) return part.text;
    const link = el('a', 'mention-link', part.text);
    link.href = routeHref('account', ref);
    return link;
  });
}
/**
 * A post's words with 「翻訳する」 under them (post-translation.mjs); just the words if
 * anything about the translation goes wrong, so a post is always shown.
 */
function translatedText(postId, text, author) {
  try { return translation.block(String(postId).toLowerCase(), text, postTextNode, authorLanguage(author)); } catch { return postTextNode(text); }
}
/**
 * The language an account usually writes in, from its posts that tell by themselves (kana,
 * Hangul, common words): for a post that does not ("test8-編集" could be Japanese or Chinese).
 * Worked out once per account and snapshot; null when none of its posts tells.
 */
const authorLanguages = new WeakMap();
function authorLanguage(ref) {
  const snapshot = state.snapshot;
  if (!snapshot || !ref) return null;
  if (!authorLanguages.has(snapshot)) authorLanguages.set(snapshot, new Map());
  const known = authorLanguages.get(snapshot);
  if (!known.has(ref)) {
    const counts = new Map();
    for (const post of snapshot.posts || []) {
      if (post.accountRef !== ref || post.deleted) continue;
      const lang = guessSourceLanguage(String(post.text || ''));
      if (lang) counts.set(lang, (counts.get(lang) || 0) + 1);
    }
    known.set(ref, [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || null);
  }
  return known.get(ref);
}
/** The 「編集」 and 「削除宣言」 windows (made once the page is set up). */
let postWindows = null;
// 42gAvatarMaker's 「42GRAMで使う」 (2026-12-10, the owner): #/icon/<contract>/<token ID> (icon-link.mjs)
// opens the profile editor with that NFT chosen in 「持っているNFTから選ぶ」 (applyPendingIcon). The
// link is read before the page is drawn and replaced by the home page; it waits for the wallet.
let pendingIcon = takeIconLink();
let iconSaid = null, iconBusy = false, iconList = null, walletChecked = false;
function takeIconLink() {
  const icon = parseIconLink(location.hash);
  if (icon) history.replaceState(null, '', location.pathname + location.search + '#/');
  return icon;
}
const state = {
  config: null, snapshot: null, provider: null, signer: null, wallet: null, testAccount: false,
  // The post box at the top writes new posts; 「編集」 and 「削除宣言」 open a window (postWindows).
  busy: false, media: [],
  // Inline reply box: the timeline item it opened under (a post and each reCAW
  // of it are separate items), the post it answers, the draft, focus request,
  // and the note to leave in place after sending.
  replyKey: null, replyTarget: null, replyDraft: '', replyMedia: [], replyMediaBusy: false, focusReply: false, lastSent: null, cardStatus: null,
  // True while picked photos are being checked and stored.
  mediaBusy: false,
  // Which page is shown: ホーム, an account page, 検索 or 通知 (hash routes).
  route: parseRoute(location.hash),
  profiles: {}, profileService: 'unknown', connectError: null, names: {}
};
const profileOf = (ref) => (ref && Object.hasOwn(state.profiles, ref) ? state.profiles[ref] : null);
// Accounts drawn before their profile was read, asked for later (wantProfile, near the end): declared here,
// before anything is drawn.
const wantedProfiles = new Set();
const wantedQueue = new Set();
let wantedTimer = 0;
// ---- The Indexer's views (idgram-view, page-view.mjs; 2026-12-06) ----
// Each list on screen is read from the Indexer 30 at a time, newest first; 「もっと見る」 asks for
// 30 more. An Indexer without views (404) is read whole, as before (idgram-state).
let viewsOn = Boolean(MODE.viewUrl);
const viewLimits = new Map(); // viewKey -> how many of that list were asked for
const viewCache = new Map(); // viewKey -> the Indexer's last answer for it (shown at once when coming back)
let viewShown = null, viewShownFor = null; // which list state.snapshot is, and for which CAW NAME
let viewLoading = null;
let pinsAsked = null;
const limitOf = (route) => viewLimits.get(viewKey(route)) || pageOf(route);
/** The CAW NAME whose ❤ / ReCAW / follows / notifications a view carries. */
function viewViewer() {
  const key = accountKey();
  if (key || state.snapshot) return key;
  // Before the first answer: the CAW NAME this browser chose last (checked once the transfers are read).
  let saved = null;
  try { saved = localStorage.getItem('idgram.local.account.v1:' + MODE.chainId + ':' + String(MODE.contracts?.nft || '').toLowerCase()); } catch { /* none */ }
  return MODE.contracts?.nft && /^\d{1,78}$/.test(saved || '') ? accountRef(MODE.chainId, MODE.contracts.nft, saved) : null;
}
function viewAddress(route, write = null) {
  const viewer = viewViewer();
  const owner = route.view === 'bookmarks' ? bookmarkOwner() : null;
  const query = viewQuery(route, { viewer, seen: viewer ? readSeen(viewer) : null, limit: limitOf(route),
    pins: route.view === 'account' ? pinIdsOf(route.id) : [],
    bookmarks: owner ? bookmarks.list(owner).map((entry) => entry.postId) : [], write, bells: bellsOf(viewer) });
  return MODE.viewUrl + '?' + query;
}
/** Keeps the Indexer's answer for a list (the last 12 lists). */
function keepView(key, info) {
  viewCache.delete(key);
  viewCache.set(key, info);
  while (viewCache.size > 12) viewCache.delete(viewCache.keys().next().value);
}
/**
 * The list of the page now open: shown at once from before (if it was read), and read again
 * now when it is not this page's or not for the CAW NAME in use. Called by renderFeed.
 */
function ensureView() {
  if (!viewsOn || !state.config) return;
  const key = viewKey(state.route), viewer = accountKey();
  // Pages without a list (mint, login, key): any answer has the CAW NAMEs and keys they read.
  if (key === 'none' && state.snapshot) return;
  if (key !== viewShown && viewCache.has(key)) {
    state.snapshot = withoutSpaces(viewCache.get(key).snapshot);
    viewShown = key;
    viewShownFor = viewCache.get(key).viewer ?? null;
  }
  if (key === viewShown && viewer === viewShownFor) return;
  const loading = key + '|' + viewer;
  if (viewLoading === loading) return;
  viewLoading = loading;
  refresh({ quiet: true }).catch((error) => { if (viewKey(state.route) === key) tell(error.message, 'error'); })
    .finally(() => { if (viewLoading === loading) viewLoading = null; });
}
/** 「もっと見る」 at the end of a list read from the Indexer. */
function moreButton(route) {
  const button = el('button', 'outline-button more-button', T('もっと見る'));
  button.type = 'button';
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = T('読み込み中…');
    viewLimits.set(viewKey(route), limitOf(route) + pageOf(route));
    try { await refresh({ quiet: true }); }
    catch (error) { tell(error.message, 'error'); button.disabled = false; button.textContent = T('もっと見る'); }
  });
  return button;
}
// caw.is usernames (CawNames) resolved by the local bridge; {} for the mock IIDP.
const usernameOf = (ref) => (ref && Object.hasOwn(state.names, ref) ? state.names[ref] : null);
/** The CAW NAME (token ID) you are logged in as; remembered in this browser. */
const accountStoreKey = () => 'idgram.local.account.v1:' + state.config?.chainId + ':' + String(state.config?.nftContract).toLowerCase();
function activeTokenId() {
  if (state.tokenId) return state.tokenId;
  let saved = null;
  try { saved = localStorage.getItem(accountStoreKey()); } catch { /* storage off */ }
  // Read-only page: "you" is just the account chosen for viewing (no ownership check).
  if (READ_ONLY) return pickViewer(saved, viewerTokens(state.snapshot?.transfers));
  // Chain pages: nobody until a CAW NAME is chosen (connecting a wallet picks the one it
  // owns, or 「CAW NAME を切り替える」). Showing the first name (#1) to every visitor
  // looked like being logged in as it.
  if (SYNCED_READS) return typeof saved === 'string' && viewerTokens(state.snapshot?.transfers).includes(saved) ? saved : null;
  return saved && /^\d{1,78}$/.test(saved) ? saved : String(state.config?.testTokenId || '123');
}
const tokenLabel = () => (activeTokenId() === null ? '' : '#' + activeTokenId());
const noNameNote = () => T('使う CAW NAME が決まっていません。ウォレットをつなぐか、「CAW NAME を切り替える」で選んでください（まだ持っていなければ「CAW NAME をミントする」）。');
/** Shown where your name goes while no CAW NAME is in use (chain pages, before connecting). */
const nobody = () => T('未ログイン');
/** Writes your name into `node`; while none is in use, 「未ログイン」 links to 「CAW NAME を切り替える」. */
function writeOwnName(node) {
  if (accountKey() !== null || !MAINNET) { node.textContent = ownDisplayName(); return; }
  const link = el('a', 'nobody-link', nobody());
  link.href = '#/login';
  link.title = T('CAW NAME を切り替える');
  node.replaceChildren(link);
}
// 42GRAM shows only one chain's names, so a name is just "@name" here (CAWGRAM,
// which shows several chains, writes "@name@42Chain"). The chain's label is
// still known, so a follow typed as "@name@42Chain" is accepted (handles.mjs).
const handleLabel = () => chainLabel(state.config?.chainId, state.config?.handleLabel);
const handleOf = (ref) => {
  const username = usernameOf(ref);
  return username ? formatHandle(username) : null;
};
function ownDisplayName() {
  if (accountKey() === null) return nobody();
  return profileOf(accountKey())?.name || handleOf(accountKey()) || MODE.ownLabel + ' ' + tokenLabel();
}
const formatSize = (bytes) => bytes >= 1024 ?
  (bytes / 1024).toFixed(1) + ' KB' : bytes + ' B';
// While something started on the mint screen on Infinite Drive runs, its
// messages are repeated right under the mint button, so the result of a press
// is seen where it was pressed (echoMint).
let mintLine = null, mintEcho = false;
// The profile editor's window (made below) and its message line: tell() also shows there while it is open.
let profileDialog = null, profileStatus = null;
// V4: while a CAW Deposit button runs, its messages are repeated inside the box too.
let depositEcho = false;
// 「CAW NAME を切り替える」 and 「CAW NAME をミントする」 in a message are links to those pages (message-links.mjs).
// On the real-CAW site, a message saying CAW is short also links the CAW buying guide (/buy/).
function writeMessage(node, message) {
  writeMessageTo(node, message, node.ownerDocument, { buyGuide: MODE.site === 'production' });
}
function tell(message, kind = '') {
  const node = $('activity-status');
  writeMessage(node, message);
  node.className = 'status ' + kind;
  // A reply, like, ReCAW or follow pressed on a post: its messages also show on that post.
  if (cardEcho) { state.cardStatus = { slot: cardEcho, text: message, kind }; paintCardStatus(); }
  if (mintEcho && mintLine) { writeMessage(mintLine, message); mintLine.className = 'status mint-status ' + kind; }
  if (depositEcho && $('deposit-status')) { writeMessage($('deposit-status'), message); $('deposit-status').className = 'status deposit-status ' + kind; }
  if (profileDialog?.open && profileStatus) { writeMessage(profileStatus, message); profileStatus.className = 'status profile-status ' + kind; }
}
// The post (its card's itemKey) whose button is running, for tell(); see withCardEcho.
let cardEcho = null;
async function withCardEcho(slot, action) {
  cardEcho = slot || null;
  if (slot) state.cardStatus = null;
  try { return await action(); } finally { cardEcho = null; }
}
/** The last message of an action pressed on a post, shown on that post (in its reply box when open). */
function paintCardStatus() {
  const s = state.cardStatus;
  for (const old of document.querySelectorAll('.card-status')) {
    if (!s || old.closest('article.post-card')?.dataset.itemKey !== s.slot) old.remove();
  }
  if (!s || !s.text) return;
  const card = [...document.querySelectorAll('article.post-card')].find((c) => c.dataset.itemKey === s.slot);
  if (!card) return;
  const host = card.querySelector('.reply-box') || card.querySelector('.post-main') || card;
  let node = host.querySelector(':scope > .card-status');
  if (!node) { node = el('p', ''); node.setAttribute('role', 'status'); host.append(node); }
  writeMessage(node, s.text);
  node.className = 'status card-status ' + (s.kind || '');
}
async function echoMint(action) {
  mintEcho = true;
  try { return await action(); } finally { mintEcho = false; }
}
/**
 * `label`: what the post / reply buttons say meanwhile: 処理中… for a record being
 * signed or sent, 読み込み中… while 更新 reads the chain, 接続中… while connecting.
 */
function setBusy(value, label = T('処理中…')) {
  state.busy = value;
  state.busyLabel = value ? label : null;
  $('refresh-btn').disabled = value;
  $('connect-btn').disabled = value;
  $('test-account-btn').disabled = value;
  $('network-btn').disabled = value;
  $('follow-btn').disabled = value;
  if ($('testnet-start-claim')) $('testnet-start-claim').disabled = value;
  renderComposer();
  renderFeed();
  renderFollowStats();
  if (!value) renderDepositBox();
  else for (const id of DEPOSIT_BUTTONS) if ($(id)) $(id).disabled = true;
  // The link from 42gAvatarMaker waits while something runs (e.g. 「ウォレットをつなぐ」).
  if (!value && pendingIcon) setTimeout(applyPendingIcon, 0);
}
/** V4: what the active name holds in the CAW Deposit, and the wallet's CAW (testCAW in the trials). Reads only. */
const DEPOSIT_BUTTONS = ['deposit-btn', 'withdraw-btn', 'withdraw-all-btn', 'testcaw-claim-btn'];
let depositRead = 0;
async function renderDepositBox() {
  const box = $('deposit-box');
  if (!box) return;
  box.hidden = !depositBox;
  if (!depositBox) return;
  const words = depositWords(MODE.contracts);
  if ($('deposit-lead')) $('deposit-lead').textContent = words.lead;
  if ($('deposit-wallet-label')) $('deposit-wallet-label').textContent = words.walletLabel;
  for (const id of DEPOSIT_BUTTONS) if ($(id)) $(id).disabled = state.busy || !state.wallet;
  // An event still waiting pays from this balance: no withdrawing until its result is known.
  const waiting = Boolean(writer.pending());
  if (waiting) for (const id of ['withdraw-btn', 'withdraw-all-btn']) if ($(id)) $(id).disabled = true;
  const note = $('deposit-status');
  const WAITING_NOTE = T('送信待ちの記録があるあいだは、Withdraw できません。ホームの「前の送信結果を確認」を押してください。');
  if (note && !depositEcho && !state.busy) {
    // Only this note is set here; the last Deposit / Withdraw result stays until the next one.
    if (waiting) { note.textContent = WAITING_NOTE; note.className = 'status deposit-status error'; }
    else if (note.textContent === WAITING_NOTE) { note.textContent = ''; note.className = 'status deposit-status'; }
  }
  const tokenId = activeTokenId();
  const mine = ++depositRead;
  // No CAW NAME yet (2026-12-02: a phone's wallet showed 「—」, as if not read): the wallet's own CAW still shows.
  if (tokenId === null) {
    $('deposit-name').textContent = T('（CAW NAME がありません）');
    try {
      const wallet = await depositBox.walletBalance();
      if (mine === depositRead) $('deposit-wallet').textContent = wallet === null ? T('（ウォレット未接続）') : cawText(wallet) + ' CAW';
    } catch {
      if (mine === depositRead) $('deposit-wallet').textContent = T('読み取れません');
    }
    return;
  }
  try {
    const { name, wallet } = await depositBox.balances(tokenId);
    if (mine !== depositRead) return;
    // Cut down, never rounded up: 0.6 CAW shows as 0.6 (audit new 5).
    $('deposit-name').textContent = cawText(name) + ' CAW';
    $('deposit-wallet').textContent = wallet === null ? T('（ウォレット未接続）') : cawText(wallet) + ' CAW';
  } catch {
    if (mine === depositRead) $('deposit-name').textContent = T('読み取れません');
  }
}
/**
 * Deposit / Withdraw / 全部 Withdraw. The screen is marked busy before anything
 * is read, so a second click while the first one is still checking does
 * nothing (audit 16). The soft cap (deposit-guard.mjs: one name, and the whole
 * Deposit by its totalCaw) and the name's owner are checked by the deposit box
 * itself, against fresh reads, right before sending.
 */
async function depositClick(kind) {
  if (!depositBox || state.busy) return;
  if (activeTokenId() === null) { depositEcho = true; tell(noNameNote(), 'error'); depositEcho = false; return; }
  let whole = null;
  if (kind !== 'withdraw-all') {
    try { whole = parseWholeCaw($('deposit-amount').value); } catch (error) {
      depositEcho = true; tell(error.message, 'error'); depositEcho = false; return;
    }
  }
  setBusy(true);
  depositEcho = true;
  const tokenId = activeTokenId();
  const amountText = whole === null ? '' : whole.toLocaleString('en-US') + ' CAW';
  try {
    const onStatus = (text, hash) => tell(hash ? T('{text}（取引 {short}）', { text, short: short(hash) }) : text);
    tell(T('チェーンと残高を確かめています…'));
    let result;
    if (kind === 'deposit') {
      result = await depositBox.deposit(tokenId, whole, {
        onStatus,
        confirmCap: (cap) => window.confirm(softCapWarningText(cap, { who: ownNameWithHandle(), tokenWord: depositBox.tokenWord })),
        confirm: ({ approve }) => window.confirm(depositConfirmText({ contracts: MODE.contracts, who: ownNameWithHandle(), amountText, approve }))
      });
    } else if (kind === 'withdraw') {
      result = await depositBox.withdraw(tokenId, whole, { onStatus,
        confirm: () => window.confirm(withdrawConfirmText({ who: ownNameWithHandle(), amountText })) });
    } else {
      result = await depositBox.withdrawAll(tokenId, { onStatus,
        confirm: ({ amount }) => window.confirm(withdrawConfirmText({ who: ownNameWithHandle(), amountText: cawText(amount) + ' CAW', all: true })) });
    }
    if (!result) { tell(T('やめました。何も送信していません。')); return; }
    $('deposit-amount').value = '';
    const done = kind === 'deposit' ? T('{amountText} Deposit しました。', { amountText }) : kind === 'withdraw' ? T('{amountText} Withdraw しました。', { amountText })
      : T('全部（{cawText} CAW）Withdraw しました。', { cawText: cawText(result.amount) });
    tell(T('{done}（取引 {short}）', { done, short: short(result.hash) }), 'ok');
    // The wallet's CAW changed: the mint screen's 「持っている CAW」 is read again.
    redrawMintView();
  } catch (error) {
    tell(error.shortMessage || error.message || T('送れませんでした。'), 'error');
  } finally { depositEcho = false; setBusy(false); }
}
/** The testnet: 「testCAW をもらう」 (TestCAWFaucet.claim: 10,000,000 testCAW, once a day). */
async function claimClick() {
  if (!depositBox || state.busy || !MODE.faucet) return;
  setBusy(true);
  depositEcho = true;
  try {
    const onStatus = (text, hash) => tell(hash ? T('{text}（取引 {short}）', { text, short: short(hash) }) : text);
    tell(T('チェーンを確かめています…'));
    const result = await depositBox.claim({ onStatus });
    tell(T('{amount} testCAW をもらいました。（取引 {short}）', { amount: cawText(result.amount), short: short(result.hash) }), 'ok');
    // The mint screen's 「持っている CAW」 shows the new testCAW (it was read when the screen was drawn).
    redrawMintView();
  } catch (error) {
    tell(error.shortMessage || error.message || T('送れませんでした。'), 'error');
  } finally { depositEcho = false; setBusy(false); }
}
/**
 * The testnet's 「はじめに」 ② (2026-12-09, testers could not find where to get testCAW): the same claim as
 * 「CAW Deposit」's button, in sight on the home. Without a wallet yet, it connects one first (in one press).
 */
async function startClaimClick(event) {
  if (state.busy || !MODE.faucet) return;
  if (!state.wallet) {
    await connectClick(event);
    if (!state.wallet) return;
  }
  await claimClick();
}
function accountKey() {
  if (!state.config) return null;
  const tokenId = activeTokenId();
  if (tokenId === null) return null;
  return accountRef(state.config.chainId, state.config.nftContract, tokenId);
}
/**
 * Whose bookmarks (ブックマーク, this browser only): the CAW NAME this browser
 * logged in as. On the chain pages the first name is shown while nobody has
 * logged in; that is not "you", so there are no bookmarks then. The
 * read-only page has none.
 */
function bookmarkOwner() {
  if (READ_ONLY) return null;
  if (!SYNCED_READS) return accountKey();
  let saved = null;
  try { saved = localStorage.getItem(accountStoreKey()); } catch { /* storage off */ }
  const chosen = state.tokenId || saved;
  return chosen && String(chosen) === String(activeTokenId()) ? accountKey() : null;
}
/**
 * The connected wallet owns the CAW NAME in use now (by the Indexer's record of
 * transfers). Editing the profile and blocking are signed by that owner, so they
 * are offered only then; the Workers check the owner again.
 */
function ownsActive() {
  if (!state.wallet || !state.snapshot) return false;
  if (state.testAccount) return true; // the local test pages' own account
  const key = accountKey();
  return Boolean(key) && ownedAccounts(state.snapshot.transfers, state.wallet).some((owned) => owned.ref === key);
}
const NOT_OWNER_NOTE = T('つないでいるウォレットは、この CAW NAME の持ち主ではありません。');
/** The holder of the CAW NAME in use now (its newest transfer), or null. */
function holderOfActive() {
  const key = accountKey();
  let last = null;
  for (const t of state.snapshot?.transfers || []) {
    if (t.accountRef === key && (!last || BigInt(t.revision) > BigInt(last.revision))) last = t;
  }
  try { return last ? getAddress(last.to) : null; } catch { return null; }
}
/**
 * Who signs a profile, a pin list or a block list for the CAW NAME in use (2026-12-06, the owner):
 * this browser's posting key when it is live and was given 「プロフィール・固定・ブロック」 (no
 * MetaMask; what it signs names the holder, and the photo server checks the key on the chain),
 * else the connected wallet when it holds the name. null when neither can.
 */
function profileSigner() {
  if (READ_ONLY) return null;
  if (KEYS && state.snapshot) {
    const token = activeTokenId();
    const record = deviceKeyOf(token);
    const entry = record ? deviceKeyEntry(token) : null;
    const holder = entry ? holderOfActive() : null;
    if (entry && holder && coversProfile(entry.scope) && indexedStatus(entry, nowSeconds()).state === 'live') {
      try { return { signer: signerOf(record), owner: holder, viaKey: true }; } catch { /* the wallet, below */ }
    }
  }
  return state.wallet && state.signer && ownsActive() ? { signer: state.signer, owner: state.wallet, viaKey: false } : null;
}
const canEditProfile = () => Boolean(profileSigner());
/** The bookmark button on a post: adds or takes out, then keeps focus on it. */
function toggleBookmark(postId, slot) {
  const owner = bookmarkOwner();
  if (!owner) return;
  const marked = bookmarks.toggle(owner, postId);
  tell(marked ? T('ブックマークに追加しました（このブラウザーだけに保存）。') : T('ブックマークから外しました。'), 'ok');
  renderFeed();
  [...$('feed').querySelectorAll('article.post-card')].find((card) => card.dataset.itemKey === slot)
    ?.querySelector('.act-bookmark')?.focus({ preventScroll: true });
}
/** The top of the bookmarks page: whose list, where it is kept, and 「すべて外す」. */
function bookmarksHead(owner, count) {
  const box = el('div', 'bookmarks-head');
  box.append(el('p', 'bookmarks-note', T('{nameWithHandle} のブックマークです。このブラウザーにだけ保存していて、ほかの人の画面には出ません（別のスマホやパソコンにも出ません）。署名はしません。表示するときに、どの投稿かを Indexer に問い合わせます。', { nameWithHandle: nameWithHandle(owner) })));
  if (count) {
    const clear = el('button', 'outline-button bookmarks-clear', T('すべて外す'));
    clear.type = 'button';
    clear.addEventListener('click', () => {
      if (!window.confirm(T('{nameWithHandle} のブックマーク（{count} 件）を、すべて外します。', { nameWithHandle: nameWithHandle(owner), count }))) return;
      bookmarks.clear(owner);
      tell(T('ブックマークをすべて外しました。'), 'ok');
      renderFeed();
    });
    box.append(clear);
  }
  return box;
}
// Plain words for the post box (2026-11-22: 「記録」 alone was unclear): MetaMask asks only for a signature,
// what is taken from the Deposit, and that a post stays on the chain.
const COMPOSE_HINT_VALIDATOR = T('MetaMask で署名するだけで投稿できます。Deposit した CAW から、caw.is と同じ枚数と、送り役（バリデーター）へのチップが引かれます。42 の手数料は送り役が払います。投稿はブロックチェーンに残り、あとから消せません（削除しても「削除しました」が足されるだけです）。');
const COMPOSE_HINT_KEY = T('この端末の投稿用の鍵で署名するので、MetaMask は開きません。Deposit した CAW から、caw.is と同じ枚数と、送り役（バリデーター）へのチップが引かれます。投稿はブロックチェーンに残り、あとから消せません（削除しても「削除しました」が足されるだけです）。');
// The one line always shown under the post box (2026-12-06, the owner: the whole text was always there).
const COMPOSE_SHORT = T('投稿のたびに Deposit から CAW が引かれます。記録はあとから消せません。');
const COMPOSE_SHORT_SELF = T('「自分で送る」：投稿のたびに MetaMask で送信し、42 の手数料を払います。');
/** Under the post box: one line, and the whole explanation behind 「くわしく」 (kept open while drawn again). */
function paintComposeHint(mode) {
  const hint = $('compose-hint');
  if (!hint || hint.dataset.mode === mode) return;
  hint.dataset.mode = mode;
  const details = el('details', 'compose-hint-details');
  const summary = el('summary', '', mode === 'self' ? COMPOSE_SHORT_SELF : COMPOSE_SHORT);
  const more = el('span', 'compose-hint-more', T('くわしく'));
  summary.append(more);
  details.addEventListener('toggle', () => { more.textContent = details.open ? T('とじる') : T('くわしく'); });
  details.append(summary, el('p', '', mode === 'self' ? COMPOSE_HINT_SELF : mode === 'key' ? COMPOSE_HINT_KEY : COMPOSE_HINT_VALIDATOR));
  hint.replaceChildren(details);
}
const COMPOSE_HINT_SELF = T('「自分で送る」にしています。投稿などのたびに MetaMask で「署名」と「送信」の確認が出て、42 の手数料はあなたが払います。Deposit した CAW から caw.is と同じ枚数が引かれます（チップはかかりません）。投稿はブロックチェーンに残り、あとから消せません。');
/**
 * 「MetaMask なしで投稿する」 under the post box and in the side panel: shown while this browser
 * cannot sign (no wallet, no live posting key) on a page with posting keys. Opens #/key.
 */
function renderKeyLinks(signing) {
  const show = KEYS && MAINNET && !signing;
  for (const [id, after] of [['compose-key-link', 'compose-metamask-hint'], ['side-key-link', 'metamask-app-hint']]) {
    let link = $(id);
    if (!link && show && $(after)) {
      link = el('a', 'outline-button key-link-button', T('MetaMask なしで投稿する（この端末の鍵）'));
      link.id = id;
      link.href = '#/key';
      $(after).after(link);
    }
    if (link) link.hidden = !show;
  }
}
/** What the posting-key screens (posting-key-view.mjs) ask of this page. */
let keyAdapterMade = null;
function keyAdapter() {
  if (keyAdapterMade) return keyAdapterMade;
  const C = MODE.contracts;
  const refOf = (tokenId) => accountRef(state.config.chainId, state.config.nftContract, tokenId);
  const settle = async () => { try { await syncedSnapshot(); } catch { /* shown after the next refresh */ } renderComposer(); renderFeed(); };
  keyAdapterMade = {
    get lasting() { return keyStore?.lasting !== false; },
    active() {
      const token = activeTokenId();
      if (token === null || !state.config) return null;
      return { tokenId: String(token), ref: refOf(token), label: nameWithHandle(refOf(token)), handle: handleOf(refOf(token)) };
    },
    resolve(text) {
      if (!state.config || !state.snapshot) throw new Error(T('Indexerに接続できていません。'));
      const input = parseFollowInput(text);
      if (!input) throw new Error(T('@CAW NAME（例：@cawfriend）か #番号（例：#8）を入れてください。'));
      let ref;
      if (input.tokenId !== undefined) ref = refOf(input.tokenId);
      else {
        ref = Object.keys(state.names).find((one) => state.names[one] === input.name);
        if (!ref) throw new Error(T('@{name} という CAW NAME は見つかりません（まだミントされていないか、入力のまちがいです）。', { name: input.name }));
      }
      const tokenId = ref.split(':').at(-1);
      if (!viewerTokens(state.snapshot.transfers).includes(tokenId)) throw new Error(T('その CAW NAME は見つかりません。'));
      return { ref, tokenId, label: nameWithHandle(ref) };
    },
    deviceKey: (tokenId) => deviceKeyOf(tokenId),
    async createKey(tokenId) {
      const record = makeKey({ chainId: String(C.chainId), anchor: C.anchor, nft: C.nft, tokenId });
      await keyStore.put(record);
      deviceKeys.set(record.tokenId, record);
      // The key's CAW NAME is the one this browser writes with from now on.
      if (String(activeTokenId()) !== record.tokenId) {
        state.tokenId = record.tokenId;
        try { localStorage.setItem(accountStoreKey(), record.tokenId); } catch { /* this visit only */ }
        renderProfile(); renderFollowStats(); renderDepositBox();
      }
      return record;
    },
    async removeKey(tokenId) {
      const record = deviceKeyOf(tokenId);
      if (record) await keyStore.remove(record.id);
      deviceKeys.delete(String(tokenId));
    },
    chainStatus: (tokenId, key) => writer.readKey(tokenId, key),
    keysOf: (ref) => keysOfName(state.snapshot, ref).map((entry) => ({ key: entry.key, status: indexedStatus(entry, nowSeconds()) })),
    permitUrl: (record) => location.origin + location.pathname + permitHash({ tokenId: record.tokenId, key: record.address }),
    walletApp: () => walletAppLink(T, { ethereum: window.ethereum }),
    walletHere: () => Boolean(window.ethereum),
    holder: (tokenId) => ({
      connected: Boolean(state.wallet && state.signer),
      owns: Boolean(state.wallet && state.snapshot) && ownedAccounts(state.snapshot.transfers, state.wallet).some((a) => String(a.tokenId) === String(tokenId))
    }),
    connect: () => connect({ stay: true }),
    async permit({ tokenId, key, days, cap, scope }) {
      const now = await writer.chainTime();
      const { data } = permitData({ nft: C.nft, tokenId, key, days, cap, scope, now });
      await writer.holderTransaction({ token: tokenId, data, onStatus: (text) => tell(text) });
      tell(T('許可を記録しました。'), 'ok');
      await settle();
    },
    async revoke({ tokenId, key }) {
      await writer.holderTransaction({ token: tokenId, data: revokeData({ nft: C.nft, tokenId, key }), onStatus: (text) => tell(text) });
      tell(T('取り消しを記録しました。'), 'ok');
      await settle();
    },
    async revokeAll({ tokenId }) {
      await writer.holderTransaction({ token: tokenId, data: revokeAllData({ nft: C.nft, tokenId }), onStatus: (text) => tell(text) });
      tell(T('取り消しを記録しました。'), 'ok');
      await settle();
    },
    timeText: (seconds) => fullTime(Number(seconds)),
    async copy(text) {
      try { await navigator.clipboard.writeText(text); }
      catch { throw new Error(T('コピーできませんでした。リンクを長押しして選び、コピーしてください。')); }
    },
    share: typeof navigator.share === 'function' ? (text) => navigator.share({ url: text }).catch(() => {}) : null,
    nameOf: (tokenId) => (state.config ? nameWithHandle(refOf(tokenId)) : '#' + tokenId),
    onChange: () => { renderComposer(); }
  };
  return keyAdapterMade;
}
let keyView = null, permitView = null;
function renderComposer() {
  const connected = Boolean(state.wallet && state.signer);
  // With a live posting key, this browser signs without MetaMask (keyWriting).
  const viaKey = !connected && keyWriting();
  const configOK = MODE.canWrite && state.config?.chainId === MODE.chainId;
  $('publish-btn').disabled = state.busy || state.mediaBusy || !(connected || viaKey) || !configOK || !state.snapshot || sendStopped();
  // While something is being sent or checked, its own messages show what is going on.
  if ($('pending-box')) $('pending-box').hidden = !sendStopped() || state.busy;
  if ($('send-own-btn')) $('send-own-btn').hidden = !ownSendable() || state.busy;
  if ($('cancel-pending-btn')) $('cancel-pending-btn').hidden = !cancelable() || state.busy;
  if ($('pending-deadline')) {
    const deadline = pendingDeadline();
    $('pending-deadline').textContent = deadline;
    $('pending-deadline').hidden = !deadline;
  }
  $('publish-btn').textContent = state.busy ? state.busyLabel || T('処理中…') : T('投稿する');
  // V4: the line under the post box follows the 送り役 setting (自分で送る: you send and pay the 42, no tip).
  const hint = $('compose-hint');
  if (hint && writer?.v4) paintComposeHint(writer.direct ? 'self' : keyWriting() ? 'key' : 'validator');
  renderKeyLinks(connected || viaKey);
  if (hint && writer?.v4) renderSenderDown();
  writeOwnName($('compose-owner'));
  // With a display name, the CAW NAME (@cawname) is shown right after it.
  const ownHandle = handleAfter(accountKey());
  $('compose-subtitle').textContent = (ownHandle ? ownHandle + '　' : '') + (connected ? (state.testAccount ? T('試験用アカウント') : T('ウォレット {short}', { short: short(state.wallet) })) :
    viaKey ? T('この端末の鍵で投稿します') : T('ウォレットをつなぐと投稿できます')) +
    // The wallet in MetaMask now is not this CAW NAME's owner (MAINNET pages read owners from the Indexer).
    (MAINNET && connected && state.snapshot && !ownsActive() && !keyWriting() ? T('（この CAW NAME の持ち主ではありません）') : '');
  $('wallet-label').textContent = connected ? (state.testAccount ? T('試験用 {short}', { short: short(state.wallet) }) : short(state.wallet)) : T('未接続');
  $('connect-btn').textContent = connected ? T('ウォレットをつなぎ直す') : T('ウォレットをつなぐ');
  $('post-text').disabled = state.busy;
  $('char-count').textContent = [...$('post-text').value].length + ' / 420';
  // Photos: thumbnails of what is attached (served by the profile service).
  const noMedia = !photosOn();
  $('media-toggle').hidden = noMedia;
  // Photos are stored only for a connected owner who is about to post.
  $('media-toggle').disabled = !(connected || viaKey) || state.busy || state.mediaBusy || state.media.length >= MAX_IMAGES;
  const list = $('media-list');
  list.replaceChildren();
  if (noMedia) return;
  state.media.forEach((entry, index) => {
    const item = el('li', 'media-thumb');
    const img = el('img');
    img.alt = T('添付する画像 {x}', { x: (index + 1) });
    img.src = mediaUrl(PROFILE_SERVICE, entry.cid);
    img.addEventListener('error', () => img.replaceWith(el('span', 'media-missing', T('画像を表示できません'))), { once: true });
    const remove = el('button', 'thumb-remove', '×');
    remove.type = 'button';
    remove.disabled = state.busy;
    remove.setAttribute('aria-label', T('画像 {x} を外す', { x: (index + 1) }));
    remove.addEventListener('click', () => {
      state.media.splice(index, 1);
      renderComposer();
    });
    item.append(img, remove);
    list.append(item);
  });
}
/** Picked / dropped / pasted photos: check, store them with the profile service, keep their CIDs. */
async function addImages(files) {
  if (!photosOn()) return;
  const picked = [...files].filter(Boolean);
  if (!picked.length || state.mediaBusy) return;
  if (!writable()) { tell(T('写真を付けるには、先にウォレットをつないでください。'), 'error'); return; }
  const room = MAX_IMAGES - state.media.length;
  if (room <= 0) { tell(T('画像は4枚までです。'), 'error'); return; }
  state.mediaBusy = true;
  renderComposer();
  tell(T('画像を保存しています…'));
  try {
    for (const file of picked.slice(0, room)) {
      const entry = await uploadImage(PROFILE_SERVICE, file);
      // `added`: attached in this draft (checked again just before posting).
      if (!state.media.some((m) => m.cid === entry.cid)) state.media.push({ ...entry, added: true });
    }
    tell(picked.length > room ? T('画像は4枚までです。最初の {room} 枚を追加しました。', { room }) : T('画像を追加しました。'),
      picked.length > room ? 'error' : 'ok');
  } catch (error) {
    tell(error.message, 'error');
  } finally {
    state.mediaBusy = false;
    renderComposer();
  }
}
/** First letter of a display name for the account tile ("@idgramtest" → "I"). */
/** What to show next to the name: the handle, or the token number when the name is the handle. */
function secondaryLabel(ref, name) {
  const handle = handleOf(ref);
  if (handle && name !== handle) return handle;
  let number;
  try { number = '#' + parseAccountRef(ref).tokenId; } catch { return short(ref); }
  // 「CAW NAME #8」 already says #8 (2026-12-06, the owner: it showed 「CAW NAME #8 #8」).
  return String(name ?? '').endsWith(number) ? '' : number;
}
function initialOf(name) {
  const first = [...String(name || '').replace(/^[@#\s]+/, '')][0] || 'あ';
  return first.toUpperCase();
}
// Without a picture, each account's tile has its own colour and letter (2026-12-06, the owner: every
// tile was a black square with 「C」, from 「CAW NAME #8」): the first letter of its name, or its
// number when it has no name yet; the colour from its number, so it stays the same everywhere.
const TILE_TONES = Object.freeze(['tone-blue', 'tone-green', 'tone-orange', 'tone-purple', 'tone-rose', 'tone-teal']);
function toneOf(ref) {
  try { return TILE_TONES[Number(BigInt(parseAccountRef(ref).tokenId) % BigInt(TILE_TONES.length))]; } catch { return ''; }
}
/** The letter on an account's tile: its name's first letter, or its number ("8") when it has no name. */
function tileText(ref) {
  const named = profileOf(ref)?.name || handleOf(ref);
  if (named) return initialOf(named);
  try { return String(parseAccountRef(ref).tokenId); } catch { return initialOf(accountName(ref)); }
}
/** A tile with the account's letter and colour (no picture). */
function letterTile(ref, base = 'tile') {
  const text = tileText(ref);
  return el('div', [base, toneOf(ref), [...text].length > 2 ? 'tile-long' : ''].filter(Boolean).join(' '), text);
}
function avatarOf(ref) {
  // Drawn before its profile was read: read it (with any others), then draw again.
  wantProfile(ref);
  // No icon chosen: the picture of the account's own name NFT (CAW NAME).
  const profile = profileOf(ref);
  const avatar = profile?.avatar || profile?.card;
  if (!avatar) return letterTile(ref);
  // NFTs (checked on chain by the profile Worker) keep the square tile; an
  // uploaded image is drawn as a circle, so the two can be told apart.
  const photo = avatar.kind === 'image';
  const box = el('div', photo ? 'tile tile-img tile-photo' : 'tile tile-img');
  if (!photo) box.title = profile?.avatar ? T('NFTアイコン（持ち主を確認済み）') : T('CAW NAME の NFT の絵');
  const img = document.createElement('img');
  img.src = avatar.image;
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.loading = 'lazy';
  img.decoding = 'async';
  // An icon that cannot be loaded now (a dressed avatar read from the chain at a bad moment, an image
  // moved or too large): the CAW NAME's own picture first, then the initial (2026-12-08; before, the
  // initial at once).
  let triedCard = avatar === profile?.card;
  img.addEventListener('error', () => {
    if (!triedCard && profile?.card?.image) {
      triedCard = true;
      box.classList.remove('tile-photo');
      box.title = T('CAW NAME の NFT の絵');
      img.src = profile.card.image;
      return;
    }
    box.classList.remove('tile-img', 'tile-photo');
    box.removeAttribute('title');
    const tone = toneOf(ref);
    if (tone) box.classList.add(tone);
    box.replaceChildren(tileText(ref));
  });
  box.append(img);
  return box;
}
/** The handle to show after a display name: '' when no display name is set (the name is the handle). */
function handleAfter(ref, name = accountName(ref)) {
  const handle = handleOf(ref);
  return handle && name !== handle ? handle : '';
}
/** "表示名 @cawname" when a display name is set, else the handle: for messages and confirmations. */
function nameWithHandle(ref) {
  const name = accountName(ref), handle = handleAfter(ref, name);
  return handle ? name + ' ' + handle : name;
}
const ownNameWithHandle = () => nameWithHandle(accountKey());
function accountName(ref) {
  if (ref === accountKey()) return ownDisplayName();
  const custom = profileOf(ref)?.name;
  if (custom) return custom;
  const handle = handleOf(ref);
  if (handle) return handle;
  try { return MODE.accountLabel + ' #' + parseAccountRef(ref).tokenId; }
  catch { return MODE.accountLabel; }
}
/** A timeline action: icon, label and optional count, as in the public demo. */
function act(name, label, { count = 0, filled = false, active = false, disabled = false, onClick }) {
  const button = el('button', 'act' + (active ? ' active' : ''));
  button.type = 'button';
  button.append(icon(name, { filled }), el('span', 'label', label));
  if (count) button.append(el('span', 'count', String(count)));
  button.setAttribute('aria-label', label + (count ? ' ' + count : ''));
  // Icons and counts only (the label is for screen readers); hovering shows it (2026-12-06).
  button.title = label;
  button.disabled = disabled;
  button.addEventListener('click', onClick);
  return button;
}
/**
 * A 「…」 button at the end of a post's action row; the given buttons open
 * under it as a short list. A choice, a click elsewhere or Esc closes it.
 */
function moreMenu(items, { cls = 'act-quiet', face = null, label = T('その他の操作') } = {}) {
  const box = el('details', 'post-more ' + cls);
  const summary = el('summary', 'act post-more-button', face ? undefined : '…');
  if (face) summary.append(...face);
  summary.setAttribute('aria-label', label);
  summary.title = label;
  const list = el('div', 'post-more-menu');
  list.setAttribute('role', 'menu');
  for (const item of items) {
    item.setAttribute('role', 'menuitem');
    item.addEventListener('click', () => { box.open = false; });
    list.append(item);
  }
  box.append(summary, list);
  // Only one menu open at a time.
  box.addEventListener('toggle', () => {
    if (box.open) for (const other of document.querySelectorAll('details.post-more[open]')) if (other !== box) other.open = false;
  });
  return box;
}
// A click outside an open 「…」 menu, or Esc, closes it.
document.addEventListener('click', (event) => {
  for (const open of document.querySelectorAll('details.post-more[open]')) if (!open.contains(event.target)) open.open = false;
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  for (const open of document.querySelectorAll('details.post-more[open]')) { open.open = false; open.querySelector('summary')?.focus(); }
});
function textAction(label, cls, onClick) {
  const button = el('button', 'act act-text' + (cls ? ' ' + cls : ''), label);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}
function renderFollowStats() {
  const key = accountKey();
  const social = summarizeSocial(state.snapshot, key);
  $('following-count').textContent = key ? String(social.followingCount(key)) : '—';
  $('follower-count').textContent = key ? String(social.followerCount(key)) : '—';
  $('following-link').href = key ? routeHref('follows', key, 'following') : '#/';
  $('follower-link').href = key ? routeHref('follows', key, 'followers') : '#/';
  $('follow-form').hidden = !writable();
}
/** The account tile and name link to that account's page. */
function accountLinkTile(ref) {
  const link = el('a', 'tile-link');
  link.href = routeHref('account', ref);
  link.setAttribute('aria-hidden', 'true');
  link.tabIndex = -1;
  link.append(avatarOf(ref));
  return link;
}
function accountLinkName(ref, name = accountName(ref)) {
  const link = el('a', 'post-name', name);
  link.href = routeHref('account', ref);
  return link;
}
/** Every account the snapshot knows: authors, people who acted, and NFT holders. */
function knownAccounts() {
  const refs = new Set();
  for (const post of state.snapshot?.posts || []) refs.add(post.accountRef);
  for (const list of [state.snapshot?.likes, state.snapshot?.recaws, state.snapshot?.follows]) {
    for (const entry of list || []) { refs.add(entry.accountRef); if (entry.target) refs.add(entry.target); }
  }
  for (const transfer of state.snapshot?.transfers || []) if (transfer.accountRef) refs.add(transfer.accountRef);
  return [...refs];
}
const seenKey = (ref) => 'idgram.notifications.seen.v1:' + ref;
function readSeen(ref) {
  try { const value = JSON.parse(localStorage.getItem(seenKey(ref))); return Array.isArray(value) ? value : null; }
  catch { return null; }
}
function writeSeen(ref, position) {
  try { localStorage.setItem(seenKey(ref), JSON.stringify(position)); } catch { /* badge only */ }
}
// 「アイコンを大きく見る」: on an account's page, tapping its icon shows the
// picture large (an uploaded image round, an NFT square as everywhere else).
const NFT_EXPLORER = MODE.chain?.explorer || (MODE.chainId === 421018 ? 'https://scan.infinitedrive.xyz' : null);
// Post (its event commitment) -> the transaction that recorded it, from the Indexer's anchors.
const postTxs = new WeakMap();
function txOfPost(postId) {
  const snapshot = state.snapshot;
  if (!snapshot) return null;
  let map = postTxs.get(snapshot);
  if (!map) {
    map = new Map();
    for (const a of snapshot.anchors || []) {
      if (a?.eventCommitment && /^0x[0-9a-fA-F]{64}$/.test(a.txHash || '')) map.set(String(a.eventCommitment).toLowerCase(), a.txHash);
    }
    // A view has no anchors: each post carries its transaction.
    for (const p of snapshot.posts || []) {
      if (/^0x[0-9a-fA-F]{64}$/.test(p.txHash || '')) map.set(String(p.postId).toLowerCase(), p.txHash);
    }
    postTxs.set(snapshot, map);
  }
  return map.get(String(postId).toLowerCase()) || null;
}
let iconViewer = null;
function showIcon(ref) {
  const profile = profileOf(ref);
  const icon = profile?.avatar || profile?.card;
  if (!icon?.image) return;
  if (!iconViewer) {
    const dialog = el('dialog', 'icon-viewer');
    const figure = el('figure', 'icon-viewer-figure');
    const img = el('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    const caption = el('figcaption', 'icon-viewer-caption');
    const close = el('button', 'icon-viewer-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', T('閉じる'));
    figure.append(img, caption);
    dialog.append(close, figure);
    close.addEventListener('click', () => dialog.close());
    // A tap outside the picture closes it, as does Esc.
    dialog.addEventListener('click', (event) => { if (event.target === dialog || event.target === figure) dialog.close(); });
    document.body.append(dialog);
    iconViewer = { dialog, img, caption };
  }
  const { dialog, img, caption } = iconViewer;
  const photo = icon.kind === 'image';
  img.src = icon.image;
  img.classList.toggle('round', photo);
  dialog.setAttribute('aria-label', T('{accountName} のアイコン', { accountName: accountName(ref) }));
  caption.replaceChildren();
  if (photo) {
    caption.append(el('span', '', T('アップロードした画像')));
  } else {
    caption.append(el('span', '', (profile?.avatar ? T('NFT（持ち主を確認済み）') : T('CAW NAME の NFT')) +
      ' #' + icon.tokenId));
    if (NFT_EXPLORER && /^0x[0-9a-fA-F]{40}$/.test(icon.contract) && /^\d{1,78}$/.test(icon.tokenId)) {
      const link = el('a', 'icon-viewer-link', T('エクスプローラーで見る'));
      link.href = NFT_EXPLORER + '/token/' + icon.contract + '/instance/' + icon.tokenId;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      caption.append(link);
    }
  }
  dialog.showModal();
}
function accountHeader(ref, social) {
  const self = ref === accountKey();
  const head = el('section', 'account-head');
  head.setAttribute('aria-label', T('{accountName} のプロフィール', { accountName: accountName(ref) }));
  // The header photo across the top, like X (pressing it opens it whole).
  const banner = profileOf(ref)?.header;
  if (banner) {
    head.classList.add('has-banner');
    const link = el('a', 'account-banner');
    link.href = banner.image;
    link.target = '_blank';
    link.rel = 'noopener';
    link.setAttribute('aria-label', T('ヘッダー画像を大きく表示'));
    const img = el('img');
    img.alt = '';
    img.src = banner.image;
    img.addEventListener('error', () => { link.remove(); head.classList.remove('has-banner'); }, { once: true });
    link.append(img);
    head.append(link);
  }
  const top = el('div', 'account-top');
  const tile = avatarOf(ref);
  tile.classList.add('tile-xl');
  if (profileOf(ref)?.avatar || profileOf(ref)?.card) {
    const open = el('button', 'tile-zoom');
    open.type = 'button';
    open.setAttribute('aria-label', T('アイコンを大きく表示'));
    open.append(tile);
    open.addEventListener('click', () => showIcon(ref));
    top.append(open);
  } else {
    top.append(tile);
  }
  const actions = el('div', 'account-actions');
  if (self && (READ_ONLY || !profilesOn())) {
    // Nothing to edit or sign on the read-only page.
  } else if (self && !canEditProfile()) {
    // Not editable now (no wallet holding this name, and no posting key given the profile): no button.
  } else if (self) {
    const edit = el('button', 'outline-chip', T('プロフィールを編集'));
    edit.type = 'button';
    edit.disabled = state.profileService !== 'ok';
    edit.addEventListener('click', () => {
      openProfileEditor();
      // The window opens at its top (the header photo); without it, the form in the side panel is brought into view.
      if (profileDialog) return;
      $('profile-name').scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('profile-name').focus({ preventScroll: true });
    });
    actions.append(edit);
  } else if (writable()) {
    const following = social.follows(ref);
    // 🔔 next to フォロー中, like X: its new posts among the notifications.
    if (following && !READ_ONLY) actions.append(bellButton(ref));
    const follow = el('button', following ? 'outline-chip' : 'post-button', following ? T('フォロー中') : T('フォローする'));
    follow.type = 'button';
    // Blocked by them: following is stopped here (unfollowing stays possible).
    follow.disabled = state.busy || (!following && blockView.blocks(ref, accountKey()));
    follow.setAttribute('aria-pressed', String(following));
    follow.addEventListener('click', () => socialAction(following ? 'account.unfollow' : 'account.follow', ref));
    actions.append(follow);
  }
  top.append(actions);
  const name = accountName(ref);
  if (!self) {
    // The less used actions sit in a 「…」 menu next to フォロー, like X:
    // hide (this browser only; see the settings screen) and ブロック (42GRAM, signed, no gas).
    const isHidden = hidden.isAccountHidden(ref);
    const items = [textAction(isHidden ? T('このアカウントを表示に戻す') : T('このアカウントを非表示（このブラウザだけ）'), '', () => {
      if (isHidden) { hidden.unhideAccount(ref); tell(T('表示に戻しました。'), 'ok'); }
      else { hidden.hideAccount(ref, name); tell(T('このアカウントを非表示にしました（このブラウザだけ）。設定から戻せます。'), 'ok'); }
      renderFeed();
    })];
    if (canEditProfile() && profilesOn() && !READ_ONLY) {
      const iBlock = blockView.blocks(accountKey(), ref);
      const blockItem = textAction(iBlock ? T('ブロックを解除') : T('このアカウントをブロック'), iBlock ? '' : 'danger', () => blockClick(ref, !iBlock));
      blockItem.disabled = state.busy;
      items.push(blockItem);
    }
    actions.append(moreMenu(items));
  }
  // A long caw.is name (up to 255 characters) is shown whole, a little smaller.
  const heading = el('h2', [...name].length > 40 ? 'account-name account-name-long' : 'account-name', name);
  const second = secondaryLabel(ref, name);
  head.append(top, heading, ...(second ? [el('p', 'account-handle', second)] : []));
  // Your CAW NAME on this browser, but the wallet in MetaMask now is another one.
  if (self && state.wallet && state.snapshot && !ownsActive() && !canEditProfile() && !READ_ONLY) {
    const note = el('p', 'block-notice owner-notice', T('{NOT_OWNER_NOTE}プロフィールの編集や投稿には、', { NOT_OWNER_NOTE }));
    const link = el('a', '', T('CAW NAME を切り替える'));
    link.href = '#/login';
    note.append(link, T('から、このウォレットの CAW NAME を選んでください。'));
    head.append(note);
  }
  if (!self && blockView.blocks(accountKey(), ref)) {
    head.append(el('p', 'block-notice', T('このアカウントをブロックしています。42GRAM では、このアカウントの投稿・返信・ReCAW は表示されません。')));
  } else if (!self && blockView.blocks(ref, accountKey())) {
    head.append(el('p', 'block-notice', T('{nameWithHandle} さんにブロックされています。42GRAM では、このアカウントの投稿は表示されず、返信・ReCAW・いいね・フォローもできません。', { nameWithHandle: nameWithHandle(ref) })));
  }
  const bio = profileOf(ref)?.bio;
  // The bio is translated like a post (「翻訳する」, 自動で翻訳する; 2026-12-06, the owner). The key has the
  // words, so an edited bio is not shown with the old one's translation. Names are not translated.
  if (bio) {
    const bioNode = (words) => el('p', 'account-bio', words);
    try { head.append(translation.block(bioKey(ref, bio), bio, bioNode, authorLanguage(ref))); } catch { head.append(bioNode(bio)); }
  }
  head.append(followSummary({ id: ref, following: social.followingCount(ref), followers: social.followerCount(ref) }));
  return head;
}
/**
 * 🔔 on an account you follow: its new posts (not replies) among your notifications, from now
 * on. Remembered in this browser only (bells.mjs); nothing is signed.
 */
function bellButton(ref) {
  const owner = accountKey();
  const on = bells.has(owner, ref);
  const name = nameWithHandle(ref);
  const button = el('button', 'outline-chip bell-button' + (on ? ' on' : ''));
  button.type = 'button';
  button.append(icon('bell', { filled: on }));
  button.setAttribute('aria-pressed', String(on));
  const label = on ? T('{name} さんの新しい投稿の通知を止める', { name }) : T('{name} さんの新しい投稿を通知する', { name });
  button.setAttribute('aria-label', label);
  button.title = label + T('（このブラウザーだけ）');
  button.addEventListener('click', () => {
    const social = summarizeSocial(state.snapshot, owner);
    if (!bells.set(owner, ref, !on, { keep: (other) => social.follows(other) })) {
      tell(T('新しい投稿を通知できるのは {max} 人までです。ほかの人の通知を止めてから押してください。', { max: MAX_BELLS }), 'error');
      return;
    }
    tell(on ? T('{name} さんの新しい投稿の通知を止めました。', { name }) :
      T('{name} さんの新しい投稿を通知します（このブラウザーだけ）。', { name }), 'ok');
    renderFeed();
  });
  return button;
}
/** ホーム's two lists: すべて and フォロー中 (only for a CAW NAME in use). */
function homeTabs(feed) {
  const tabs = el('nav', 'follow-tabs home-tabs');
  tabs.setAttribute('aria-label', T('ホームの表示'));
  for (const [name, href, label] of [['all', '#/', T('すべて')], ['following', routeHref('following'), T('フォロー中')]]) {
    const tab = el('a', 'follow-tab' + (name === feed ? ' selected' : ''), label);
    tab.href = href;
    if (name === feed) tab.setAttribute('aria-current', 'page');
    tabs.append(tab);
  }
  return tabs;
}
/** Which translation a bio shares (the account and its words). */
function bioKey(ref, bio) { return 'bio:' + ref + ':' + bio; }
/** A row in a follow list: tile, name, handle, bio, and a follow button for others. */
function followRow(ref, social, followsMe) {
  const key = accountKey();
  const row = el('div', 'account-row follow-row');
  const link = el('a', 'follow-row-link');
  link.href = routeHref('account', ref);
  const name = accountName(ref);
  const text = el('span', 'account-row-text');
  const line = el('span', 'follow-row-line');
  line.append(el('span', 'post-handle', secondaryLabel(ref, name)));
  if (followsMe) line.append(el('span', 'follows-you', T('フォローされています')));
  text.append(el('span', 'post-name', name), line);
  const bio = profileOf(ref)?.bio;
  // In a list: translated when the account's page translated it (or 自動で翻訳する), with no buttons.
  if (bio) {
    const bioNode = (words) => el('span', 'account-row-bio', words);
    try { text.append(translation.quoteNode(bioKey(ref, bio), bio, bioNode, authorLanguage(ref))); } catch { text.append(bioNode(bio)); }
  }
  link.append(avatarOf(ref), text);
  row.append(link);
  if (writable() && key && ref !== key) {
    const following = social.follows(ref);
    const follow = el('button', following ? 'outline-chip small-chip' : 'post-button small-chip', following ? T('フォロー中') : T('フォローする'));
    follow.type = 'button';
    follow.disabled = state.busy;
    follow.setAttribute('aria-pressed', String(following));
    follow.setAttribute('aria-label', (following ? T('フォロー中: ') : T('フォローする: ')) + name);
    follow.addEventListener('click', () => socialAction(following ? 'account.unfollow' : 'account.follow', ref));
    row.append(follow);
  }
  return row;
}
let searchTimer = null;
function searchBox(query) {
  const form = el('form', 'search-box');
  form.setAttribute('role', 'search');
  const label = el('label', 'sr-only', T('投稿とアカウントを検索'));
  label.htmlFor = 'search-input';
  const input = el('input');
  input.id = 'search-input';
  input.type = 'search';
  input.placeholder = T('投稿・表示名・@CAW NAME を検索');
  input.autocomplete = 'off';
  input.value = query;
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      history.replaceState(null, '', routeHref('search', input.value.trim()));
      state.route = parseRoute(location.hash);
      renderFeed();
    }, 200);
  });
  form.addEventListener('submit', (event) => event.preventDefault());
  form.append(icon('search'), label, input);
  return form;
}
// The account page, like X: 「投稿 N 件」 under the name in the top bar, and a search box over
// the posts that finds this account's posts by their text (#/u/<account>?q=<text>).
// The box stays in the page between renders, so typing never loses focus.
function accountSearchBox() {
  let form = document.getElementById('account-search');
  if (form) return form;
  form = el('form', 'search-box account-search');
  form.id = 'account-search';
  form.setAttribute('role', 'search');
  form.hidden = true;
  const label = el('label', 'sr-only', '');
  label.htmlFor = 'account-search-input';
  const input = el('input');
  input.id = 'account-search-input';
  input.type = 'search';
  input.autocomplete = 'off';
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (state.route.view !== 'account') return;
      history.replaceState(null, '', accountHref(state.route.id, input.value.trim()));
      state.route = parseRoute(location.hash);
      renderFeed();
    }, 200);
  });
  input.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeAccountSearch(); });
  form.addEventListener('submit', (event) => event.preventDefault());
  form.append(icon('search'), label, input);
  $('feed-meta').before(form);
  return form;
}
/** Esc: clears the search (the whole list again). */
function closeAccountSearch() {
  if (state.route.view !== 'account') return;
  clearTimeout(searchTimer);
  $('account-search-input').value = '';
  if (state.route.query) {
    history.replaceState(null, '', accountHref(state.route.id));
    state.route = parseRoute(location.hash);
  }
  renderFeed();
}
/** While a page's list is read from the Indexer: its title, its search box, and 「読み込み中…」. */
function renderViewLoading(route, top) {
  const titles = { home: T('ホーム'), notifications: T('通知'), bookmarks: T('ブックマーク'), search: T('検索'), post: T('ポスト') };
  const known = Boolean(route.id) && knownAccounts().includes(route.id);
  $('view-title').textContent = titles[route.view] || (known ? accountName(route.id) : T('アカウント'));
  $('feed-meta').hidden = true;
  $('post-count').textContent = '';
  if (route.view === 'search' && topKey !== 'search') { top.replaceChildren(searchBox(route.query), el('div', 'search-accounts')); topKey = 'search'; }
  if (route.view === 'account' && known) renderAccountSearch(route.id, null); else renderAccountSearch(null, 0);
  $('feed').append(el('p', 'empty view-loading', T('読み込み中…')));
}
/** Shows or hides the top bar's 「投稿 N 件」 and the search box, for the page now open. */
function renderAccountSearch(ref, total) {
  const on = ref !== null;
  const sub = $('view-sub');
  sub.hidden = !on;
  sub.textContent = on && total !== null ? T('投稿 {n} 件', { n: total }) : '';
  const form = accountSearchBox();
  const query = on ? state.route.query || '' : '';
  form.hidden = !on;
  if (!on) return;
  const input = $('account-search-input');
  const placeholder = T('{name} の投稿を検索', { name: accountName(ref) });
  input.placeholder = placeholder;
  form.querySelector('label').textContent = placeholder;
  if (document.activeElement !== input && input.value.trim() !== query) input.value = query;
}
function accountRow(ref) {
  const row = el('a', 'account-row');
  row.href = routeHref('account', ref);
  const name = accountName(ref);
  const text = el('span', 'account-row-text');
  text.append(el('span', 'post-name', name), el('span', 'post-handle', secondaryLabel(ref, name)));
  row.append(avatarOf(ref), text);
  return row;
}
const NOTE_TEXT = {
  like: T(' さんがいいねしました'), recaw: T(' さんがReCAWしました'), reply: T(' さんが返信しました'), follow: T(' さんがあなたをフォローしました'),
  post: T(' さんが投稿しました'), topic: T(' さんが 42Channel にトピックを立てました'),
  boardLike: T(' さんが 42Channel のあなたの書き込みに❤しました'), mention: T(' さんがあなたをメンションしました'),
  boardMention: T(' さんが 42Channel であなたをメンションしました'),
  boardReply: T(' さんが 42Channel であなたの書き込みに返信しました')
};
const NOTE_ICON = { like: 'like', recaw: 'recaw', reply: 'reply', follow: 'follow', post: 'bell', topic: 'board', boardLike: 'like', mention: 'mention', boardReply: 'reply' };
/** A 42Channel post's words for a notification: its anchors (">>" and a short id) left out. */
const boardWords = (text) => String(text ?? '').replace(/>>[1-9A-HJ-NP-Za-km-z]{6,}(?:->>[1-9A-HJ-NP-Za-km-z]{6,})?/g, '').replace(/\s+/g, ' ').trim();
function notificationCard(note, unread) {
  const card = el('article', 'note-card ' + note.type + (unread ? ' unread' : ''));
  const mark = el('div', 'note-icon');
  mark.append(icon(NOTE_ICON[note.type], { filled: note.type === 'like' || note.type === 'boardLike' || note.type === 'post' }));
  const body = el('div', 'note-body');
  const who = el('div', 'note-who');
  who.append(accountLinkTile(note.actor));
  const text = el('p', 'note-text');
  const name = el('b');
  name.append(accountLinkName(note.actor));
  const after = handleAfter(note.actor);
  text.append(name, ...(after ? [' ', el('span', 'post-handle', after)] : []), NOTE_TEXT[note.type === 'mention' && note.board ? 'boardMention' : note.type]);
  body.append(who, text);
  // A topic: its title (its first line with words).
  // A 42Channel 返信: the comment's words (its anchors left out).
  const quoted = note.type === 'reply' ? note.reply.text : note.type === 'boardReply' ? boardWords(note.reply.text) :
    note.type === 'topic' ? String(note.post.text ?? '').split(/\r?\n/).find((line) => line.trim())?.trim() :
    note.type === 'boardLike' || (note.type === 'mention' && note.board) ? boardWords(note.post.text) : note.post?.text;
  if (quoted) body.append(el('p', 'note-quote', [...quoted].slice(0, 80).join('') + ([...quoted].length > 80 ? '…' : '')));
  card.append(mark, body);
  // Pressing the notification opens what it is about: the reply, your post that was
  // liked or ReCAWed, or the new follower's page (the name and icon still open the account).
  // A topic opens on 42Channel (this site's /bbs/).
  makeCardOpenable(card, note.type === 'follow' ? () => { location.hash = routeHref('account', note.actor); }
    : note.type === 'topic' ? () => { location.href = 'bbs/#/t/' + shortPostId(note.post.postId); }
    // A ❤ on 42Channel: that topic or comment on the board (#/r/ finds the comment in its topic).
    : note.type === 'boardLike' || (note.type === 'mention' && note.board) ? () => { location.href = 'bbs/#/r/' + shortPostId(note.post.postId); }
    // A 42Channel 返信: the comment that answered, on the board.
    : note.type === 'boardReply' ? () => { location.href = 'bbs/#/r/' + shortPostId(note.reply.postId); }
    : () => openPost(note.type === 'reply' ? note.reply.postId : note.post.postId));
  return card;
}
let mintView = null;
// The CAW NAME typed on the mint screen, kept when the screen is drawn again
// (after connecting the wallet, or checking a send): typing is not lost.
let keptMintName = '';
const typedMintName = () => mintView?.element?.querySelector('#mint-name')?.value || '';
function redrawMintView() { keptMintName = typedMintName() || keptMintName; mintView = null; }
/** The name to start a new mint screen with (used once). */
function mintNameToKeep() { const name = typedMintName() || keptMintName; keptMintName = ''; return name; }
// Whether this tab has moved between pages, so 「← 戻る」 can go back.
let navigated = false;
const openPost = (id) => { location.hash = routeHref('post', String(id).toLowerCase()); };
let postEntries = null;
/** The CAW NAMEs the connected wallet holds, for the login screen. */
function loginAccounts() {
  const active = accountKey();
  const owned = ownedAccounts(state.snapshot?.transfers, state.wallet);
  // Also the CAW NAMEs this browser has a posting key for (it may write for them without MetaMask).
  const have = new Set(owned.map((a) => String(a.tokenId)));
  const keyed = KEYS && state.config ? [...deviceKeys.keys()].filter((tokenId) => !have.has(tokenId) && viewerTokens(state.snapshot?.transfers).includes(tokenId))
    .map((tokenId) => ({ ref: accountRef(state.config.chainId, state.config.nftContract, tokenId), tokenId })) : [];
  return [...owned, ...keyed].map(({ ref, tokenId }) => {
    const tile = avatarOf(ref);
    return { tokenId, handle: handleOf(ref) || T('NFTアカウント #{tokenId}', { tokenId }), name: profileOf(ref)?.name || '', active: ref === active, tile };
  });
}
/** Use another CAW NAME from now on (this browser remembers it). */
function logInAs(tokenId, { elsewhere = false } = {}) {
  state.tokenId = String(tokenId);
  try { localStorage.setItem(accountStoreKey(), state.tokenId); } catch { /* storage off */ }
  closeReply();
  cancelMode({ keepText: true });
  renderProfile();
  renderFollowStats();
  renderDepositBox();
  // Chosen in another tab (42GRAM BBS or 42GRAM): this page stays where it is.
  if (elsewhere) renderFeed(); else goTo('#/');
  tell(elsewhere ? T('ほかの画面で CAW NAME が切り替わりました。いまは {who} で書き込みます。', { who: ownNameWithHandle() })
    : T('{ownNameWithHandle} でログインしました。', { ownNameWithHandle: ownNameWithHandle() }), 'ok');
  // Its icon at once, not after 更新 (a CAW NAME with no posts was not read yet).
  loadProfileOf(accountKey());
}
/** Change page without the hashchange reset, so the message shown next stays. */
function goTo(hash) {
  if (location.hash !== hash) history.pushState(null, '', hash);
  state.route = parseRoute(hash);
  topKey = null;
  renderFeed();
  if (state.route.view === 'account' || state.route.view === 'follows') loadProfileOf(state.route.id);
  window.scrollTo(0, 0);
}
/** Reading and minting CAW NAMEs on the local test chain, for the mint screen. */
function mintAdapter() {
  const names = () => new Contract(state.config.nftContract, NAMES_ABI, state.signer || state.provider);
  const caw = async () => new Contract(await names().caw(), CAW_ABI, state.signer || state.provider);
  return {
    connected: Boolean(state.wallet && state.signer),
    label: null,
    onConnect: connectClick,
    onLogin: (tokenId) => { mintView = null; keptMintName = ''; logInAs(tokenId); },
    async availability(name) {
      if (!state.provider) return 'unknown';
      return (await names().isAvailable(name)) ? 'free' : 'taken';
    },
    async balance() {
      if (!state.wallet) return null;
      return wholeCaw(await (await caw()).balanceOf(state.wallet));
    },
    async faucet() {
      const token = await caw();
      tell(T('ウォレットの確認画面で承認してください（テスト用の CAW を受け取ります）…'));
      await (await token.mint(state.wallet, 1_000_000_000n * 10n ** 18n)).wait();
      tell(T('テスト用の CAW を 1,000,000,000 受け取りました（ローカルのテスト用チェーンだけ）。'), 'ok');
    },
    async mint(name) {
      if (!state.signer) throw new Error(T('先にウォレットをつないでください。'));
      const contract = names();
      const price = await contract.priceOf(name.length);
      const token = await caw();
      if ((await token.balanceOf(state.wallet)) < price) throw new Error(T('CAW が足りません。'));
      if (!window.confirm(T('{formatCaw} CAW を燃やして @{name} をミントします。燃やした CAW は戻りません。続けますか？', { formatCaw: formatCaw(wholeCaw(price)), name }))) return null;
      setBusy(true);
      try {
        if ((await token.allowance(state.wallet, state.config.nftContract)) < price) {
          tell(T('1/2 ウォレットの確認画面で、CAW の使用を許可してください…'));
          await (await token.approve(state.config.nftContract, price)).wait();
        }
        tell(T('2/2 ウォレットの確認画面で、ミントを承認してください…'));
        const receipt = await (await contract.mint(name)).wait();
        if (receipt.status !== 1) throw new Error(T('ミントに失敗しました。'));
        const event = receipt.logs.map((log) => { try { return contract.interface.parseLog(log); } catch { return null; } })
          .find((parsed) => parsed?.name === 'NameMinted');
        const tokenId = event ? event.args.tokenId.toString() : null;
        await refresh({ quiet: true });
        tell(T('@{name} をミントしました。', { name }), 'ok');
        return { tokenId };
      } finally { setBusy(false); }
    }
  };
}
const sendStatus = (text, hash) => tell(hash ? T('{text}（取引 {short}）', { text, short: short(hash) }) : text);
/** The same notice as on the home screen, for a send whose result is not known yet. */
function pendingNotice() {
  const box = el('div', 'pending-box');
  const button = el('button', 'outline-button', T('前の送信結果を確認'));
  button.type = 'button';
  button.addEventListener('click', checkPendingClick);
  box.append(el('p', '', T('前の送信の結果を確認するまで、新しい送信は止めています。再送しないでください。')));
  // What the wallet said when it gave no clear answer (kept with the stop), as text only.
  const said = minter?.pending()?.said;
  if (typeof said === 'string' && said) box.append(el('p', '', said));
  const deadline = pendingDeadline();
  if (deadline) box.append(el('p', 'pending-deadline', deadline));
  box.append(button);
  if (ownSendable()) {
    const own = el('button', 'outline-button', T('自分で送る'));
    own.type = 'button';
    own.addEventListener('click', sendOwnClick);
    box.append(own);
  }
  if (cancelable()) {
    const stop = el('button', 'outline-button', T('送るのをやめる'));
    stop.type = 'button';
    stop.addEventListener('click', cancelPendingClick);
    box.append(stop);
    box.append(el('p', 'pending-deadline', T('送り役（バリデーター）が送る前なら、やめられます。')));
  }
  return box;
}
/**
 * The mint screen on Infinite Drive, sent through names-mint.mjs: the trials
 * (CAW NAME TEST, paid for with testCAW) and production (CAW NAME, CawNamesV2:
 * up to 255 characters, open once the QL1 names are delivered, real CAW).
 * `name` is put back in the name field (after making testCAW, so the new
 * balance is read again).
 */
function namesMintScreen(name = '') {
  const notice = el('p', 'demo-notice warn');
  const words = mintNotice(MODE.contracts, MODE.nameKind);
  notice.append(el('strong', '', words.head), words.text);
  const view = createMintView({ adapter: namesMintAdapter() });
  // A screen drawn again during a press keeps the message shown under the button.
  const previous = mintEcho ? mintLine : null;
  mintLine = el('p', previous ? previous.className : 'status mint-status');
  if (previous) writeMessage(mintLine, previous.textContent);
  mintLine.setAttribute('aria-hidden', 'true');
  view.element.querySelector('.mint-button')?.after(mintLine);
  const input = view.element.querySelector('input');
  if (name && input) { input.value = name; input.dispatchEvent(new Event('input')); }
  // Making testCAW (trials only): only for the wallet that placed testCAW (its minter).
  const fund = el('div', 'trial-fund');
  fund.hidden = true;
  const button = el('button', 'outline-button', T('入力した CAW NAME に足りない testCAW を作る'));
  button.type = 'button';
  button.addEventListener('click', () => makeTokenClick(input, button));
  fund.append(el('p', 'field-note', T('testCAW が足りないときは、ここで作れます（価値のない試験用です）。作れるのは、testCAW を置いたウォレットだけです。')), button);
  // Right under 「持っている CAW」, where a missing amount shows.
  view.element.querySelector('.mint-summary')?.after(fund);
  if (minter.practice && state.wallet && state.signer) minter.canMakeToken().then((yes) => { fund.hidden = !yes; }).catch(() => {});
  return { connected: Boolean(state.wallet), element: view.element, notice };
}
function namesMintAdapter() {
  return {
    connected: Boolean(state.wallet && state.signer),
    // Real CAW: 「CAW が足りません」 links the CAW buying guide.
    buyGuideHref: MODE.site === 'production' ? BUY_GUIDE_LINK.href : null,
    label: null,
    // 32 (CAW NAME TEST, CawNames) or 255 (CawNamesV2), as the contract allows.
    maxLength: minter.maxLength,
    openState: () => minter.openState(),
    onConnect: connectClick,
    onLogin: (tokenId) => { mintView = null; keptMintName = ''; logInAs(tokenId); },
    availability: (name) => minter.availability(name),
    async balance() { return state.wallet ? wholeCaw(await minter.balanceOf(state.wallet)) : null; },
    mint: (name) => echoMint(async () => {
      setBusy(true);
      try {
        const result = await minter.mint(name, { onStatus: sendStatus, confirm: ({ price, approve }) => window.confirm(
          mintConfirmText({ contracts: MODE.contracts, handle: '@' + name, price, approve })) });
        if (!result) { tell(T('ミントをやめました。何も送信していません。')); return null; }
        tell(T('@{name} をミントしました。Indexerに読み込ませています…', { name }));
        try { await syncedSnapshot(); } catch { /* shown after the next 更新 */ }
        // The 「この CAW NAME でログイン」 button is on the mint page; someone who left it meanwhile finds it under 「CAW NAME を切り替える」.
        tell(T('@{name} をミントしました（#{tokenId}）。', { name, tokenId: result.tokenId }) + (state.route.view === 'mint'
          ? T('「{button}」を押すと、この CAW NAME で投稿できます。', { button: T('この CAW NAME でログイン') })
          : T('この CAW NAME で投稿するには、右の欄の「{switch}」で @{name} の「{button}」を押してください。', { switch: T('CAW NAME を切り替える'), name, button: T('この CAW NAME でログイン') })), 'ok');
        return result;
      } catch (error) {
        tell(error.shortMessage || error.message, 'error');
        throw error;
      } finally {
        setBusy(false);
        renderComposer();
        if (sendStopped()) renderFeed();
      }
    })
  };
}
function makeTokenClick(input, button) {
  return echoMint(() => makeToken(input, button));
}
async function makeToken(input, button) {
  const name = input?.value || '';
  const problem = nameProblem(name, minter.maxLength);
  if (problem) { tell(T('先に、ほしい CAW NAME を入力してください。') + (name ? problem : ''), 'error'); return; }
  setBusy(true);
  button.disabled = true;
  try {
    const result = await minter.makeToken(name, { onStatus: sendStatus, confirm: ({ amount }) => window.confirm(TESTNET
      ? T('testCAW を {formatCaw} tCAW 作ります（@{name} の代金に足りない分）。\n\ntestCAW は価値のない試験用です。作れるのは、testCAW を置いたこのウォレットだけです。\n42 Chain Testnet に記録され、手数料（TEST42、価値なし）がかかります。\nこのあと MetaMask で「送信」の確認が1回出ます。', { formatCaw: formatCaw(wholeCaw(amount)), name })
      : T('testCAW を {formatCaw} tCAW 作ります（@{name} の代金に足りない分）。\n\ntestCAW は価値のない試験用です。作れるのは、testCAW を置いたこのウォレットだけです。\n42 Chain の本番チェーンに記録され、手数料がかかります。\nこのあと MetaMask で「送信」の確認が1回出ます。', { formatCaw: formatCaw(wholeCaw(amount)), name })) });
    if (!result) tell(T('やめました。何も送信していません。'));
    else if (result.amount === 0n) tell(T('いまの testCAW で足ります。「ミントする」へ進めます。'), 'ok');
    else {
      tell(T('testCAW を {formatCaw} tCAW 作りました。続けて、下の「ミントする」を押してください。', { formatCaw: formatCaw(wholeCaw(result.amount)) }), 'ok');
      mintView = namesMintScreen(name);
    }
  } catch (error) {
    tell(error.shortMessage || error.message, 'error');
  } finally {
    setBusy(false);
    button.disabled = false;
    renderComposer();
    renderFeed();
  }
}
let topKey = null;
/** The rail and the home filters, in the picked language (preferences.mjs). */
/**
 * The settings screen (#/settings): language, timezone, and the hide
 * list. Everything here is this browser only — nothing is signed, sent
 * or recorded on the chain.
 */
function settingsView() {
  const box = el('section', 'settings-view');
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
  // Every word is chosen once, when the page is read (i18n/index.mjs), so a new
  // language reads the page again; the address (#/settings) and the choice stay.
  box.append(pick(T('表示言語'), LANGUAGES, prefs.language, (language) => {
    if (language === prefs.language) return;
    prefs.set({ language });
    location.reload();
  }));
  box.append(pick(T('タイムゾーン'), TIME_ZONES.map((zone) => ({ id: zone, label: zone })), prefs.timeZone, (timeZone) => {
    prefs.set({ timeZone });
    renderFeed();
  }));
  // 文字の大きさ and 配色 (theme.mjs): the page changes at once.
  const inLanguage = (list) => list.map((one) => ({ id: one.id, label: T(one.label) }));
  box.append(pick(T('文字の大きさ'), inLanguage(TEXT_SIZES), currentTextSize(), setTextSize));
  box.append(pick(T('配色'), inLanguage(THEMES), currentTheme(), setTheme));
  // 翻訳する言語 and 自動で翻訳する (shared with 42GRAM BBS): where posts can be translated.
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
  }
  box.append(el('p', 'settings-note', T('言語・タイムゾーン・翻訳・文字の大きさ・配色は、このブラウザーにだけ保存されます（翻訳の設定は掲示板と共通です）。投稿の時刻は、選んだタイムゾーンで表示されます。')));
  if (writer?.v3) box.append(validatorSettings());
  if (KEYS && MAINNET) {
    box.append(el('h2', 'section-title', T('この端末で投稿する')));
    box.append(el('p', 'settings-note', T('MetaMask の入っていないスマホやブラウザーから投稿するための「投稿用の鍵」を作る・許可する・取り消す画面です。')));
    const open = el('a', 'outline-button', T('この端末で投稿する（投稿用の鍵）'));
    open.href = '#/key';
    box.append(open);
  }
  const me = accountKey();
  if (profilesOn() && me) {
    box.append(el('h2', 'section-title', T('ブロック中のアカウント')));
    box.append(el('p', 'settings-note', T('いま使っている CAW NAME（{nameWithHandle}）でブロックしているアカウントです。42GRAM の画面だけの機能で、どのブラウザでも同じです。解除には MetaMask の署名が1回必要です（手数料なし）。', { nameWithHandle: nameWithHandle(me) })));
    const blocked = blockView.listOf(me);
    if (!blocked.length) box.append(el('p', 'empty', T('ブロックしているアカウントはありません。')));
    else {
      const list = el('ul', 'hidden-list');
      for (const ref of blocked) {
        const row = el('li', 'hidden-row');
        row.append(el('span', 'hidden-what', nameWithHandle(ref)));
        const back = el('button', 'outline-chip', T('ブロックを解除'));
        back.type = 'button';
        back.disabled = state.busy || !canEditProfile();
        back.addEventListener('click', () => blockClick(ref, false));
        row.append(back);
        list.append(row);
      }
      box.append(list);
    }
  }
  if (MODE.reportForm) {
    box.append(el('h2', 'section-title', T('不具合・ご意見')));
    box.append(el('p', 'settings-note', T('おかしな動きや分かりにくいところは、このフォームで送ってください。スクショを付けるときは Google へのログインが要り、Google アカウントの名前とメールアドレスが運営者に伝わります。リカバリーフレーズや秘密鍵は、書いたり写したりしないでください。')));
    const report = el('a', 'outline-button', T('不具合を報告 ↗'));
    report.href = MODE.reportForm;
    report.target = '_blank';
    report.rel = 'noreferrer';
    box.append(report);
  }
  box.append(el('h2', 'section-title', T('非表示リスト')));
  box.append(el('p', 'settings-note', T('非表示は、このブラウザだけの表示フィルターです。別のブラウザやスマホでは表示されます。チェーン上の公開記録は消えず、ほかの人には見えたままです。')));
  const entries = hidden.list();
  if (!entries.length) {
    box.append(el('p', 'empty', T('非表示にしている投稿・アカウントはありません。')));
  } else {
    const list = el('ul', 'hidden-list');
    for (const entry of entries) {
      const row = el('li', 'hidden-row');
      const what = entry.kind === 'account' ? T('アカウント') : T('投稿');
      row.append(el('span', 'hidden-what', T('{what}：{x}', { what, x: (entry.name || (entry.kind === 'account' ? entry.ref : entry.postId)) })));
      const back = el('button', 'outline-chip', T('表示に戻す'));
      back.type = 'button';
      back.addEventListener('click', () => {
        hidden.unhide(entry);
        tell(T('表示に戻しました。'), 'ok');
        renderFeed();
      });
      row.append(back);
      list.append(row);
    }
    box.append(list);
  }
  return box;
}
const SENDER_LIST_NOTE = T('アドレス（https://…）はチェーンに載らないので、ここに無い送り役は、その送り役からアドレスを聞いて、下の「別の送り役のアドレス」に入れてください。');
/** Is this the sender in use now? */
const usingSender = (known) => known.own ? validatorChoice.kind === 'default'
  : validatorChoice.kind === 'custom' && validatorChoice.url === known.url;
/** One line about a sender from the chain's records: when it last sent and how many. */
function senderRecord(stat) {
  if (!stat) return T('まだ送った記録はありません');
  return T('最後に送ったのは {x}・これまで {x2} 件', { x: (stat.lastAt ? postTime(String(stat.lastAt)) : '—'), x2: stat.events.toLocaleString(locale()) });
}
/**
 * 設定 → 送り役 → 送り役の一覧: the site's own sender and the other known ones
 * (site-config.mjs), each asked now whether it works for this chain and this
 * Deposit, with its CAW NAME and what the chain shows it sent; and every sender
 * the chain shows (snapshot.anchors), with or without a known address.
 */
function validatorList(pick) {
  const wrap = el('div', 'validator-list-box');
  wrap.append(el('h3', 'settings-subtitle', T('送り役の一覧')));
  const stats = new Map(sendersOf(state.snapshot).map((s) => [s.ref, s]));
  const list = el('ul', 'validator-list');
  const rows = []; // { known, use, works } — the buttons follow the choice after a switch
  const relabel = () => {
    for (const row of rows) {
      row.use.textContent = usingSender(row.known) ? T('使っています') : T('これにする');
      row.use.disabled = !row.works || usingSender(row.known);
    }
  };
  for (const known of MODE.knownValidators || []) {
    const item = el('li', 'validator-item');
    const title = el('p', 'validator-name', known.own ? T('デフォルトの送り役') : T('送り役'));
    const address = el('p', 'validator-url', known.url);
    const status = el('p', 'validator-status', T('動いているか確かめています…'));
    const use = el('button', 'outline-chip', usingSender(known) ? T('使っています') : T('これにする'));
    use.type = 'button';
    use.disabled = true;
    const row = { known, use, works: false };
    rows.push(row);
    use.addEventListener('click', async () => {
      await pick(known.own ? { kind: 'default' } : { kind: 'custom', url: known.url });
      relabel();
    });
    item.append(title, address, status, use);
    list.append(item);
    checkValidator(known.url, { contracts: MODE.contracts }).then((answer) => {
      if (!answer.ok) {
        status.textContent = T('使えません：{problem}', { problem: answer.problem });
        status.classList.add('bad');
        return;
      }
      const ref = validatorNameRef(MODE.chainId, answer.validatorName);
      if (ref) title.textContent = (known.own ? T('デフォルトの送り役 ') : '') + nameWithHandle(ref);
      status.textContent = T('動いています・チップ {x} CAW から・{senderRecord}', { x: answer.minTipCaw.toLocaleString('en-US'), senderRecord: senderRecord(ref && stats.get(ref)) });
      status.classList.add('ok');
      row.works = true;
      relabel();
    });
  }
  wrap.append(list);
  // Every sender the chain shows, newest first (its address is not on the chain).
  const seen = sendersOf(state.snapshot);
  wrap.append(el('h3', 'settings-subtitle', T('チェーンの記録にある送り役')));
  if (!seen.length) wrap.append(el('p', 'settings-note', T('まだ送り役が送った記録はありません。')));
  else {
    const table = el('ul', 'validator-list validator-seen');
    for (const stat of seen.slice(0, 20)) {
      const item = el('li', 'validator-item');
      item.append(el('p', 'validator-name', nameWithHandle(stat.ref)), el('p', 'validator-status', senderRecord(stat)));
      table.append(item);
    }
    wrap.append(table);
  }
  wrap.append(el('p', 'settings-note', SENDER_LIST_NOTE));
  return wrap;
}
/**
 * 設定 → 送り役（バリデーター）: the page's own validator, another one (checked
 * against this chain and anchor before it is used), or 「自分で送る」 from the
 * start (V4). This browser only. Audit 10.
 */
function validatorSettings() {
  const box = el('div', 'validator-settings');
  box.append(el('h2', 'section-title', T('送り役（バリデーター）')));
  box.append(el('p', 'settings-note', T('署名した投稿などをまとめてチェーンに送る役です（caw.is の validator。42 Chain のステーキングのバリデーターとは別のものです）。誰でも送り役になれます。送り役が止まっている・遅いときは、別の送り役に替えるか、「自分で送る」を選べます。送り役は署名した内容を書き換えられません。この設定は、このブラウザーだけのものです。')));
  const now = el('p', 'settings-note validator-now');
  const describe = () => {
    now.textContent = T('いまの設定：{choice}', { choice: validatorChoice.kind === 'self' ? T('自分で送る（あなたのウォレットから送り、42 の手数料はあなたが払います）')
      : validatorChoice.kind === 'custom' ? T('別の送り役 {url}', { url: validatorChoice.url }) : T('デフォルトの送り役 {url}', { url: MODE.validatorUrl }) });
  };
  describe();
  box.append(now);
  const note = el('p', 'status', '');
  note.setAttribute('role', 'status');
  // Filled in below (the list's buttons switch with the same checks as the rest).
  let choose = null;
  box.append(validatorList((choice) => choose(choice)));
  choose = async (choice) => {
    if (sendStopped()) { note.textContent = T('送信待ちの記録があります。その結果を確かめてから切り替えてください。'); note.className = 'status error'; return; }
    try { saveChoice(window.localStorage, MODE.id, choice); } catch { /* this visit only */ }
    validatorChoice = choice;
    writer.useValidator(choice.kind === 'self' ? null : choice.kind === 'custom' ? choice.url : MODE.validatorUrl);
    checkSender();
    describe();
    renderComposer();
    note.textContent = T('切り替えました。'); note.className = 'status ok';
  };
  const row = el('div', 'form-actions');
  const back = el('button', 'outline-chip', T('デフォルトの送り役に戻す'));
  back.type = 'button';
  back.addEventListener('click', () => choose({ kind: 'default' }));
  row.append(back);
  if (writer.v4) {
    const self = el('button', 'outline-chip', T('自分で送る'));
    self.type = 'button';
    self.addEventListener('click', () => {
      if (window.confirm(T('これからの記録を、送り役を使わずにあなたのウォレットから送ります。\n記録のたびに MetaMask で「署名」と「送信」の確認が出て、42 の手数料はあなたが払います（送り役へのチップはかかりません）。'))) choose({ kind: 'self' });
    });
    row.append(self);
  }
  box.append(row);
  const field = el('label', 'field');
  field.append(T('別の送り役のアドレス'));
  const input = el('input');
  input.type = 'url'; input.placeholder = 'https://…'; input.autocomplete = 'off'; input.spellcheck = false;
  field.append(input);
  const use = el('button', 'outline-button', T('確かめて使う'));
  use.type = 'button';
  use.addEventListener('click', async () => {
    let base;
    try { base = validatorBase(input.value); } catch (error) { note.textContent = error.message; note.className = 'status error'; return; }
    note.textContent = T('この送り役に、チェーンと Deposit が同じか確かめています…'); note.className = 'status';
    use.disabled = true;
    try {
      const answer = await checkValidator(base, { contracts: MODE.contracts });
      if (!answer.ok) { note.textContent = answer.problem; note.className = 'status error'; return; }
      await choose({ kind: 'custom', url: base });
      note.textContent = T('切り替えました（チップの下限 {x} CAW）。', { x: answer.minTipCaw.toLocaleString('en-US') });
    } finally { use.disabled = false; }
  });
  box.append(field, use, note);
  return box;
}
function renderFeed() {
  const feed = $('feed');
  const route = state.route;
  // Where the timeline is on screen now, to keep it there after the redraw.
  const anchorKey = JSON.stringify(route);
  const anchor = captureTimelineAnchor(anchorKey);
  const key = accountKey();
  $('main').dataset.view = route.view;
  $('home-top').hidden = route.view !== 'home';
  $('nav-profile').href = key ? routeHref('account', key) : MAINNET ? '#/login' : '#/';
  markNav(route, key);
  const top = $('view-top');
  if (route.view !== 'search') { top.replaceChildren(); topKey = null; }
  feed.replaceChildren();
  if (!state.snapshot) {
    feed.append(el('p', 'empty', T('Indexerに接続できていません。')));
    $('post-count').textContent = '—';
    return;
  }
  // The Indexer's views: this page's list is read now; until it is, the list says so.
  ensureView();
  if (viewsOn && LIST_VIEWS.includes(route.view) && viewShown !== viewKey(route)) {
    renderViewLoading(route, top);
    return;
  }
  const social = summarizeSocial(state.snapshot, key);
  const canAct = writable() && !state.busy && !sendStopped();
  const byId = new Map((state.snapshot.posts || []).map((p) => [p.postId.toLowerCase(), p]));
  const replyCount = replyCounter(state.snapshot);
  // A view: the list is one part of the whole (its total and 「もっと見る」 come from the Indexer).
  const partial = state.snapshot.partial === true;
  const notes = buildNotifications(state.snapshot, key, { bells: bellsOf(key), name: usernameOf(key) }).filter((note) => !blockView.hidesNote(note, key));
  const seen = key ? readSeen(key) : null;
  setBadge(route.view === 'notifications' ? 0 : unreadOf(state.snapshot.notes, seen) ?? countUnread(notes, seen));
  let items = [], empty = '';
  $('feed-meta').hidden = ['notifications', 'follows', 'likes', 'mint', 'login', 'settings', 'key', 'key-permit'].includes(route.view);
  if (route.view !== 'account' || !knownAccounts().includes(route.id)) renderAccountSearch(null, 0);
  if (route.view === 'home') {
    const following = route.feed === 'following';
    $('view-title').textContent = T('ホーム');
    $('feed-title').textContent = following ? T('フォロー中の投稿') : T('公開投稿');
    // すべて / フォロー中 (2026-12-06, the owner): フォロー中 is your own posts and those of the accounts you follow.
    if (key) top.append(homeTabs(following ? 'following' : 'all'));
    items = withoutDeleted(buildTimeline(state.snapshot));
    empty = READ_ONLY ? T('まだ投稿がありません。') : T('まだ投稿がありません。\nウォレットをつないで、最初の投稿をしてみましょう。');
    if (following) {
      const followed = key ? followLists(state.snapshot, key).following : [];
      const who = new Set(key ? [key, ...followed] : []);
      items = items.filter((item) => who.has(item.type === 'recaw' ? item.by : item.post.accountRef));
      empty = !key ? T('CAW NAME でログインすると、フォロー中のアカウントの投稿だけを読めます。') :
        !followed.length ? emptyFollowText('following', true) : T('フォロー中のアカウントの投稿は、まだありません。');
    }
  } else if (route.view === 'account') {
    const ref = route.id;
    const known = knownAccounts().includes(ref);
    $('view-title').textContent = known ? accountName(ref) : T('アカウント');
    $('feed-title').textContent = T('feed::投稿');
    if (!known) {
      top.append(el('p', 'empty', T('このアカウントは見つかりませんでした。')));
    } else {
      top.append(accountHeader(ref, social));
      const all = withoutDeleted(buildTimeline(state.snapshot)).filter((item) =>
        item.type === 'recaw' ? item.by === ref : item.post.accountRef === ref);
      const terms = searchTerms(route.query || '');
      renderAccountSearch(ref, partial ? state.snapshot.counts?.accounts?.[ref]?.items ?? all.length : all.length);
      // 「投稿 N 件」 is in the top bar; the list's own heading shows only while searching.
      $('feed-meta').hidden = !terms.length;
      if (terms.length) $('feed-title').textContent = T('検索結果');
      // Pinned posts first (not while searching); each appears once.
      const pins = terms.length ? [] : pinnedPosts(ref);
      const pinIds = new Set(pins.map((post) => String(post.postId).toLowerCase()));
      items = terms.length ? all.filter((item) => !item.post.deleted && matchesSearch(terms, item.post.text)) :
        [...pins.map((post) => ({ type: 'post', post, pinned: true })),
          ...all.filter((item) => !(item.type === 'post' && pinIds.has(String(item.post.postId).toLowerCase())))];
      empty = terms.length ? T('「{q}」を含む投稿は見つかりませんでした。', { q: route.query }) : T('まだ投稿がありません。');
    }
  } else if (route.view === 'follows') {
    const ref = route.id;
    const known = knownAccounts().includes(ref);
    $('view-title').textContent = known ? accountName(ref) : T('アカウント');
    $('post-count').textContent = '';
    if (!known) {
      feed.append(el('p', 'empty', T('このアカウントは見つかりませんでした。')));
      return;
    }
    top.append(followTabs({ id: ref, list: route.list, name: accountName(ref) }));
    const refs = followLists(state.snapshot, ref)[route.list];
    const followsMe = new Set(key ? followLists(state.snapshot, key).followers : []);
    const list = el('div', 'follow-list');
    list.setAttribute('aria-label', route.list === 'following' ? T('フォロー中のアカウント') : T('フォロワー'));
    for (const entry of refs) list.append(followRow(entry, social, followsMe.has(entry)));
    if (refs.length) feed.append(list);
    else feed.append(el('p', 'empty', emptyFollowText(route.list, ref === key)));
    if (partial && state.snapshot.view?.more) feed.append(moreButton(route));
    return;
  } else if (route.view === 'likes') {
    // Who liked a post (2026-12-09, the owner: 「誰が❤したかわからない」), newest first, as the follow lists.
    const id = String(route.id).toLowerCase();
    $('view-title').textContent = T('いいねした人');
    $('post-count').textContent = '';
    // 42Channel's ❤ are kept aside on 42GRAM (bbs-data.mjs withoutSpaces). The board itself shows no such list
    // (2026-12-09, the owner) and links nowhere here; read both all the same, so an address typed in still adds up.
    const likes = [...(state.snapshot.likes || []), ...(state.snapshot.boardLikes || [])].filter((like) => String(like.postId).toLowerCase() === id)
      .sort((a, b) => (b.position && a.position ? b.position[0] - a.position[0] || b.position[1] - a.position[1] || b.position[2] - a.position[2] : 0));
    const refs = [...new Set(likes.map((like) => like.accountRef))].filter((ref) => !hidden.isAccountHidden(ref));
    const followsMe = new Set(key ? followLists(state.snapshot, key).followers : []);
    const list = el('div', 'follow-list');
    list.setAttribute('aria-label', T('いいねした人'));
    for (const ref of refs) list.append(followRow(ref, social, followsMe.has(ref)));
    if (refs.length) feed.append(list);
    else feed.append(el('p', 'empty', T('まだ誰もいいねしていません。')));
    if (partial && state.snapshot.view?.more) feed.append(moreButton(route));
    return;
  } else if (route.view === 'mint' || route.view === 'login') {
    $('view-title').textContent = route.view === 'mint' ? T('CAW NAME をミント') : T('CAW NAME でログイン');
    $('feed-meta').hidden = true;
    $('post-count').textContent = '';
    if (route.view === 'mint' && MAINNET) {
      if (!mintView || mintView.connected !== Boolean(state.wallet)) mintView = namesMintScreen(mintNameToKeep());
      top.append(mintView.notice);
      if (sendStopped() && !state.busy) top.append(pendingNotice());
      top.append(mintView.element);
    } else if (route.view === 'mint') {
      // Kept while the page is open, so typing is not lost when the timeline refreshes.
      if (!mintView || mintView.connected !== Boolean(state.wallet)) {
        const name = mintNameToKeep();
        mintView = { connected: Boolean(state.wallet), ...createMintView({ adapter: mintAdapter() }) };
        const input = mintView.element.querySelector('#mint-name');
        if (name && input) { input.value = name; input.dispatchEvent(new Event('input')); }
      }
      top.append(mintView.element);
    } else {
      top.append(createLoginView({ accounts: loginAccounts(), adapter: {
        connected: Boolean(state.wallet) || (KEYS && deviceKeys.size > 0), onConnect: connectClick, onLogin: (tokenId) => logInAs(tokenId)
      } }));
      if (KEYS && MAINNET) {
        const keyLink = el('a', 'outline-button key-link-button', T('MetaMask なしで投稿する（この端末の鍵）'));
        keyLink.href = '#/key';
        top.append(keyLink);
      }
    }
    return;
  } else if (route.view === 'post') {
    $('view-title').textContent = T('ポスト');
    $('feed-meta').hidden = true;
    top.append(postPageHead({ onBack: () => { if (navigated) history.back(); else location.hash = '#/'; } }));
    const lower = (value) => String(value).toLowerCase();
    const posts = state.snapshot.posts || [];
    const conversation = conversationEntries(lower(route.id || quotes().postOf(route.short)?.postId || ''), {
      byId: new Map(posts.map((p) => [lower(p.postId), p])),
      order: buildTimeline(state.snapshot).filter((item) => item.type === 'post').map((item) => lower(item.post.postId)),
      idOf: (p) => lower(p.postId), parentOf: (p) => (p.replyTo ? lower(p.replyTo) : null), isDeleted: (p) => Boolean(p.deleted),
      collapsed: folds.ids()
    });
    postEntries = conversation.entries;
    items = conversation.entries.map((entry) => entry.item);
    empty = conversation.found ? '' : T('この投稿は見つかりませんでした。');
  } else if (route.view === 'search') {
    $('view-title').textContent = T('検索');
    $('feed-title').textContent = T('feed::投稿');
    if (topKey !== 'search') { top.replaceChildren(searchBox(route.query), el('div', 'search-accounts')); topKey = 'search'; }
    const terms = searchTerms(route.query);
    const accounts = knownAccounts().filter((ref) => {
      const name = accountName(ref);
      return matchesSearch(terms, name, handleOf(ref) || '', secondaryLabel(ref, name));
    });
    const results = top.querySelector('.search-accounts');
    results.replaceChildren();
    if (accounts.length) {
      results.append(el('h2', 'section-title', T('アカウント')));
      for (const ref of accounts.slice(0, 20)) results.append(accountRow(ref));
    }
    items = buildTimeline(state.snapshot).filter((item) =>
      item.type === 'post' && !item.post.deleted && matchesSearch(terms, item.post.text));
    empty = !terms.length ? T('投稿の文章や、表示名・@CAW NAME で探せます。') :
      accounts.length ? '' : T('「{query}」に一致する投稿・アカウントは見つかりませんでした。', { query: route.query });
  } else if (route.view === 'bookmarks') {
    $('view-title').textContent = T('ブックマーク');
    $('feed-title').textContent = T('ブックマーク');
    const owner = bookmarkOwner();
    if (!owner) {
      $('post-count').textContent = '';
      feed.append(el('p', 'empty', READ_ONLY ? T('この画面ではブックマークは使えません。') :
        T('CAW NAME でログインすると、ブックマークが使えます。\nブックマークは、このブラウザーにだけ保存されます。')));
      return;
    }
    const marks = bookmarks.list(owner);
    top.append(bookmarksHead(owner, marks.length));
    // Newest bookmark first; a post the Indexer no longer has is left out.
    items = marks.map((entry) => byId.get(entry.postId.toLowerCase())).filter(Boolean).map((post) => ({ type: 'post', post }));
    empty = T('まだブックマークはありません。\n投稿の下の しおりのボタン で追加できます。');
  } else if (route.view === 'key' || route.view === 'key-permit') {
    $('view-title').textContent = route.view === 'key' ? T('この端末で投稿する') : T('投稿用の鍵を許可する');
    $('feed-meta').hidden = true;
    $('post-count').textContent = '';
    if (!KEYS || !MAINNET) { feed.append(el('p', 'empty', T('この画面では、投稿用の鍵は使えません。'))); return; }
    // Kept while the page is open, so what is typed or chosen is not lost when the timeline refreshes.
    if (route.view === 'key') {
      if (!keyView) { keyView = createPostingKeyView(keyAdapter()); keyView.refresh(); }
      top.append(keyView.element);
    } else {
      const permit = parsePermit('#/key/permit/' + route.tokenId + '/' + route.key);
      if (!permit) { feed.append(el('p', 'empty', T('許可のリンクとして読めません。リンクをそのまま貼ってください。'))); return; }
      if (!permitView || permitView.tokenId !== permit.tokenId || permitView.key !== permit.key) permitView = createPermitView(keyAdapter(), permit);
      top.append(permitView.element);
    }
    return;
  } else if (route.view === 'settings') {
    $('view-title').textContent = T('設定');
    $('feed-meta').hidden = true;
    $('post-count').textContent = '';
    top.append(settingsView());
    return;
  } else {
    $('view-title').textContent = T('通知');
    if (!key) {
      feed.append(el('p', 'empty', T('Indexerにつながると、自分のアカウントへの通知が表示されます。')));
    } else if (!notes.length) {
      feed.append(el('p', 'empty', T('まだ通知はありません。\n自分の投稿へのいいね・ReCAW・返信や、新しいフォロワー、ベルをオンにしたアカウントの新しい投稿がここに表示されます。')));
    } else {
      for (const note of notes) feed.append(notificationCard(note, countUnread([note], seen) > 0));
      writeSeen(key, notes[0].position);
      if (partial && state.snapshot.view?.more) feed.append(moreButton(route));
    }
    $('post-count').textContent = '';
    return;
  }
  // The hide list filters the timelines (not a post's own page, opened on purpose).
  if (['home', 'account', 'search'].includes(route.view)) items = hidden.filterItems(items);
  // 引用 ReCAW: the ReCAW that goes with a quote is shown as the quote, not again on its own.
  items = items.filter((item) => !(item.type === 'recaw' && quotes().merged(item.by, item.post.postId)));
  // Blocks (42GRAM) apply on every page, a post's own page included.
  const hiddenByBlock = (item) => blockView.hidesItem(item, key, authorOfPost);
  items = items.filter((item) => !hiddenByBlock(item));
  if (route.view === 'post' && postEntries) {
    const shown = postEntries.filter((entry) => !hiddenByBlock(entry.item));
    if (postEntries.some((entry) => entry.focus) && !shown.some((entry) => entry.focus)) empty = T('ブロックのため、この投稿は表示できません。');
    postEntries = shown;
  }
  $('post-count').textContent = T('{length} 件', { length: partial && Number.isSafeInteger(state.snapshot.view?.total) &&
    route.view !== 'post' && route.view !== 'bookmarks' ? state.snapshot.view.total : items.length });
  let replyBox = null;
  // Home: replies hang under the post they answer (a tree); other pages stay flat.
  const lower = (value) => String(value).toLowerCase();
  const entries = route.view === 'post' ? postEntries : route.view === 'home' ?
    threadItems(items, { idOf: (p) => lower(p.postId), parentOf: (p) => (p.replyTo ? lower(p.replyTo) : null), collapsed: folds.ids() }) :
    items.map((item) => ({ item, depth: 0 }));
  // 自動で翻訳する and a translation needing a download: asked once, at the top (empty otherwise).
  if (translation.available) feed.append(translation.offerNode());
  for (const entry of entries) {
    const item = entry.item;
    const post = item.post;
    const card = el('article', 'post-card' + (post.replyTo && item.type === 'post' ? ' reply' : ''));
    card.classList.add(...threadClasses(entry));
    card.append(...threadLines(entry));
    // Tap a post to open its page (the post you are on is not a link).
    if (entry.focus) card.classList.add('post-focus');
    else makeCardOpenable(card, () => openPost(post.postId));
    card.dataset.postId = post.postId.toLowerCase();
    // Timeline slot of this card; `key` (the connected account) must stay unshadowed.
    const slot = (item.type === 'recaw' ? 'recaw:' + String(item.by) + ':' : 'post:') + post.postId.toLowerCase();
    card.dataset.itemKey = slot;
    if (item.pinned) {
      const context = el('p', 'post-context pinned-ref');
      context.append(icon('pin'), el('span', '', T('固定された投稿')));
      card.append(context);
    }
    if (item.type === 'recaw') {
      const context = el('p', 'post-context recaw-ref');
      context.append(icon('recaw'), el('span', '', T('{nameWithHandle} がReCAWしました', { nameWithHandle: nameWithHandle(item.by) })));
      card.append(context);
    }
    card.append(accountLinkTile(post.accountRef));
    const main = el('div', 'post-main');
    const head = el('div', 'post-head');
    const name = accountName(post.accountRef);
    const handle = handleOf(post.accountRef);
    head.append(accountLinkName(post.accountRef, name), el('span', 'post-handle', secondaryLabel(post.accountRef, name)));
    // When the chain recorded it (the block's time; the time the author signed can be anything).
    if (/^\d{1,12}$/.test(String(post.anchoredAt ?? ''))) {
      const time = el('span', 'post-time', postTime(post.anchoredAt) + (post.editedAt ? T('（編集済み）') : ''));
      time.title = T('チェーンに記録された日時：') + fullTime(post.anchoredAt) +
        (post.editedAt ? '\n' + T('最後に編集した日時：') + fullTime(post.editedAt) : '');
      head.append(time);
    }
    if (post.deleted) head.append(el('span', 'post-tag', T('削除宣言済み')));
    main.append(head);
    if (post.replyTo) {
      const parent = byId.get(String(post.replyTo).toLowerCase());
      main.append(el('p', 'reply-ref', !parent ?
        T('投稿 {short} への返信（元の投稿は表示範囲外）', { short: short(post.replyTo) }) :
        // In a tree the post answered is right above, so its name is enough.
        entry.depth || entry.focus ? T('返信先：{name}', { name: parent.deleted ? T('削除された投稿') : nameWithHandle(parent.accountRef) }) :
        parent.deleted ? T('削除された投稿への返信') :
        T('{name} さんへの返信「{text}」', { name: nameWithHandle(parent.accountRef), text: [...parent.text].slice(0, 40).join('') +
          ([...parent.text].length > 40 ? '…' : '') })));
    }
    const quote = post.deleted ? null : quotes().quoteOf(post);
    if (!quote || quote.comment) {
      main.append(post.deleted ? el('p', 'post-text deleted', T('この投稿は削除されました（過去の公開記録は残ります）。'))
        : translatedText(post.postId, quote ? quote.comment : post.text, post.accountRef));
    }
    if (quote) main.append(quoteCard(quote.quoted, key));
    if (!post.deleted && post.media?.length) {
      const entries = post.media.flatMap((entry) => {
        try { return [{ cid: formatMediaCid(entry.cidBytes), sizeBytes: Number(entry.sizeBytes) }]; }
        catch { return []; } // malformed media entries are not rendered
      });
      const mediaBox = el('div', 'post-media count-' + entries.length);
      entries.forEach(({ cid, sizeBytes }, index) => {
        const frame = el('a', 'media-frame');
        frame.href = mediaUrl(PROFILE_SERVICE, cid);
        frame.target = '_blank';
        frame.rel = 'noopener';
        frame.setAttribute('aria-label', T('画像 {x} を大きく表示', { x: (index + 1) }));
        const img = el('img');
        img.alt = '';
        img.loading = 'lazy';
        img.src = frame.href;
        // Not stored by this service (e.g. pinned elsewhere): offer the public IPFS link instead.
        img.addEventListener('error', () => {
          const link = el('a', 'media-chip', T('画像 {x}…  {formatSize}', { x: cid.slice(0, 14), formatSize: formatSize(sizeBytes) }));
          link.href = 'https://ipfs.io/ipfs/' + cid;
          link.target = '_blank';
          link.rel = 'noreferrer';
          frame.replaceWith(link);
        }, { once: true });
        frame.append(img);
        mediaBox.append(frame);
      });
      if (entries.length) main.append(mediaBox);
    }
    // The post opened on its own page: 「❤ N 件のいいね」 opens who liked it (2026-12-09).
    if (entry.focus && !post.deleted && social.likes(post.postId) > 0) {
      const who = el('a', 'post-likers', T('❤ {n} 件のいいね', { n: social.likes(post.postId) }));
      who.href = routeHref('likes', String(post.postId).toLowerCase());
      main.append(who);
    }
    const actions = el('div', 'post-actions');
    const replyOpenHere = !post.deleted && writable() && state.replyKey === slot && !replyBox;
    if (!post.deleted && writable()) {
      const reply = act('reply', T('返信'), { count: replyCount(post.postId),
        active: replyOpenHere, disabled: state.busy, onClick: () => toggleReply(post, slot) });
      reply.setAttribute('aria-expanded', String(replyOpenHere));
      actions.append(reply);
    }
    if (!post.deleted) {
      // caw.is LIKE / UNLIKE / RECAW. Each is a signed event on the NFT account.
      const liked = social.liked(post.postId);
      actions.append(act('like', liked ? T('いいね済み') : T('いいね'), { count: social.likes(post.postId), filled: liked,
        active: liked, disabled: !canAct, onClick: () => socialAction(liked ? 'post.unlike' : 'post.like', post.postId, slot) }));
      const recawed = social.recawed(post.postId);
      // Pressing 「ReCAW済み」 sends post.unrecaw (IDGRAM extension).
      const recaw = act('recaw', recawed ? T('ReCAW済み') : 'ReCAW', { count: social.recaws(post.postId), active: recawed,
        disabled: !canAct, onClick: () => socialAction(recawed ? 'post.unrecaw' : 'post.recaw', post.postId, slot) });
      recaw.setAttribute('aria-pressed', String(recawed));
      if (canAct && MAINNET) {
        // ReCAW / 引用 ReCAW, like X: a short menu under the button.
        const menu = moreMenu([
          textAction(recawed ? T('ReCAW を取り消す') : 'ReCAW', '', () => socialAction(recawed ? 'post.unrecaw' : 'post.recaw', post.postId, slot)),
          textAction(T('引用 ReCAW'), '', () => openQuote(post))
        ], { cls: 'recaw-menu' + (recawed ? ' active' : ''), face: [...recaw.childNodes], label: recawed ? T('ReCAW済み') : 'ReCAW' });
        actions.append(menu);
      } else actions.append(recaw);
    }
    // No follow button on each post (2026-12-06, the owner): following is done on the account's page
    // and in the follow lists, like X.
    const tools = [];
    if (!post.deleted && post.accountRef === key && writable()) {
      tools.push(textAction(T('編集'), '', () => enterMode('post.update', post)),
        textAction(T('削除宣言'), 'danger', () => enterMode('post.delete', post)));
      // Pin it to your page (up to 2; signed, no gas).
      if (canEditProfile() && profilesOn() && !READ_ONLY) {
        const pinnedNow = pinIdsOf(key).includes(String(post.postId).toLowerCase());
        const pinItem = textAction(pinnedNow ? T('固定を外す') : T('プロフィールに固定する'), '', () => pinClick(post, !pinnedNow));
        pinItem.disabled = state.busy;
        tools.push(pinItem);
      }
    }
    if (!post.deleted && social.likes(post.postId) > 0) {
      tools.push(textAction(T('いいねした人を見る'), '', () => { location.hash = routeHref('likes', String(post.postId).toLowerCase()); }));
    }
    // The transaction that recorded this post, on the chain's explorer (a new tab).
    const tx = txOfPost(post.postId);
    if (NFT_EXPLORER && tx) {
      const record = el('a', 'act act-text', T('チェーンの記録を見る'));
      record.href = NFT_EXPLORER + '/tx/' + tx;
      record.target = '_blank';
      record.rel = 'noopener noreferrer';
      tools.push(record);
    }
    // Hide (this browser only): the post, or everything by its account.
    if (!post.deleted) {
      tools.push(textAction(T('この投稿を非表示（このブラウザだけ）'), '', () => {
        hidden.hidePost(post.postId, name);
        tell(T('この投稿を非表示にしました（このブラウザだけ）。設定から戻せます。'), 'ok');
        renderFeed();
      }));
      if (post.accountRef !== key && canEditProfile() && profilesOn() && key) {
        tools.push(textAction(T('このアカウントをブロック'), 'danger', () => blockClick(post.accountRef, true)));
      }
      if (post.accountRef !== key) {
        tools.push(textAction(T('このアカウントを非表示（このブラウザだけ）'), '', () => {
          hidden.hideAccount(post.accountRef, name);
          tell(T('このアカウントを非表示にしました（このブラウザだけ）。設定から戻せます。'), 'ok');
          renderFeed();
        }));
      }
    }
    // ブックマーク (this browser only, per CAW NAME), like X: an icon at the right of the row.
    // A bookmarked post that was deleted keeps its button, so it can be taken out.
    const marker = bookmarkOwner();
    const marked = Boolean(marker) && bookmarks.has(marker, post.postId);
    if (marker && (!post.deleted || marked)) {
      const mark = act('bookmark', marked ? T('ブックマーク済み') : T('ブックマーク'), { filled: marked, active: marked,
        onClick: () => toggleBookmark(post.postId, slot) });
      mark.classList.add('act-bookmark');
      mark.title = marked ? T('ブックマークから外す') : T('ブックマークに追加');
      mark.setAttribute('aria-pressed', String(marked));
      actions.append(mark);
    }
    // The less used actions sit in a 「…」 menu at the end of the row, like X.
    if (tools.length) actions.append(moreMenu(tools));
    main.append(actions);
    if (entry.replyTotal) {
      main.append(threadToggle(entry, () => {
        folds.toggle(lower(post.postId));
        renderFeed();
        [...feed.querySelectorAll('article.post-card')].find((c) => c.dataset.itemKey === slot)
          ?.querySelector('.thread-toggle')?.focus({ preventScroll: true });
      }));
    }
    card.append(main);
    if (replyOpenHere) {
      replyBox = createReplyBox({
        parentName: nameWithHandle(post.accountRef),
        draft: state.replyDraft,
        busy: state.busy,
        submitLabel: state.busy ? state.busyLabel || T('処理中…') : T('返信する'),
        note: MAINNET ? (writer?.v4 ? (TESTNET ? T('返信は 42 Chain Testnet に記録されます。Deposit した CAW から caw.is と同じ枚数が引かれます。記録はあとから消せません。')
          : T('返信は 42 Chain に記録されます。Deposit した CAW から caw.is と同じ枚数が引かれます。記録はあとから消せません。')) :
          T('返信は 42 Chain の本番チェーンに記録され、手数料がかかります。記録はあとから消せません。')) :
          T('返信は試験用チェーンに記録されます。外部ウォレットでは確認画面が出ます。'),
        isValid: (text) => { try { validateText(text); return true; } catch { return false; } },
        media: state.replyMedia,
        mediaBusy: state.replyMediaBusy,
        onAddFiles: photosOn() ? (files) => addReplyImages(files) : undefined,
        onRemoveMedia: (index) => { state.replyMedia.splice(index, 1); state.focusReply = true; renderFeed(); },
        showThumb: (img, entry) => { img.src = mediaUrl(PROFILE_SERVICE, entry.cid); },
        onInput: (text) => { state.replyDraft = text; },
        onSubmit: (text) => sendReply(post, text, slot),
        onCancel: () => { closeReply(); renderFeed(); }
      });
      card.append(replyBox.element);
    }
    feed.append(card);
  }
  if (!items.length && empty) feed.append(el('p', 'empty', empty));
  // 「もっと見る」: 30 more of this list from the Indexer.
  if (partial && (route.view === 'bookmarks' ? (bookmarkOwner() ? bookmarks.list(bookmarkOwner()).length > limitOf(route) : false)
    : state.snapshot.view?.more && route.view !== 'post')) feed.append(moreButton(route));
  restoreTimelineAnchor(anchor, anchorKey);
  paintCardStatus();
  if (state.focusReply && replyBox) replyBox.focus();
  state.focusReply = false;
  if (state.lastSent && !state.busy) {
    const sent = state.lastSent;
    state.lastSent = null;
    const cardWith = (field, value) => [...feed.querySelectorAll('article.post-card')]
      .find((entry) => entry.dataset[field] === value);
    cardWith('itemKey', sent.key)?.append(createSentNotice({
      onShow: () => flashCard(cardWith('postId', String(sent.id || '').toLowerCase()))
    }));
  }
}
/**
 * 「編集」 / 「削除宣言」: a window over the page, like X, so the page does not
 * jump to the post box at the top and it works from any page (a profile, a
 * post's own page). The photos of an edit start as the post's.
 */
function enterMode(kind, post) {
  if (state.busy) { tell(T('ほかの処理が終わるまでお待ちください。'), 'error'); return; }
  const media = (post.media || []).flatMap((entry) => {
    try {
      return [{ cid: formatMediaCid(entry.cidBytes), mime: entry.mime, sizeBytes: Number(entry.sizeBytes) }];
    } catch { return []; }
  });
  postWindows.target = post;
  // A 引用 ReCAW is edited as its comment only: its short link to the quoted post is
  // kept as it is (added back on saving), and the quoted post shows under the text.
  const quote = kind === 'post.update' ? quotes().quoteOf(post) : null;
  postWindows.quoted = quote ? quote.quoted : null;
  postWindows.quotedOwn = quote ? quote.own : true; // its link form (q / qo) stays as it was
  (kind === 'post.update' ? postWindows.edit : postWindows.remove).open({ text: quote ? quote.comment : post.text, media });
}
function closeReply() {
  state.replyKey = null;
  state.replyTarget = null;
  state.replyDraft = '';
  state.replyMedia = [];
}
/**
 * 「返信する」 opens a reply box right under the card that was pressed (a reCAW
 * card included), so the page never jumps; pressing it again closes it.
 */
function toggleReply(post, key) {
  if (state.replyKey === key) {
    closeReply();
  } else {
    state.replyKey = key;
    state.replyTarget = post.postId;
    state.replyDraft = '';
    state.replyMedia = [];
    state.focusReply = true;
  }
  renderFeed();
}
/** Photos for the open reply: stored by the profile service, like post photos. */
async function addReplyImages(files) {
  if (state.replyMediaBusy) return;
  if (!writable()) { tell(T('写真を付けるには、先にウォレットをつないでください。'), 'error'); return; }
  const room = MAX_IMAGES - state.replyMedia.length;
  if (room <= 0) { tell(T('画像は4枚までです。'), 'error'); return; }
  state.replyMediaBusy = true;
  renderFeed();
  tell(T('画像を保存しています…'));
  try {
    for (const file of files.slice(0, room)) {
      const entry = await uploadImage(PROFILE_SERVICE, file);
      if (!state.replyMedia.some((m) => m.cid === entry.cid)) state.replyMedia.push(entry);
    }
    tell(files.length > room ? T('画像は4枚までです。最初の {room} 枚を返信に付けました。', { room }) : T('返信に画像を付けました。'),
      files.length > room ? 'error' : 'ok');
  } catch (error) {
    tell(error.message, 'error');
  } finally {
    state.replyMediaBusy = false;
    state.focusReply = true;
    renderFeed();
  }
}
async function sendReply(parent, text, key) {
  if (state.busy) return;
  return withCardEcho(key, () => sendReplyNow(parent, text, key));
}
async function sendReplyNow(parent, text, key) {
  folds.open(String(parent.postId).toLowerCase()); // show the new reply even if that thread was folded
  const before = new Set((state.snapshot?.posts || []).map((p) => p.postId.toLowerCase()));
  const media = state.replyMedia.map((entry) => ({ ...entry }));
  setBusy(true);
  let newId = null;
  try {
    // The photos may have been removed meanwhile (another tab deleted a post with the same photo).
    const missing = media.length ? await missingImages(PROFILE_SERVICE, media.map((entry) => entry.cid)) : [];
    if (missing.length) {
      state.replyMedia = state.replyMedia.filter((entry) => !missing.includes(entry.cid));
      tell(T('サーバーから外された写真がありました（{length}枚）。もう一度選んでから返信してください。', { length: missing.length }), 'error');
      return;
    }
    const done = await publishEvent(({ createdAt }) => {
      validateText(text);
      const current = state.snapshot.posts.find((p) => equals(p.postId, parent.postId));
      if (!current || current.deleted) {
        throw new Error(T('返信先の投稿が見つからないか、削除宣言済みです。'));
      }
      return createBody('post.create', { text, replyTo: parent.postId, media, createdAt });
    });
    if (!done) return;
    closeReply();
    newId = (state.snapshot.posts || []).find((p) =>
      p.replyTo && equals(p.replyTo, parent.postId) && !before.has(p.postId.toLowerCase()))?.postId;
    state.lastSent = { key, id: newId };
    tell(T('返信しました。{chainWord}に記録され、インデクサーが確認しました。', { chainWord: MODE.chainWord }), 'ok');
  } catch (error) {
    tell(error.shortMessage || error.reason || error.message || T('処理に失敗しました。'), 'error');
  } finally { setBusy(false); }
}
/**
 * Ends what was being prepared: photos attached, the edit / delete windows.
 * keepText: the words typed in the post box stay (a wallet or CAW NAME change,
 * a Deposit, connecting); only a post that was recorded clears them.
 */
function cancelMode({ keepText = false } = {}) {
  state.media = [];
  if (postWindows) { postWindows.edit.close(); postWindows.remove.close(); postWindows.target = null; }
  if (!keepText) $('post-text').value = '';
  renderComposer();
}
/**
 * Reads the Indexer again: the list of the page now open (a view), or the whole snapshot. With
 * `write` ({ accounts, events }), also those CAW NAMEs' history at the same block (a write is
 * checked against it). Returns the Indexer's answer; the page shows it when it is still the page
 * it was read for.
 */
// Reads of the Indexer in the order they were asked (refresh): for each page, a read that comes back
// after a later read of that page was already shown is not shown (2026-12-11).
let readsAsked = 0;
const readShown = new Map(); // viewKey -> the number of the newest read of that page shown
async function refresh({ quiet = false, write = null } = {}) {
  const route = state.route, key = viewKey(route);
  const asked = ++readsAsked;
  let response, info;
  if (viewsOn) {
    const viewer = viewViewer();
    response = await fetch(viewAddress(route, write), { cache: 'no-store' });
    // An Indexer from before idgram-view: read whole, as before.
    if (response.status === 404) viewsOn = false;
    else { info = await response.json().catch(() => ({})); info.viewer = viewer; }
  }
  if (!viewsOn) {
    response = await fetch(MODE.stateUrl, { cache: 'no-store' });
    info = await response.json();
  }
  if (!response.ok || !stateMatches(MODE, info)) {
    if (SYNCED_READS) throw new Error(T('このパソコンの試験用Indexerから、保存済みの記録を読めませんでした。'));
    throw new Error(info.message || info.error || T('テスト用チェーンのインデクサーにつながりません。'));
  }
  // The page changed while this was read: it is kept for that page, and this one is read on its own.
  if (viewsOn && viewKey(state.route) !== key) { if (!write) keepView(key, info); return info; }
  // A read asked for earlier than the one on screen (it was slower): what is shown stays, so the
  // screen never goes back to before a record it already showed. The caller still gets its answer.
  if (asked < (readShown.get(key) || 0)) return info;
  readShown.set(key, asked);
  if (viewsOn) {
    if (!write) keepView(key, info);
    viewShown = key;
    viewShownFor = info.viewer ?? null;
  }
  state.config = info.profile;
  const names = {};
  for (const [ref, name] of Object.entries(info.names || {})) {
    if (typeof name === 'string' && /^[a-z0-9]{1,255}$/.test(name)) names[ref] = name;
  }
  state.names = names;
  // 42GRAM shows the common timeline: posts in a place (space; 42Channel's topics and
  // comments, and any other screen's place) are not shown here (docs/CAWDBP-EXTENSIONS.md,
  // docs/BBS.md). Only posts and their likes / reCAWs are left out: anchors and transfers,
  // which every write is checked against, stay whole.
  state.snapshot = withoutSpaces(info.snapshot);
  await loadProfiles();
  // An account's pinned posts are asked for by id: once its pins are known, read again with them.
  if (viewsOn && !write && route.view === 'account' && viewKey(state.route) === key) {
    const pins = pinIdsOf(route.id);
    const have = new Set((state.snapshot.posts || []).map((p) => String(p.postId).toLowerCase()));
    const asked = key + '|' + pins.join(',');
    if (pins.some((id) => !have.has(id)) && pinsAsked !== asked) { pinsAsked = asked; return refresh({ quiet }); }
  }
  renderProfile();
  $('block-label').textContent = '#' + info.snapshot.asOfBlockNumber;
  $('anchor-count').textContent = String(info.snapshot.totals?.anchors ?? info.snapshot.anchors.length);
  $('transfer-count').textContent = String(info.snapshot.transfers.length);
  $('sync-error').hidden = true;
  renderViewerSelect();
  renderComposer();
  renderFeed();
  renderFollowStats();
  renderDepositBox();
  if (!quiet) tell(T('最新の状態を読み込みました。'), 'ok');
  return info;
}
/** Read-only page: the accounts you can look through, in the side panel. */
function renderViewerSelect() {
  const select = $('viewer-select');
  if (!select || !READ_ONLY) return;
  const tokens = viewerTokens(state.snapshot?.transfers);
  const active = activeTokenId();
  select.replaceChildren(...tokens.map((tokenId) => {
    const handle = handleOf(accountRef(state.config.chainId, state.config.nftContract, tokenId));
    const option = el('option', '', handle ? T('{handle}（#{tokenId}）', { handle, tokenId }) : MODE.accountLabel + ' #' + tokenId);
    option.value = tokenId;
    return option;
  }));
  if (active !== null) select.value = active;
  select.disabled = tokens.length < 2;
}
function viewAs(tokenId) {
  if (!READ_ONLY || !viewerTokens(state.snapshot?.transfers).includes(String(tokenId))) return;
  state.tokenId = String(tokenId);
  try { localStorage.setItem(accountStoreKey(), state.tokenId); } catch { /* storage off */ }
  renderProfile();
  renderFollowStats();
  renderFeed();
  tell(T('{ownNameWithHandle} の画面を表示しています（表示だけで、持ち主の確認はしていません）。', { ownNameWithHandle: ownNameWithHandle() }), 'ok');
}
/**
 * Read-only page: show what is saved first, then let the Indexer on this PC
 * read the chain up to its newest block and show that. Nothing is sent.
 */
async function refreshFromChain() {
  let shown = false;
  try { await refresh({ quiet: true }); shown = true; } catch { /* nothing saved yet */ }
  const loading = T('42 Chainの新しい記録を読み込んでいます…');
  tell(loading);
  const result = await syncToHead(MODE.syncUrl);
  if (result === 'ready') {
    await refresh({ quiet: true });
    // Read to the newest block: nothing to say (the block is in the side panel's 「インデクサーの状態」).
    // A message something else left meanwhile stays (2026-12-06, the owner: the line was always there).
    if ($('activity-status').textContent === loading) tell('');
    return;
  }
  // While the Indexer is part-way through reading, it does not hand out its
  // records, so after a reload there may be nothing to show until it finishes.
  const again = T('もう一度「更新」を押してください。');
  if (!shown) {
    throw new Error(result === 'behind' ? T('まだチェーンの読み込みの途中です。{again}', { again }) :
      T('チェーンの読み込みが終わっていないため、記録を表示できません。インターネットの接続と試験用サーバーを確認して、{again}', { again }));
  }
  const block = T('ブロック #{Number} までの記録を表示しています。', { Number: Number(state.snapshot.asOfBlockNumber).toLocaleString(locale()) });
  throw new Error(result === 'behind' ? T('まだチェーンの読み込みの途中です。{block}{again}', { block, again }) :
    T('チェーンから新しい記録を読めませんでした。{block}{again}', { block, again }));
}
async function refreshClick() {
  if (state.busy) return;
  // 更新 also reads the mint screen's 「持っている CAW」 again (the typed name is kept).
  redrawMintView();
  setBusy(true, T('読み込み中…'));
  try { await (SYNCED_READS ? refreshFromChain() : refresh()); }
  catch (error) {
    $('sync-error').textContent = error.message;
    $('sync-error').hidden = false;
    tell(error.message, 'error');
  } finally { setBusy(false); }
}
function bindWalletEvents() {
  if (!window.ethereum || state._eventsBound) return;
  state._eventsBound = true;
  // The old connection is dropped first; one the wallet still allows for this
  // site on 42 Chain is picked up again without asking (ownership is checked
  // again before every signature anyway).
  // MetaMask also sends these when nothing changed for this site (for example
  // around a confirmation window): the same account, or the same chain, is
  // ignored, so a Deposit or a post being prepared is not interrupted.
  window.ethereum.on?.('accountsChanged', async (accounts) => {
    if (state.testAccount) return;
    const next = Array.isArray(accounts) ? accounts[0] : null;
    if (state.wallet && next && equals(next, state.wallet)) return;
    writer?.forget();
    state.wallet = null; state.signer = null; state.provider = null;
    renderProfile();
    cancelMode({ keepText: true }); renderFeed(); renderFollowStats();
    if (await restoreWallet()) {
      // The CAW NAME follows the wallet: the one it owns, or a choice among them.
      const said = T('ウォレットが {short} に切り替わりました。', { short: short(state.wallet) });
      if (!followOwnedName(said)) tell(said, 'ok');
      return;
    }
    tell(T('ウォレットが切り替わりました。再接続して所有権を確認してください。'));
  });
  window.ethereum.on?.('chainChanged', async (chainId) => {
    if (state.testAccount) return;
    try { if (state.wallet && BigInt(chainId) === BigInt(MODE.chainId)) return; } catch { /* unreadable: treat as a change */ }
    writer?.forget();
    state.wallet = null; state.signer = null; state.provider = null;
    cancelMode({ keepText: true }); renderFeed(); renderFollowStats();
    if (await restoreWallet()) return;
    tell(MAINNET ? T('ウォレットのネットワークが変わりました。42 Chainを選んで、つなぎ直してください。') :
      T('ウォレットのチェーンが変わりました。テスト用チェーン（31337）につなぎ直してください。'));
  });
}
/**
 * quiet: only pick up a connection the wallet already allows for this site
 * (no window, no message, the active CAW NAME and the page stay as they are);
 * false when there is none. Without quiet, the 「ウォレットをつなぐ」 button.
 */
/** On a phone without a wallet: show the link that opens this page in the MetaMask app (side panel and under the composer). */
function offerMetamaskApp() {
  // In LINE's own browser it is 「ブラウザーで開く」 (mobile-wallet.mjs walletAppLink): the MetaMask link does not open the app from there.
  const app = MAINNET ? walletAppLink(T, { ethereum: window.ethereum }) : null;
  if (!app) return false;
  for (const [link, hint] of [['metamask-app-link', 'metamask-app-hint'], ['compose-metamask-link', 'compose-metamask-hint']]) {
    if (!$(link)) continue;
    $(link).href = app.href;
    $(link).textContent = app.label;
    $(link).hidden = false;
    if (!$(hint)) continue;
    $(hint).hidden = false;
    // In LINE the words under it are only how to get out of LINE first.
    if (app.line) { $(hint).textContent = app.note; continue; }
    // Otherwise, when the link does not open the app, the address to open by hand.
    let line = $(hint).querySelector('.metamask-fallback');
    if (!line) { line = document.createElement('span'); line.className = 'metamask-fallback'; $(hint).append(line); }
    line.textContent = app.note;
  }
  return true;
}
async function connect({ quiet = false, stay = false } = {}) {
  if (quiet && (!MAINNET || !window.ethereum)) return false;
  if (READ_ONLY) readOnlyStop();
  if (!window.ethereum) {
    if (MAINNET && offerMetamaskApp()) {
      throw new Error(isLineBrowser() ? T('LINE の中のブラウザーにはウォレットがありません。「ブラウザーで開く」でスマホのブラウザー（Chrome・Safari）に移り、そこで「MetaMask アプリで開く」を押してください。')
        : T('このブラウザーにはウォレットがありません。スマホでは「MetaMask アプリで開く」を押して、MetaMask アプリの中で使ってください。'));
    }
    throw new Error(T('ウォレット（MetaMask など）が見つかりません。ブラウザーに入れてから、もう一度お試しください。'));
  }
  if (MAINNET) {
    if (!quiet) tell(T('MetaMaskの返事を待っています… 小窓が出ないときは、ブラウザー右上のMetaMaskのマークを押してください。'));
    // One press: connect, then (if needed) switch the wallet to 42 Chain, adding it when missing.
    const switchChain = () => selectInfiniteDrive(window.ethereum, { add: true, ...CHAIN_CHOICE });
    if (quiet ? !(await writer.restore()) : !(await writer.connect({ switchChain }))) return false;
    state.provider = writer.provider;
    state.signer = writer.signer;
    state.wallet = writer.account;
  } else {
    const provider = new BrowserProvider(window.ethereum);
    await provider.send('eth_requestAccounts', []);
    const signer = await provider.getSigner();
    const network = await provider.getNetwork();
    if (network.chainId !== 31337n) {
      throw new Error(T('ウォレットがテスト用チェーン（31337）を選んでいません。「テスト用チェーンを追加」を押してください。'));
    }
    state.provider = provider;
    state.signer = signer;
    state.wallet = getAddress(await signer.getAddress());
  }
  state.testAccount = false;
  bindWalletEvents();
  redrawMintView();
  if (quiet) {
    renderProfile(); renderComposer(); renderFeed(); renderFollowStats(); renderDepositBox();
    return true;
  }
  cancelMode({ keepText: true });
  // The posting-key screens stay where they are (they check the holder themselves).
  if (stay) { renderComposer(); renderFeed(); tell(T('ウォレットをつなぎました。'), 'ok'); return; }
  if (followOwnedName(T('ウォレットをつなぎました。'))) return;
  renderFeed();
  tell(T('ウォレットをつなぎました。{ownNameWithHandle} の持ち主なら投稿できます。', { ownNameWithHandle: ownNameWithHandle() }), 'ok');
}
/**
 * After connecting a wallet, or after MetaMask changed account: when the CAW
 * NAME in use is not this wallet's, use the one it owns (or ask which, or say
 * it has none). True when it did something and said so.
 */
function followOwnedName(said) {
  if (!state.snapshot || !state.wallet) return false;
  const owned = ownedAccounts(state.snapshot.transfers, state.wallet);
  if (owned.some((a) => a.ref === accountKey())) return false;
  if (owned.length === 1) { logInAs(owned[0].tokenId); return true; }
  if (owned.length > 1) {
    goTo('#/login');
    tell(T('{said}使う CAW NAME を選んでください。', { said }), 'ok');
    return true;
  }
  renderFeed();
  tell(T('{said}このウォレットは {nameKind} を持っていません。「CAW NAME をミントする」から作れます。', { said, nameKind: MODE.nameKind }), 'ok');
  return true;
}
async function connectClick(event) {
  // The pressed 「ウォレットをつなぐ」 (side panel, mint or login page): a failure is told right under it.
  const button = event?.currentTarget instanceof Element ? event.currentTarget : event?.target?.closest?.('button') ?? null;
  clearConnectLine();
  setBusy(true, T('接続中…'));
  try { await connect(); }
  catch (error) {
    const message = error.shortMessage || error.message;
    if (button?.isConnected) showUnderButton(button, message);
    else { tell(message, 'error'); revealMessage(); }
  }
  finally { setBusy(false); }
}
let connectLine = null;
function clearConnectLine() { connectLine?.remove(); connectLine = null; }
/** The message right under the pressed button, scrolled into view just enough (to its 「MetaMask アプリで開く」 link if it has one). */
function showUnderButton(button, message) {
  connectLine = el('p', 'status connect-status error');
  connectLine.setAttribute('role', 'alert');
  writeMessage(connectLine, message);
  button.after(connectLine);
  fastScrollIntoView(connectLine.querySelector('a[href="#metamask-app-link"]') || connectLine);
}
/**
 * After a failed 「ウォレットをつなぐ」: bring the message into view, so it is not left
 * below the screen (phones). The side panel is closed first when the message is behind it.
 */
function revealMessage() {
  const candidates = [mintEcho && mintLine, $('activity-status')];
  const node = candidates.find((one) => one?.isConnected && one.getClientRects().length > 0);
  if (!node) return;
  if (sideDrawer?.open && !node.closest('.side')) sideDrawer.hide({ focus: false });
  // A short, quick scroll that just shows it (fast-scroll.mjs); to the 「MetaMask アプリで開く」 link when the message has one.
  fastScrollIntoView(node.querySelector('a[href="#metamask-app-link"]') || node);
}
async function connectTestAccount() {
  setBusy(true, T('接続中…'));
  try {
    if (READ_ONLY) readOnlyStop();
    if (state.config?.chainId !== 31337 || !state.snapshot) throw new Error(T('先に試験用の読み取り先を起動してください。'));
    const rpc = new URL('/test-rpc', location.href);
    if (rpc.origin !== location.origin || !['127.0.0.1', 'localhost'].includes(rpc.hostname)) throw new Error(T('この試験機能はこのパソコン内でのみ使えます。'));
    try {
      const response = await fetch(rpc.href, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'web3_clientVersion', params: [] }), signal: AbortSignal.timeout(5000) });
      if (!response.ok || !/^anvil\//i.test((await response.json()).result || '')) throw new Error('Unexpected local chain');
    } catch { throw new Error(T('試験用チェーンに接続できません。試験環境を確認してください。')); }
    const provider = new JsonRpcProvider(rpc.href, 31337, { staticNetwork: false, cacheTimeout: -1 });
    const [network, client] = await Promise.all([provider.getNetwork(), provider.send('web3_clientVersion', [])]);
    if (network.chainId !== 31337n || !/^anvil\//i.test(client)) throw new Error(T('試験用チェーンを確認できません。'));
    const signer = await provider.getSigner(0);
    const address = getAddress(await signer.getAddress());
    if (!equals(address, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266')) throw new Error(T('試験用アカウントを確認できません。'));
    const nft = new Contract(state.config.nftContract, CONTRACT_ABI, provider);
    const token = String(state.config.testTokenId);
    if (!equals(await nft.ownerOf(BigInt(token)), address)) throw new Error(T('試験用CAW NAMEの所有者を確認できません。'));
    state.provider = provider;
    state.signer = signer;
    state.wallet = address;
    state.testAccount = true;
    cancelMode({ keepText: true });
    redrawMintView();
    logInAs(token);
    tell(T('試験用アカウントで接続しました。投稿はこのパソコン内の試験用チェーンに記録されます。'), 'ok');
  } catch (error) {
    tell(error.shortMessage || error.message, 'error');
  } finally { setBusy(false); }
}
async function addLocalChain() {
  if (READ_ONLY) readOnlyStop();
  if (!window.ethereum) throw new Error(T('ウォレットが見つかりません。'));
  await window.ethereum.request({
    method: 'wallet_addEthereumChain',
    params: [{
      chainId: '0x7a69',
      chainName: 'CAWDBP Anvil Local Test',
      rpcUrls: ['http://127.0.0.1:8545'],
      nativeCurrency: { name: 'Test ETH', symbol: 'ETH', decimals: 18 }
    }]
  });
  tell(T('テスト用チェーンをウォレットに追加しました。テスト用のアカウントを選んでください。'), 'ok');
}
async function networkClick() {
  setBusy(true, T('接続中…'));
  try {
    if (MAINNET) {
      tell(T('MetaMaskの返事を待っています… 小窓が出ないときは、ブラウザー右上のMetaMaskのマークを押してください。'));
      const { added } = await selectInfiniteDrive(window.ethereum, { add: true, ...CHAIN_CHOICE });
      // Already connected: nothing more to do here (the connection is kept).
      tell((TESTNET ? (added ? T('MetaMask に 42 Chain Testnet を追加して、') : '') + T('42 Chain Testnet に切り替わりました。')
        : (added ? T('MetaMask に 42 Chain を追加して、') : '') + T('42 Chainに切り替わりました。')) +
        (state.wallet ? '' : T('「{button}」を押してください。', { button: T('ウォレットをつなぐ') })), 'ok');
    } else await addLocalChain();
  }
  catch (error) { tell(error.shortMessage || error.message, 'error'); }
  finally { setBusy(false); }
}

/**
 * Shared signing path for every event kind: re-sync the Indexer to the chain
 * tip, derive revision / sequence from the full history, let the caller build
 * and re-check the Body against that fresh snapshot, then sign and anchor.
 */
async function publishEvent(buildBody, { beforeSign = null } = {}) {
  if (READ_ONLY) readOnlyStop();
  if (MAINNET) return publishMainnet(buildBody);
  if (!state.signer || !state.provider || !state.wallet) {
    throw new Error(T('先にウォレットをつないでください。'));
  }
  // The Indexer must scan through the current tip; unknown ownership history is unsafe.
  await refresh({ quiet: true });
  const { chainId, nftContract, anchorAddress } = state.config;
  const testTokenId = activeTokenId();
  if (chainId !== 31337) throw new Error(T('本番チェーンへの送信は禁止されています。'));
  const currentChain = await state.provider.getNetwork();
  if (currentChain.chainId !== 31337n) throw new Error(T('ウォレットのチェーンが違います。テスト用チェーン（31337）に切り替えてください。'));
  const chainHeight = Number(BigInt(await state.provider.send('eth_blockNumber', [])));
  const checkpoint = await state.provider.getBlock(state.snapshot.asOfBlockNumber);
  if (!checkpoint || !equals(checkpoint.hash, state.snapshot.asOfBlockHash)) {
    throw new Error(T('チェーンが再編された可能性があります。更新してからやり直してください。'));
  }
  const nft = new Contract(nftContract, CONTRACT_ABI, state.provider);
  const currentOwner = await nft.ownerOf(BigInt(testTokenId));
  if (!equals(currentOwner, state.wallet)) {
    throw new Error(T('接続ウォレットは {ownNameWithHandle} の現在の所有者ではありません。', { ownNameWithHandle: ownNameWithHandle() }));
  }
  const ctx = deriveWriteContext({
    snapshot: state.snapshot, chainId, nftContract, tokenId: testTokenId,
    owner: state.wallet, chainHead: chainHeight
  });
  // Every record says it was written on 42GRAM (client, docs/CAWDBP-EXTENSIONS.md).
  const body = withClient(buildBody({ createdAt: checkpoint.timestamp, ctx }), CLIENT_42GRAM);
  if (beforeSign && beforeSign() === false) return false;
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  tell(state.testAccount ? T('試験用アカウントで署名しています…') : T('ウォレットの確認画面で、内容への署名を承認してください…'));
  const signed = await signEnvelope({
    signer: state.signer, chainId, nftContract, tokenId: BigInt(testTokenId),
    anchorAddress, owner: state.wallet, revision: ctx.revision,
    sequence: ctx.sequence, previousEventDigest: ctx.previousEventDigest,
    ownershipBlock: state.snapshot.asOfBlockNumber,
    ownershipBlockHash: checkpoint.hash, blockTimestamp: checkpoint.timestamp,
    body, nonceBytes: nonce
  });
  const anchor = new Contract(anchorAddress, ANCHOR_ABI, state.signer);
  const commitIndex = await anchor.nextCommitIndex(nftContract, BigInt(testTokenId));
  // Prevent stale Indexer data when there are unprocessed accepted/rejected anchors.
  const indexedCount = state.snapshot.anchors.filter((a) => a.accountRef === ctx.accountRef).length;
  if (commitIndex !== BigInt(indexedCount)) {
    throw new Error(T('AnchorとIndexerのcommitIndexが異なります。少し待って再読込してください。'));
  }
  tell(state.testAccount ? T('試験用チェーンへ記録を送信しています…') : T('ウォレットの確認画面で、記録の送信を承認してください…'));
  const tx = await anchor.publishEvent(
    nftContract, BigInt(testTokenId), commitIndex,
    signed.commitment, signed.envelopeBytes
  );
  tell(T('送信しました（{short}）。記録されるのを待っています…', { short: short(tx.hash) }));
  const receipt = await tx.wait();
  if (receipt.status !== 1) throw new Error(T('Anchorへの記録が失敗しました。'));
  await refresh({ quiet: true });
  const newlyIndexed = state.snapshot.anchors.find((a) =>
    equals(a.eventCommitment, signed.commitment));
  if (newlyIndexed?.admission !== 'VALID_PENDING_FINALITY') {
    throw new Error(T('チェーンへの追記は成功しましたが、Indexer検証は未完了または不合格です: {x}', { x: (newlyIndexed?.reason || newlyIndexed?.admission || 'NOT_INDEXED') }));
  }
  return true;
}
/**
 * Infinite Drive (names trial): bring the Indexer on this PC to the chain head
 * and show it; the screen's snapshot is then the one the event is checked against.
 */
async function syncedSnapshot(want = {}) {
  const result = await syncToHead(MODE.syncUrl, { steps: 12 });
  if (result !== 'ready') {
    throw new Error(result === 'behind' ? T('Indexerがまだチェーンを読み込んでいます。少し待って、もう一度お試しください。') :
      T('Indexerの同期を確認できません。送信せず、時間をおいてください。'));
  }
  // A view: also the history of the CAW NAME in use (and of the one the check is about), and the
  // events it waits for, at the same block (trial-writer.mjs want()).
  const accounts = [...new Set([accountKey(), want?.token != null && state.config ? accountRef(state.config.chainId, state.config.nftContract, want.token) : null]
    .filter(Boolean))];
  const info = await refresh({ quiet: true, write: viewsOn && accounts.length ? { accounts, events: want?.events || [] } : null });
  return withoutSpaces(info.snapshot);
}
const EVENT_LABELS = {
  'post.update': T('投稿の編集'), 'post.delete': T('削除宣言'), 'post.like': T('いいね'), 'post.unlike': T('いいねの取り消し'),
  'post.recaw': 'ReCAW', 'post.unrecaw': T('ReCAWの取り消し'), 'account.follow': T('フォロー'), 'account.unfollow': T('フォロー解除')
};
const clip = (text, size = 60) => ([...text].length > size ? [...text].slice(0, size).join('') + '…' : text);
/** What is about to be recorded, in plain words, for the confirmation before signing. */
/**
 * viaKey: signed with this browser's posting key (no MetaMask). keyNote: why the key could not
 * sign it, when MetaMask signs instead.
 */
function eventSummary(body, quoted = null, { viaKey = false, keyNote = '' } = {}) {
  const label = body.kind === 'post.create' ? (body.replyTo ? T('返信') : T('投稿')) : EVENT_LABELS[body.kind];
  const lines = [T('{x}{ownNameWithHandle} として「{label}」を記録します。', { x: (quoteStep ? '【' + quoteStep + '】\n' : ''), ownNameWithHandle: ownNameWithHandle(), label })];
  // The same words and photos as this account's newest post: say so first (each post costs CAW).
  if (repeatsLastPost({ posts: state.snapshot?.posts, accountRef: accountKey(), body })) lines.unshift(REPEAT_WARNING, '');
  const postLine = (bytes, title) => {
    const id = hexlify(bytes);
    const post = (state.snapshot?.posts || []).find((p) => equals(p.postId, id));
    lines.push(title + (post ? nameWithHandle(post.accountRef) + '「' + clip(post.text || T('（本文なし）')) + '」' : short(id)));
  };
  if (body.kind === 'post.create' || body.kind === 'post.update') lines.push('', T('本文：'), body.text);
  if (body.replyTo) postLine(body.replyTo, T('返信先：'));
  if (body.target) postLine(body.target, body.kind === 'post.create' ? T('対象：') : T('対象の投稿：'));
  if (body.targetContract) {
    const ref = accountRef(state.config.chainId, getAddress(hexlify(body.targetContract)), BigInt(hexlify(body.targetTokenId)));
    lines.push(T('相手：{nameWithHandle}', { nameWithHandle: nameWithHandle(ref) }));
  }
  if (writer?.v4 && quoted) {
    lines.push('', MODE.contracts?.practiceToken === false ? T('支払う CAW（caw.is と同じ枚数）：') : T('支払う CAW（testCAW。caw.is と同じ枚数）：'), ...quoted.lines,
      T('いまの残高：{cawText} CAW', { cawText: cawText(quoted.balance) }));
    lines.push('', TESTNET ? T('42 Chain Testnet に記録されます。記録はあとから消せません。') : T('42 Chain の本番チェーンに記録されます。記録はあとから消せません。'));
    if (body.kind === 'post.delete') lines.push(T('削除宣言をしても、元の投稿の記録はチェーンに残ります。'));
    if (viaKey) {
      lines.push(T('この端末の投稿用の鍵で署名して、送り役に渡します（MetaMask は開きません）。送信と 42 の手数料は送り役が受け持ちます。'),
        quoted.keyNoCap ? T('この鍵の 1 日の上限：なし') : T('この鍵で今日使える残り：{left} CAW（この記録のあと）', { left: (quoted.keyLeft ?? 0n).toLocaleString('en-US') }));
      return lines.join('\n');
    }
    if (keyNote) lines.push('', T('{keyNote} そのため、MetaMask で署名します。', { keyNote }));
    lines.push(writer.direct ? T('このあと MetaMask で{SIGNS}と「送信」の確認が出ます（自分で送る）。42 の手数料はあなたが払います。', { SIGNS })
      : T('このあと MetaMask で{SIGNS}の確認が出ます。送信と 42 の手数料は送り役が受け持ちます。', { SIGNS }));
    return lines.join('\n');
  }
  if (writer?.v3) {
    lines.push('', T('42 Chain の本番チェーンに記録されます。記録はあとから消せません。'));
    if (body.kind === 'post.delete') lines.push(T('削除宣言をしても、元の投稿の記録はチェーンに残ります。'));
    lines.push(T('このあと MetaMask で「署名」の確認が1回だけ出ます。送信と手数料はバリデーターが受け持ちます（あなたの手数料はかかりません）。'));
    return lines.join('\n');
  }
  lines.push('', T('42 Chain の本番チェーンに記録され、手数料がかかります。記録はあとから消せません。'));
  if (body.kind === 'post.delete') lines.push(T('削除宣言をしても、元の投稿の記録はチェーンに残ります。'));
  lines.push(T('このあと MetaMask で「署名」と「送信」の2回の確認が出ます。'));
  return lines.join('\n');
}
async function publishMainnet(buildBody) {
  const wallet = Boolean(state.signer && state.provider && state.wallet);
  if (!wallet && !keyWriting()) throw new Error(T('先にウォレットをつないでください。'));
  if (sendStopped()) throw new Error(T('前の送信の結果を確認するまで、新しい記録は止めています。「前の送信結果を確認」を押してください。'));
  if (activeTokenId() === null) throw new Error(noNameNote());
  tell(T('チェーンと履歴を確かめています…'));
  const prepare = async (key) => {
    const verified = await writer.verify(await syncedSnapshot(), activeTokenId(), { key });
    // Every record says it was written on 42GRAM (client, docs/CAWDBP-EXTENSIONS.md).
    const body = withClient(buildBody({ createdAt: verified.block.timestamp, ctx: verified.ctx }), CLIENT_42GRAM);
    // V4: what this event pays (caw.is cost and the validator's tip), checked against the name's balance.
    // 42GRAM blocks: a reply, like, ReCAW or follow aimed at someone who blocks this CAW NAME stops here (read again now).
    const aimedAt = blockTarget(body);
    if (aimedAt) {
      await loadBlockLists();
      if (blockView.stops(accountKey(), aimedAt)) throw new Error(BLOCKED_BY_TEXT(nameWithHandle(aimedAt)));
    }
    // A posting key: also the kind within what it was given and today's CAW within its cap.
    const quoted = writer.v4 ? await writer.quote({ verified, body }) : null;
    return { verified, body, quoted };
  };
  // This browser's posting key signs when it is live (no MetaMask). A record it may not sign
  // (not given, today's cap, taken back) is signed in MetaMask instead when the wallet holds the name.
  const record = keyWriting() ? deviceKeyOf(activeTokenId()) : null;
  let ready, keyNote = '';
  try { ready = await prepare(record ? { address: record.address, signer: signerOf(record) } : null); }
  catch (error) {
    if (!record || !(wallet && ownsActive()) || !String(error.code || '').startsWith('DELEGATE_')) throw error;
    keyNote = error.message.replace(T('何も送信していません。'), '').trim();
    ready = await prepare(null);
  }
  const { verified, body, quoted } = ready;
  const viaKey = Boolean(verified.key);
  if (!window.confirm(eventSummary(body, quoted, { viaKey, keyNote }))) { tell(T('記録をやめました。何も送信していません。')); return false; }
  tell(viaKey ? T('この端末の鍵で署名しています…（MetaMask は開きません）')
    : (BOUND ? T('MetaMaskで署名を確認してください（2回出ます。1回目は内容、2回目はその封）。') : T('MetaMaskで署名を確認してください。')) +
      T('署名の画面には、内容ではなく計算された値が出ます。署名だけでは送信されません。'));
  const prepared = await writer.sign({ verified, body, quoted });
  const onStatus = (text, hash) => tell(hash ? T('{text}（取引 {short}）', { text, short: short(hash) }) : text);
  if (writer.v3) {
    let sent;
    try {
      if (writer.direct) sent = await writer.sendDirect(prepared, { resync: syncedSnapshot, onStatus });
      else sent = await writer.handOver(prepared, { resync: syncedSnapshot, onStatus });
    } finally { if (sendStopped()) { renderComposer(); renderFeed(); } }
    await afterRecord(sent?.commitment);
    return true;
  }
  try {
    const sent = await writer.send(prepared, { resync: syncedSnapshot, onStatus });
    await afterRecord(sent?.commitment);
  } catch (error) {
    if (sendStopped()) {
      renderComposer();
      throw new Error(T('取引の送信状態を確認できません。二重送信を防ぐため、再送しないでください。数分待ってから「前の送信結果を確認」を押してください。'));
    }
    throw error;
  }
  return true;
}
/**
 * After a record is on the chain and the Indexer has it (2026-12-11, the owner: a ❤ showed only
 * after 更新): the lists kept from before may all be out of date, so they are dropped, and the
 * page now open is read again, as 更新 does (with the record, so a reply just sent is there too).
 * Reads only; a failed read leaves the screen as it is.
 */
async function afterRecord(commitment = null) {
  viewCache.clear();
  const account = accountKey();
  const write = viewsOn && account ? { accounts: [account], events: commitment ? [commitment] : [] } : null;
  try { await refresh({ quiet: true, write }); } catch { /* what the write read stays on screen */ }
}
/** V3 「自分で送る」: the event waiting at the validator, sent from the owner's wallet (the owner pays). */
async function sendOwnClick() {
  if (!writer?.v3 || state.busy) return;
  await quietCheck;
  if (!ownSendable()) return renderComposer();
  const again = writer.resignNeeded?.();
  if (!window.confirm(again
    // Bound v2: the event names the validator's name, and only that name's holder may send it.
    ? T('バリデーターを待たずに、あなたのウォレットから送ります。\n送り役の名前で署名した記録は送り役しか送れないため、内容はそのままで、あなたの名前で署名し直します。\nMetaMask で「署名」が2回、そのあと「送信」の確認が出ます。手数料（42）はあなたが払い、チップはかかりません。')
    : T('バリデーターを待たずに、あなたのウォレットから送ります。\n手数料（42）はあなたが払います。') +
      (writer.v4 ? T('署名した送り役へのチップは、あなたの CAW NAME に戻ります。') : '') + T('MetaMask で「送信」の確認が出ます。'))) return;
  setBusy(true);
  try {
    const result = await writer.sendOwn({ resync: syncedSnapshot, onStatus: sendStatus });
    // Settled without sending (already recorded, or can no longer be): say what was found.
    if (!result.hash) { const message = pendingMessage(result); tell(message.text, message.ok ? 'ok' : ''); }
    else {
      await afterRecord(result.commitment);
      tell(T('自分で送りました。{chainWord}に記録され、インデクサーが確認しました。', { chainWord: MODE.chainWord }), 'ok');
    }
  } catch (error) {
    tell(error.shortMessage || error.message || T('送れませんでした。'), 'error');
  } finally {
    setBusy(false);
    renderFollowStats();
  }
}
/**
 * 「送るのをやめる」: the event waiting at the validator is taken out of its line
 * and the stop is lifted. Signs nothing and sends no transaction.
 */
function cancelPendingClick() {
  return state.route.view === 'mint' ? echoMint(cancelPending) : cancelPending();
}
async function cancelPending() {
  if (!writer?.v3 || state.busy) return;
  await quietCheck;
  if (!cancelable()) return renderComposer();
  if (!window.confirm(T('送り役（バリデーター）の順番待ちから外して、この記録は送らずに終わりにします。\n記録されないので、CAW も引かれません。もう一度するときは、あらためて署名してください。'))) return;
  setBusy(true);
  try {
    tell(T('送り役（バリデーター）の順番待ちから外しています…（何も送信しません）'));
    const message = pendingMessage(await writer.cancelHanded({ resync: syncedSnapshot }));
    tell(message.text, message.ok ? 'ok' : '');
  } catch (error) {
    tell(error.shortMessage || error.message || T('やめられませんでした。'), 'error');
  } finally {
    setBusy(false);
    renderComposer(); renderFeed(); renderFollowStats();
  }
}
/**
 * While an event waits at the validator: every 30 seconds, a light read (the
 * validator and the chain's clock; sends nothing). Only when that shows it may
 * be settled (sent, refused, or past its deadline) is the full check run, which
 * lifts the stop. So nobody is left at 送信待ち after the signature runs out.
 */
let quietCheck = null;
function checkQuietly() {
  if (quietCheck || state.busy || document.hidden || !cancelable()) return;
  quietCheck = (async () => {
    if (!await writer.handedMoved()) return;
    const result = await writer.checkPending({ resync: syncedSnapshot });
    if (result.verdict !== 'recorded' && result.verdict !== 'failed') return;
    const message = pendingMessage(result);
    tell(message.text, message.ok ? 'ok' : '');
    renderFeed(); renderFollowStats();
  })().catch(() => null).finally(() => { quietCheck = null; renderComposer(); });
}
if (MAINNET && writer?.v3) {
  setInterval(checkQuietly, 30000);
  setTimeout(checkQuietly, 5000);
}
// The sender (送り役) in use: asked now and then whether it answers for this chain
// and Deposit. When it does not, the post box says so and points to 設定 → 送り役
// (another sender from the list, or 「自分で送る」). Reads only.
async function checkSender() {
  const url = !writer?.v4 || writer.direct ? null : validatorChoice.kind === 'custom' ? validatorChoice.url : MODE.validatorUrl;
  let problem = null;
  if (url) {
    const answer = await checkValidator(url, { contracts: MODE.contracts }).catch(() => ({ ok: false, problem: T('この送り役につながりません。') }));
    problem = answer.ok ? null : answer.problem;
  }
  if (problem !== senderDown) { senderDown = problem; renderComposer(); }
}
if (MAINNET && writer?.v4) {
  setTimeout(checkSender, 3000);
  setInterval(() => { if (!document.hidden) checkSender(); }, 5 * 60 * 1000);
}
/** Under the post box: the sender in use does not answer (or not for this site). */
function renderSenderDown() {
  let box = $('sender-down');
  if (!box) {
    box = el('p', 'status error sender-down');
    box.id = 'sender-down';
    box.setAttribute('role', 'alert');
    $('compose-hint').after(box);
  }
  box.hidden = !senderDown || writer?.direct;
  if (box.hidden) return;
  const link = el('a', '', T('設定の「送り役」'));
  link.href = routeHref('settings');
  box.replaceChildren(T('送り役（バリデーター）が使えません：{senderDown} ', { senderDown }), link,
    T('で、一覧の別の送り役か「自分で送る」を選べます。'));
}
/** After a send with an unknown result: read the chain and the Indexer; sends nothing. */
function checkPendingClick() {
  return state.route.view === 'mint' ? echoMint(checkPending) : checkPending();
}
async function checkPending() {
  if (!writer) return;
  await quietCheck;
  try {
    tell(T('前の送信の結果を、チェーンとIndexerで確かめています…（何も送信しません）'));
    let message;
    if (minter?.pending()) {
      const result = await minter.checkPending();
      message = mintPendingMessage(result);
      // A name that was minted after all: let the Indexer read it, for the login screen.
      if (result.verdict === 'done' && result.kind === 'mint') await syncedSnapshot().catch(() => null);
      redrawMintView();
    } else message = pendingMessage(await writer.checkPending({ resync: syncedSnapshot }));
    tell(message.text, message.ok ? 'ok' : '');
  } catch (error) {
    tell((error.shortMessage || error.message || T('確認できません。')) + ' ' + T('結果を確認できるまで、再送しないでください。'), 'error');
  } finally { renderComposer(); renderFeed(); renderFollowStats(); }
}
/** The deleted post's photos as CID text, read before the 削除宣言 is sent. */
function photoCids(postId) {
  const post = (state.snapshot?.posts || []).find((p) => equals(p.postId, postId));
  return (post?.media || []).flatMap((entry) => {
    try { return [formatMediaCid(entry.cidBytes)]; } catch { return []; }
  });
}
/** What happened to a deleted post's photos, in plain words. */
function releaseNote({ released, kept, unsettled }) {
  const total = released + kept + unsettled;
  if (!total) return '';
  const many = total > 1 ? T('{total}枚', { total }) : '';
  if (released === total) return T('写真{many}もサーバーから外しました。', { many });
  if (kept === total) return T('写真はほかの投稿でも使われているため残しています。');
  if (unsettled === total) return T('写真をサーバーから外せませんでした。');
  return (released ? T('写真{released}枚をサーバーから外しました。', { released }) : '') +
    (kept ? T('{kept}枚はほかの投稿でも使われているため残しています。', { kept }) : '') +
    (unsettled ? T('{unsettled}枚は外せませんでした。', { unsettled }) : '');
}
async function submit() {
  if (state.busy) return;
  setBusy(true);
  try {
    const added = state.media.filter((entry) => entry.added).map((entry) => entry.cid);
    const missing = added.length ? await missingImages(PROFILE_SERVICE, added) : [];
    if (missing.length) {
      state.media = state.media.filter((entry) => !missing.includes(entry.cid));
      renderComposer();
      tell(T('サーバーから外された写真がありました（{length}枚）。もう一度選んでから投稿してください。', { length: missing.length }), 'error');
      return;
    }
    const done = await publishEvent(({ createdAt }) => {
      const text = $('post-text').value;
      validateText(text);
      return createBody('post.create', { text, replyTo: null, media: state.media, createdAt });
    });
    if (!done) return;
    cancelMode();
    tell(T('投稿しました。{chainWord}に記録され、インデクサーが確認しました。', { chainWord: MODE.chainWord }), 'ok');
  } catch (error) {
    tell(error.shortMessage || error.reason || error.message || T('処理に失敗しました。'), 'error');
  } finally { setBusy(false); }
}
/**
 * Records an edit or a delete (削除宣言) from its window. true closes the window:
 * recorded, or stopped with something to look at on the page (送信待ち). false
 * keeps it open (stopped before signing). An error stays in the window.
 */
async function changePost(kind, post, { text = '', media = [] } = {}) {
  if (!writable()) throw new Error(T('先にウォレットをつないでください（右の欄の「ウォレットをつなぐ」）。'));
  if (state.busy) throw new Error(T('ほかの処理が終わるまでお待ちください。'));
  if (!post) throw new Error(T('対象の投稿が見つかりません。画面を更新してから、もう一度お試しください。'));
  const photos = kind === 'post.delete' ? photoCids(post.postId) : [];
  if (kind === 'post.update') {
    const before = new Set(photoCids(post.postId));
    const added = media.map((entry) => entry.cid).filter((cid) => !before.has(cid));
    const missing = added.length ? await missingImages(PROFILE_SERVICE, added) : [];
    if (missing.length) throw new Error(T('サーバーから外された写真がありました（{length}枚）。×で外してから、もう一度選んでください。', { length: missing.length }));
  }
  setBusy(true);
  try {
    const done = await publishEvent(({ createdAt, ctx }) => {
      if (kind === 'post.update') validateText(text);
      const body = createBody(kind, {
        text: kind === 'post.delete' ? '' : text, target: post.postId, replyTo: null,
        media: kind === 'post.delete' ? [] : media, createdAt
      });
      if (!state.snapshot.posts.some((p) => p.accountRef === ctx.accountRef && equals(p.postId, post.postId) && !p.deleted)) {
        throw new Error(T('編集・削除対象が最新の有効投稿として見つかりません。'));
      }
      return body;
    });
    if (!done) return false;
    if (kind === 'post.update') {
      tell(T('編集を保存しました。{chainWord}に記録され、インデクサーが確認しました。', { chainWord: MODE.chainWord }), 'ok');
      return true;
    }
    // mainnet-names.html: the photo server cannot ask an Indexer on this PC, so photos stay during the trial.
    // The production and rehearsal sites (releasePhotos) have their own Indexer Worker it can ask.
    if (MODE.media === 'check' && !MODE.releasePhotos) {
      tell(T('削除宣言を記録しました。') + (photos.length ? T('試験中は、写真は保存先に残ります。') : ''), 'ok');
    } else {
      tell(T('削除宣言を記録しました。') + (photos.length ? T('写真を片付けています…') : ''), 'ok');
      if (photos.length) {
        releaseImages(PROFILE_SERVICE, photos)
          .then((outcome) => tell(T('削除宣言を記録しました。{releaseNote}', { releaseNote: releaseNote(outcome) }), outcome.unsettled ? 'error' : 'ok'))
          .catch(() => tell(T('削除宣言を記録しました。写真をサーバーから外せませんでした。'), 'error'));
      }
    }
    return true;
  } catch (error) {
    // 送信待ち (or a send whose result is unknown): what to do next is on the page, not in the window.
    if (sendStopped()) {
      tell(error.shortMessage || error.reason || error.message || T('処理に失敗しました。'), 'error');
      return true;
    }
    throw error;
  } finally { setBusy(false); }
}
const SOCIAL_LABELS = {
  'post.like': T('いいね'), 'post.unlike': T('いいねの取り消し'), 'post.recaw': 'ReCAW',
  'post.unrecaw': T('ReCAWの取り消し'),
  'account.follow': T('フォロー'), 'account.unfollow': T('フォロー解除')
};
/** Re-check the action against the freshly synced snapshot so the event stays valid. */
function assertSocialAction(kind, target, self) {
  const social = summarizeSocial(state.snapshot, self);
  if (kind.startsWith('post.')) {
    const post = state.snapshot.posts.find((p) => equals(p.postId, target));
    if (kind !== 'post.unlike' && kind !== 'post.unrecaw' && (!post || post.deleted)) {
      throw new Error(T('対象の投稿が見つからないか、削除宣言済みです。'));
    }
    if (kind === 'post.like' && social.liked(target)) throw new Error(T('この投稿にはすでにいいねしています。'));
    if (kind === 'post.unlike' && !social.liked(target)) throw new Error(T('この投稿にはいいねしていません。'));
    if (kind === 'post.recaw' && social.recawed(target)) throw new Error(T('この投稿はすでにReCAWしています。'));
    if (kind === 'post.unrecaw' && !social.recawed(target)) throw new Error(T('この投稿はReCAWしていません。'));
    return;
  }
  if (target === self) throw new Error(T('自分のアカウントはフォローできません。'));
  if (kind === 'account.follow') {
    const history = state.snapshot.transfers.filter((t) => t.accountRef === target);
    if (!history.length || equals(history.at(-1).to, '0x' + '00'.repeat(20))) {
      throw new Error(T('フォローする CAW NAME が見つかりません（その番号の CAW NAME は、まだミントされていません）。'));
    }
    if (social.follows(target)) throw new Error(T('このアカウントはすでにフォローしています。'));
  } else if (!social.follows(target)) {
    throw new Error(T('このアカウントはフォローしていません。'));
  }
}
async function socialAction(kind, target, slot = null) {
  if (state.busy) return;
  return withCardEcho(slot, () => socialActionNow(kind, target));
}
async function socialActionNow(kind, target) {
  setBusy(true);
  try {
    const done = await publishEvent(({ createdAt, ctx }) => {
      assertSocialAction(kind, target, ctx.accountRef);
      return createBody(kind, { target, createdAt });
    });
    // キャンセル (false): 「記録をやめました。何も送信していません。」 stays; nothing was recorded (2026-12-09, the owner).
    if (!done) return;
    tell(T('{x}を{chainWord}に記録しました。', { x: SOCIAL_LABELS[kind], chainWord: MODE.chainWord }), 'ok');
  } catch (error) {
    tell(error.shortMessage || error.reason || error.message || T('処理に失敗しました。'), 'error');
  } finally { setBusy(false); }
}
async function followByToken() {
  try {
    if (!state.config) throw new Error(T('Indexerに接続してからフォローしてください。'));
    // "@name" or "#8" (the number shown next to a CAW NAME); "8" and full-width ＃８ too.
    const input = parseFollowInput($('follow-token').value);
    if (!input) throw new Error(T('フォローする人の @CAW NAME（例：@cawfriend）か #番号（例：#8）を入れてください。'));
    let target;
    if (input.tokenId !== undefined) {
      target = accountRef(state.config.chainId, state.config.nftContract, input.tokenId);
    } else {
      const label = handleLabel();
      // "@name@ID" and "@name@42" (42 Chain's former labels) still mean a name here.
      if (input.label && (!label || !labelMeans(input.label, state.config?.chainId, state.config?.handleLabel))) {
        throw new Error(T('ここでフォローできるのは @CAW NAME{x} の形の CAW NAME だけです。', { x: (label ? '@' + label : '') }));
      }
      target = Object.keys(state.names).find((ref) => state.names[ref] === input.name);
      if (!target) throw new Error(T('@{name} という CAW NAME は見つかりません（まだミントされていないか、入力のまちがいです）。', { name: input.name }));
    }
    await socialAction('account.follow', target);
    if ($('activity-status').classList.contains('ok')) $('follow-token').value = '';
  } catch (error) {
    tell(error.message, 'error');
  }
}
/** Accounts the page shows (authors, likers, reCAWers, follows, topic authors, me) -> shared profiles. */
async function loadProfiles() {
  const snapshot = state.snapshot;
  // The profile service is not connected to the read-only mainnet page yet.
  if (!profilesOn()) { state.profiles = {}; state.profileService = 'off'; setBlockLists({}); pinLists = {}; return; }
  const refs = new Set([accountKey()]);
  // The CAW NAMEs this wallet holds, even with no posts yet (a new mint): their pictures in
  // 「CAW NAME を切り替える」 and right after logging in with one.
  for (const { ref } of ownedAccounts(snapshot?.transfers, state.wallet)) refs.add(ref);
  for (const ref of accountsShown(snapshot)) refs.add(ref);
  // Accounts drawn elsewhere and read since (wantProfile): kept, so a refresh does not lose their icons.
  for (const ref of wantedProfiles) refs.add(ref);
  // The account whose page is open, even with no posts or follows yet.
  if ((state.route.view === 'account' || state.route.view === 'follows') && state.route.id) refs.add(state.route.id);
  try {
    const [profiles] = await Promise.all([fetchProfiles(PROFILE_SERVICE, [...refs]), loadBlockLists(), loadPinLists()]);
    // One read by wantProfile while this one was on its way: kept until the next refresh reads it too.
    for (const ref of wantedProfiles) if (!profiles[ref] && state.profiles[ref]) profiles[ref] = state.profiles[ref];
    state.profiles = profiles;
    state.profileService = 'ok';
  } catch {
    state.profiles = {};
    state.profileService = 'down';
  }
}
function renderProfile() {
  const profile = profileOf(accountKey());
  const handle = handleOf(accountKey());
  // The heading already shows the handle when no display name is set.
  $('profile-token').textContent = handle && ownDisplayName() !== handle ? handle : (handle ? '' : tokenLabel());
  $('profile-kind').textContent = handle ? MODE.nameKind + ' ' + tokenLabel() : accountKey() === null ? '' : MODE.kindLabel;
  writeOwnName($('profile-display-name'));
  $('profile-bio').textContent = profile?.bio || '';
  $('profile-bio').hidden = !profile?.bio;
  const img = $('profile-avatar-img');
  const own = accountKey();
  $('profile-art-mark').textContent = own ? tileText(own) : initialOf(ownDisplayName());
  const shown = profile?.avatar || profile?.card;
  // Its colour, as on the timeline, while no picture is shown.
  for (const tone of TILE_TONES) $('profile-tile-link').classList.toggle(tone, !shown && Boolean(own) && toneOf(own) === tone);
  $('profile-tile-link').classList.toggle('tile-photo', shown?.kind === 'image');
  $('profile-tile-link').classList.toggle('tile-img', Boolean(shown));
  if (shown) {
    img.src = shown.image;
    img.hidden = false;
    $('profile-art-mark').hidden = true;
  } else {
    img.removeAttribute('src');
    img.hidden = true;
    $('profile-art-mark').hidden = false;
  }
  // Both icons open your own page (your posts and ReCAWs).
  // With no CAW NAME in use (chain pages), they open 「CAW NAME を切り替える」 instead.
  const ownPage = accountKey() ? routeHref('account', accountKey()) : MAINNET ? '#/login' : '#/';
  $('profile-tile-link').href = ownPage;
  const composeAvatar = el('a', 'tile-link');
  composeAvatar.id = 'compose-avatar';
  composeAvatar.href = ownPage;
  composeAvatar.setAttribute('aria-label', T('自分のページ（投稿の一覧）'));
  composeAvatar.append(avatarOf(accountKey()));
  $('compose-avatar').replaceWith(composeAvatar);
  // Phones: your icon at the top-left, which opens the side panel (side-drawer.mjs).
  if ($('side-open')) {
    const tile = avatarOf(accountKey());
    tile.setAttribute('aria-hidden', 'true');
    $('side-open').replaceChildren(tile);
    $('side-open').setAttribute('aria-label', T('メニューを開く（{ownNameWithHandle}・ウォレット・Deposit・ミント）', { ownNameWithHandle: ownNameWithHandle() }));
  }
  $('profile-service-note').textContent = state.profileService === 'down' ?
    T('プロフィール共有サービスに接続できません（表示名・アイコンは表示されません）。') : '';
  $('profile-edit-btn').disabled = state.profileService !== 'ok';
  if (pendingIcon) setTimeout(applyPendingIcon, 0);
}
// The icon chosen in the editor: { kind: 'image', cid, image } (uploaded),
// { kind: 'nft', contract, tokenId, image } or null. For an NFT, the contract /
// token ID fields under 「番号を直接入れる」 are what gets signed.
let avatarDraft = null;
let ownedNfts = null; // { wallet, list } once loaded
// The header photo chosen in the editor: { cid, image } or null (none).
let headerDraft = null;
function renderHeaderPreview() {
  const preview = $('header-preview');
  if (!preview) return;
  preview.replaceChildren();
  if (headerDraft) {
    const img = el('img');
    img.alt = '';
    img.src = headerDraft.image;
    preview.append(img);
  } else preview.append(el('span', 'header-preview-empty', T('ヘッダー画像なし')));
  $('header-clear').hidden = !headerDraft;
}
function renderAvatarPreview() {
  const preview = $('avatar-preview');
  preview.replaceChildren();
  preview.classList.toggle('tile-photo', avatarDraft?.kind === 'image');
  // Nothing chosen: the name NFT's picture, as everyone will see it.
  const image = avatarDraft ? avatarDraft.image : profileOf(accountKey())?.card?.image;
  if (image) {
    const img = el('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.src = image;
    preview.append(img);
  } else {
    preview.textContent = avatarDraft ? '#' : initialOf(ownDisplayName());
  }
  $('avatar-clear').hidden = !avatarDraft;
  for (const option of $('nft-grid').querySelectorAll('.nft-option')) {
    const on = avatarDraft?.kind === 'nft' && equals(option.dataset.contract, avatarDraft.contract) &&
      option.dataset.tokenId === String(avatarDraft.tokenId);
    option.setAttribute('aria-pressed', String(on));
  }
}
function chooseAvatar(nft) {
  avatarDraft = nft ? { kind: 'nft', contract: nft.contract, tokenId: nft.tokenId, image: nft.image } : null;
  if (nft) $('profile-avatar-contract').value = nft.contract;
  $('profile-avatar-token').value = nft ? nft.tokenId : '';
  renderAvatarPreview();
}
function renderNftGrid() {
  const grid = $('nft-grid');
  grid.replaceChildren();
  for (const nft of ownedNfts?.list || []) {
    const option = el('button', 'nft-option');
    option.type = 'button';
    option.dataset.contract = nft.contract;
    option.dataset.tokenId = nft.tokenId;
    option.setAttribute('aria-label', nft.name + '（' + short(nft.contract) + ' #' + nft.tokenId + '）' + (nft.account ? T('・CAW NAME の NFT') : ''));
    const img = el('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.loading = 'lazy';
    img.src = nft.image;
    img.addEventListener('error', () => img.replaceWith(el('span', 'nft-option-missing', '#' + nft.tokenId)), { once: true });
    option.append(img, el('span', 'nft-option-name', nft.name));
    if (nft.account) option.append(el('span', 'nft-tag', 'CAW NAME'));
    option.addEventListener('click', () => chooseAvatar(nft));
    grid.append(option);
  }
  renderAvatarPreview();
}
async function toggleNftPicker() {
  const box = $('nft-box');
  const open = box.hidden;
  box.hidden = !open;
  $('nft-pick').setAttribute('aria-expanded', String(open));
  if (!open) return;
  const note = $('nft-note');
  // The NFTs of the name's holder (an icon must be held by the same wallet): signed by the key, the holder.
  const holder = profileSigner()?.owner || state.wallet;
  if (!holder) { note.textContent = T('ウォレットをつなぐと、持っているNFTが表示されます。'); return; }
  if (ownedNfts?.wallet === holder) return;
  note.textContent = T('持っているNFTを探しています…');
  $('nft-grid').replaceChildren();
  try {
    const list = await fetchOwnedNfts(PROFILE_SERVICE, holder);
    ownedNfts = { wallet: holder, list };
    note.textContent = list.length ? T('押すとアイコンになります（「保存する」で決まります）。') :
      T('このウォレットには、アイコンに使えるNFTが見つかりませんでした。');
    renderNftGrid();
  } catch (error) {
    note.textContent = error.message;
  }
}
function openProfileEditor() {
  if (!canEditProfile()) {
    tell(state.wallet ? T('{NOT_OWNER_NOTE}「CAW NAME を切り替える」から、このウォレットの CAW NAME を選んでください。', { NOT_OWNER_NOTE }) :
      T('プロフィールの編集には、ウォレットをつないでください。'), 'error');
    return;
  }
  const profile = profileOf(accountKey());
  $('profile-name').value = profile?.name || '';
  $('profile-bio-input').value = profile?.bio || '';
  const nft = profile?.avatar?.kind === 'nft' ? profile.avatar : null;
  $('profile-avatar-contract').value = nft?.contract || state.config?.avatarContract || '';
  $('profile-avatar-token').value = nft?.tokenId || '';
  avatarDraft = profile?.avatar ? { ...profile.avatar } : null;
  headerDraft = profile?.header ? { ...profile.header } : null;
  // An image is sent to the same service as post photos.
  $('avatar-upload').disabled = !uploadsOn();
  if ($('header-upload')) $('header-upload').disabled = !uploadsOn();
  renderHeaderPreview();
  $('nft-box').hidden = true;
  $('nft-pick').setAttribute('aria-expanded', 'false');
  renderAvatarPreview();
  if (profileDialog) {
    if (profileStatus) { profileStatus.textContent = ''; profileStatus.className = 'status profile-status'; }
    if (!profileDialog.open) profileDialog.showModal();
    profileDialog.scrollTop = 0;
    return;
  }
  $('profile-form').hidden = false;
  $('profile-edit-btn').hidden = true;
}
function closeProfileEditor({ force = false } = {}) {
  if (profileDialog) { if ((force || !state.busy) && profileDialog.open) profileDialog.close(); return; }
  $('profile-form').hidden = true;
  $('profile-edit-btn').hidden = false;
}
/**
 * The link from 42gAvatarMaker (pendingIcon): opens the profile editor with that NFT chosen, once the
 * wallet that may edit the profile is connected (tried again each time the profile is drawn and when
 * something that ran ends). Until then it says it is getting ready; only when the wallet this site
 * was allowed is not there (walletChecked) does it ask to connect one (2026-12-11, the owner: it took
 * a while before the editor opened). The wallet's NFTs are read as soon as the wallet is known, while
 * the page is still loading, so the list is there when the editor opens; the list is read on each
 * link, as the avatar may have just been made. An NFT not in the list yet (the explorer may not have
 * read a new mint) gets its numbers entered, as under 「番号を直接入れる」: 「保存する」 checks the
 * holder and the picture either way. Nothing is saved without 「保存する」.
 */
async function applyPendingIcon() {
  if (!pendingIcon || iconBusy) return;
  if (READ_ONLY || !profilesOn()) { pendingIcon = null; return; }
  if (state.wallet) iconListFor(profileSigner()?.owner || state.wallet);
  if (state.busy || state.profileService !== 'ok' || !canEditProfile()) {
    const say = !walletChecked || state.busy || state.profileService === 'unknown' ? 'wait' : state.wallet ? 'name' : 'connect';
    if (iconSaid !== say) {
      iconSaid = say;
      tell(say === 'wait' ? T('リンクのアバターをアイコンに選ぶ準備をしています…（ウォレットとプロフィールを読み込み中）') :
        say === 'name' ? T('アバターをアイコンにするには、そのアバターを持っているウォレットの CAW NAME を選んでください。') :
          T('アバターをアイコンにするには、ウォレットをつないでください。つなぐと、プロフィールの編集が開きます。'));
    }
    return;
  }
  const want = pendingIcon;
  pendingIcon = null;
  iconBusy = true;
  try {
    openProfileEditor();
    if (iconSaid === 'wait') tell('');
    const holder = profileSigner()?.owner || state.wallet;
    $('nft-box').hidden = false;
    $('nft-pick').setAttribute('aria-expanded', 'true');
    const note = $('nft-note');
    note.textContent = T('持っているNFTを探しています…');
    $('nft-grid').replaceChildren();
    let nft = null;
    try {
      const list = await iconListFor(holder);
      ownedNfts = { wallet: holder, list };
      renderNftGrid();
      nft = findOwnedNft(list, want.contract, want.tokenId);
    } catch { ownedNfts = null; }
    if (nft) {
      chooseAvatar(nft);
      note.textContent = T('{name} を選びました。「保存する」を押すと、アイコンになります。', { name: nft.name });
    } else {
      $('profile-avatar-contract').value = want.contract;
      $('profile-avatar-token').value = want.tokenId;
      avatarDraft = { kind: 'nft', contract: want.contract, tokenId: want.tokenId, image: null };
      renderAvatarPreview();
      note.textContent = T('リンクの NFT（#{tokenId}）は、まだ一覧に出ていません。番号を入れておきました。「保存する」を押すと、持ち主と絵を確かめてからアイコンになります。', { tokenId: want.tokenId });
    }
  } finally { iconBusy = false; iconList = null; iconSaid = null; }
}
/** The wallet's NFTs for the link, read once per link and wallet (started early by applyPendingIcon). */
function iconListFor(wallet) {
  if (!iconList || !equals(iconList.wallet, wallet)) {
    const promise = fetchOwnedNfts(PROFILE_SERVICE, wallet);
    promise.catch(() => null); // read when the editor opens; a failure is handled there
    iconList = { wallet, promise };
  }
  return iconList.promise;
}
async function saveProfile() {
  if (state.busy || READ_ONLY || !profilesOn()) return;
  const key = accountKey();
  if (!key) { tell(T('Indexerに接続してからプロフィールを保存してください。'), 'error'); return; }
  const who = profileSigner();
  if (!who) { tell(T('プロフィールの保存には、ウォレットの接続と署名が必要です。'), 'error'); return; }
  const contract = $('profile-avatar-contract').value.trim();
  const tokenId = $('profile-avatar-token').value.trim();
  setBusy(true);
  try {
    tell(who.viaKey ? T('この端末の鍵で署名しています…') : T('ウォレットの確認画面で、プロフィールへの署名を承認してください（手数料はかかりません）…'));
    await storeProfile(PROFILE_SERVICE, who.signer, {
      account: key, owner: who.owner,
      name: $('profile-name').value.trim(), bio: $('profile-bio-input').value,
      avatar: avatarDraft?.kind === 'image' ? { cid: avatarDraft.cid } : tokenId ? { contract, tokenId } : null,
      header: headerDraft ? { cid: headerDraft.cid } : null
    });
    await loadProfiles();
    renderProfile();
    renderComposer();
    closeProfileEditor({ force: true });
    tell(T('プロフィールを保存しました。ほかの人の画面にも表示されます（チェーンには記録されません）。'), 'ok');
  } catch (error) {
    if (error.shortMessage === 'could not coalesce error' || error.code === 'NETWORK_ERROR') {
      tell(T('試験用チェーンまたはウォレットに接続できません。試験環境を確認してから、もう一度お試しください。'), 'error');
    } else {
      tell(error.shortMessage || error.message, 'error');
    }
  } finally { setBusy(false); }
}
$('connect-btn').addEventListener('click', connectClick);
offerMetamaskApp();
$('deposit-btn')?.addEventListener('click', () => depositClick('deposit'));
if (MODE.faucet) $('testcaw-claim-btn')?.addEventListener('click', claimClick);
if (MODE.faucet) $('testnet-start-claim')?.addEventListener('click', startClaimClick);
if (TESTNET && $('network-btn')) $('network-btn').textContent = T('42 Chain Testnet に切り替える');
$('withdraw-btn')?.addEventListener('click', () => depositClick('withdraw'));
$('withdraw-all-btn')?.addEventListener('click', () => depositClick('withdraw-all'));
// V4: coming back to this tab (e.g. after making testCAW on /v4/) reads the Deposit again. Reads only.
if (depositBox) {
  window.addEventListener('focus', () => { if (!state.busy) renderDepositBox(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !state.busy) renderDepositBox(); });
}
// While an event is on its way, leaving or reloading the page would stop the
// page from seeing its result (it then waits as 「送信待ち」): ask first.
if (MAINNET) {
  window.addEventListener('beforeunload', (event) => {
    if (state.busy && writer?.pending()) { event.preventDefault(); event.returnValue = ''; }
  });
}
$('check-pending-btn')?.addEventListener('click', checkPendingClick);
$('send-own-btn')?.addEventListener('click', sendOwnClick);
$('cancel-pending-btn')?.addEventListener('click', cancelPendingClick);
const sideDrawer = createSideDrawer();
/**
 * CAW Deposit in a window (2026-12-02, the owner: 「モーダルウィンドウでdepositできるようにすべきでは？」,
 * as on 42Channel): 「CAW Deposit」 in a message saying CAW is short opens the side panel's own
 * deposit box in a window over the page, instead of the side panel. The box itself is moved into the
 * window and back when it closes, so there is still one box (the same buttons, checks, messages and
 * Withdraw). Not while something is being sent (Esc and 閉じる wait). null without the box.
 */
const depositWindow = (() => {
  const box = $('deposit-box');
  if (!box || typeof HTMLDialogElement === 'undefined') return null;
  const dialog = el('dialog', 'deposit-dialog');
  dialog.setAttribute('aria-label', 'CAW Deposit');
  const who = el('p', 'deposit-dialog-who');
  const close = el('button', 'outline-button deposit-dialog-close', T('閉じる'));
  close.type = 'button';
  close.addEventListener('click', () => { if (!state.busy) dialog.close(); });
  const actions = el('div', 'form-actions');
  actions.append(close);
  // Where the box lives in the side panel, so it goes back there.
  const home = document.createComment('deposit-box');
  dialog.addEventListener('cancel', (event) => { if (state.busy) event.preventDefault(); });
  closeOnOutsideTap(dialog, { canClose: () => !state.busy });
  dialog.addEventListener('close', () => { home.after(box); });
  document.body.append(dialog);
  return {
    /** Opens the window; false when the box is not in use here (read-only, no Deposit), so the side panel is used. */
    open() {
      if (box.hidden || getComputedStyle(box).display === 'none') return false;
      if (dialog.open) return true;
      box.before(home);
      who.textContent = accountKey() ? T('CAW NAME：{who}', { who: ownNameWithHandle() }) : '';
      who.hidden = !who.textContent;
      dialog.replaceChildren(who, box, actions);
      dialog.showModal();
      renderDepositBox();
      $('deposit-amount')?.focus();
      return true;
    }
  };
})();
// A 「CAW Deposit」 or 「MetaMask アプリで開く」 link in a message (message-links.mjs)
// names something in the side panel of this page, not another page: the Deposit
// opens in its window; otherwise open the side panel (phones), bring it into view
// and focus it, instead of following the anchor.
document.addEventListener('click', (event) => {
  if (event.target.closest?.('a[href="#deposit-box"]')) {
    event.preventDefault();
    if (depositWindow?.open()) return;
    sideDrawer?.show();
    $('deposit-box')?.scrollIntoView({ block: 'center' });
    $('deposit-amount')?.focus({ preventScroll: true });
  } else if (event.target.closest?.('a[href="#metamask-app-link"]')) {
    event.preventDefault();
    sideDrawer?.show();
    $('metamask-app-link')?.scrollIntoView({ block: 'center' });
    $('metamask-app-link')?.focus({ preventScroll: true });
  }
});
// Another CAW NAME chosen in another tab (42GRAM BBS's 「CAW NAME を切り替える」, or another
// 42GRAM tab; the same key, docs/BBS.md): this tab follows it, only when the connected wallet
// owns it and nothing is being sent here (a write in progress keeps the CAW NAME it started with).
window.addEventListener('storage', (event) => {
  if (!MAINNET || event.key !== accountStoreKey() || !event.newValue || event.newValue === state.tokenId) return;
  if (state.busy || !state.snapshot || !state.wallet) return;
  if (!ownedAccounts(state.snapshot.transfers, state.wallet).some((a) => String(a.tokenId) === event.newValue)) return;
  logInAs(event.newValue, { elsewhere: true });
});
// Came from 42GRAM BBS to mint a CAW NAME or Deposit: 「← 掲示板に戻る」 to the same topic (bbs-return.mjs).
try {
  const boardBack = boardReturnBar({ storage: window.sessionStorage });
  if (boardBack) document.querySelector('.main-head')?.prepend(boardBack);
} catch { /* no session storage: no way back offered */ }
$('test-account-btn').addEventListener('click', connectTestAccount);
$('network-btn').addEventListener('click', networkClick);
$('publish-btn').addEventListener('click', submit);
$('refresh-btn').addEventListener('click', refreshClick);
// The brand block (42GRAM・CAW Social・the site's line) goes home and reads the newest records, like 更新.
// Already home, the hash does not change, so nothing else would happen (2026-12-09, the owner).
$('brand-link')?.addEventListener('click', (event) => {
  const home = !location.hash || location.hash === '#/' || location.hash === '#';
  if (home) { event.preventDefault(); window.scrollTo(0, 0); }
  setTimeout(() => { if (!state.busy) refreshClick(); }, 0);
});
// Pull down at the top of the page (phones): the same as 更新 (not while sending, nor with the side panel open).
createPullRefresh({ refresh: refreshClick, canRefresh: () => !state.busy && !document.documentElement.classList.contains('side-drawer-open') });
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
$('profile-edit-btn').addEventListener('click', openProfileEditor);
$('nft-pick').addEventListener('click', toggleNftPicker);
// Under the icon choices: where to make an avatar NFT (42gAvatarMaker), on a site whose
// maker can mint (MODE.avatarMaker, site-config.mjs: the testnet now; production once its
// avatar contracts are placed). The avatar then shows in 「持っているNFTから選ぶ」.
// 42gAvatarMaker opens in this page's language (?lang=ja|en, which the maker reads and keeps):
// the menu's 「アバターを作る ↗」, the note under the icon choices and the testnet notice (2026-12-05).
const makerUrl = () => MODE.avatarMaker + '/?lang=' + encodeURIComponent(language());
// The menu's 「アバターを作る ↗」 too (production.html, after 「CAW NAME をミント」; not on phones, public.css).
if (MODE.avatarMaker && $('nav-maker')) {
  $('nav-maker').href = makerUrl();
  $('nav-maker').hidden = false;
}
// The menu's 「不具合を報告 ↗」 (the testnet's report form, site-config.mjs reportForm); 設定 has it too.
if (MODE.reportForm && $('nav-report')) {
  $('nav-report').href = MODE.reportForm;
  $('nav-report').hidden = false;
}
if (MODE.avatarMaker) for (const a of document.querySelectorAll('a[href="' + MODE.avatarMaker + '/"]')) a.href = makerUrl();
if (MODE.avatarMaker && $('nft-box')) {
  const note = el('p', 'field-note avatar-maker-note');
  note.id = 'avatar-maker-note';
  const link = el('a', '', '42gAvatarMaker');
  link.href = makerUrl();
  link.target = '_blank';
  link.rel = 'noreferrer';
  note.append(T('アバターの NFT がまだないときは、'), link,
    T(' で作れます（CAW NAME 1 つにつき 1 体、無料）。作ったアバターは「持っているNFTから選ぶ」でアイコンにできます。'));
  $('nft-box').after(note);
}
$('avatar-clear').addEventListener('click', () => chooseAvatar(null));
// 「画像をアップロード」: choose the square like X, then send it to the photo
// server; only its CID goes into the signed profile, on 「保存する」.
const cropDialog = createCropDialog({ round: true }); // uploaded icons are shown as circles
$('avatar-upload').addEventListener('click', () => $('avatar-file').click());
$('avatar-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || state.busy) return;
  try {
    await checkImage(file); // the same checks as post photos, before showing it
    const cropped = await cropDialog.crop(file);
    if (!cropped) { tell(T('アイコンはそのままです。')); return; }
    tell(T('アイコンの画像を送っています…'));
    const { cid } = await uploadImage(PROFILE_SERVICE, cropped);
    avatarDraft = { kind: 'image', cid, image: mediaUrl(PROFILE_SERVICE, cid) };
    $('profile-avatar-token').value = '';
    renderAvatarPreview();
    tell(T('アイコンの画像を選びました。「保存する」で決まります。'), 'ok');
  } catch (error) { tell(error.message, 'error'); }
});
// 「ヘッダー画像」 in the profile editor: choose the 3:1 part like X (1500×500), send it
// to the photo server; only its CID goes into the signed profile, on 「保存する」.
const headerCropDialog = createCropDialog({ aspect: 3, output: [1500, 500], title: T('ヘッダーの範囲を選ぶ'), label: T('ヘッダーにする範囲') });
// 「プロフィールを編集」 is a window, like X: × and 保存する at the top, the header
// photo with the icon over its lower edge, then the buttons for each, 表示名 and 自己紹介.
// Made here from the side panel's form, so every page with the editor gets it.
if ($('profile-form') && !$('header-preview')) {
  const form = $('profile-form');
  const preview = el('div', 'header-preview');
  preview.id = 'header-preview';
  preview.setAttribute('aria-hidden', 'true');
  const headerRow = el('div', 'field header-field');
  const buttons = el('div', 'avatar-buttons');
  const upload = el('button', 'outline-chip small-chip', T('画像をアップロード'));
  upload.type = 'button';
  upload.id = 'header-upload';
  const clear = el('button', 'link-button', T('外す'));
  clear.type = 'button';
  clear.id = 'header-clear';
  const file = el('input');
  file.type = 'file';
  file.accept = 'image/png,image/jpeg,image/webp';
  file.hidden = true;
  buttons.append(upload, clear, file);
  headerRow.append(el('span', '', T('ヘッダー画像（任意。横3：縦1）')), buttons);
  // The header photo with the icon preview over its lower edge.
  const visual = el('div', 'profile-visual');
  visual.append(preview, $('avatar-preview'));
  // 表示名 and 自己紹介 after the pictures, as on X.
  const nameField = $('profile-name').closest('label'), bioField = $('profile-bio-input').closest('label');
  const avatarField = form.querySelector('.avatar-field');
  form.prepend(visual, headerRow);
  avatarField?.after(nameField, bioField);
  // × and 保存する at the top; the old row (やめる / 保存する) is not needed in the window.
  const head = el('div', 'profile-dialog-head');
  const close = el('button', 'compose-dialog-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', T('閉じる'));
  const title = el('h2', '', T('プロフィールを編集'));
  title.id = 'profile-dialog-title';
  const actions = $('profile-save').closest('.form-actions');
  head.append(close, title, $('profile-save'));
  if (actions) actions.hidden = true;
  profileStatus = el('p', 'status profile-status');
  profileStatus.setAttribute('role', 'status');
  profileStatus.setAttribute('aria-live', 'polite');
  profileDialog = el('dialog', 'profile-dialog');
  profileDialog.setAttribute('aria-labelledby', title.id);
  form.hidden = false;
  form.after(profileDialog); // keeps its place in the page for anything that looks it up
  profileDialog.append(head, profileStatus, form);
  close.addEventListener('click', () => closeProfileEditor());
  // Esc and a tap outside it close it (as ×), except while saving.
  profileDialog.addEventListener('cancel', (event) => { if (state.busy) event.preventDefault(); });
  closeOnOutsideTap(profileDialog, { canClose: () => !state.busy, close: () => closeProfileEditor() });
  upload.addEventListener('click', () => file.click());
  clear.addEventListener('click', () => { headerDraft = null; renderHeaderPreview(); });
  file.addEventListener('change', async () => {
    const picked = file.files[0];
    file.value = '';
    if (!picked || state.busy) return;
    try {
      await checkImage(picked); // the same checks as post photos, before showing it
      const cropped = await headerCropDialog.crop(picked);
      if (!cropped) { tell(T('ヘッダー画像はそのままです。')); return; }
      tell(T('ヘッダー画像を送っています…'));
      const { cid } = await uploadImage(PROFILE_SERVICE, cropped);
      headerDraft = { cid, image: mediaUrl(PROFILE_SERVICE, cid) };
      renderHeaderPreview();
      tell(T('ヘッダー画像を選びました。「保存する」で決まります。'), 'ok');
    } catch (error) { tell(error.message, 'error'); }
  });
}
// Typing a contract / token ID by hand: no preview until it is saved and checked.
for (const id of ['profile-avatar-contract', 'profile-avatar-token']) $(id).addEventListener('input', () => {
  const tokenId = $('profile-avatar-token').value.trim();
  if (!tokenId && avatarDraft?.kind === 'image') return; // an uploaded image stays chosen
  const known = (ownedNfts?.list || []).find((nft) => equals(nft.contract, $('profile-avatar-contract').value.trim()) && nft.tokenId === tokenId);
  avatarDraft = tokenId ? (known ? { kind: 'nft', ...known } :
    { kind: 'nft', contract: $('profile-avatar-contract').value.trim(), tokenId, image: null }) : null;
  renderAvatarPreview();
});
$('profile-save').addEventListener('click', saveProfile);
$('profile-cancel').addEventListener('click', closeProfileEditor);
$('post-text').addEventListener('input', renderComposer);
$('follow-btn').addEventListener('click', followByToken);
// The CAW NAME in the side panel opens 「CAW NAME を切り替える」 (its icon opens your own page).
{
  const nameBlock = $('profile-display-name')?.parentElement;
  if (nameBlock && !READ_ONLY) {
    const open = () => { location.hash = '#/login'; };
    nameBlock.classList.add('profile-switch');
    nameBlock.setAttribute('role', 'link');
    nameBlock.tabIndex = 0;
    nameBlock.title = T('CAW NAME を切り替える');
    nameBlock.addEventListener('click', open);
    nameBlock.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); open(); } });
  }
}
$('viewer-select')?.addEventListener('change', (event) => viewAs(event.target.value));
decorateNav();
// 「投稿」 in the menu: a post window over the page, like X. A new post, signed
// by the wallet and recorded on the test chain like the post box at the top.
/** The quoted post inside a 引用 ReCAW: who wrote it and its words; opens that post. */
function quoteCard(quoted, viewer) {
  const card = el('a', 'quote-card');
  card.href = routeHref('post', quoted.postId);
  if (quoted.deleted) { card.append(el('p', 'quote-text deleted', T('引用した投稿は削除されました。'))); return card; }
  if (blockView.hidesItem({ type: 'post', post: quoted }, viewer, authorOfPost)) {
    card.removeAttribute('href');
    card.append(el('p', 'quote-text deleted', T('この投稿は表示できません。')));
    return card;
  }
  const head = el('p', 'quote-head');
  const name = accountName(quoted.accountRef);
  head.append(el('b', '', name), ' ', el('span', 'post-handle', secondaryLabel(quoted.accountRef, name)));
  const inner = quotes().quoteOf(quoted);
  const words = [...((inner ? inner.comment : quoted.text) || '')];
  card.append(head);
  // Translated when the quoted post is (the card is a link: no buttons in it).
  const quoteWords = (text) => {
    const chars = [...text];
    return el('p', 'quote-text', chars.slice(0, 200).join('') + (chars.length > 200 ? '…' : ''));
  };
  if (words.length) {
    let node;
    try { node = translation.quoteNode(String(quoted.postId).toLowerCase(), words.join(''), quoteWords, authorLanguage(quoted.accountRef)); } catch { node = quoteWords(words.join('')); }
    card.append(node);
  }
  // Its photos, small (up to 4, as in the post). The whole card opens the post.
  const shots = (quoted.media || []).flatMap((entry) => {
    try { return [formatMediaCid(entry.cidBytes)]; } catch { return []; }
  }).slice(0, 4);
  if (shots.length) {
    const box = el('div', 'quote-photos count-' + shots.length);
    for (const cid of shots) {
      const cell = el('span', 'quote-photo');
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = mediaUrl(PROFILE_SERVICE, cid);
      img.addEventListener('error', () => img.replaceWith(el('span', 'quote-photo-missing', T('写真'))), { once: true });
      cell.append(img);
      box.append(cell);
    }
    card.append(box);
  }
  return card;
}
let quoteTarget = null, quoteStep = null;
function openQuote(post) {
  if (!writable()) { tell(T('先にウォレットをつないでください。'), 'error'); return; }
  const again = quoteTarget && equals(quoteTarget.postId, post.postId);
  quoteTarget = post;
  if (again) quoteDialog.open(); else quoteDialog.open({ text: '', media: [] });
}
/**
 * 引用 ReCAW: a ReCAW of the post (when this CAW NAME has not ReCAWed it yet),
 * then the comment as a post ending with a short link to it (quote.mjs). Two
 * records, each confirmed and signed; if the ReCAW is still waiting, the
 * comment is not sent (press again once it is recorded: no second ReCAW).
 * When the comment stops after the ReCAW was recorded, the screen says so
 * (the ReCAW stays; pressing again sends only the comment).
 */
// ReCAWs this page made as part of a 引用 ReCAW whose comment is still to come (sent again
// later): its link says the quote made that ReCAW (q), so the two are shown as one quote.
const quoteRecaws = new Set();
const quoteKey = (target) => String(accountKey()).toLowerCase() + '|' + String(target.postId).toLowerCase();
/** true when this quote makes (or made) its own ReCAW; false when the post was ReCAWed earlier on its own. */
function quoteOwnsRecaw(target) {
  return !summarizeSocial(state.snapshot, accountKey()).recawed(target.postId) || quoteRecaws.has(quoteKey(target));
}
async function sendQuote(target, { text, media }) {
  if (!writable()) throw new Error(T('先にウォレットをつないでください（右の欄の「ウォレットをつなぐ」）。'));
  if (state.busy) throw new Error(T('ほかの処理が終わるまでお待ちください。'));
  // A post ReCAWed earlier on its own keeps that ReCAW in view: the quote's link says so (qo).
  const full = quoteText(text, target.postId, QUOTE_HOST, { own: quoteOwnsRecaw(target) });
  const missing = media.length ? await missingImages(PROFILE_SERVICE, media.map((entry) => entry.cid)) : [];
  if (missing.length) throw new Error(T('サーバーから外された写真がありました（{length}枚）。×で外してから、もう一度選んでください。', { length: missing.length }));
  setBusy(true);
  let recawedNow = false;
  try {
    if (!summarizeSocial(state.snapshot, accountKey()).recawed(target.postId)) {
      quoteStep = T('引用 ReCAW（1/2：ReCAW）');
      const done = await publishEvent(({ createdAt, ctx }) => {
        assertSocialAction('post.recaw', target.postId, ctx.accountRef);
        return createBody('post.recaw', { target: target.postId, createdAt });
      });
      if (!done) return false;
      quoteRecaws.add(quoteKey(target));
      if (sendStopped()) {
        throw new Error(T('ReCAW は送り役の送信待ちです。記録されたら、もう一度「引用 ReCAW」を押してください（ReCAW は二重になりません）。'));
      }
      recawedNow = true;
    }
    quoteStep = T('引用 ReCAW（2/2：コメント）');
    let done;
    try {
      done = await publishEvent(({ createdAt }) => createBody('post.create', { text: full, replyTo: null, media, createdAt }));
    } catch (error) {
      if (!recawedNow) throw error;
      // The ReCAW is recorded and stays: say so, and how to send only the comment.
      const why = error.shortMessage || error.reason || error.message || '';
      const text = sendStopped() ? halfQuoteText('waiting', why)
        : isRejection(error) || error?.message === SIGN_REJECTED ? halfQuoteText('rejected') : halfQuoteText('failed', why);
      tell(text, 'error');
      throw new Error(text);
    }
    if (!done) {
      if (!recawedNow) return false;
      tell(halfQuoteText('cancelled'), 'error');
      throw new Error(halfQuoteText('cancelled'));
    }
    quoteTarget = null;
    tell(T('引用 ReCAW しました。{chainWord}に記録され、インデクサーが確認しました。', { chainWord: MODE.chainWord }), 'ok');
    return true;
  } finally { quoteStep = null; setBusy(false); }
}
const quoteDialog = createComposeDialog({
  avatar: () => avatarOf(accountKey()),
  heading: T('引用 ReCAW'),
  sendLabel: T('引用 ReCAW する'),
  isValid: (text) => Boolean(quoteTarget) && (() => {
    try { quoteText(text, quoteTarget.postId, QUOTE_HOST, { own: quoteOwnsRecaw(quoteTarget) }); return true; } catch { return false; }
  })(),
  limit: () => (quoteTarget ? commentLimit(quoteTarget.postId, QUOTE_HOST, { own: quoteOwnsRecaw(quoteTarget) }) : 420),
  extra: () => {
    if (!quoteTarget) return null;
    const card = quoteCard(quoteTarget, accountKey());
    if (!summarizeSocial(state.snapshot, accountKey()).recawed(quoteTarget.postId)) return card;
    // Already ReCAWed (for example a 引用 ReCAW that stopped at its comment): only the comment is sent.
    const box = el('div', 'quote-extra');
    box.append(card, el('p', 'quote-already', T('この投稿は ReCAW 済みです。今回はコメントの投稿だけになります（{detail}）。',
      { detail: (BOUND ? T('署名は2回') : T('署名は1回')) + (writer?.v4 ? T('、5,000 CAW とチップ1回分') : '') })));
    return box;
  },
  prepareFile(file) {
    if (!photosOn()) throw new Error(T('この画面では、写真はまだ使えません。'));
    if (!writable()) throw new Error(T('写真を付けるには、先にウォレットをつないでください。'));
    return uploadImage(PROFILE_SERVICE, file);
  },
  showThumb: (img, entry) => { img.src = mediaUrl(PROFILE_SERVICE, entry.cid); },
  busyText: T('42 Chain への記録を進めています。MetaMask の確認画面をご確認ください（ReCAW とコメントの2つの記録なので、署名がそれぞれに出ます）…'),
  note: T('引用 ReCAW は、ReCAW（4,000 CAW、うち 2,000 は引用した相手に）と、コメントの投稿（5,000 CAW）の2つの記録になります。送り役へのチップは2回分です。すでに ReCAW している投稿なら、コメントの投稿だけになります。コメントの最後には、引用した投稿への短いリンクが入ります。'),
  submit: ({ text, media }) => sendQuote(quoteTarget, { text, media })
});
const composeDialog = createComposeDialog({
  avatar: () => avatarOf(accountKey()),
  // One draft for the window and the post box at the top: what is typed in one is in the other.
  draft: { read: () => $('post-text').value, write: (text) => { $('post-text').value = text; renderComposer(); } },
  isValid: (text) => { try { validateText(text); return true; } catch { return false; } },
  prepareFile(file) {
    if (!photosOn()) throw new Error(T('この画面では、写真はまだ使えません。'));
    if (!writable()) throw new Error(T('写真を付けるには、先にウォレットをつないでください。'));
    return uploadImage(PROFILE_SERVICE, file);
  },
  showThumb: (img, entry) => { img.src = mediaUrl(PROFILE_SERVICE, entry.cid); },
  busyText: MAINNET ? T('42 Chain への記録を進めています。MetaMask の確認画面をご確認ください…') :
    T('試験用チェーンへの記録を確認しています。外部ウォレットを使う場合は確認画面をご確認ください…'),
  note: MAINNET ? (writer?.v4 ? (TESTNET ? T('投稿は 42 Chain Testnet に記録されます。Deposit した CAW から caw.is と同じ枚数が引かれます。記録はあとから消せません。')
    : T('投稿は 42 Chain に記録されます。Deposit した CAW から caw.is と同じ枚数が引かれます。記録はあとから消せません。')) :
    T('投稿は 42 Chain の本番チェーンに記録され、手数料がかかります。記録はあとから消せません。')) :
    T('投稿は試験用チェーンに記録されます。外部ウォレットを使う場合は確認画面が出ます。'),
  async submit({ text, media }) {
    if (!writable()) throw new Error(T('先にウォレットをつないでください（右の欄の「ウォレットをつなぐ」）。'));
    if (state.busy) throw new Error(T('ほかの処理が終わるまでお待ちください。'));
    const missing = media.length ? await missingImages(PROFILE_SERVICE, media.map((entry) => entry.cid)) : [];
    if (missing.length) throw new Error(T('サーバーから外された写真がありました（{length}枚）。×で外してから、もう一度選んでください。', { length: missing.length }));
    setBusy(true);
    try {
      const done = await publishEvent(({ createdAt }) => {
        validateText(text);
        return createBody('post.create', { text, replyTo: null, media, createdAt });
      });
      if (!done) return false;
      tell(T('投稿しました。{chainWord}に記録され、インデクサーが確認しました。', { chainWord: MODE.chainWord }), 'ok');
      return true;
    } finally { setBusy(false); }
  }
});
$('rail-post').addEventListener('click', () => composeDialog.open());
// 「編集」 and 「削除宣言」: the same window, filled with the post.
postWindows = {
  target: null,
  quoted: null,
  quotedOwn: true,
  edit: createComposeDialog({
    heading: T('投稿を編集'),
    sendLabel: T('編集を保存'),
    requireChange: true,
    avatar: () => avatarOf(accountKey()),
    isValid: (text) => {
      try {
        if (postWindows.quoted) quoteText(text, postWindows.quoted.postId, QUOTE_HOST, { own: postWindows.quotedOwn }); else validateText(text);
        return true;
      } catch { return false; }
    },
    limit: () => (postWindows.quoted ? commentLimit(postWindows.quoted.postId, QUOTE_HOST, { own: postWindows.quotedOwn }) : 420),
    extra: () => (postWindows.quoted ? quoteCard(postWindows.quoted, accountKey()) : null),
    prepareFile(file) {
      if (!photosOn()) throw new Error(T('この画面では、写真はまだ使えません。'));
      if (!writable()) throw new Error(T('写真を付けるには、先にウォレットをつないでください。'));
      return uploadImage(PROFILE_SERVICE, file);
    },
    showThumb: (img, entry) => { img.src = mediaUrl(PROFILE_SERVICE, entry.cid); },
    busyText: MAINNET ? T('編集を記録しています。MetaMask の確認画面をご確認ください…') : T('編集を試験用チェーンに記録しています…'),
    note: T('編集は新しい記録として追加されます。元の文の記録も、チェーンに残ります。'),
    submit: ({ text, media }) => changePost('post.update', postWindows.target, {
      text: postWindows.quoted ? quoteText(text, postWindows.quoted.postId, QUOTE_HOST, { own: postWindows.quotedOwn }) : text, media
    })
  }),
  remove: createComposeDialog({
    heading: T('この投稿を削除宣言しますか？'),
    sendLabel: T('削除する'),
    confirmOnly: true,
    danger: true,
    avatar: () => avatarOf(accountKey()),
    showThumb: (img, entry) => { img.src = mediaUrl(PROFILE_SERVICE, entry.cid); },
    busyText: MAINNET ? T('削除宣言を記録しています。MetaMask の確認画面をご確認ください…') : T('削除宣言を試験用チェーンに記録しています…'),
    note: T('削除宣言は、元のデータを消す操作ではありません。「削除しました」という署名済みの記録を追加します。元の投稿の記録はチェーンに残ります。'),
    submit: () => changePost('post.delete', postWindows.target)
  })
};
/**
 * An account not loaded yet (its page opened, or a CAW NAME just logged in with):
 * read its profile (and name NFT picture), then draw it.
 */
async function loadProfileOf(ref) {
  if (!ref || !profilesOn() || state.profileService !== 'ok' || state.profiles[ref]) return;
  try {
    const found = await fetchProfiles(PROFILE_SERVICE, [ref]);
    if (!found[ref]) return;
    state.profiles = { ...state.profiles, [ref]: found[ref] };
    if (ref === accountKey()) { renderProfile(); renderFeed(); }
    else if (state.route.id === ref) renderFeed();
  } catch { /* the page keeps the initial */ }
}
/**
 * Accounts drawn before their profile was read: the CAW NAMEs this browser has a posting key for on the
 * login list (not the wallet's, with no posts on that page), and anyone else drawn outside the snapshot's
 * posts and actions. Asked for together once the page is drawn, then drawn again (2026-12-08: @elonmusk
 * and two other names showed their initials on 「CAW NAME でログイン」).
 */
function wantProfile(ref) {
  if (!ref || !profilesOn() || state.profileService !== 'ok' || Object.hasOwn(state.profiles, ref) || wantedProfiles.has(ref)) return;
  wantedProfiles.add(ref);
  wantedQueue.add(ref);
  if (!wantedTimer) wantedTimer = setTimeout(readWantedProfiles, 0);
}
async function readWantedProfiles() {
  wantedTimer = 0;
  const refs = [...wantedQueue];
  wantedQueue.clear();
  try {
    const found = await fetchProfiles(PROFILE_SERVICE, refs);
    const got = refs.filter((ref) => found[ref] && !Object.hasOwn(state.profiles, ref));
    if (!got.length) return;
    state.profiles = { ...state.profiles, ...Object.fromEntries(got.map((ref) => [ref, found[ref]])) };
    if (got.includes(accountKey())) renderProfile();
    renderFeed();
  } catch { /* the initials stay */ }
}
window.addEventListener('hashchange', () => {
  const icon = takeIconLink();
  if (icon) { pendingIcon = icon; iconSaid = null; iconList = null; setTimeout(applyPendingIcon, 0); }
  const next = parseRoute(location.hash);
  navigated = true;
  if (location.hash.startsWith('#/') || next.view !== state.route.view) { closeReply(); topKey = null; state.cardStatus = null; tell(''); }
  state.route = next;
  renderFeed();
  if (next.view === 'key' && keyView) keyView.refresh();
  if (next.view === 'account' || next.view === 'follows') loadProfileOf(next.id);
  if (location.hash.startsWith('#/')) {
    window.scrollTo(0, 0);
    if (next.view === 'search') $('search-input')?.focus({ preventScroll: true });
  }
});
renderComposer();
/** mainnet-names.html: whether this PC's server reaches a photo server for this chain. */
async function checkPhotos() {
  if (MODE.media !== 'check') return;
  for (let attempt = 0; attempt < 3 && !photosReady; attempt++) {
    if (attempt) await new Promise((done) => setTimeout(done, 3000));
    try {
      const response = await fetch(PROFILE_SERVICE + '/health', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      const health = response.ok ? await response.json() : null;
      photosReady = health?.status === 'OK' && String(health.chainId) === String(MODE.chainId);
      if (response.status === 503 || response.status === 404) break; // no photo server on this PC
    } catch { photosReady = false; }
  }
  document.documentElement.dataset.photos = uploadsOn() ? 'on' : 'off';
  renderComposer();
  // The same server keeps the shared profiles (display names and icons).
  if (MODE.profiles === 'check' && photosReady && state.snapshot) {
    await loadProfiles();
    renderProfile();
    renderComposer();
    renderFeed();
  }
}
/** A connection the wallet already allows for this site, picked up without asking. Never throws. */
async function restoreWallet() {
  if (!MAINNET || state.wallet || state.testAccount) return Boolean(state.wallet);
  try { return await connect({ quiet: true }); } catch { return false; }
}
checkPhotos();
// What this browser can translate (its own translation, Bergamot's files): then 「翻訳する」 shows.
translation.probe();
// 翻訳する言語 / 自動で翻訳する chosen in another tab (42GRAM BBS or 42GRAM): this one follows.
window.addEventListener('storage', (event) => {
  if (event.key === null || event.key === PREFERENCES_KEY) translation.follow();
});
refreshClick();
// After a reload the wallet is still connected to this site: no need to press 「ウォレットをつなぐ」 again.
// Once that is known, the link from 42gAvatarMaker either opens the editor or asks for the wallet.
restoreWallet().finally(() => { walletChecked = true; if (pendingIcon) setTimeout(applyPendingIcon, 0); });
if (pendingIcon) setTimeout(applyPendingIcon, 0);
// This browser's posting keys (IndexedDB): the post box opens for a name with a live one.
loadDeviceKeys().then(() => { renderComposer(); renderFeed(); });
