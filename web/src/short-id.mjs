// SPDX-License-Identifier: AGPL-3.0-or-later
// The short id of a post (quote.mjs for 引用 ReCAW links, bbs-data.mjs for
// 42GRAM BBS anchors): the first 8 bytes of the post id in base58, 11 characters.
// No other imports, so pages and tests that do not load ethers can use it.
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export const SHORT_ID_LENGTH = 11;
/** A short id in text: 11 base58 characters. */
export const SHORT_ID_PATTERN = '[1-9A-HJ-NP-Za-km-z]{11}';

/** The 11-character short id of a post id (0x + 64 hex). */
export function shortPostId(postId) {
  const hex = String(postId ?? '').toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('INVALID_POST_ID');
  let n = BigInt('0x' + hex.slice(0, 16)), out = '';
  for (let i = 0; i < SHORT_ID_LENGTH; i++) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  return out;
}
