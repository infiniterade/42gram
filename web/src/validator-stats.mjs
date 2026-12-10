// SPDX-License-Identifier: AGPL-3.0-or-later
// Senders (送り役) as the chain shows them, for 設定 → 送り役. Every event a
// validator anchored on AnchorV4 names the validator's CAW NAME it was signed
// for (the tip goes there), the wallet that sent it, the tip, and the block
// time (the Indexer's snapshot.anchors). An event sent with 「自分で送る」
// names its author's own CAW NAME with no tip, so it is not a sender here.
// What the chain does not show: a sender's address (https://…). That comes
// from the site's list of known senders (site-config.mjs) or from the viewer.

/**
 * Senders from the snapshot's anchors, most recent first:
 * [{ ref, events, tipsCaw (BigInt, whole CAW), lastAt (Unix seconds or null), wallets: [address] }].
 */
export function activeSenders(anchors = []) {
  const byRef = new Map();
  for (const a of anchors) {
    if (!a?.validator || !a.payment) continue;
    if (a.validator === a.accountRef) continue; // 自分で送る: the author's own name
    let s = byRef.get(a.validator);
    if (!s) byRef.set(a.validator, s = { ref: a.validator, events: 0, tipsCaw: 0n, lastAt: null, wallets: new Set() });
    s.events += 1;
    if (/^\d+$/.test(String(a.payment.tip ?? ''))) s.tipsCaw += BigInt(a.payment.tip);
    const at = Number(a.anchoredAt);
    if (Number.isSafeInteger(at) && at > 0 && (s.lastAt === null || at > s.lastAt)) s.lastAt = at;
    if (typeof a.publisher === 'string') s.wallets.add(a.publisher);
  }
  return [...byRef.values()]
    .map((s) => ({ ...s, wallets: [...s.wallets] }))
    .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0) || b.events - a.events || a.ref.localeCompare(b.ref));
}

/** Senders of a snapshot: the Indexer's count (a view's senders, tips as text), else counted from its anchors. */
export function sendersOf(snapshot) {
  if (Array.isArray(snapshot?.senders)) {
    return snapshot.senders.map((s) => ({ ...s, tipsCaw: /^\d+$/.test(String(s.tipsCaw ?? '')) ? BigInt(s.tipsCaw) : 0n,
      wallets: Array.isArray(s.wallets) ? s.wallets : [] }));
  }
  return activeSenders(snapshot?.anchors);
}

/** The account key of the CAW NAME a validator's /v1/health names (validatorName), or null. */
export function validatorNameRef(chainId, validatorName) {
  const contract = String(validatorName?.contract ?? '');
  const tokenId = String(validatorName?.tokenId ?? '');
  if (!/^0x[0-9a-fA-F]{40}$/.test(contract) || !/^\d{1,78}$/.test(tokenId)) return null;
  return 'cawdbp:eip155:' + BigInt(chainId) + ':' + contract.toLowerCase() + ':' + BigInt(tokenId);
}

/** The site's own sender first, then the other known ones, without repeats or anything not https. */
export function knownSenders(siteValidator, others = []) {
  const seen = new Set();
  const out = [];
  for (const [url, own] of [[siteValidator, true], ...others.map((x) => [x?.url ?? x, false])]) {
    let base;
    try { base = new URL(String(url ?? '')); } catch { continue; }
    if (base.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) continue;
    const key = (base.origin + base.pathname).replace(/\/+$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url: key, own });
  }
  return out;
}
