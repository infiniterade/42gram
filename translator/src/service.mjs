// SPDX-License-Identifier: AGPL-3.0-or-later
// The translation server's rules (docs/TRANSLATION.md 「翻訳サーバー」), apart from HTTP:
// what may be asked, the limits, the cache, and calling the engine.
import { cacheKey, memoryCache } from './cache.mjs';
import { cleanCode } from './engines.mjs';

export const LIMITS = Object.freeze({
  texts: 50,              // pieces in one request
  textChars: 420,         // one piece (the CAWDBP post limit)
  requestChars: 2_000,    // all pieces of one request
  perMinute: 30,          // requests from one client (IP) a minute
  clientCharsPerDay: 20_000, // characters one client may ask for a day
  charsPerDay: 500_000    // characters sent to the engine a day (cache hits are not counted)
});
// Languages a reader may ask for (the page asks for its 翻訳する言語, the display language unless
// chosen). zh-Hant: Traditional Chinese, as the page names it; zh-TW is kept for older pages.
export const DEFAULT_LANGUAGES = Object.freeze(['ja', 'en', 'zh', 'zh-Hant', 'zh-TW', 'ko', 'es', 'fr', 'de', 'pt', 'it', 'ru', 'uk',
  'ar', 'hi', 'id', 'ms', 'th', 'vi', 'tr', 'pl', 'nl']);

export class TranslateError extends Error {
  constructor(code, status, extra = {}) { super(code); this.code = code; this.status = status; Object.assign(this, extra); }
}

const length = (text) => [...text].length;
const base = (code) => String(code || '').split('-')[0].toLowerCase();
// Nothing to translate: no letters (numbers, signs, emoji only).
const hasLetters = (text) => /\p{L}/u.test(text);
const dayOf = (ms) => Math.floor(ms / 86_400_000);

export function createService({ engine, cache = memoryCache(), languages = DEFAULT_LANGUAGES, limits = {}, now = () => Date.now(),
  concurrency = 4, log = () => {} }) {
  if (!engine?.translate) throw new Error('an engine is required');
  const L = { ...LIMITS, ...limits };
  const targets = new Set(languages.map(cleanCode).filter(Boolean));
  let clients = new Map(); // client → { minute, requests, chars }
  let day = { day: dayOf(now()), chars: 0 };

  /** { target, texts } when the request may be served, or a TranslateError. */
  function check(body) {
    const target = cleanCode(body?.target);
    if (!target || !targets.has(target)) throw new TranslateError('UNSUPPORTED_TARGET', 400);
    const texts = body?.texts;
    if (!Array.isArray(texts) || texts.length < 1 || texts.length > L.texts) throw new TranslateError('BAD_TEXTS', 400);
    let total = 0;
    for (const text of texts) {
      if (typeof text !== 'string' || !text.length) throw new TranslateError('BAD_TEXTS', 400);
      const size = length(text);
      if (size > L.textChars) throw new TranslateError('TEXT_TOO_LONG', 413);
      total += size;
    }
    if (total > L.requestChars) throw new TranslateError('REQUEST_TOO_LONG', 413);
    return { target, texts, total };
  }

  function admit(client, chars) {
    const at = now();
    if (dayOf(at) !== day.day) { day = { day: dayOf(at), chars: 0 }; clients = new Map(); }
    const minute = Math.floor(at / 60_000);
    const seen = clients.get(client) || { minute, requests: 0, chars: 0 };
    if (seen.minute !== minute) { seen.minute = minute; seen.requests = 0; }
    if (seen.requests + 1 > L.perMinute) throw new TranslateError('RATE_LIMITED', 429, { retryAfter: 60 - Math.floor((at / 1000) % 60) });
    if (seen.chars + chars > L.clientCharsPerDay) throw new TranslateError('DAILY_LIMIT', 429, { retryAfter: 3600 });
    seen.requests += 1; seen.chars += chars;
    clients.set(client, seen);
  }

  async function translate(body, client = 'anonymous') {
    const { target, texts, total } = check(body);
    admit(client, total);
    const results = new Array(texts.length);
    const misses = new Map(); // cache key → { text, indexes }
    texts.forEach((text, index) => {
      if (!hasLetters(text)) { results[index] = { text, source: null, same: true }; return; }
      const key = cacheKey(engine.name, target, text);
      const hit = cache.get(key);
      if (hit) { results[index] = hit; return; }
      if (!misses.has(key)) misses.set(key, { text, indexes: [] });
      misses.get(key).indexes.push(index);
    });
    const work = [...misses.entries()];
    const engineChars = work.reduce((sum, [, { text }]) => sum + length(text), 0);
    if (day.chars + engineChars > L.charsPerDay) throw new TranslateError('SERVER_DAILY_LIMIT', 429, { retryAfter: 3600 });
    day.chars += engineChars;
    let next = 0, failed = null;
    async function worker() {
      while (next < work.length && !failed) {
        const [key, { text, indexes }] = work[next++];
        try {
          const reply = await engine.translate(text, target);
          const source = cleanCode(reply?.source);
          // Already in the reader's language: the original, marked as such.
          const value = source && base(source) === base(target) ? { text, source, same: true }
            : { text: String(reply?.text ?? ''), source };
          if (!value.same && !value.text) throw new Error('ENGINE_EMPTY');
          cache.set(key, value);
          for (const index of indexes) results[index] = value;
        } catch (error) {
          failed = error;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, work.length) }, worker));
    if (failed) {
      log('engine error ' + (failed.message || failed));
      throw new TranslateError('ENGINE_UNAVAILABLE', 503);
    }
    return { target, engine: engine.name, results };
  }

  return {
    translate,
    health: () => ({ ok: true, engine: engine.name, languages: [...targets],
      limits: { texts: L.texts, textChars: L.textChars, requestChars: L.requestChars } })
  };
}
