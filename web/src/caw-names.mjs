// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * CAW NAME rules (fixed at deployment): a–z and 0–9 only, paid for by burning
 * CAW by length. CawNames.sol (the local chain and the CAW NAME TEST trial)
 * allows 1–32 characters; CawNamesV2 (production) 1–255, as caw.is. A mint
 * screen passes the length its contract allows.
 */
import { T } from './i18n/index.mjs';
export const NAME_MAX = 32;
export const NAME_MAX_V2 = 255;
const PRICES = [0n, 1_000_000_000_000n, 240_000_000_000n, 60_000_000_000n, 6_000_000_000n,
  200_000_000n, 20_000_000n, 10_000_000n, 1_000_000n];

/** Whole CAW burned to mint a name of `length` characters (8 or more cost the same). */
export function priceOfLength(length, max = NAME_MAX) {
  if (!Number.isInteger(length) || length < 1 || length > max) throw new Error('INVALID_NAME_LENGTH');
  return PRICES[Math.min(length, 8)];
}
export const PRICE_TABLE = [1, 2, 3, 4, 5, 6, 7, 8].map((length) =>
  ({ length, get label() { return length === 8 ? T('8文字以上') : T('{n}文字', { n: length }); }, price: PRICES[length] }));

/** What is wrong with `name`, in plain words, or null when it can be a CAW NAME. */
export function nameProblem(name, max = NAME_MAX) {
  if (typeof name !== 'string' || !name) return T('名前を入力してください。');
  if (name.length > max) return T('名前は{max}文字までです。', { max });
  if (/[A-Z]/.test(name)) return T('英字は小文字で入力してください。');
  if (!/^[a-z0-9]+$/.test(name)) return T('使えるのは小文字の英字（a〜z）と数字（0〜9）だけです。');
  return null;
}

/** 1234567n → "1,234,567". */
export function formatCaw(whole) {
  return BigInt(whole).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
/** 18-decimal units → whole CAW (rounded down). */
export const wholeCaw = (units) => BigInt(units) / 10n ** 18n;

/**
 * Account NFTs a wallet holds now, from the Indexer's transfer history: the
 * last transfer of each account went to `wallet`. Sorted by token ID.
 */
export function ownedAccounts(transfers, wallet) {
  const last = new Map();
  for (const transfer of transfers || []) last.set(transfer.accountRef, transfer);
  const me = String(wallet || '').toLowerCase();
  return [...last.values()]
    .filter((t) => me && String(t.to).toLowerCase() === me)
    .map((t) => ({ ref: t.accountRef, tokenId: t.accountRef.split(':').at(-1) }))
    .sort((a, b) => (BigInt(a.tokenId) < BigInt(b.tokenId) ? -1 : BigInt(a.tokenId) > BigInt(b.tokenId) ? 1 : 0));
}
