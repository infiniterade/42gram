// SPDX-License-Identifier: AGPL-3.0-or-later
// Which validator (送り役) this browser hands events to (audit 10). Anyone may
// run a validator, as on caw.is; the screen starts with the site's own and the
// viewer may choose another one, or none: 「自分で送る」 from the start (the
// owner's wallet sends and pays the 42). Kept in this browser only, per page.
// A validator chosen here only ever receives events the owner has signed; it
// cannot change them, and the screen checks it works for this chain and this
// anchor before it is used.
import { T } from './i18n/index.mjs';

export const choiceKey = (modeId) => '42gram.validator.' + modeId;
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

/** The validator's base address from what was typed: https (or this PC), no query or fragment. */
export function validatorBase(text) {
  let url;
  try { url = new URL(String(text || '').trim()); } catch { throw new Error(T('送り役のアドレスを https://… の形で入れてください。')); }
  const local = url.protocol === 'http:' && LOCAL_HOSTS.includes(url.hostname);
  if (!(url.protocol === 'https:' || local) || url.username || url.password || url.search || url.hash) {
    throw new Error(T('送り役のアドレスを https://… の形で入れてください。'));
  }
  return (url.origin + url.pathname).replace(/\/+$/, '');
}

/** What is stored: { kind: 'default' } | { kind: 'custom', url } | { kind: 'self' }. Anything else reads as default. */
export function readChoice(storage, modeId) {
  try {
    const value = JSON.parse(storage.getItem(choiceKey(modeId)) || 'null');
    if (value?.kind === 'self') return { kind: 'self' };
    if (value?.kind === 'custom') return { kind: 'custom', url: validatorBase(value.url) };
  } catch { /* default */ }
  return { kind: 'default' };
}
export function saveChoice(storage, modeId, choice) {
  if (choice.kind === 'default') { storage.removeItem(choiceKey(modeId)); return; }
  storage.setItem(choiceKey(modeId), JSON.stringify(choice.kind === 'custom' ? { kind: 'custom', url: validatorBase(choice.url) } : { kind: 'self' }));
}

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
/**
 * Asks a validator whether it works for this chain and this anchor (its
 * /v1/health). Returns { ok: true, minTipCaw } or { ok: false, problem } in
 * plain words. Reads only.
 */
export async function checkValidator(base, { contracts: C, fetcher = (...args) => fetch(...args) }) {
  let body;
  try {
    const response = await fetcher(base + '/v1/health', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) return { ok: false, problem: T('この送り役は答えましたが、使える状態ではありません（{status}）。', { status: response.status }) };
    body = await response.json();
  } catch { return { ok: false, problem: T('この送り役につながりません。アドレスを確かめてください。') }; }
  if (String(body?.chainId) !== String(C.chainId)) return { ok: false, problem: T('この送り役は、別のチェーンのものです。') };
  if (!same(body?.anchorAddress, C.anchor) || Number(body?.anchorVersion) !== Number(C.anchorVersion)) {
    return { ok: false, problem: T('この送り役は、この画面とは別の Deposit（Anchor）に送ります。') };
  }
  if ((body?.anchorFormat || null) !== (C.anchorFormat || null)) return { ok: false, problem: T('この送り役の署名形式が、この画面と一致しません。') };
  if (!/^\d{1,30}$/.test(String(body?.minTipCaw ?? ''))) return { ok: false, problem: T('この送り役のチップの下限を読めません。') };
  // The CAW NAME its tips go to (bound-v2 health names it), for the screen's list.
  return { ok: true, minTipCaw: BigInt(body.minTipCaw), validatorName: body.validatorName ?? null };
}
