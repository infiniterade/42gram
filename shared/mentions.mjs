// SPDX-License-Identifier: AGPL-3.0-or-later
// メンション (2026-12-09, the owner: 「メンション機能がない」): an @CAW NAME in a post's words.
//
// A CAW NAME is a-z and 0-9, 1 to 255 characters (CawNamesV2). "@name" counts when the @ is not
// glued to a letter, a digit, "_", "@" or "." before it (so an e-mail address is not a mention),
// and the name is not followed by another letter or digit. "@name@42Chain" (the label 42GRAM and
// CAWGRAM show after a name) is still the name. Letters are compared in lower case.
//
// Used by 42GRAM and 42Channel (links and notifications) and by the Indexer's views
// (indexer/src/page-views.mjs), so both sides find the same mentions.

/** At most this many different names are read from one post. */
export const MAX_MENTIONS = 20;

const MENTION = /(?<![A-Za-z0-9_@.])@([A-Za-z0-9]{1,255})(?![A-Za-z0-9])/g;

/** The names a text mentions, in lower case, in order, each once (at most MAX_MENTIONS). */
export function mentionsIn(text) {
  const names = [];
  for (const match of String(text ?? '').matchAll(MENTION)) {
    const name = match[1].toLowerCase();
    if (!names.includes(name)) names.push(name);
    if (names.length >= MAX_MENTIONS) break;
  }
  return names;
}

/**
 * The text cut into words and mentions, for drawing: [{ text }] and [{ text, name }] in order,
 * where text is exactly what was written ("@ElonMusk") and name its lower case ("elonmusk").
 */
export function mentionParts(text) {
  const source = String(text ?? '');
  const parts = [];
  let last = 0;
  for (const match of source.matchAll(MENTION)) {
    if (match.index > last) parts.push({ text: source.slice(last, match.index) });
    parts.push({ text: match[0], name: match[1].toLowerCase() });
    last = match.index + match[0].length;
  }
  if (last < source.length) parts.push({ text: source.slice(last) });
  return parts;
}
