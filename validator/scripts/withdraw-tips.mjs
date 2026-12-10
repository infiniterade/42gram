// SPDX-License-Identifier: AGPL-3.0-or-later
// 送り役（バリデーター）に貯まったチップを引き出して、指定のウォレットに送ります。
//
//   node scripts/withdraw-tips.mjs validator.rehearsal.json 0x（送り先の住所）          （全部）
//   node scripts/withdraw-tips.mjs validator.rehearsal.json 0x（送り先の住所） 50000    （50,000 だけ）
//
// - チップは、送り役の名前（VALIDATOR_TOKEN_ID）の預け箱に貯まります。引き出せるのは、その名前を持つ
//   送り役のウォレットだけです（コントラクトの決まり）。
// - 鍵は server.mjs・mint-name.mjs と同じファイル（設定の VALIDATOR_KEY_FILE）から読みます。画面には出しません。
// - 送る前に内容を表示し、「y」と入力したときだけ送ります（引き出しと送金の2回。手数料は送り役の 42）。
// - 送り役がいま取引を送っている途中なら、送りません（取引の順番がぶつからないように）。
// - 途中で止まっても、もう一度実行すると、いまの残高を読み直して続きだけをします（二重には引き出しません）。
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { Contract, JsonRpcProvider, Wallet, formatEther, formatUnits, getAddress, parseUnits } from 'ethers';

const ANCHOR_ABI = [
  'function token() view returns (address)',
  'function allowedCollection(address) view returns (bool)',
  'function balanceOf(address collection, uint256 tokenId) view returns (uint256)',
  'function withdraw(address collection, uint256 tokenId, uint256 amount)',
  'function withdrawAll(address collection, uint256 tokenId) returns (uint256)'
];
const NAMES_ABI = ['function ownerOf(uint256) view returns (address)', 'function nameOf(uint256) view returns (string)'];
const TOKEN_ABI = [
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)'
];
const NOBODY = ['0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dEaD'];

export class Stop extends Error {}
const stop = (message) => { throw new Stop(message); };

/** The key file named in the settings (~/ is the home folder), or the default one. */
export function keyFileOf(settings) {
  return settings.VALIDATOR_KEY_FILE ? String(settings.VALIDATOR_KEY_FILE).replace(/^~(?=[\\/])/, homedir())
    : join(homedir(), 'idgram-validator', 'validator-key.txt');
}

/** "all" (or nothing) → everything; a whole number of CAW (commas allowed) → that much. */
export function amountOf(text, decimals) {
  const plain = String(text ?? 'all').trim().replace(/[,，、]/g, '');
  if (plain === '' || plain.toLowerCase() === 'all') return null;
  if (!/^[0-9]+$/.test(plain) || BigInt(plain) <= 0n) stop('引き出す数は、1 以上の整数か all にしてください。');
  return parseUnits(plain, decimals);
}

/** Where the tips go: a real wallet, not the contracts, not the burn address, not the validator itself. */
export function destinationOf(text, { wallet, anchor, token, collection }) {
  let to;
  try { to = getAddress(String(text || '').trim()); } catch { stop('送り先の住所（0x で始まる42文字）を確かめてください。'); }
  if (NOBODY.includes(to)) stop('この住所には送れません（燃やす住所や 0 番地です）。');
  if ([anchor, token, collection].map((a) => getAddress(a)).includes(to)) stop('コントラクトの住所には送れません。あなたのウォレットの住所にしてください。');
  if (to === getAddress(wallet)) stop('送り役のウォレット自身には送れません。あなたのいつものウォレットの住所にしてください。');
  return to;
}

/** Reads everything from the chain and says what would be sent. Sends nothing. */
export async function planWithdraw({ settings, provider, wallet, destinationText, amountText }) {
  const chainId = BigInt(settings.CHAIN_ID);
  if ((await provider.getNetwork()).chainId !== chainId) stop('チェーンが設定と違います。何も送っていません。');
  const anchorAddress = getAddress(settings.ANCHOR_ADDRESS);
  const collection = getAddress(String(settings.COLLECTIONS).split(',')[0].trim());
  const tokenId = BigInt(settings.VALIDATOR_TOKEN_ID);
  const anchor = new Contract(anchorAddress, ANCHOR_ABI, wallet);
  const names = new Contract(collection, NAMES_ABI, provider);
  if ((await provider.getCode(anchorAddress)) === '0x') stop('設定の ANCHOR_ADDRESS にコントラクトがありません。何も送っていません。');
  if (!(await anchor.allowedCollection(collection))) stop('設定の名前コントラクトは、この預け箱で使えません。何も送っていません。');
  const owner = getAddress(await names.ownerOf(tokenId));
  if (owner !== getAddress(wallet.address)) {
    stop('名前 #' + tokenId + ' は、送り役のウォレットのものではありません（持ち主 ' + owner + '）。何も送っていません。');
  }
  const tokenAddress = getAddress(await anchor.token());
  const token = new Contract(tokenAddress, TOKEN_ABI, wallet);
  const [name, symbol, decimals, inBox, inWallet, gas42, latest, pending] = await Promise.all([
    names.nameOf(tokenId).catch(() => ''), token.symbol().catch(() => 'CAW'), token.decimals(),
    anchor.balanceOf(collection, tokenId), token.balanceOf(wallet.address), provider.getBalance(wallet.address),
    provider.getTransactionCount(wallet.address, 'latest'), provider.getTransactionCount(wallet.address, 'pending')]);
  const to = destinationOf(destinationText, { wallet: wallet.address, anchor: anchorAddress, token: tokenAddress, collection });
  const wanted = amountOf(amountText, Number(decimals));
  if (wanted !== null && wanted > inBox) stop('預け箱にあるのは ' + formatUnits(inBox, decimals) + ' ' + symbol + ' です。それより多くは引き出せません。');
  const take = wanted ?? inBox;
  if (take === 0n && inWallet === 0n) stop('引き出せるチップがありません（預け箱も送り役のウォレットも 0）。何も送っていません。');
  if (pending > latest) stop('送り役がいま取引を送っている途中です。少し待ってから、もう一度実行してください。何も送っていません。');
  const word = (wei) => Number(formatUnits(wei, decimals)).toLocaleString('en-US', { maximumFractionDigits: 4 }) + ' ' + symbol;
  const lines = [
    '送り役のウォレット: ' + wallet.address,
    '送り役の名前: ' + (name ? '@' + name + ' ' : '') + '#' + tokenId,
    '預け箱にあるチップ: ' + word(inBox),
    '引き出す: ' + (take === 0n ? 'なし' : (wanted === null ? '全部 ' : '') + word(take)),
    ...(inWallet > 0n ? ['送り役のウォレットにすでにある ' + symbol + ': ' + word(inWallet) + '（これも一緒に送ります）'] : []),
    '送り先: ' + to,
    '送る合計: ' + word(take + inWallet),
    '送り役の 42: ' + formatEther(gas42) + ' 42（手数料に使います）'
  ];
  return { anchor, token, collection, tokenId, to, all: wanted === null, take, inWallet, symbol, decimals, word, lines,
    sends: (take > 0n ? 1 : 0) + 1, nonce: latest };
}

/** Sends what the plan says: the withdrawal (if any), then everything the wallet holds to the destination. */
export async function runWithdraw(plan, { say = console.log } = {}) {
  // Each send names its own nonce: the withdrawal, then the transfer right after it.
  let nonce = plan.nonce;
  if (plan.take > 0n) {
    const tx = plan.all ? await plan.anchor.withdrawAll(plan.collection, plan.tokenId, { nonce })
      : await plan.anchor.withdraw(plan.collection, plan.tokenId, plan.take, { nonce });
    nonce += 1;
    say('引き出しを送りました: ' + tx.hash);
    const receipt = await tx.wait(1, 180_000);
    if (receipt?.status !== 1) stop('引き出しが失敗しました。もう一度実行する前に、取引を確かめてください。');
  }
  // Everything the wallet holds now (what was just withdrawn, and anything left from before).
  const amount = await plan.token.balanceOf(await plan.token.runner.getAddress());
  if (amount === 0n) stop('送り役のウォレットに送れる ' + plan.symbol + ' がありません。');
  const tx = await plan.token.transfer(plan.to, amount, { nonce });
  say('送金を送りました: ' + tx.hash);
  const receipt = await tx.wait(1, 180_000);
  if (receipt?.status !== 1) stop('送金が失敗しました。もう一度実行すると、送り役のウォレットに残っている分を送ります。');
  say(plan.to + ' に ' + plan.word(amount) + ' を送りました。');
  return amount;
}

async function main() {
  const [file, destinationText, amountText] = process.argv.slice(2);
  if (!file || !destinationText) stop('使い方: node scripts/withdraw-tips.mjs validator.rehearsal.json 0x（送り先） [all か 数]');
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  if (Object.keys(settings).some((key) => /PRIVATE|SECRET/i.test(key))) stop('設定ファイルに秘密鍵を書かないでください。');
  const keyFile = keyFileOf(settings);
  const key = existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : '';
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) stop('送り役の鍵が見つかりません（' + keyFile + '）。');
  const provider = new JsonRpcProvider(settings.RPC_URL, Number(settings.CHAIN_ID), { staticNetwork: true, batchMaxCount: 1, cacheTimeout: -1 });
  const wallet = new Wallet(key, provider);
  const plan = await planWithdraw({ settings, provider, wallet, destinationText, amountText });
  console.log(plan.lines.join('\n'));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question('チェーンに ' + plan.sends + ' 回送ります（' + (plan.sends === 2 ? '引き出しと送金' : '送金') +
    '）。送り先の住所が正しいか、もう一度確かめてください。続けますか？ (y/N) ')).trim().toLowerCase();
  rl.close();
  if (answer !== 'y') stop('やめました。何も送っていません。');
  await runWithdraw(plan);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) {
    console.error(error instanceof Stop ? error.message : (error.shortMessage || error.message || String(error)));
    process.exit(1);
  }
}
