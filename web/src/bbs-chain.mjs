// SPDX-License-Identifier: AGPL-3.0-or-later
// 42GRAM BBS on 42 Chain (bbs.html with data-mode "production" or "rehearsal").
// The board is placed on the same address as 42GRAM (https://42g.pages.dev/bbs/),
// so everything this browser keeps for 42GRAM is the same here: the CAW NAME
// chosen with 「CAW NAME を切り替える」, the validator chosen in 設定, and the
// 送信待ち lock (one account signs one event at a time, whichever page sent it).
// Every write goes the way 42GRAM's do (main.mjs publishMainnet): the Indexer is
// brought to the head, the chain is checked (trial-writer.mjs verify), the
// caw.is payment is quoted from the Deposit, the owner confirms and signs in
// MetaMask, and the validator (or 「自分で送る」) sends it. A browser with a live posting key for
// the CAW NAME in use signs with it instead (no MetaMask), and the validator sends it.
import { Contract, hexlify } from 'ethers';
import { anchorV4Interface } from './anchor-v3.mjs';
import { selectInfiniteDrive } from './trial-wallet-network.mjs';
// The same 「MetaMask アプリで開く」 as 42GRAM's (mobile-wallet.mjs, from the pwa-mobile-launch work).
import { isLineBrowser, metamaskBrowserAddress, metamaskFallbackText, shouldOfferMetamaskApp, walletAppLink } from './mobile-wallet.mjs';
import { CLIENT_42CHANNEL, createBody, withClient } from './protocol.mjs';
import { createTrialWriter, pendingMessage } from './trial-writer.mjs';
import { siteMode, stateMatches, syncToHead } from './view-mode.mjs';
import { ownedAccounts } from './caw-names.mjs';
import { fetchBlockLists, fetchProfiles } from './profile-client.mjs';
import { BLOCKED_BY_TEXT, createBlocks } from './blocks.mjs';
import { readChoice } from './validator-choice.mjs';
import { cawText } from './caw-amount.mjs';
import { createDepositBox, depositConfirmText, depositWords, parseWholeCaw } from './caw-deposit.mjs';
import { softCapWarningText } from './deposit-guard.mjs';
import { BBS_SPACE, photosOf, shareProblem, siteBoardHosts, summarizeVotes } from './bbs-data.mjs';
import { ownSiteHosts } from './site-config.mjs';
// Photos as on 42GRAM: checked and made smaller here, stored by the site's photo server, the CID on chain.
import { mediaUrl, missingImages, releaseImages, uploadImage } from './media-upload.mjs';
import { T } from './i18n/index.mjs';
import { BOUND_FORMATS } from '../../shared/bound-envelope.mjs';
// Posting keys (bound-v3, docs/DELEGATION.md): made and permitted on 42GRAM's 「この端末で投稿する」
// (the same address, so the same browser storage); the board signs with them too.
import { indexedStatus, openKeyStore, signerOf } from './posting-key.mjs';

/**
 * What the board signs: posts (topics and comments), ❤, 👎 and deleting your own.
 * 42GRAM does not show the board's posts (bbs-data.mjs withoutSpaces), so deleting is here.
 */
export const BBS_KINDS = Object.freeze(['post.create', 'post.like', 'post.unlike', 'post.bad', 'post.unbad', 'post.delete']);
const LABELS = () => ({ 'post.like': T('❤ いいね'), 'post.unlike': T('❤ の取り消し'), 'post.bad': T('👎 Bad'), 'post.unbad': T('👎 の取り消し'), 'post.delete': T('削除') });
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const clip = (text, size = 60) => ([...text].length > size ? [...text].slice(0, size).join('') + '…' : text);
// A wallet address as 42GRAM writes it (main.mjs short).
const shortAddress = (value) => (value ? value.slice(0, 8) + '…' + value.slice(-6) : '—');

export function createChainBackend(site, { win = window } = {}) {
  const MODE = siteMode(site);
  if (!MODE) throw new Error('SITE_NOT_READY');
  const storage = win.localStorage;
  const social = 'https://' + site.host + '/';
  const writer = createTrialWriter({
    ethereum: win.ethereum, contracts: MODE.contracts, pendingKey: MODE.pendingKey, kinds: [...BBS_KINDS],
    readUrl: new URL(MODE.chainUrl, win.location.href).href, validatorUrl: MODE.validatorUrl.replace(/\/$/, '')
  });
  // 設定 → 送り役 on 42GRAM (same origin, same key).
  const choice = readChoice(storage, MODE.id);
  if (choice.kind === 'custom') writer.useValidator(choice.url);
  if (choice.kind === 'self') writer.useValidator(null);
  // CAW Deposit in a window on the board (2026-12-02): 42GRAM's own deposit box (caw-deposit.mjs),
  // so the chain, both contracts' code, the name's owner and the soft cap are checked the same way
  // right before each send. Withdraw stays on 42GRAM.
  const depositBox = writer.v4 ? createDepositBox({ ethereum: win.ethereum, writer, contracts: MODE.contracts }) : null;
  const canDeposit = Boolean(depositBox?.placed);
  const offerApp = () => shouldOfferMetamaskApp({ nav: win.navigator, loc: win.location, ethereum: win.ethereum });
  // When 「MetaMask アプリで開く」 does not open the app: the address to open in MetaMask's browser (on its own line).
  const byHand = () => '\n' + metamaskFallbackText(T, metamaskBrowserAddress(win.location));
  // LINE's own browser: the MetaMask link does not open the app from there, so 「ブラウザーで開く」 first.
  const inLine = () => isLineBrowser(win.navigator);
  const BOUND = BOUND_FORMATS.includes(MODE.contracts.anchorFormat);
  // Posting keys this browser keeps (42GRAM's 「この端末で投稿する」), by token id.
  const KEYS = Boolean(writer.delegating);
  let keyStore = KEYS ? openKeyStore({ indexedDB: win.indexedDB }) : null;
  const deviceKeys = new Map();
  async function loadKeys() {
    if (!KEYS) return;
    let list;
    try { list = await keyStore.all(); } catch { keyStore = openKeyStore({ indexedDB: null }); list = []; }
    deviceKeys.clear();
    const C = MODE.contracts;
    for (const record of list) {
      if (record.chainId === String(C.chainId) && same(record.anchor, C.anchor) && same(record.nft, C.nft)) deviceKeys.set(record.tokenId, record);
    }
  }
  let info = null, names = {}, profiles = {}, blocks = createBlocks({});
  // The Deposit of the CAW NAME in use (whole CAW, as text), read with the state; null when unknown.
  let balance = null;
  let status = () => {};
  // The Indexer's views (idgram-view, 2026-12-06): the board reads the topic list 50 at a time and
  // one topic whole (bbs.mjs says which: setView). An Indexer without views (404) is read whole.
  let viewsOn = Boolean(MODE.viewUrl);
  let viewParams = { view: 'board' };
  /** The CAW NAME whose ❤ / 👎 a view carries: the one in use, else the one this browser chose last. */
  function viewer() {
    if (info) return activeRef();
    let saved = null;
    try { saved = storage.getItem('idgram.local.account.v1:' + MODE.chainId + ':' + String(MODE.contracts?.nft || '').toLowerCase()); } catch { /* none */ }
    return MODE.contracts?.nft && /^\d{1,78}$/.test(saved || '')
      ? 'cawdbp:eip155:' + BigInt(MODE.chainId) + ':' + String(MODE.contracts.nft).toLowerCase() + ':' + BigInt(saved) : null;
  }
  function viewAddress(write) {
    const q = new URLSearchParams(viewParams);
    const ref = viewer();
    if (ref) q.set('viewer', ref);
    if (write?.accounts?.length) {
      q.set('write', write.accounts.join(','));
      if (write.events?.length) q.set('events', write.events.join(','));
    }
    return MODE.viewUrl + '?' + q;
  }

  async function readState(write = null) {
    let response, data;
    try {
      if (viewsOn) {
        response = await fetch(viewAddress(write), { cache: 'no-store' });
        if (response.status === 404) viewsOn = false; // an Indexer from before idgram-view
        else data = await response.json();
      }
      if (!viewsOn) {
        response = await fetch(MODE.stateUrl, { cache: 'no-store' });
        data = await response.json();
      }
    } catch { throw new Error(T('Indexer につながりません。少し待って、ページを開き直してください。')); }
    if (!response.ok || !stateMatches(MODE, data)) throw new Error(T('Indexer から記録を読めませんでした。'));
    info = data;
    const found = {};
    for (const [ref, name] of Object.entries(data.names || {})) if (typeof name === 'string' && /^[a-z0-9]{1,255}$/.test(name)) found[ref] = name;
    names = found;
    return data.snapshot;
  }
  /**
   * The Indexer brought to the newest block, then read: what an event is checked against. A view
   * also carries the history of the CAW NAME in use (and of the one a check is about) and the
   * events it waits for, at the same block (trial-writer.mjs want()).
   */
  async function synced(want = {}) {
    const result = await syncToHead(MODE.syncUrl, { steps: 12 });
    if (result !== 'ready') {
      throw new Error(result === 'behind' ? T('Indexer がまだチェーンを読み込んでいます。少し待って、もう一度お試しください。')
        : T('Indexer の同期を確認できません。送信せず、時間をおいてください。'));
    }
    if (!viewsOn || !info) return readState();
    const accounts = [...new Set([activeRef(), want?.token != null ? refOf(want.token) : null].filter(Boolean))];
    return readState(accounts.length ? { accounts, events: want?.events || [] } : null);
  }
  async function loadProfiles(snapshot) {
    // The writers, and this wallet's CAW NAMEs (for 「CAW NAME を切り替える」).
    const authors = [...new Set([...(snapshot.posts || []).map((p) => p.accountRef), ...owned().map((a) => a.ref)])]
      .filter((ref) => !Object.hasOwn(profiles, ref));
    if (!authors.length) return;
    try {
      const found = await fetchProfiles(MODE.profileService, authors);
      for (const ref of authors) profiles[ref] = found[ref] ? { name: found[ref].name || '' } : null;
    } catch { /* names and #numbers are shown instead */ }
  }
  async function loadBlocks() {
    try { blocks = createBlocks(await fetchBlockLists(MODE.profileService)); } catch { /* the lists read before */ }
  }

  // The CAW NAME in use: the one chosen on 42GRAM, if this wallet owns it; else the only one it owns.
  const accountStoreKey = () => 'idgram.local.account.v1:' + info.profile.chainId + ':' + String(info.profile.nftContract).toLowerCase();
  function owned() { return info && writer.account ? ownedAccounts(info.snapshot.transfers, writer.account) : []; }
  const savedToken = () => { try { return storage.getItem(accountStoreKey()); } catch { return null; } };
  const refOf = (tokenId) => 'cawdbp:eip155:' + BigInt(info.profile.chainId) + ':' + String(info.profile.nftContract).toLowerCase() + ':' + BigInt(tokenId);
  /** The CAW NAME chosen on 42GRAM, when this browser has a posting key for it that is live now (and a sender is chosen). */
  function keyedRef() {
    if (!KEYS || !info || writer.direct) return null;
    const saved = savedToken();
    const record = saved ? deviceKeys.get(saved) : null;
    if (!record) return null;
    const ref = refOf(saved);
    const entry = (info.snapshot.delegations || []).find((d) => d.accountRef === ref && same(d.key, record.address));
    return indexedStatus(entry, Math.floor(Date.now() / 1000)).state === 'live' ? ref : null;
  }
  function activeRef() {
    const mine = owned();
    const saved = savedToken();
    return (mine.find((a) => a.tokenId === saved) || null)?.ref || keyedRef() || (mine.length === 1 ? mine[0].ref : null);
  }
  const handle = (ref) => (names[ref] ? '@' + names[ref] : '#' + String(ref).split(':').at(-1));
  const pendingText = () => (writer.pending()
    ? T('前の記録の結果を確認するまで（送信待ち）、新しい記録は止めています。42GRAM の「前の送信結果を確認」で確かめてください。') : '');

  function account() {
    if (!info) return { ref: null, connected: false, canWrite: false, why: T('記録を読み込んでいます。') };
    const keyed = writer.account ? null : keyedRef();
    if (keyed) {
      const pending = pendingText();
      return { ref: keyed, connected: true, canWrite: !pending, why: pending, viaKey: true };
    }
    if (!writer.account) {
      return { ref: null, connected: false, canWrite: false, why: offerApp() && inLine() ? T('LINE の中のブラウザーでは書き込めません。「ブラウザーで開く」でスマホのブラウザー（Chrome・Safari）に移り、そこで「MetaMask アプリで開く」を押してください（読むだけなら、このままで使えます）。')
        : offerApp() ? T('スマホでは、MetaMask アプリの中で開くと書き込めます。「MetaMask アプリで開く」を押してください（読むだけなら、このままで使えます）。') + byHand()
        : T('書き込むには「ウォレットをつなぐ」を押してください。42GRAM と同じ CAW NAME で書き込みます。') };
    }
    const ref = activeRef();
    if (!ref) {
      const many = owned().length > 0;
      return { ref: null, connected: true, canWrite: false, needsName: !many, why: many
        ? T('このウォレットには CAW NAME が複数あります。「CAW NAME を切り替える」で、使う CAW NAME を選んでください。')
        : T('このウォレットは CAW NAME を持っていません。「CAW NAME をミントする」から作れます。') };
    }
    const pending = pendingText();
    return { ref, connected: true, canWrite: !pending, why: pending };
  }

  /** What is about to be recorded, for the confirmation before signing (as 42GRAM's eventSummary). */
  function summary(body, label, quoted, ref, kindLabel = null, { viaKey = false, keyNote = '' } = {}) {
    // The record is an ordinary post (post.create), as on 42GRAM; the board is only its place (space).
    kindLabel ||= body.kind === 'post.create' ? (body.replyTo ? T('投稿（42Channel のコメント）') : T('投稿（42Channel のトピック）')) : LABELS()[body.kind];
    const lines = [T('{handle} として「{kind}」を記録します。', { handle: handle(ref), kind: kindLabel })];
    if (label) lines.push(label);
    if (body.kind === 'post.create') lines.push('', T('記録する本文：'), body.text);
    // The place it is recorded in (docs/CAWDBP-EXTENSIONS.md): the board's, or none (42GRAM's timeline).
    if (body.kind === 'post.create' && body.space) lines.push(T('場所（space）：{space}（これも記録に入ります）', { space: body.space }));
    if (body.kind === 'post.create' && body.media?.length) lines.push(T('写真：{n}枚', { n: body.media.length }));
    if (body.target) {
      const id = hexlify(body.target);
      const post = (info.snapshot.posts || []).find((p) => same(p.postId, id));
      if (post) lines.push('', T('対象：{handle}「{text}」', { handle: handle(post.accountRef), text: clip(post.text || '') }));
    }
    if (body.kind === 'post.bad') lines.push('', T('👎 は 42Channel の操作です（caw.is にはありません）。相手には CAW は行きません。'));
    if (body.kind === 'post.delete') lines.push('', T('削除しても番号は残り、元の記録はチェーンに残ります（「削除しました」が足されるだけです）。'));
    if (quoted) {
      // The same words as 42GRAM's confirmation (main.mjs eventSummary).
      lines.push('', MODE.contracts.practiceToken === false ? T('支払う CAW（caw.is と同じ枚数）：') : T('支払う CAW（testCAW。caw.is と同じ枚数）：'), ...quoted.lines,
        T('いまの残高：{cawText} CAW', { cawText: cawText(quoted.balance) }));
    }
    lines.push('', MODE.chain?.testnet ? T('42 Chain Testnet に記録されます。記録はあとから消せません。') : T('42 Chain の本番チェーンに記録されます。記録はあとから消せません。'));
    if (viaKey) {
      lines.push(T('この端末の投稿用の鍵で署名して、送り役に渡します（MetaMask は開きません）。送信と 42 の手数料は送り役が受け持ちます。'),
        quoted?.keyNoCap ? T('この鍵の 1 日の上限：なし') : T('この鍵で今日使える残り：{left} CAW（この記録のあと）', { left: (quoted?.keyLeft ?? 0n).toLocaleString('en-US') }));
      return lines.join('\n');
    }
    if (keyNote) lines.push('', T('{keyNote} そのため、MetaMask で署名します。', { keyNote }));
    const SIGNS = BOUND ? T('「署名」2回（内容と、その封）') : T('「署名」');
    lines.push(writer.direct ? T('このあと MetaMask で{SIGNS}と「送信」の確認が出ます（自分で送る）。42 の手数料はあなたが払います。', { SIGNS })
      : T('このあと MetaMask で{SIGNS}の確認が出ます。送信と 42 の手数料は送り役が受け持ちます。', { SIGNS }));
    return lines.join('\n');
  }

  async function publish(buildBody, { label = '', check = null, aimedAt = null, kindLabel = null } = {}) {
    const me = account();
    if (!me.canWrite) throw new Error(me.why);
    status(T('チェーンと履歴を確かめています…'));
    const token = me.ref.split(':').at(-1);
    const prepare = async (key) => {
      const verified = await writer.verify(await synced(), token, { key });
      if (check) check(verified.snapshot);
      // Every record says it was written on 42Channel (client, docs/CAWDBP-EXTENSIONS.md); also the
      // 「42GRAM に投稿する」 post, which is a 42GRAM-timeline post written here.
      const body = withClient(buildBody({ createdAt: verified.block.timestamp, snapshot: verified.snapshot }), CLIENT_42CHANNEL);
      // 42GRAM blocks: no comment to, ❤ or 👎 of someone who blocks this CAW NAME.
      const target = aimedAt ? aimedAt(verified.snapshot, body) : null;
      if (target) {
        await loadBlocks();
        if (blocks.stops(me.ref, target)) throw new Error(BLOCKED_BY_TEXT(handle(target)));
      }
      // A posting key: also the kind within what it was given and today's CAW within its cap.
      const quoted = writer.v4 ? await writer.quote({ verified, body }) : null;
      return { verified, body, quoted };
    };
    // This browser's live posting key signs (no MetaMask); what it may not sign goes to MetaMask
    // when the connected wallet holds the name (as 42GRAM's publishMainnet).
    const record = keyedRef() === me.ref ? deviceKeys.get(token) : null;
    const walletHolds = owned().some((a) => a.ref === me.ref);
    let ready, keyNote = '';
    try { ready = await prepare(record ? { address: record.address, signer: signerOf(record) } : null); }
    catch (error) {
      if (!record || !walletHolds || !String(error.code || '').startsWith('DELEGATE_')) throw error;
      keyNote = error.message.replace(T('何も送信していません。'), '').trim();
      ready = await prepare(null);
    }
    const { verified, body, quoted } = ready;
    const viaKey = Boolean(verified.key);
    if (!win.confirm(summary(body, label, quoted, me.ref, kindLabel, { viaKey, keyNote }))) { status(T('記録をやめました。何も送信していません。')); return false; }
    status(viaKey ? T('この端末の鍵で署名しています…（MetaMask は開きません）')
      : (BOUND ? T('MetaMaskで署名を確認してください（2回出ます。1回目は内容、2回目はその封）。') : T('MetaMaskで署名を確認してください。')) +
        T('署名の画面には、内容ではなく計算された値が出ます。署名だけでは送信されません。'));
    const prepared = await writer.sign({ verified, body, quoted });
    const onStatus = (text) => status(text);
    const result = writer.direct
      ? await writer.sendDirect(prepared, { resync: synced, onStatus })
      : await writer.handOver(prepared, { resync: synced, onStatus });
    return result.commitment;
  }
  async function readBalance() {
    const ref = info ? activeRef() : null;
    if (!ref) { balance = null; return; }
    try {
      const wei = await new Contract(MODE.contracts.anchor, anchorV4Interface, writer.reader).balanceOf(MODE.contracts.nft, BigInt(ref.split(':').at(-1)));
      balance = cawText(wei);
    } catch { balance = null; }
  }
  /** The CAW NAME in use, for the Deposit window: its ref and token id. */
  function depositName() {
    const ref = writer.account && info ? activeRef() : null;
    if (!ref) throw new Error(T('先にウォレットをつなぎ、CAW NAME を選んでください。'));
    return { ref, tokenId: ref.split(':').at(-1) };
  }
  /** What the Deposit window shows: its words, and what the name and the wallet hold (as "12,345"). */
  async function depositInfo() {
    const { ref, tokenId } = depositName();
    const words = depositWords(MODE.contracts);
    const { name, wallet } = await depositBox.balances(tokenId);
    return { ref, lead: words.lead, walletLabel: words.walletLabel, name: cawText(name), wallet: wallet === null ? null : cawText(wallet) };
  }
  /**
   * Deposits `amount` (whole CAW as typed, "100,000") into the CAW NAME in use, from this wallet.
   * confirm(message) is asked before anything is sent (and first when over the soft cap), as on 42GRAM.
   * → { hash, amountText }, or null when not confirmed (nothing sent).
   */
  async function depositTo(amount, { onStatus = () => {}, confirm = () => false } = {}) {
    const whole = parseWholeCaw(amount);
    const { ref, tokenId } = depositName();
    const who = handle(ref);
    const amountText = whole.toLocaleString('en-US') + ' CAW';
    const result = await depositBox.deposit(tokenId, whole, {
      onStatus,
      confirmCap: (cap) => confirm(softCapWarningText(cap, { who, tokenWord: depositBox.tokenWord })),
      confirm: ({ approve }) => confirm(depositConfirmText({ contracts: MODE.contracts, who, amountText, approve }))
    });
    if (!result) return null;
    await readBalance();
    return { hash: result.hash, amountText };
  }
  const authorOf = (snapshot, id) => (snapshot.posts || []).find((p) => same(p.postId, id))?.accountRef || null;
  // 「チェーンの記録」 (2026-12-06, the owner): the transaction that recorded a topic or comment, on the
  // chain's explorer, as 42GRAM's 「チェーンの記録を見る」. From the Indexer's anchors (event commitment -> tx).
  const EXPLORER = MODE.chain?.explorer || (MODE.chainId === 421018 ? 'https://scan.infinitedrive.xyz' : null);
  const recordTxs = new WeakMap();
  function recordUrl(postId) {
    const snapshot = info?.snapshot;
    if (!EXPLORER || !snapshot) return null;
    let map = recordTxs.get(snapshot);
    if (!map) {
      map = new Map();
      for (const a of snapshot.anchors || []) {
        if (a?.eventCommitment && /^0x[0-9a-fA-F]{64}$/.test(a.txHash || '')) map.set(String(a.eventCommitment).toLowerCase(), a.txHash);
      }
      // A view has no anchors: each post carries its transaction.
      for (const p of snapshot.posts || []) {
        if (/^0x[0-9a-fA-F]{64}$/.test(p.txHash || '')) map.set(String(p.postId).toLowerCase(), p.txHash);
      }
      recordTxs.set(snapshot, map);
    }
    const tx = map.get(String(postId).toLowerCase());
    return tx ? EXPLORER + '/tx/' + tx : null;
  }

  return {
    host: site.host,
    /** Which part of the records the board shows now ({ view: 'board', limit, q } or { view: 'topic', t }). */
    setView(params) { viewParams = { ...params }; },
    /** True while the board reads views (a part of the records at a time). */
    views: () => viewsOn,
    // Links to the board are read for these addresses (the site's address now, and before).
    hosts: siteBoardHosts(site),
    // Our own sites: their addresses in comments open without asking (post-links.mjs, 2026-12-09).
    ownHosts: ownSiteHosts(),
    // 翻訳する: the site's translation server (docs/TRANSLATION.md), or none.
    translatorUrl: site.translator || null,
    // 不具合を報告: the site's report form (the testnet), linked from the footer; null: none.
    reportForm: MODE.reportForm || null,
    poll: 60,
    // ミントと Withdraw は 42GRAM の画面（同じ住所なので、選んだ CAW NAME はそのまま掲示板でも使われる）。
    recordUrl,
    links: { social, login: social + '#/login', mint: social + '#/mint', deposit: social, ...(KEYS ? { key: social + '#/key' } : {}) },
    /** CAW Deposit in a window on the board (Withdraw is 42GRAM's). null where the Deposit is not placed. */
    depositInfo: canDeposit ? depositInfo : null,
    deposit: canDeposit ? depositTo : null,
    set onStatus(fn) { status = typeof fn === 'function' ? fn : () => {}; },
    async load() {
      await loadKeys();
      const snapshot = await readState();
      await Promise.all([loadProfiles(snapshot), loadBlocks(), readBalance()]);
      return { snapshot, names: { ...names }, profiles: Object.fromEntries(Object.entries(profiles).filter(([, p]) => p)) };
    },
    account,
    /** 「CAW NAME を切り替える」: this wallet's CAW NAMEs (as 42GRAM's #/login lists them). */
    loginAccounts: () => {
      const active = activeRef();
      const mine = owned().map(({ ref, tokenId }) => ({ ref, tokenId: String(tokenId), active: ref === active }));
      // Also the CAW NAMEs this browser has a posting key for.
      const have = new Set(mine.map((a) => a.tokenId));
      const keyed = info ? [...deviceKeys.keys()].filter((tokenId) => !have.has(tokenId))
        .map((tokenId) => ({ ref: refOf(tokenId), tokenId, active: refOf(tokenId) === active })) : [];
      return [...mine, ...keyed];
    },
    /** Use this CAW NAME from now on: kept where 42GRAM keeps it, so 42GRAM uses it too (and the other way round). */
    async logInAs(tokenId) {
      if (!owned().some((a) => String(a.tokenId) === String(tokenId)) && !deviceKeys.has(String(tokenId))) throw new Error(T('このウォレットは、その CAW NAME を持っていません。'));
      try { storage.setItem(accountStoreKey(), String(tokenId)); }
      catch { throw new Error(T('このブラウザーは保存できないため、CAW NAME を切り替えられません。')); }
      await Promise.all([readBalance(), info ? loadProfiles(info.snapshot) : null]);
    },
    /** The CAW NAME was switched in another tab (42GRAM or the board): fn() once the Deposit is read again. */
    watchAccount(fn) {
      win.addEventListener('storage', async (event) => {
        if (event.key !== null && (!info || event.key !== accountStoreKey())) return;
        // A key made on 42GRAM's 「この端末で投稿する」 chooses its CAW NAME there too.
        await loadKeys();
        await readBalance();
        fn();
      });
    },
    async connect() {
      if (!win.ethereum) {
        throw new Error(offerApp() && inLine() ? T('LINE の中のブラウザーにはウォレットがありません。「ブラウザーで開く」でスマホのブラウザー（Chrome・Safari）に移り、そこで「MetaMask アプリで開く」を押してください。')
          : offerApp() ? T('スマホでは、MetaMask アプリの中で開くと書き込めます。「MetaMask アプリで開く」を押してください。') + byHand()
          : T('ウォレット（MetaMask など）が見つかりません。ブラウザーに入れてから、もう一度お試しください。'));
      }
      if (!(await writer.connect())) throw new Error(T('ウォレットにつなげませんでした。'));
      await Promise.all([readBalance(), info ? loadProfiles(info.snapshot) : null]);
    },
    /** 「MetaMask アプリで開く」 (or in LINE 「ブラウザーで開く」) on a phone browser with no wallet: { href, label }, else null. */
    walletApp: () => walletAppLink(T, { nav: win.navigator, loc: win.location, ethereum: win.ethereum }),
    /** 「42 Chain に切り替える」 (as 42GRAM's): adds 42 Chain to MetaMask when it is not there yet. */
    async switchChain() {
      if (!win.ethereum) throw new Error(T('ウォレット（MetaMask など）が見つかりません。'));
      const { added } = await selectInfiniteDrive(win.ethereum, { add: true, ...(MODE.chain ? { chain: MODE.chain } : {}) });
      if (MODE.chain?.testnet) {
        return added ? T('MetaMask に 42 Chain Testnet を追加して、42 Chain Testnet に切り替わりました。') : T('42 Chain Testnet に切り替わりました。');
      }
      return added ? T('MetaMask に 42 Chain を追加して、42 Chain に切り替わりました。') : T('42 Chain に切り替わりました。');
    },
    /** The words of the switch button: the testnet's own name there. */
    switchLabel: MODE.chain?.testnet ? T('42 Chain Testnet に切り替える') : null,
    /** The Deposit of the CAW NAME in use, as "12,345" (whole CAW), or null. */
    balanceText: () => balance,
    async restore() { try { return Boolean(await writer.restore()); } catch { return false; } },
    /**
     * MetaMask changed its account or its network (as 42GRAM's main.mjs): the old connection is
     * dropped, one the wallet still allows for this site on 42 Chain is picked up again without
     * asking, and fn({ text, kind }) says what happened. The same account or chain is ignored
     * (MetaMask also sends these around its own windows). Ownership is checked again before every
     * signature anyway.
     */
    watchWallet(fn) {
      const ethereum = win.ethereum;
      if (typeof ethereum?.on !== 'function') return;
      const again = async (said, lost) => {
        writer.forget();
        let back = null;
        try { back = await writer.restore(); } catch { /* not picked up */ }
        await readBalance();
        fn(back ? { text: said(back), kind: 'ok' } : { text: lost, kind: '' });
      };
      ethereum.on('accountsChanged', (accounts) => {
        const next = Array.isArray(accounts) ? accounts[0] : null;
        if (writer.account && next && same(next, writer.account)) return;
        again((account) => T('ウォレットが {short} に切り替わりました。', { short: shortAddress(account) }),
          T('ウォレットが切り替わりました。再接続して所有権を確認してください。'));
      });
      ethereum.on('chainChanged', (chainId) => {
        try { if (writer.account && BigInt(chainId) === BigInt(MODE.chainId)) return; } catch { /* unreadable: a change */ }
        again(() => T('42 Chain に切り替わりました。'), T('ウォレットのネットワークが変わりました。42 Chainを選んで、つなぎ直してください。'));
      });
    },
    /** 「前の送信結果を確認」 (as 42GRAM's): what became of the waiting send; the stop is lifted once it is settled. Nothing is sent. */
    async checkPending() {
      return pendingMessage(await writer.checkPending({ resync: synced }));
    },
    hides(ref) { const me = activeRef(); return Boolean(me && ref && (blocks.blocks(me, ref) || blocks.blocks(ref, me))); },
    async createPost({ text, replyTo = null, media = [], check = null, label = '' }) {
      // A photo the server let go of meanwhile (another post with it was deleted) would show nowhere.
      const missing = media.length ? await missingImages(MODE.profileService, media.map((m) => m.cid)) : [];
      if (missing.length) throw new Error(T('写真のうち {n} 枚が保存先にありません。×で外してから、もう一度選んでください。', { n: missing.length }));
      const photos = media.map(({ cid, mime, sizeBytes }) => ({ cid, mime, sizeBytes }));
      // Topics and comments are recorded in the board's place (space 42gram.bbs).
      return publish(({ createdAt }) => createBody('post.create', { text, replyTo, media: photos, createdAt, space: BBS_SPACE }),
        { label, check, aimedAt: (snapshot, body) => (body.replyTo ? authorOf(snapshot, hexlify(body.replyTo)) : null) });
    },
    /** A picked / dropped / pasted photo, stored by 42GRAM's photo server: { cid, mime, sizeBytes, src }.
     *  None where the site has no photo server (the post boxes then have no photo button). */
    // No pictures on a site that takes no uploads (the testnet: uploads false).
    addImage: MODE.profileService && MODE.uploads !== false ? async (file) => {
      const photo = await uploadImage(MODE.profileService, file);
      return { ...photo, src: mediaUrl(MODE.profileService, photo.cid) };
    } : null,
    imageSrc: (cid) => (MODE.profileService ? mediaUrl(MODE.profileService, cid) : null),
    async vote(kind, postId) {
      const done = await publish(({ createdAt, snapshot }) => {
        // Checked again against the synced snapshot, so the event stays valid.
        const votes = summarizeVotes(snapshot, activeRef());
        const post = (snapshot.posts || []).find((p) => same(p.postId, postId));
        if ((kind === 'post.like' || kind === 'post.bad') && (!post || post.deleted)) throw new Error(T('対象のコメントが見つからないか、削除されています。'));
        if (kind === 'post.like' && votes.liked(postId)) throw new Error(T('すでに ❤ しています。'));
        if (kind === 'post.unlike' && !votes.liked(postId)) throw new Error(T('❤ していません。'));
        if (kind === 'post.bad' && !votes.bads) throw new Error(T('この Indexer はまだ 👎 に対応していません。何も送信していません。'));
        if (kind === 'post.bad' && votes.badded(postId)) throw new Error(T('すでに 👎 しています。'));
        if (kind === 'post.unbad' && !votes.badded(postId)) throw new Error(T('👎 していません。'));
        return createBody(kind, { target: postId, createdAt });
      }, { aimedAt: (snapshot, body) => (['post.like', 'post.bad'].includes(body.kind) ? authorOf(snapshot, hexlify(body.target)) : null) });
      return done;
    },
    async remove(postId) {
      const post = (info?.snapshot.posts || []).find((p) => same(p.postId, postId));
      const photos = photosOf(post).map((m) => m.cid);
      const done = await publish(({ createdAt, snapshot }) => {
        const post = (snapshot.posts || []).find((p) => same(p.postId, postId));
        if (!post || post.deleted) throw new Error(T('対象の書き込みが見つからないか、もう削除されています。'));
        if (post.accountRef !== activeRef()) throw new Error(T('削除できるのは、いま使っている CAW NAME の書き込みだけです。'));
        return createBody('post.delete', { target: postId, createdAt });
      });
      // As 42GRAM's 削除宣言: the photo server removes a photo only when no live post shows it.
      if (done && photos.length && MODE.releasePhotos) releaseImages(MODE.profileService, photos).catch(() => {});
      return done;
    },
    /** 「42GRAM に投稿する」: a normal post (no replyTo), shown on 42GRAM's timeline. */
    async share(text, media = []) {
      const problem = shareProblem(text);
      if (problem) throw new Error(problem);
      const photos = media.map(({ cid, mime, sizeBytes }) => ({ cid, mime, sizeBytes }));
      return publish(({ createdAt }) => createBody('post.create', { text, replyTo: null, media: photos, createdAt }),
        { kindLabel: T('42GRAM への投稿'), label: T('42GRAM のタイムラインに出る、ふつうの投稿です。') });
    },
    shareNote: () => (account().viaKey
      ? T('42GRAM のふつうの投稿として記録されます。投稿と同じく 5,000 CAW と送り役へのチップが Deposit から引かれ、この端末の鍵で署名します（MetaMask は開きません）。「閉じる」を押せば何も送りません。')
      : T('42GRAM のふつうの投稿として記録されます。投稿と同じく 5,000 CAW と送り役へのチップが Deposit から引かれ、MetaMask で署名します。「閉じる」を押せば何も送りません。')),
    writeNote(kind) {
      if (kind !== 'post.create') return '';
      return T('書き込みのたびに、caw.is と同じ 5,000 CAW と送り役へのチップが、この CAW NAME に Deposit した CAW から引かれます。記録はあとから消せません。');
    },
    notices: () => (MODE.contracts.practiceToken === false ? []
      : MODE.chain?.testnet ? [T('テストネット（価値なし）の掲示板です。42 Chain Testnet の testCAW を使います。この掲示板では写真を上げられません。')]
      : [T('通し稽古（testCAW）の掲示板です。本物の CAW は使いません。')]),
    pendingNote: pendingText
  };
}
