// SPDX-License-Identifier: AGPL-3.0-or-later
// CAW Deposit (Anchor V4): put CAW into a name, read what it holds, take it
// out. testCAW (no value) in the trials, real CAW in production
// (`contracts.practiceToken`). Every send is the owner's own, in MetaMask.
// Before each send the chain, both contracts' code and the amounts are
// checked; nothing is retried.
import { Contract, keccak256 } from 'ethers';
import { isBoundFormat } from '../../shared/bound-envelope.mjs';
import { anchorV4BoundInterface, anchorV4Interface } from './anchor-v3.mjs';
import { UNAUTHORIZED, isRejection, isUnauthorized } from './trial-writer.mjs';
import { contractsPlaced, tokenWord } from './names-mint.mjs';
import { ONE, cawText } from './caw-amount.mjs';
import { depositCapCheck } from './deposit-guard.mjs';
import { T } from './i18n/index.mjs';

export { cawText };
const tokenAbi = [
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)'
];
// The testnet's testCAW (TestCAWFaucet, src/trial/TestCAWFaucet.sol): anyone claims once a day.
const faucetAbi = [
  'function claim()',
  'function nextClaimAt(address) view returns (uint256)',
  'function CLAIM_AMOUNT() view returns (uint256)'
];
/** "3 時間 5 分" until a claim can be made again (seconds; at least 1 minute). */
export function waitText(seconds) {
  const minutes = Math.max(1, Math.ceil(Number(seconds) / 60));
  const hours = Math.floor(minutes / 60);
  return hours ? T('{h} 時間 {m} 分', { h: hours, m: minutes % 60 }) : T('{m} 分', { m: minutes });
}
const nftAbi = ['function ownerOf(uint256) view returns (address)'];
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const check = (condition, message) => { if (!condition) throw new Error(message); };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Whole CAW from a number typed on the screen ("12,500" → 12500n). */
export function parseWholeCaw(text) {
  const clean = String(text ?? '').replace(/[,\s]/g, '');
  check(/^[1-9]\d{0,14}$/.test(clean), T('CAW の枚数は 1 以上の整数で入力してください（例：100000）。'));
  return BigInt(clean);
}
/** Whole CAW, cut down (what can be taken out in whole CAW). For showing a balance, use cawText. */
export const wholeOf = (wei) => BigInt(wei) / ONE;
export const DEPOSIT_UNREADABLE = T('Deposit の残高を読み取れませんでした。目安（ソフト上限）を確かめられないので、Deposit をやめました。何も送信していません。少し待ってから、もう一度お試しください。');
export const DEPOSIT_NOT_OWNER = T('Deposit できるのは、あなたのウォレットが持っている CAW NAME にだけです。この CAW NAME の持ち主が、あなたのウォレットではなくなっています。何も送信していません。');

export const DEPOSIT_NOT_PLACED = T('本番の Deposit（Anchor V4）はまだ置かれていません。置いたあとで使えるようになります。');
/** True once the names contract, the token and Anchor V4 are written in with their code hashes. */
export const depositPlaced = (C) => contractsPlaced(C) && /^0x[0-9a-fA-F]{40}$/.test(C.anchor || '') && /^0x[0-9a-fA-F]{64}$/.test(C.anchorCodeHash || '');

/** The words of the deposit box: { lead, walletLabel }. */
export function depositWords(C) {
  if (C?.practiceToken === false) {
    return {
      lead: T('この CAW NAME に Deposit した CAW から、投稿・いいね・ReCAW・フォローのたびに caw.is と同じ枚数と、送り役へのチップが引かれます。引かれた CAW は戻りません。残りは、CAW NAME の持ち主がいつでも Withdraw できます。'),
      walletLabel: T('ウォレットの CAW')
    };
  }
  return {
    lead: T('この CAW NAME に Deposit した testCAW から、投稿・いいね・ReCAW・フォローのたびに caw.is と同じ枚数と、送り役へのチップが引かれます。testCAW は価値のない試験用です。'),
    walletLabel: T('ウォレットの testCAW')
  };
}

/** The question asked before Deposit. who: "@belle"; amountText: "100,000 CAW". */
export function depositConfirmText({ contracts: C, who, amountText, approve }) {
  return T('{who} に {amountText} を Deposit します。', { who, amountText }) + '\n\n' +
    T('・投稿・いいね・ReCAW・フォローのたびに、ここから決まった枚数が引かれます（caw.is と同じ枚数）。') + '\n' +
    T('・引かれた分は戻りません。残りは、CAW NAME の持ち主がいつでも Withdraw できます。') + '\n' +
    (C?.practiceToken === false ? T('・本物の CAW です。') : T('・この画面の CAW は、価値のない試験用の testCAW です。')) + '\n\n' +
    (approve ? T('このあと MetaMask の確認が2回出ます。\n1回目：CAW を使ってよいという許可（この枚数だけ）\n2回目：Deposit')
      : T('このあと MetaMask の確認が1回出ます（Deposit）。'));
}

/** The question asked before Withdraw. all: everything, including less than 1 CAW. */
export const withdrawConfirmText = ({ who, amountText, all = false }) =>
  (all ? T('{who} に Deposit した CAW を全部（{amountText}、1 CAW 未満の端数も含む）Withdraw して、あなたのウォレットに戻します。', { who, amountText })
    : T('{who} に Deposit した CAW から {amountText} を Withdraw して、あなたのウォレットに戻します。', { who, amountText })) +
  '\n\n' + T('このあと MetaMask の確認が1回出ます。');

/**
 * writer: trial-writer.mjs (its wallet, signer and reader); contracts: NAMES_V4
 * or PRODUCTION. deposit()/withdraw() resolve with { hash } when the chain
 * shows the send.
 */
export function createDepositBox({ ethereum, writer, contracts: C, now = () => Date.now() }) {
  const reader = writer.reader;
  const placed = depositPlaced(C);
  const word = tokenWord(C);
  // Anchor V4 Bound (production, bound-v1) also has withdrawAll; deposit, withdraw and the reads are the same.
  const bound = isBoundFormat(C.anchorVersion, C.anchorFormat ?? null);
  const iface = bound ? anchorV4BoundInterface : anchorV4Interface;
  const reads = ['function totalCaw() view returns (uint256)', ...(bound ? ['function balanceRawOf(address,uint256) view returns (uint256)'] : [])];
  const anchor = placed ? new Contract(C.anchor, [...iface.fragments, ...reads], reader) : null;
  const token = placed ? new Contract(C.token, tokenAbi, reader) : null;
  const names = placed ? new Contract(C.nft, nftAbi, reader) : null;
  const usable = () => check(placed, DEPOSIT_NOT_PLACED);
  /** The connected wallet holds this name now (read again before every send: audit 12-A). */
  const ownsName = async (tokenId) => same(await names.ownerOf(BigInt(tokenId)).catch(() => null), writer.account);

  /** What a name holds, and (with a wallet) what the wallet holds, in wei. */
  async function balances(tokenId) {
    usable();
    const [name, wallet] = await Promise.all([
      anchor.balanceOf(C.nft, BigInt(tokenId)),
      writer.account ? token.balanceOf(writer.account) : null
    ]);
    return { name, wallet };
  }

  /** What the connected wallet holds (wei), or null without a wallet; also before it has a CAW NAME. */
  async function walletBalance() {
    usable();
    return writer.account ? token.balanceOf(writer.account) : null;
  }

  async function ready() {
    usable();
    check(writer.signer && writer.account, T('先にウォレットをつないでください。'));
    check(BigInt(await ethereum.request({ method: 'eth_chainId' })) === BigInt(C.chainId), T('MetaMaskを42 Chainに切り替えてください。'));
    const [selected] = await ethereum.request({ method: 'eth_accounts' });
    check(same(selected, writer.account), T('MetaMask で選んでいるアカウントが、つないだウォレットと違います。つなぎ直してください。'));
    const [anchorCode, tokenCode] = await Promise.all([reader.getCode(C.anchor), reader.getCode(C.token)]);
    check(same(keccak256(anchorCode), C.anchorCodeHash) && same(keccak256(tokenCode), C.tokenCodeHash), T('コントラクトを確認できません。'));
    check(same(await anchor.token(), C.token), T('Deposit のトークンが {word} ではありません。', { word }));
  }

  /** Sends one transaction from the owner's wallet and waits for its receipt (up to 3 minutes). */
  async function sendOne(request, onStatus, what) {
    request.gasLimit = (await reader.estimateGas({ ...request, from: writer.account })) * 12n / 10n;
    onStatus(T('MetaMaskで「{what}」の送信先と手数料を確認してください。高リスクの警告が出たら、拒否してください。', { what }));
    let hash;
    try { hash = await writer.signer.sendUncheckedTransaction(request); }
    catch (error) {
      if (isRejection(error)) throw new Error(T('MetaMaskで拒否されました。送信していません。'));
      if (isUnauthorized(error)) throw new Error(UNAUTHORIZED);
      throw error;
    }
    onStatus(T('「{what}」を送信しました。チェーンへの記録を待っています…', { what }), hash);
    for (const end = now() + 180000; now() < end; await sleep(2000)) {
      const receipt = await reader.getTransactionReceipt(hash).catch(() => null);
      if (!receipt) continue;
      check(Number(receipt.status) === 1, T('「{what}」はチェーン上で失敗しました（手数料はかかっています）。', { what }));
      return hash;
    }
    throw new Error(T('「{what}」の結果をまだ確認できません（取引 {x}…）。二重に送らないよう、もう一度押す前に、少し待って Deposit の残高を確かめてください。', { what, x: hash.slice(0, 10) }));
  }

  /**
   * The soft-cap check (deposit-guard.mjs) against what the name and the whole
   * Deposit (totalCaw) hold now, in wei. A read that fails stops the deposit.
   */
  async function capCheck(tokenId, amount) {
    let nameBalance, totalDeposits;
    try { [nameBalance, totalDeposits] = await Promise.all([anchor.balanceOf(C.nft, BigInt(tokenId)), anchor.totalCaw()]); }
    catch { throw new Error(DEPOSIT_UNREADABLE); }
    return depositCapCheck({ amount, nameBalance, totalDeposits });
  }

  /**
   * Puts `whole` CAW (testCAW in the trials) from the wallet into one of the
   * wallet's own names (use permission first when needed). confirmCap(check)
   * is asked first when the deposit goes over the site's soft cap; confirm
   * before anything is sent. The name's owner is read again right before
   * each send: if the name has left this wallet, nothing more is sent.
   */
  async function deposit(tokenId, whole, { onStatus = () => {}, confirm = () => true, confirmCap = () => false } = {}) {
    await ready();
    const amount = BigInt(whole) * ONE;
    check(amount > 0n, T('CAW の枚数を入力してください。'));
    check(await ownsName(tokenId), DEPOSIT_NOT_OWNER);
    const held = await token.balanceOf(writer.account);
    check(held >= amount, T('ウォレットの {word} が足りません（ウォレットに {cawText} CAW）。', { word, cawText: cawText(held) }));
    const cap = await capCheck(tokenId, amount);
    if (cap.needsConfirm && !confirmCap(cap)) return null;
    const allowance = await token.allowance(writer.account, C.anchor);
    const approve = allowance < amount;
    if (!confirm({ amount, approve })) return null;
    if (approve) {
      check(await ownsName(tokenId), DEPOSIT_NOT_OWNER);
      await sendOne({ to: C.token, data: token.interface.encodeFunctionData('approve', [C.anchor, amount]) }, onStatus, T('{word} の使用許可', { word }));
    }
    // The approval may have taken a while: the name must still be this wallet's.
    check(await ownsName(tokenId), approve ? T('{DEPOSIT_NOT_OWNER}（使用許可だけは送信済みです。Deposit の取引は送っていません。）', { DEPOSIT_NOT_OWNER }) : DEPOSIT_NOT_OWNER);
    const hash = await sendOne({ to: C.anchor, data: iface.encodeFunctionData('deposit', [C.nft, BigInt(tokenId), amount]) },
      onStatus, 'Deposit');
    return { hash, amount };
  }

  /** Takes `whole` CAW out of the name to the owner's wallet. Only the name's owner can. */
  async function withdraw(tokenId, whole, { onStatus = () => {}, confirm = () => true } = {}) {
    await ready();
    const amount = BigInt(whole) * ONE;
    check(amount > 0n, T('CAW の枚数を入力してください。'));
    check(await ownsName(tokenId), T('Withdraw できるのは、この CAW NAME の持ち主のウォレットだけです。'));
    const inName = await anchor.balanceOf(C.nft, BigInt(tokenId));
    check(inName >= amount, T('この CAW NAME に Deposit した CAW が足りません（残高 {cawText} CAW）。', { cawText: cawText(inName) }) +
      (inName > 0n ? T('端数も含めて全部 Withdraw するときは「{button}」を使ってください。', { button: T('全部 Withdraw') }) : ''));
    // Events waiting at the validator pay from this balance when they are sent.
    check(!writer.pending(), T('送信待ちの記録があります。その結果を確かめてから Withdraw してください。'));
    if (!confirm({ amount })) return null;
    const hash = await sendOne({ to: C.anchor, data: iface.encodeFunctionData('withdraw', [C.nft, BigInt(tokenId), amount]) },
      onStatus, 'Withdraw');
    return { hash, amount };
  }

  /**
   * Takes everything out of the name, less than 1 CAW included (audit new 5):
   * Anchor V4 Bound's withdrawAll (it also closes the sub-wei remainder), or
   * on the older V4 trial a withdraw of the whole wei balance.
   */
  async function withdrawAll(tokenId, { onStatus = () => {}, confirm = () => true } = {}) {
    await ready();
    check(await ownsName(tokenId), T('Withdraw できるのは、この CAW NAME の持ち主のウォレットだけです。'));
    const inName = await anchor.balanceOf(C.nft, BigInt(tokenId));
    const raw = bound ? await anchor.balanceRawOf(C.nft, BigInt(tokenId)) : inName;
    check(raw > 0n, T('この CAW NAME に Deposit した CAW はありません。'));
    check(!writer.pending(), T('送信待ちの記録があります。その結果を確かめてから Withdraw してください。'));
    if (!confirm({ amount: inName, all: true })) return null;
    const data = bound ? iface.encodeFunctionData('withdrawAll', [C.nft, BigInt(tokenId)])
      : iface.encodeFunctionData('withdraw', [C.nft, BigInt(tokenId), inName]);
    const hash = await sendOne({ to: C.anchor, data }, onStatus, T('全部 Withdraw'));
    return { hash, amount: inName };
  }

  /**
   * The testnet only (C.faucetToken): 「testCAW をもらう」. TestCAWFaucet.claim() gives the
   * connected wallet 10,000,000 testCAW once a day. The chain, the account and the token's
   * code are checked as for a Deposit; a claim made too soon is not sent (the wait is told).
   */
  async function claim({ onStatus = () => {}, nowSeconds = () => Math.floor(now() / 1000) } = {}) {
    check(C.faucetToken === true, T('この画面では testCAW をもらえません。'));
    await ready();
    const faucet = new Contract(C.token, faucetAbi, reader);
    const [next, amount] = await Promise.all([faucet.nextClaimAt(writer.account), faucet.CLAIM_AMOUNT()]);
    const wait = Number(next) - nowSeconds();
    check(wait <= 0, T('testCAW は 1 日 1 回です。あと {wait} でもらえます。', { wait: waitText(wait) }));
    const hash = await sendOne({ to: C.token, data: faucet.interface.encodeFunctionData('claim', []) }, onStatus, T('testCAW をもらう'));
    return { hash, amount };
  }

  return { placed, bound, tokenWord: word, balances, walletBalance, deposit, withdraw, withdrawAll, claim };
}
