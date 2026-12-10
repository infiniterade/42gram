// SPDX-License-Identifier: AGPL-3.0-or-later
// Web addresses written in posts, as links (2026-12-09, the owner: 「投稿されたURLをリンクにできる？」).
//
// - Only addresses written with http:// or https:// (as people paste them); nothing is ever read as HTML,
//   and the link shows the address exactly as written, so the reader sees where it goes.
// - Our own sites' addresses (site-config.mjs ownSiteHosts: 42GRAM and 42Channel of each site, the addresses
//   they had before, and 42gAvatarMaker; a Pages preview of one of them too) open as they are.
// - Any other site asks first, naming its host (in its ASCII form, so a look-alike name shows as xn--…):
//   posts on the chain cannot be taken down, so a link to a scam stays; the reader decides.
// - Links to the board (…/bbs/#/t/…, …/bbs/#/r/…) are read before this, as anchors (bbs-data.mjs).

// The characters of an address; it ends at a space, a quote, a bracket of the text, or Japanese text.
const URL_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&*+,;=%()]+/gi;
// Taken off the end: the punctuation of the sentence around it.
const TRAIL = /[.,!?;:]+$/;

const unbalanced = (url, open, close) => url.endsWith(close) && url.split(close).length > url.split(open).length;

/** One address as found in text, or null when it is not one to link (another scheme, a user name in it). */
function cleanUrl(raw) {
  let url = raw;
  for (let changed = true; changed;) {
    changed = false;
    const trimmed = url.replace(TRAIL, '');
    if (trimmed !== url) { url = trimmed; changed = true; }
    if (unbalanced(url, '(', ')')) { url = url.slice(0, -1); changed = true; }
    if (unbalanced(url, '[', ']')) { url = url.slice(0, -1); changed = true; }
  }
  try {
    const parsed = new URL(url);
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password || !parsed.hostname) return null;
    return { url, host: parsed.host.toLowerCase() };
  } catch {
    return null;
  }
}

/** Text as plain parts ({ text }) and addresses ({ url, host }), in order. */
export function urlParts(text) {
  const s = String(text ?? '');
  const out = [];
  let last = 0;
  for (const match of s.matchAll(URL_RE)) {
    const found = cleanUrl(match[0]);
    if (!found) continue;
    if (match.index > last) out.push({ text: s.slice(last, match.index) });
    out.push(found);
    last = match.index + found.url.length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/** Whether `host` is one of `own` or a name under one (a Pages preview such as abc123.42g.pages.dev). */
export function isOwnHost(host, own) {
  const name = String(host ?? '').toLowerCase().replace(/:\d+$/, '');
  return (own || []).some((one) => name === one || name.endsWith('.' + one));
}

/** What is asked before another site opens. */
export const leaveMessage = (T, host) => T('外部のサイトを開きます：{host}\n\n42GRAM のものではないサイトです。ウォレットをつなぐ・署名する・シードフレーズを入れるように言われたら、信用できるサイトか確かめてください。', { host });

/**
 * A link for one address: this site's opens as it is (another of our sites in a new tab), any other asks first
 * (`ask` shows the question and answers true to go on) and then opens in a new tab without telling it where from.
 */
export function urlLink(doc, part, { own = [], ask, T, here = doc.defaultView?.location?.host || '' } = {}) {
  const a = doc.createElement('a');
  a.textContent = part.url;
  a.href = part.url;
  a.rel = 'noopener noreferrer nofollow ugc';
  const mine = isOwnHost(part.host, own) || (here && part.host === String(here).toLowerCase());
  a.className = 'post-url' + (mine ? '' : ' external');
  if (mine) {
    if (part.host !== String(here).toLowerCase()) a.target = '_blank';
    return a;
  }
  a.target = '_blank';
  a.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    let go = false;
    try { go = Boolean(ask(leaveMessage(T, part.host))); } catch { go = false; }
    if (go) doc.defaultView?.open(part.url, '_blank', 'noopener,noreferrer');
  });
  return a;
}
