// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Plain text search for the timeline: NFKC-normalised, case-insensitive, and
 * hiragana / katakana treated the same. Every word of the query must appear in
 * at least one of the fields.
 */
export function normalizeForSearch(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}

export function searchTerms(query) {
  return normalizeForSearch(query).split(/\s+/).filter(Boolean).slice(0, 8);
}

export function matchesSearch(terms, ...fields) {
  if (!terms.length) return false;
  const haystack = fields.map(normalizeForSearch).join('\n');
  return terms.every((term) => haystack.includes(term));
}
