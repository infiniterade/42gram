// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Screen languages of 42GRAM.
 *
 * The words are written in the code in Japanese (the source language), and
 * each other language has one file in this folder that maps the Japanese
 * text to its own: en.mjs is { "先にウォレットをつないでください。": "Connect
 * your wallet first.", … }. To add a language, copy en.mjs to <id>.mjs,
 * translate the values (the English is the reference; the keys stay as they
 * are), and add one line to LANGUAGES below. A text the new file does not
 * have yet is shown in English, and a text English lacks in Japanese, so a
 * half-done language still works. docs/TRANSLATING.md has the steps.
 *
 *   T('画像は4枚までです。')                       → the chosen language
 *   T('@{name} をミントしました。', { name })        → {name} filled in
 *   T('feed::投稿')                                → a context before '::'
 *      tells apart the same Japanese with two meanings; Japanese shows '投稿'.
 *   A value may be { one: '…', other: '…' } (Intl plural categories, by
 *   params.n or else the first number given), for languages that need
 *   plurals; Japanese never does.
 *
 * Only the chosen id, kept in this browser by preferences.mjs, decides the
 * language. Post text, names and profiles are never translated.
 */
import en from './en.mjs';

export const SOURCE_LANGUAGE = 'ja';
export const FALLBACK_LANGUAGE = 'en';

/** id, the name shown in its own language, the Intl locale, text direction. */
export const LANGUAGES = Object.freeze([
  Object.freeze({ id: 'ja', label: '日本語', locale: 'ja-JP', dir: 'ltr' }),
  Object.freeze({ id: 'en', label: 'English', locale: 'en-US', dir: 'ltr' })
]);

const CATALOGS = Object.freeze({ ja: Object.freeze({}), en });

export const isLanguage = (id) => LANGUAGES.some((entry) => entry.id === id);

/** Where 設定 keeps the choice (preferences.mjs writes it; read here first so every module starts in it). */
export const PREFERENCES_KEY = 'idgram.preferences.v1';

export function savedLanguage(storage) {
  try {
    const saved = JSON.parse((storage ?? globalThis.localStorage)?.getItem(PREFERENCES_KEY) || 'null');
    return isLanguage(saved?.language) ? saved.language : null;
  } catch { return null; }
}

/** The language a page starts in: the one chosen in 設定, else the browser's (in a page only), else Japanese. */
export function startLanguage({ storage, preferred, inPage = typeof document !== 'undefined' } = {}) {
  return savedLanguage(storage) ?? (inPage || preferred ? browserLanguage(preferred) : SOURCE_LANGUAGE);
}

/**
 * Only pages marked <html data-i18n> (the 42GRAM screen) follow the choice.
 * Other pages that share a module or two (CAWGRAM, the demo) stay Japanese,
 * so they never show a mix of languages.
 */
export const pageTranslates = (doc = globalThis.document) => Boolean(doc?.documentElement?.hasAttribute?.('data-i18n'));

// Chosen before any other module runs (they all import this file), so words a
// module writes when it is loaded are already in the right language.
let current = pageTranslates() ? startLanguage() : SOURCE_LANGUAGE;
export const languageEntry = (id = current) => LANGUAGES.find((entry) => entry.id === id) || LANGUAGES[0];
export const localeOf = (id) => languageEntry(id).locale;

export function setLanguage(id) { current = isLanguage(id) ? id : SOURCE_LANGUAGE; return current; }
export const language = () => current;
export const locale = () => localeOf(current);
export const direction = () => languageEntry(current).dir;
export const isEnglish = () => current === 'en';

/**
 * The first language of the browser that this screen has (navigator
 * .languages, e.g. ['en-GB', 'en']), else Japanese. Used only when nothing
 * was chosen in 設定 yet.
 */
export function browserLanguage(preferred = globalThis.navigator?.languages || []) {
  for (const tag of preferred) {
    const lower = String(tag || '').toLowerCase();
    const exact = LANGUAGES.find((entry) => entry.id === lower || entry.locale.toLowerCase() === lower);
    if (exact) return exact.id;
    const base = LANGUAGES.find((entry) => entry.id === lower.split('-')[0]);
    if (base) return base.id;
  }
  return SOURCE_LANGUAGE;
}

const CONTEXT = '::';
const sourceText = (key) => {
  const at = key.indexOf(CONTEXT);
  return at < 0 ? key : key.slice(at + CONTEXT.length);
};

function lookup(key, id) {
  if (id === SOURCE_LANGUAGE) return undefined;
  const catalog = CATALOGS[id];
  return catalog && Object.prototype.hasOwnProperty.call(catalog, key) ? catalog[key] : undefined;
}

function fill(text, params, id) {
  if (text && typeof text === 'object') {
    // The count is params.n, else the first number among the params.
    const count = params && ('n' in params ? params.n : Object.values(params).find((value) => /^\d+(\.\d+)?$/.test(String(value))));
    const entry = LANGUAGES.find((one) => one.id === id);
    const category = new Intl.PluralRules(entry ? entry.locale : id).select(Number(count ?? 0));
    text = text[category] ?? text.other ?? '';
  }
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (all, name) => (name in params ? String(params[name]) : all));
}

/** The text in `id` (default: the chosen language), or undefined when that file lacks it. */
export function translation(key, id = current) {
  return id === SOURCE_LANGUAGE ? sourceText(key) : lookup(key, id);
}

/**
 * The text for `key` in `id`: that language's file, else English, else the
 * Japanese itself. `catalogs` is for tests (a language file not added yet).
 */
export function resolve(key, params, id = current, catalogs = CATALOGS) {
  const find = (lang) => {
    if (lang === SOURCE_LANGUAGE) return undefined;
    const words = catalogs[lang];
    return words && Object.prototype.hasOwnProperty.call(words, key) ? words[key] : undefined;
  };
  if (id === SOURCE_LANGUAGE) return fill(sourceText(key), params, SOURCE_LANGUAGE);
  for (const lang of [id, FALLBACK_LANGUAGE]) {
    const text = find(lang);
    if (text !== undefined) return fill(text, params, lang);
  }
  return fill(sourceText(key), params, SOURCE_LANGUAGE);
}

/** Translate one Japanese text (see the top of this file). */
export const T = (key, params) => resolve(key, params);

/** Numbers and dates in the chosen language's way of writing them. */
export const formatNumber = (value, options) => new Intl.NumberFormat(locale(), options).format(value);
export const formatDate = (date, options) => new Date(date).toLocaleString(locale(), options);

/** For tests and the translators' check: every key a language file has. */
export const catalogOf = (id) => CATALOGS[id];

/**
 * Words written in the page's HTML. Read once at start, before anything is
 * drawn (so posts are never taken in), and written again in the chosen
 * language each time it changes. A text that the code has since replaced
 * is left alone: the code writes its own words with T().
 */
const ATTRIBUTES = ['placeholder', 'title', 'aria-label', 'alt'];
const JAPANESE = /[぀-ヿ㐀-鿿！-｠]/;

export function captureStaticText(root = globalThis.document?.body, { doc = globalThis.document } = {}) {
  const items = [];
  if (!root) return { apply() {}, items };
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentNode;
    if (!parent || parent.closest?.('script,style,template,[data-no-translate]')) continue;
    const raw = node.data;
    const key = raw.trim();
    if (!key || !JAPANESE.test(key)) continue;
    const lead = raw.slice(0, raw.indexOf(key));
    const tail = raw.slice(raw.indexOf(key) + key.length);
    items.push({ kind: 'text', node, key, lead, tail, written: raw });
  }
  for (const element of root.querySelectorAll('[placeholder],[title],[aria-label],[alt]')) {
    if (element.closest('[data-no-translate]')) continue;
    for (const name of ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value && JAPANESE.test(value)) items.push({ kind: 'attribute', element, name, key: value.trim(), written: value });
    }
  }
  const title = doc.title && JAPANESE.test(doc.title) ? { key: doc.title.trim(), written: doc.title } : null;
  return {
    items,
    apply() {
      for (const item of items) {
        if (item.kind === 'text') {
          if (item.node.data !== item.written) continue;
          item.written = item.lead + T(item.key) + item.tail;
          item.node.data = item.written;
        } else {
          if (item.element.getAttribute(item.name) !== item.written) continue;
          item.written = T(item.key);
          item.element.setAttribute(item.name, item.written);
        }
      }
      if (title && doc.title === title.written) { title.written = T(title.key); doc.title = title.written; }
      doc.documentElement.lang = languageEntry().id;
      doc.documentElement.dir = direction();
    }
  };
}
