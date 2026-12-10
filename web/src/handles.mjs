// SPDX-License-Identifier: AGPL-3.0-or-later
// Display handles for caw.is usernames: "@name@LABEL", where LABEL says which
// name registry (chain) the name belongs to, e.g. "@poorboy@42Chain" on 42 Chain
// (formerly Infinite Drive, "@poorboy@ID") and "@poorboy@QL1" on QL1. Handles
// are display only: the account itself is always the accountRef (chain + NFT
// contract + token ID), so a label can change (as when the chain was renamed
// 42 Chain) without touching any account.
import { T } from './i18n/index.mjs';
export const CHAIN_LABELS = Object.freeze({ 421018: '42Chain', 421018001: '42Testnet', 766: 'QL1' });
/** Labels a chain had before; a handle typed with one still means that chain. */
export const FORMER_CHAIN_LABELS = Object.freeze({ 421018: Object.freeze(['ID', '42']) });
// caw.is names: 1–255 characters, a–z and 0–9 (CawNamesV2; the CAW NAME TEST trial allowed 32).
export const NAME_LENGTH_MAX = 255;
const NAME = /^[a-z0-9]{1,255}$/;
const LABEL = /^[A-Za-z0-9-]{1,16}$/;

/** Label for a chain; `fallback` (e.g. a local test profile's label) when unknown. */
export function chainLabel(chainId, fallback = null) {
  const known = CHAIN_LABELS[String(chainId)];
  if (known) return known;
  return typeof fallback === 'string' && LABEL.test(fallback) ? fallback : null;
}

/** True when a typed handle's label means this chain (its label now, or one it had before). */
export function labelMeans(given, chainId, fallback = null) {
  const now = chainLabel(chainId, fallback);
  const all = [now, ...(FORMER_CHAIN_LABELS[String(chainId)] || [])].filter(Boolean).map((x) => x.toLowerCase());
  return all.includes(String(given || '').toLowerCase());
}

export function formatHandle(name, label = null) {
  if (!NAME.test(String(name))) throw new Error(T('CAW NAME が正しくありません。'));
  return '@' + name + (label && LABEL.test(label) ? '@' + label : '');
}

/** "@name@42Chain", "@name" or "name" -> { name, label }; null when it is not a handle. */
export function parseHandle(text) {
  const match = /^@?([a-z0-9]{1,255})(?:@([A-Za-z0-9-]{1,16}))?$/.exec(String(text).trim());
  return match ? { name: match[1], label: match[2] || null } : null;
}

/**
 * What the 「@CAW NAME か #番号 でフォロー」 box holds: { tokenId } for "#8" or "8",
 * { name, label } for "@name" (or "@name@42Chain"), null otherwise. Full-width
 * characters (＃８, ＠ｎａｍｅ) and capital letters are read the same.
 */
export function parseFollowInput(text) {
  const raw = String(text ?? '').normalize('NFKC').trim();
  const number = /^#?\s*(\d{1,78})$/.exec(raw);
  if (number) return { tokenId: BigInt(number[1]) };
  if (!raw || raw.startsWith('#')) return null;
  const at = raw.indexOf('@', 1);
  return parseHandle(at > 0 ? raw.slice(0, at).toLowerCase() + raw.slice(at) : raw.toLowerCase());
}
