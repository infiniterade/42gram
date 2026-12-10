// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Messages under the buttons name what helps next in 「」:
 * 「CAW NAME を切り替える」 and 「CAW NAME をミントする」 become links to that page,
 * 「CAW Deposit」 becomes a link to the deposit box on this page
 * (#deposit-box; main.mjs takes the click from there — it opens the side
 * panel on phones, scrolls the box into view and focuses the amount field),
 * and 「MetaMask アプリで開く」 (phones without a wallet; 「ブラウザーで開く」 in LINE) a link to that button
 * in the side panel (#metamask-app-link, handled the same way).
 * The 「」 (or “” in English) stay as text around the link. Any language works:
 * the labels below are the Japanese texts, matched as T() writes them.
 *
 * On the real-CAW site (buyGuide), a message saying CAW is short also ends
 * with the link 「CAW 購入ガイド」 (/buy/), on its own.
 */
import { T, translation, language } from './i18n/index.mjs';

// Labels are the Japanese source texts; a message is matched in the chosen
// language (T) and in Japanese. English writes “” where Japanese writes 「」.
export const MESSAGE_LINKS = Object.freeze([
  Object.freeze({ label: 'CAW NAME を切り替える', href: '#/login' }),
  Object.freeze({ label: 'CAW NAME をミントする', href: '#/mint' }),
  Object.freeze({ label: 'CAW Deposit', href: '#deposit-box' }),
  Object.freeze({ label: 'MetaMask アプリで開く', href: '#metamask-app-link' }),
  // In LINE's own browser the same button says 「ブラウザーで開く」 (mobile-wallet.mjs walletAppLink).
  Object.freeze({ label: 'ブラウザーで開く', href: '#metamask-app-link' })
]);
const QUOTES = [['「', '」'], ['“', '”']];

export const BUY_GUIDE_LINK = Object.freeze({ label: 'CAW 購入ガイド', href: '/buy/' });

// The messages that say real CAW is short ({word} is CAW there; testCAW is not bought).
const SHORT_OF_CAW = Object.freeze([
  'CAW が足りません。',
  '{word} が足りません。',
  'ウォレットの {word} が足りません（ウォレットに {cawText} CAW）。',
  'この CAW NAME に Deposit した CAW が足りません（残高 {cawText} CAW）。',
  'この CAW NAME に Deposit した CAW が足りません（必要 {x} CAW、残高 {x2} CAW）。「CAW Deposit」で Deposit してから、もう一度お試しください。何も送信していません。',
  'この CAW NAME に Deposit した CAW が足りません。「CAW Deposit」で Deposit してから、もう一度お試しください。',
  '@{shown} は空いていますが、CAW が足りません。'
]);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function shortPattern(text) {
  const head = text.split(/[。.]/)[0]; // the first sentence says it
  const parts = head.split(/(\{\w+\})/).map((part) => (part === '{word}' ? '(?<![A-Za-z])CAW' : /^\{\w+\}$/.test(part) ? '.*?' : escape(part.trim()).replace(/\s+/g, '\\s*').replace(/(^|[^A-Za-z])CAW/g, '$1(?<![A-Za-z])CAW')));
  return new RegExp(parts.join('\\s*'));
}
function shortPatterns() {
  const texts = new Set();
  for (const key of SHORT_OF_CAW) {
    texts.add(key);
    const other = translation(key, language());
    if (typeof other === 'string') texts.add(other);
  }
  return [...texts].map(shortPattern);
}

/** True when the message says CAW is short (not testCAW), in Japanese or the chosen language. */
export function needsBuyGuide(message) {
  const text = String(message ?? '');
  return shortPatterns().some((pattern) => pattern.test(text));
}

/** The message as plain strings and { label, href } links, in order. */
export function messageParts(message, links = MESSAGE_LINKS, { buyGuide = false } = {}) {
  const parts = [];
  let rest = String(message ?? '');
  // Real CAW short: the message, then just the link 「CAW 購入ガイド」 (written again, it stays one link).
  const guide = buyGuide && needsBuyGuide(rest);
  const guideLabel = T(BUY_GUIDE_LINK.label);
  if (guide && rest.endsWith(' ' + guideLabel)) rest = rest.slice(0, -guideLabel.length - 1);
  const names = links.flatMap((link) => [...new Set([T(link.label), link.label])].map((label) => ({ label, href: link.href })));
  while (rest) {
    let hit = null;
    for (const link of names) {
      for (const [open, close] of QUOTES) {
        const at = rest.indexOf(open + link.label + close);
        if (at >= 0 && (!hit || at < hit.at)) hit = { at, link, open, close };
      }
    }
    if (!hit) { parts.push(rest); break; }
    parts.push(rest.slice(0, hit.at) + hit.open, { label: hit.link.label, href: hit.link.href }, hit.close);
    rest = rest.slice(hit.at + hit.link.label.length + 2);
  }
  const last = parts.at(-1);
  if (guide) parts.push(typeof last === 'string' && last.endsWith(' ') ? '' : ' ', { label: guideLabel, href: BUY_GUIDE_LINK.href });
  // Neighbouring words are one string.
  return parts.reduce((out, part) => {
    if (part === '') return out;
    if (typeof part === 'string' && typeof out.at(-1) === 'string') out[out.length - 1] += part;
    else out.push(part);
    return out;
  }, []);
}

/** Writes the message into `node`, the named pages as links. */
export function writeMessage(node, message, doc = node.ownerDocument, options = {}) {
  node.replaceChildren(...messageParts(message, MESSAGE_LINKS, options).map((part) => {
    if (typeof part === 'string') return part;
    const link = doc.createElement('a');
    link.href = part.href;
    link.textContent = part.label;
    return link;
  }));
}
