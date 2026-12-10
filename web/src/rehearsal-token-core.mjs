// SPDX-License-Identifier: AGPL-3.0-or-later
// 通し稽古の道具：testCAW を作って、通し稽古のウォレットに渡す（rehearsal-token.mjs の中身の計算）。
// testCAW（価値のない試験用）は、置いたウォレット（minter）だけが mint(to, amount) で作れます。
import { Interface, getAddress, parseUnits } from 'ethers';
import { NAMES_TRIAL } from './names-trial-contracts.mjs';

export const TOKEN = NAMES_TRIAL.token;
export const TOKEN_CODE_HASH = NAMES_TRIAL.tokenCodeHash;
export const CHAIN_ID = NAMES_TRIAL.chainId;
/** At most this many testCAW in one send (the rehearsal needs about 2,000,000 for the launch names). */
export const MAX_WHOLE = 100_000_000n;
export const TOKEN_ABI = [
  'function minter() view returns (address)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function mint(address to, uint256 amount)'
];
const token = new Interface(TOKEN_ABI);
const NOBODY = ['0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dEaD'];

/** The wallet to give testCAW to (0x… 42 characters), never the zero or burn address. */
export function recipientOf(text) {
  let to;
  try { to = getAddress(String(text || '').trim()); } catch { throw new Error('渡す先の住所（0x で始まる42文字）を確かめてください。'); }
  if (NOBODY.includes(to)) throw new Error('この住所には渡せません（燃やす住所や 0 番地です）。');
  return to;
}

/** Whole testCAW (1 to 100,000,000, digits and commas only) → its smallest units (18 decimals). */
export function amountOf(text) {
  const plain = String(text || '').trim().replace(/[,，、]/g, '');
  if (!/^[0-9]+$/.test(plain)) throw new Error('数（1 以上の整数）を入れてください。');
  const whole = BigInt(plain);
  if (whole < 1n || whole > MAX_WHOLE) throw new Error('1 から 100,000,000 までの数にしてください。');
  return parseUnits(whole.toString(), 18);
}

/** The transaction MetaMask is asked to send: testCAW.mint(to, amount). */
export function mintRequest(from, to, amount) {
  return { from, to: TOKEN, data: token.encodeFunctionData('mint', [to, amount]) };
}

/** What the page checks before it offers to send. */
export function readyVerdict({ chainId, codeHash, decimals, minter, account }) {
  if (BigInt(chainId) !== CHAIN_ID) return '42 Chain に切り替えてください。';
  if (codeHash !== TOKEN_CODE_HASH) return 'testCAW のコードが一致しません。送信しません。';
  if (Number(decimals) !== 18) return 'testCAW の桁数が一致しません。送信しません。';
  if (!account || getAddress(minter) !== getAddress(account)) {
    return 'このウォレットは testCAW を作れません。testCAW を置いたウォレット（' + getAddress(minter) + '）でつないでください。';
  }
  return null;
}
