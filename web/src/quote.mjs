// SPDX-License-Identifier: AGPL-3.0-or-later
// 引用 ReCAW (a 42GRAM screen feature; CAWDBProtocol unchanged, decision 2026-11-22).
// On the chain it is two records of the same account: a ReCAW of the quoted
// post, then a post whose text ends with a short link to it
// ("<host>/#/q/<short id>"). 42GRAM shows that post as one quote card and does
// not show the separate ReCAW; other screens see a ReCAW and a post with a link.
// The short id is the first 8 bytes of the post id in base58 (11 characters).
// A quote of a post the account had already ReCAWed on its own makes no new ReCAW;
// its link is "<host>/#/qo/<short id>" ("quote only"), so 42GRAM keeps showing that
// earlier ReCAW as a ReCAW, as on X (decided 2026-11-22).
import { validateText } from './protocol.mjs';
import { T } from './i18n/index.mjs';
import { SHORT_ID_LENGTH, shortPostId } from './short-id.mjs';

export { SHORT_ID_LENGTH, shortPostId };
export const TEXT_LIMIT = 420;
// The link at the very end of a post's text (any host: the domain may change later).
const TAIL = /(?:^|\n)[ \t]*(?:https?:\/\/)?[A-Za-z0-9.-]+(?::\d{1,5})?\/#\/(qo?)\/([1-9A-HJ-NP-Za-km-z]{11})[ \t]*$/;

/**
 * The link put at the end of a quote: "<host>/#/q/<short id>", or with `own: false`
 * (the ReCAW was made earlier, on its own) "<host>/#/qo/<short id>".
 */
export const quoteLink = (postId, host, { own = true } = {}) => String(host) + (own ? '/#/q/' : '/#/qo/') + shortPostId(postId);
/** How many characters the comment may have, with the link (and the line break before it) in the 420. */
export const commentLimit = (postId, host, options) => TEXT_LIMIT - [...quoteLink(postId, host, options)].length - 1;
/** The whole text of the post that carries a quote: the comment, a line break, the link. */
export function quoteText(comment, postId, host, options) {
  const body = String(comment ?? '').replace(/\s+$/u, '');
  const text = (body ? body + '\n' : '') + quoteLink(postId, host, options);
  validateText(text);
  return text;
}
/** { comment, short, own } when the text ends with a quote link, else null (own: the quote made its ReCAW). */
export function splitQuote(text) {
  const match = TAIL.exec(String(text ?? ''));
  if (!match) return null;
  return { comment: String(text).slice(0, match.index).replace(/\s+$/u, ''), short: match[2], own: match[1] === 'q' };
}

/**
 * Quotes in a snapshot's posts: lookups for the screen.
 *   postOf(short)   the post a short id names (null when none, or when two posts share it)
 *   quoteOf(post)   { comment, quoted, own } for a post that quotes a post that exists, else null
 *   merged(account, postId)  true when `account` quoted `postId` with a ReCAW made for the quote
 *     (that ReCAW is not shown on its own; a ReCAW made earlier, on its own, still is)
 */
export function quoteIndex(posts = []) {
  const byShort = new Map(), taken = new Set(), pairs = new Set();
  for (const post of posts || []) {
    let short;
    try { short = shortPostId(post.postId); } catch { continue; }
    if (byShort.has(short)) taken.add(short); else byShort.set(short, post);
  }
  const postOf = (short) => (taken.has(short) ? null : byShort.get(short) || null);
  const quoteOf = (post) => {
    if (!post || post.replyTo) return null;
    const split = splitQuote(post.text);
    const quoted = split && postOf(split.short);
    if (!quoted || String(quoted.postId).toLowerCase() === String(post.postId).toLowerCase()) return null;
    return { comment: split.comment, quoted, own: split.own };
  };
  for (const post of posts || []) {
    const quote = !post.deleted && quoteOf(post);
    if (quote && quote.own) pairs.add(String(post.accountRef).toLowerCase() + '|' + String(quote.quoted.postId).toLowerCase());
  }
  return { postOf, quoteOf, merged: (account, postId) => pairs.has(String(account).toLowerCase() + '|' + String(postId).toLowerCase()) };
}

/** After a 引用 ReCAW stopped at its comment: how to finish it. */
export const QUOTE_AGAIN = T('もう一度「引用 ReCAW する」を押すと、コメントだけを送ります（ReCAW は二重になりません）。閉じると、ふつうの ReCAW として残ります。');

/**
 * A 引用 ReCAW whose ReCAW (1/2) was recorded but whose comment (2/2) was not:
 * the words for the screen, so it is clear the ReCAW stays (its CAW is spent).
 *   stage: 'cancelled' (the confirmation said no), 'rejected' (MetaMask said no),
 *          'waiting' (the comment may be with the validator), 'failed' (anything else, with `why`)
 */
export function halfQuoteText(stage, why = '') {
  const head = T('ReCAW（1/2）は記録されました。');
  const reason = String(why || '').trim();
  if (stage === 'cancelled') return T('{head}コメント（2/2）は送っていません。{QUOTE_AGAIN}', { head, QUOTE_AGAIN });
  if (stage === 'rejected') return T('{head}コメント（2/2）は、署名されなかったので送っていません。{QUOTE_AGAIN}', { head, QUOTE_AGAIN });
  if (stage === 'waiting') return T('{head}コメント（2/2）は、{reason}', { head, reason: reason || T('送信待ちです。') });
  if (reason) return T('{head}コメント（2/2）は記録されていません（{reason}）。{QUOTE_AGAIN}', { head, reason, QUOTE_AGAIN });
  return T('{head}コメント（2/2）は記録されていません。{QUOTE_AGAIN}', { head, QUOTE_AGAIN });
}
