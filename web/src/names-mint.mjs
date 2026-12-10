// SPDX-License-Identifier: AGPL-3.0-or-later
// Minting a CAW NAME from the IDGRAM screen on Infinite Drive, for both kinds
// of names contract the screen knows (`contracts.namesVersion`):
//   1  CawNames (the CAW NAME TEST trial): 1-32 characters, open from the start.
//   2  CawNamesV2 (production, and the CAW NAME TEST V2 trial): 1-255
//      characters as on caw.is; minting opens only once every QL1 name on the
//      delivery list has been delivered (mintOpen()).
// The price is paid by burning the contract's token: real CAW in production,
// testCAW (tCAW, no value) in the trials (`contracts.practiceToken`; only the
// wallet that placed testCAW can make more of it, with makeToken()).
// Up to three transactions, each confirmed by the owner in their own wallet:
// making testCAW (trials only), allowing the names contract to use the token,
// and the mint, which burns it. Nothing here holds a key or sends on its own.
//
// Reads go through this PC's server like trial-writer.mjs (`writer.reader`);
// the wallet is used to check it is on Infinite Drive and to send. Before each
// transaction the chain, the wallet and the code of both contracts are
// checked. A transaction whose result does not come back stops new sends
// (posts too) until checkPending() reads from the chain what happened to it.
import { Contract, keccak256 } from 'ethers';
import { attemptVerdict } from './names-trial-core.mjs';
import { NAME_MAX, NAME_MAX_V2, nameProblem } from './caw-names.mjs';
import { UNAUTHORIZED, isRejection, isUnauthorized } from './trial-writer.mjs';
import { T } from './i18n/index.mjs';

const namesAbi = [
  'function caw() view returns (address)',
  'function isAvailable(string name) view returns (bool)',
  'function priceOf(uint256 length) view returns (uint256)',
  'function idOf(string name) view returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function mint(string name) returns (uint256)',
  // CawNamesV2 only: minting opens once the delivery list is done.
  'function mintOpen() view returns (bool)',
  'function airdropped() view returns (uint256)',
  'function airdropTotal() view returns (uint256)',
  'event NameMinted(uint256 indexed tokenId, address indexed owner, string name, uint256 burnedCaw)'
];
const tokenAbi = [
  'function minter() view returns (address)',
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 value) returns (bool)',
  'function mint(address to, uint256 amount)'
];
const KINDS = ['fund', 'approve', 'mint'];
export const MINT_STOPPED = '前の送信の結果を確認するまで、新しい送信は止めています。「前の送信結果を確認」を押してください。';
const LOST = '送信の結果を確認できませんでした。もう一度送信せず、少し待ってから「前の送信結果を確認」を押してください。';
export const NO_FEE = '手数料の 42 が足りません。このウォレットに 42 を少し送ってから、もう一度押してください（まだ何も送信していません）。';
export const NOT_PLACED = '本番の CAW NAME のコントラクトはまだ置かれていません。置いたあとで使えるようになります。';
// English for the four above (the Japanese stay exported as they are; the screen picks one when it says it).
/** What the wallet said when it gave no clear answer, short and as plain text, for the screen. */
export function walletSaid(error) {
  const text = [error?.info?.error?.message, error?.error?.message, error?.shortMessage, error?.message]
    .find((x) => typeof x === 'string' && x.trim());
  if (!text) return '';
  const plain = text.replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  return T('（MetaMask の答え：') + (plain.length > 160 ? plain.slice(0, 160) + '…' : plain) + T('）');
}
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const assert = (x, message) => { if (!x) throw new Error(message); };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The longest name the contract allows: 32 (CawNames) or 255 (CawNamesV2). */
export const maxNameLength = (C) => (C?.namesVersion === 2 ? NAME_MAX_V2 : NAME_MAX);
/** What the price is paid in, for the screen: "testCAW" in the trials, "CAW" in production. */
export const tokenWord = (C) => (C?.practiceToken === false ? 'CAW' : 'testCAW');
/** True once the owner has placed the contracts and their addresses and code hashes are written in. */
export const contractsPlaced = (C) => Boolean(C && [C.nft, C.token].every((a) => /^0x[0-9a-fA-F]{40}$/.test(a || '')) &&
  [C.nftCodeHash, C.tokenCodeHash].every((h) => /^0x[0-9a-fA-F]{64}$/.test(h || '')));

/**
 * writer: the page's writer (createTrialWriter), for the connected wallet, its
 * signer and the reader. contracts: NAMES_TRIAL, NAMES_V4 or PRODUCTION (nft,
 * token and their code hashes, namesVersion, practiceToken). pendingKey: where
 * a send with an unknown result is kept.
 */
export function createNamesMinter({ ethereum, writer, contracts: C, pendingKey, storage = globalThis.localStorage, now = () => Date.now() }) {
  const reader = writer.reader;
  const placed = contractsPlaced(C);
  const v2 = C.namesVersion === 2, practice = C.practiceToken !== false, word = tokenWord(C), max = maxNameLength(C);
  const names = placed ? new Contract(C.nft, namesAbi, reader) : null, token = placed ? new Contract(C.token, tokenAbi, reader) : null;
  const ready = () => assert(placed, T(NOT_PLACED));
  const goodName = (name) => typeof name === 'string' && nameProblem(name, max) === null;
  const badName = () => T('CAW NAME は小文字の英字（a〜z）と数字（0〜9）で、{max}文字までです。', { max });

  function pending() {
    const raw = storage.getItem(pendingKey);
    if (!raw) return null;
    try { const value = JSON.parse(raw); return value && typeof value === 'object' ? value : { broken: true }; }
    catch { return { broken: true }; }
  }
  const keep = (value) => storage.setItem(pendingKey, JSON.stringify(value));
  const release = () => storage.removeItem(pendingKey);
  const stopped = () => Boolean(pending() || writer.pending());

  /** The wallet is on Infinite Drive with the connected account, and both contracts are the trial's. Reads only. */
  async function check() {
    ready();
    const account = writer.account;
    assert(account && writer.signer && writer.provider, T('先にウォレットをつないでください。'));
    assert(ethereum, T('MetaMaskが見つかりません。'));
    assert(BigInt(await ethereum.request({ method: 'eth_chainId' })) === C.chainId, T('MetaMaskを42 Chainに切り替えてください。'));
    const accounts = await ethereum.request({ method: 'eth_accounts' });
    assert(accounts.length && same(accounts[0], account), T('ウォレットが変わりました。つなぎ直してください。'));
    const [walletGenesis, readerGenesis] = await Promise.all([
      writer.provider.send('eth_getBlockByNumber', ['0x0', false]), reader.send('eth_getBlockByNumber', ['0x0', false])]);
    assert(same(walletGenesis?.hash, C.genesis), T('MetaMaskの接続先のチェーンが 42 Chain と一致しません。'));
    assert(same(readerGenesis?.hash, C.genesis), T('このパソコンの読み取り先のチェーンが 42 Chain と一致しません。'));
    const [nftCode, tokenCode, burned] = await Promise.all([reader.getCode(C.nft), reader.getCode(C.token), names.caw()]);
    assert(same(keccak256(nftCode), C.nftCodeHash) && same(keccak256(tokenCode), C.tokenCodeHash) && same(burned, C.token),
      T('コントラクトを確認できません。'));
    return account;
  }

  /** Waits (up to 3 minutes) for the receipt, reading through this PC's server. */
  async function receiptOf(hash) {
    for (const end = now() + 180000; now() < end; await sleep(2000)) {
      const receipt = await reader.getTransactionReceipt(hash).catch(() => null);
      if (receipt) return receipt;
    }
    return null;
  }

  /** One transaction: estimated, sent by the wallet, followed to its receipt. */
  async function send(kind, request, extra, onStatus) {
    assert(!stopped(), T(MINT_STOPPED));
    const account = await check();
    // A transaction that cannot succeed stops here, before anything is kept or sent.
    const gas = await reader.estimateGas({ ...request, from: account });
    // The 42 balance is asked of the wallet: the reading server passes on only
    // reads of the contracts (chain-reads.mjs), not balances of 42.
    const [nonce, block, fees, coins] = await Promise.all([reader.getTransactionCount(account, 'pending'), reader.getBlock('latest'),
      reader.getFeeData(), writer.provider.getBalance(account)]);
    assert(block && Number.isSafeInteger(block.timestamp), T('最新ブロックを確認できません。'));
    // The wallet cannot send without 42 for the fee; say so plainly here, before
    // anything is kept, instead of a wallet error that looks like a lost send.
    const perGas = fees?.gasPrice ?? fees?.maxFeePerGas ?? 0n;
    const gasLimit = gas * 12n / 10n;
    assert(coins > 0n && coins >= gasLimit * perGas, T(NO_FEE));
    onStatus(T('MetaMaskで送信先と手数料を確認してください。高リスクの警告が出たら、拒否してください。'), null);
    // Kept before asking the wallet: a lost answer may still mean it sent.
    const lock = { kind, account, nonce, at: block.timestamp, hash: null, ...extra };
    keep(lock);
    let hash;
    try { hash = await writer.signer.sendUncheckedTransaction({ ...request, gasLimit }); }
    catch (error) {
      if (isRejection(error)) { release(); throw new Error(T('MetaMaskで拒否されました。送信していません。')); }
      if (isUnauthorized(error)) { release(); throw new Error(UNAUTHORIZED); }
      // Kept with the stop, so the notice can still show it after the screen changes.
      const said = walletSaid(error);
      if (said) { lock.said = said; keep(lock); }
      throw new Error(T(LOST) + said);
    }
    lock.hash = hash; keep(lock);
    onStatus(T('取引を送信しました。再送せず、チェーンへの記録を待っています…'), hash);
    const receipt = await receiptOf(hash);
    if (!receipt) throw new Error(T(LOST));
    release();
    if (receipt.status !== 1) throw new Error(T('取引はチェーン上で失敗し、何も変わっていません（手数料はかかっています）。'));
    return receipt;
  }

  /** Whether the connected wallet placed testCAW (and so can make more). Never for real CAW. Reads only. */
  async function canMakeToken() {
    if (!placed || !practice || !writer.account) return false;
    return same(await token.minter(), writer.account);
  }

  /**
   * Whether names can be minted now: CawNamesV2 opens minting once every
   * listed name has been delivered. Returns { open, delivered, total } (the
   * counts as bigints, null for CawNames, which is open from the start). Reads only.
   */
  async function openState() {
    ready();
    if (!v2) return { open: true, delivered: null, total: null };
    const [open, delivered, total] = await Promise.all([names.mintOpen(), names.airdropped(), names.airdropTotal()]);
    return { open, delivered, total };
  }
  const closedText = ({ delivered, total }) => T('いまは QL1 の CAW NAME を配っている途中です（{Number} / {Number2} 個）。配り終わると、ミントできるようになります。', { Number: Number(delivered).toLocaleString('en-US'), Number2: Number(total).toLocaleString('en-US') });

  /**
   * Makes the testCAW still missing to mint `name` (testCAW's own wallet only).
   * confirm({ amount, price }) is asked before anything is sent; returns null
   * when it says no, { amount: 0n } when nothing is missing.
   */
  async function makeToken(name, { confirm, onStatus = () => {} }) {
    ready();
    assert(practice, T('CAW はこの画面では作れません。'));
    assert(goodName(name), badName());
    assert(!stopped(), T(MINT_STOPPED));
    onStatus(T('チェーンを確かめています…'), null);
    const account = await check();
    assert(same(await token.minter(), account), T('このウォレットは testCAW を作れません。testCAW を置いたウォレットでつないでください。'));
    const [price, have] = await Promise.all([names.priceOf(name.length), token.balanceOf(account)]);
    if (have >= price) return { amount: 0n };
    const amount = price - have;
    if (!confirm({ amount, price })) return null;
    await send('fund', { to: C.token, data: token.interface.encodeFunctionData('mint', [account, amount]) }, { want: String(price) }, onStatus);
    return { amount };
  }

  /**
   * Mints `name` for the connected wallet: the use permission when it is not
   * there yet, then the mint. confirm({ price, approve }) is asked before
   * anything is sent; returns null when it says no, else { tokenId }.
   */
  async function mint(name, { confirm, onStatus = () => {} }) {
    ready();
    assert(goodName(name), badName());
    assert(!stopped(), T(MINT_STOPPED));
    onStatus(T('チェーンを確かめています…'), null);
    const account = await check();
    const opening = await openState();
    assert(opening.open, closedText(opening));
    const [price, free, have, allowed] = await Promise.all([
      names.priceOf(name.length), names.isAvailable(name), token.balanceOf(account), token.allowance(account, C.nft)]);
    assert(free, T('@{name} はもう使われています。', { name }));
    assert(have >= price, T('{word} が足りません。', { word }));
    const approve = allowed < price;
    if (!confirm({ price, approve })) return null;
    const step = (n) => (text, hash) => onStatus((approve ? n + '/2 ' : '') + text, hash);
    if (approve) {
      await send('approve', { to: C.token, data: token.interface.encodeFunctionData('approve', [C.nft, price]) }, { want: String(price) }, step(1));
    }
    // Read again just before the mint: the name may have been taken meanwhile.
    assert(await names.isAvailable(name), T('@{name} はもう使われています。', { name }));
    const receipt = await send('mint', { to: C.nft, data: names.interface.encodeFunctionData('mint', [name]) }, { name }, step(2));
    const minted = receipt.logs.filter((log) => same(log.address, C.nft))
      .map((log) => { try { return names.interface.parseLog(log); } catch { return null; } })
      .find((parsed) => parsed?.name === 'NameMinted');
    const tokenId = minted ? minted.args.tokenId : await names.idOf(name);
    assert(tokenId > 0n && same(await names.ownerOf(tokenId), account),
      T('ミントは記録されましたが、結果をまだ読み取れません。もう一度ミントせず、少し待ってから「更新」を押してください。'));
    return { tokenId: tokenId.toString() };
  }

  /** Whether the chain already shows what a kept send was for. */
  async function isDone(lock) {
    if (lock.kind === 'fund') return (await token.balanceOf(lock.account)) >= BigInt(lock.want);
    if (lock.kind === 'approve') return (await token.allowance(lock.account, C.nft)) >= BigInt(lock.want);
    const id = await names.idOf(lock.name);
    return id !== 0n && same(await names.ownerOf(id), lock.account);
  }

  /**
   * After a send whose result is unknown: reads the chain and lifts the stop
   * only when the outcome is certain. Sends nothing.
   * Returns { verdict ('none' | 'done' | 'failed' | 'retry' | 'wait'), kind, name }.
   */
  async function checkPending() {
    const lock = pending();
    if (!lock) return { verdict: 'none' };
    ready();
    assert(!lock.broken && KINDS.includes(lock.kind) && /^0x[0-9a-f]{40}$/i.test(lock.account || '') &&
      Number.isSafeInteger(lock.nonce) && Number.isSafeInteger(lock.at) &&
      (lock.hash === null || /^0x[0-9a-f]{64}$/i.test(lock.hash || '')) &&
      (lock.kind === 'mint' ? goodName(lock.name) : /^\d{1,78}$/.test(lock.want || '')), T('前の送信の記録を読み取れません。'));
    const receipt = lock.hash ? await reader.getTransactionReceipt(lock.hash) : null;
    const known = !receipt && lock.hash ? Boolean(await reader.getTransaction(lock.hash)) : false;
    const [latestNonce, pendingNonce, block, done] = await Promise.all([
      reader.getTransactionCount(lock.account, 'latest'), reader.getTransactionCount(lock.account, 'pending'),
      reader.getBlock('latest'), isDone(lock)]);
    const verdict = attemptVerdict({ attempt: lock, done: done || receipt?.status === 1,
      receipt: receipt && { status: receipt.status }, known, latestNonce, pendingNonce, now: block.timestamp });
    if (verdict !== 'wait') release();
    return { verdict, kind: lock.kind, name: lock.name || null, token: word };
  }

  return {
    placed, maxLength: max, tokenWord: word, practice,
    pending, canMakeToken, makeToken, mint, checkPending, openState,
    balanceOf: async (account) => { ready(); return token.balanceOf(account); },
    availability: async (name) => { ready(); return (await names.isAvailable(name)) ? 'free' : 'taken'; }
  };
}

/** Plain words for what checkPending found. */
export function mintPendingMessage({ verdict, kind, name, token = 'testCAW' }) {
  const DONE_WORDS = { fund: T('{token} を作る取引', { token }), approve: T('{token} の使用許可', { token }) };
  if (verdict === 'none') return { ok: true, text: T('結果を確認していない送信はありません。') };
  if (verdict === 'wait') return { ok: false, text: T('前の送信の結果はまだ確定していません。数分待って、もう一度「前の送信結果を確認」を押してください。再送しないでください。') };
  if (verdict === 'done') return { ok: true, done: true,
    text: T('{what}は、チェーンに記録されていました。停止を解除しました。', { what: kind === 'mint' ? T('@{name} のミント', { name }) : DONE_WORDS[kind] }) };
  if (verdict === 'failed') return { ok: true, text: T('前の取引はチェーン上で失敗しており、何も変わっていません（手数料はかかっています）。停止を解除しました。') };
  return { ok: true, text: T('前の送信はチェーンに届いていませんでした。停止を解除しました。') };
}
