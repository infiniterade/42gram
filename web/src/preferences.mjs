// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Display preferences of this screen, remembered in this browser only:
 * the display language and the timezone every shown time is read in.
 * Nothing here leaves the device; the chain records Unix seconds and each
 * viewer reads them in their own timezone.
 *
 * The languages and their words are in i18n/ (index.mjs and one file per
 * language). A new language is chosen by reading the page again, so every
 * word on it is written in that language from the start.
 */
import { LANGUAGES, PREFERENCES_KEY, SOURCE_LANGUAGE, isLanguage, localeOf, startLanguage } from './i18n/index.mjs';

export { LANGUAGES, PREFERENCES_KEY, isLanguage, localeOf };
export const DEFAULT_LANGUAGE = SOURCE_LANGUAGE;
export const DEFAULT_TIME_ZONE = 'Asia/Tokyo';

/** A reasonable pick of IANA zones; every entry is checked against Intl. */
export const TIME_ZONES = Object.freeze([
  'UTC',
  'Asia/Tokyo', 'Asia/Seoul', 'Asia/Shanghai', 'Asia/Taipei', 'Asia/Singapore',
  'Asia/Bangkok', 'Asia/Jakarta', 'Asia/Kolkata', 'Asia/Dubai',
  'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Moscow',
  'Africa/Cairo', 'Africa/Johannesburg',
  'America/Sao_Paulo', 'America/New_York', 'America/Chicago', 'America/Denver',
  'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu',
  'Australia/Sydney', 'Pacific/Auckland'
].filter((zone) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}));

export const isTimeZone = (value) => TIME_ZONES.includes(value);

/**
 * 「翻訳する言語」: a language code the posts are translated into ('ko', 'zh-Hant', …), or null for
 * the display language. Which ones a page offers depends on its translation (translate.mjs).
 */
export const isTranslateTo = (value) => value === null || (typeof value === 'string' && /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?$/.test(value));

/**
 * The preferences store. `storage` is anything with getItem/setItem
 * (localStorage in the page, a fake in tests); a broken or missing
 * storage just means the defaults, kept for this visit. With nothing
 * chosen yet, the language is the one the page started in (the browser's
 * language when this screen has it).
 */
export function createPreferences(storage = globalThis.localStorage, { preferred } = {}) {
  // autoTranslate: 自動で翻訳する (docs/TRANSLATION.md): posts in another language are shown translated.
  // translateTo: 翻訳する言語, null for the display language.
  let current = { language: startLanguage({ storage, preferred }), timeZone: DEFAULT_TIME_ZONE, autoTranslate: false, translateTo: null };
  try {
    const saved = JSON.parse(storage?.getItem(PREFERENCES_KEY) || 'null');
    if (saved && typeof saved === 'object' && isTimeZone(saved.timeZone)) current.timeZone = saved.timeZone;
    if (saved && typeof saved === 'object' && typeof saved.autoTranslate === 'boolean') current.autoTranslate = saved.autoTranslate;
    if (saved && typeof saved === 'object' && isTranslateTo(saved.translateTo)) current.translateTo = saved.translateTo;
  } catch { /* defaults */ }
  const save = () => {
    try { storage?.setItem(PREFERENCES_KEY, JSON.stringify(current)); } catch { /* kept for this visit */ }
  };
  return {
    get language() { return current.language; },
    get timeZone() { return current.timeZone; },
    get autoTranslate() { return current.autoTranslate; },
    get translateTo() { return current.translateTo; },
    /** Sets only valid values; returns what is in effect afterwards. */
    set(patch = {}) {
      if (isLanguage(patch.language)) current.language = patch.language;
      if (isTimeZone(patch.timeZone)) current.timeZone = patch.timeZone;
      if (typeof patch.autoTranslate === 'boolean') current.autoTranslate = patch.autoTranslate;
      if ('translateTo' in patch && isTranslateTo(patch.translateTo)) current.translateTo = patch.translateTo;
      save();
      return { ...current };
    }
  };
}

/**
 * A chain time (Unix seconds) for a post card: "11/14 09:05" in the
 * picked timezone, with the year when it is not this year there.
 * `now` is injectable for tests (milliseconds).
 */
export function formatPostTime(seconds, { language = DEFAULT_LANGUAGE, timeZone = DEFAULT_TIME_ZONE, now = Date.now() } = {}) {
  const at = new Date(Number(seconds) * 1000);
  const locale = localeOf(language);
  const yearOf = (date) => new Intl.DateTimeFormat(locale, { timeZone, year: 'numeric' }).format(date);
  const options = { timeZone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false };
  if (yearOf(at) !== yearOf(new Date(now))) options.year = 'numeric';
  return at.toLocaleString(locale, options);
}

/** The full form for tooltips: date and time with seconds, in the picked timezone. */
export function formatFullTime(seconds, { language = DEFAULT_LANGUAGE, timeZone = DEFAULT_TIME_ZONE } = {}) {
  return new Date(Number(seconds) * 1000).toLocaleString(localeOf(language), { timeZone });
}
