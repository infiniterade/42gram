// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FALLBACK_LANGUAGE, LANGUAGES, PREFERENCES_KEY, SOURCE_LANGUAGE, T, browserLanguage, catalogOf,
  isLanguage, language, resolve, setLanguage, startLanguage, translation
} from '../src/i18n/index.mjs';
import { allKeys } from '../scripts/i18n-keys.mjs';
import { PRICE_TABLE, nameProblem } from '../src/caw-names.mjs';
import { mintConfirmText, mintNotice } from '../src/mint-words.mjs';
import { mintPendingMessage } from '../src/names-mint.mjs';
import { messageParts, needsBuyGuide } from '../src/message-links.mjs';

const inEnglish = (run) => { setLanguage('en'); try { run(); } finally { setLanguage('ja'); } };
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('languages: Japanese is the source, English the fallback; each has its own name and locale', () => {
  assert.equal(SOURCE_LANGUAGE, 'ja');
  assert.equal(FALLBACK_LANGUAGE, 'en');
  assert.deepEqual(LANGUAGES.map((entry) => entry.id), ['ja', 'en']);
  for (const entry of LANGUAGES) {
    assert.ok(entry.label && entry.locale && ['ltr', 'rtl'].includes(entry.dir), entry.id);
    if (entry.id !== SOURCE_LANGUAGE) assert.ok(catalogOf(entry.id), 'a file for ' + entry.id);
  }
  assert.equal(setLanguage('fr'), 'ja', 'a language this screen does not have is Japanese');
  assert.equal(isLanguage('en'), true);
});

test('T: the chosen language, then English, then the Japanese itself', () => {
  setLanguage('ja');
  assert.equal(T('画像は4枚までです。'), '画像は4枚までです。');
  assert.equal(T('まだない文です。'), 'まだない文です。');
  inEnglish(() => {
    assert.equal(language(), 'en');
    assert.equal(T('画像は4枚までです。').trim(), 'Up to 4 images.');
    assert.equal(T('まだない文です。'), 'まだない文です。');
  });
  // A half-done language (here a made-up one) shows English where its file has no text yet.
  const catalogs = { en: catalogOf('en'), xx: { 'ホーム': 'Hjem' } };
  assert.equal(resolve('ホーム', null, 'xx', catalogs), 'Hjem');
  assert.equal(resolve('設定', null, 'xx', catalogs), 'Settings');
  assert.equal(resolve('まだない文です。', null, 'xx', catalogs), 'まだない文です。');
});

test('T: {names} are filled in, plurals follow the count, and a context before :: is not shown', () => {
  assert.equal(T('@{name} をミントしました。', { name: 'belle' }), '@belle をミントしました。');
  assert.equal(T('feed::投稿'), '投稿');
  inEnglish(() => {
    assert.equal(T('@{name} をミントしました。', { name: 'belle' }).trim(), 'Minted @belle.');
    assert.equal(T('feed::投稿'), 'Posts');
    assert.equal(T('投稿'), 'Post');
    assert.equal(T('{length} 件', { length: 1 }), '1 item');
    assert.equal(T('{length} 件', { length: 3 }), '3 items');
    assert.equal(T('{n}文字', { n: 1 }), '1 character');
  });
  const catalogs = { en: {}, ru: { '{n}文字': { one: '{n} символ', few: '{n} символа', many: '{n} символов', other: '{n} символа' } } };
  assert.equal(resolve('{n}文字', { n: 3 }, 'ru', catalogs), '3 символа');
  assert.equal(resolve('{n}文字', { n: 5 }, 'ru', catalogs), '5 символов');
});

test('the start language: the one chosen in 設定, else the browser\'s (in a page), else Japanese', () => {
  const storage = (value) => ({ getItem: (key) => (key === PREFERENCES_KEY ? value : null) });
  assert.equal(startLanguage({ storage: storage('{"language":"en"}'), inPage: true, preferred: ['ja'] }), 'en');
  assert.equal(startLanguage({ storage: storage(null), inPage: true, preferred: ['en-GB'] }), 'en');
  assert.equal(startLanguage({ storage: storage(null), inPage: false }), 'ja', 'tests and Node stay Japanese');
  assert.equal(startLanguage({ storage: { getItem() { throw new Error('off'); } }, inPage: true, preferred: ['de'] }), 'ja');
  assert.equal(browserLanguage(['de-DE', 'en-US']), 'en');
  assert.equal(browserLanguage(['ja-JP']), 'ja');
  assert.equal(browserLanguage([]), 'ja');
});

test('every word of the 42GRAM screen has English, with the same {names}; nothing unused', () => {
  const en = catalogOf('en');
  const keys = allKeys();
  assert.ok(keys.length > 700, 'keys found: ' + keys.length);
  const missing = keys.filter((key) => !(key in en));
  assert.deepEqual(missing, [], 'missing English');
  const used = new Set(keys);
  assert.deepEqual(Object.keys(en).filter((key) => !used.has(key)), [], 'English for texts no longer on the screen');
  const names = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((hit) => hit[1]).sort().join(',');
  for (const [key, value] of Object.entries(en)) {
    for (const text of typeof value === 'string' ? [value] : Object.values(value)) assert.equal(names(text), names(key), key);
  }
  // The file body is JSON, for translation tools.
  const body = read('../src/i18n/en.mjs').replace(/^[\s\S]*?export default /, '').replace(/;\s*$/, '');
  assert.deepEqual(JSON.parse(body), en);
});

test('English for the login and mint pages, name rules and the mint sender', () => {
  assert.equal(nameProblem('Belle', 255), '英字は小文字で入力してください。');
  assert.equal(PRICE_TABLE[7].label, '8文字以上');
  inEnglish(() => {
    assert.equal(nameProblem('Belle', 255).trim(), 'Use lowercase letters.');
    assert.equal(PRICE_TABLE[0].label, '1 character');
    assert.equal(PRICE_TABLE[7].label, '8+ characters');
    assert.match(mintNotice({ practiceToken: false }, 'CAW NAME').text, /burns real CAW/);
    assert.equal(mintNotice({ practiceToken: true }, 'CAW NAME').head, 'Live chain');
    assert.match(mintConfirmText({ contracts: { practiceToken: false }, handle: '@belle', price: 10n ** 18n * 300000n, approve: true }), /^Mint @belle\. ?\n\nCAW to burn: 300,000 CAW/);
    assert.equal(mintPendingMessage({ verdict: 'none' }).text.trim(), 'There is no send left to check.');
  });
});

test('message links and the buy guide work in the chosen language', () => {
  assert.deepEqual(messageParts('「CAW NAME を切り替える」から選んでください。'), ['「', { label: 'CAW NAME を切り替える', href: '#/login' }, '」から選んでください。']);
  inEnglish(() => {
    assert.deepEqual(messageParts('Choose one in “Switch CAW NAME”.'), ['Choose one in “', { label: 'Switch CAW NAME', href: '#/login' }, '”.']);
    const short = T('ウォレットの {word} が足りません（ウォレットに {cawText} CAW）。', { word: 'CAW', cawText: '5' });
    assert.equal(needsBuyGuide(short), true);
    assert.equal(needsBuyGuide(T('ウォレットの {word} が足りません（ウォレットに {cawText} CAW）。', { word: 'testCAW', cawText: '5' })), false);
    assert.deepEqual(messageParts(T('CAW が足りません。'), undefined, { buyGuide: true }).at(-1), { label: 'CAW buying guide', href: '/buy/' });
  });
  assert.equal(needsBuyGuide('Not enough testCAW.'), false);
});

test('main: words are chosen when the page is read; a new language reads the page again', () => {
  const main = read('../src/main.mjs');
  assert.match(main, /const staticText = captureStaticText\(\);\nstaticText\.apply\(\);\nuseMediaWords\(T\);/);
  assert.match(main, /prefs\.set\(\{ language \}\);\n    location\.reload\(\);/);
  assert.match(main, /const nobody = \(\) => T\('未ログイン'\);/);
  assert.doesNotMatch(main, /\bpt\(|\bL\(/, 'no older helpers');
  // Modules start in the chosen language because i18n/index.mjs reads it first.
  assert.match(read('../src/i18n/index.mjs'), /let current = pageTranslates\(\) \? startLanguage\(\) : SOURCE_LANGUAGE;/);
});

test('only pages marked data-i18n follow the choice (CAWGRAM too since 2026-12-12); the demo stays Japanese', async () => {
  const { pageTranslates } = await import('../src/i18n/index.mjs');
  assert.equal(pageTranslates({ documentElement: { hasAttribute: (name) => name === 'data-i18n' } }), true);
  assert.equal(pageTranslates({ documentElement: { hasAttribute: () => false } }), false);
  assert.equal(pageTranslates(undefined), false);
  for (const page of ['production.html', 'local.html', 'mainnet.html']) assert.match(read('../' + page), /<html [^>]*\bdata-i18n>/, page);
  assert.match(read('../cawgram.html'), /<html [^>]*\bdata-i18n\b/, 'cawgram.html');
  for (const page of ['index.html', 'buy.html']) assert.doesNotMatch(read('../' + page), /data-i18n/, page);
});

// A very small stand-in for the page, enough for captureStaticText.
function fakePage() {
  const text = (data) => ({ nodeType: 3, data, parentNode: null });
  const element = (tag, attrs = {}, children = []) => {
    const node = { nodeType: 1, tag, attrs: { ...attrs }, childNodes: [], parentNode: null,
      getAttribute: (name) => (name in node.attrs ? node.attrs[name] : null),
      setAttribute: (name, value) => { node.attrs[name] = String(value); },
      hasAttribute: (name) => name in node.attrs,
      closest: (selector) => {
        for (let at = node; at && at.nodeType === 1; at = at.parentNode) {
          if (selector.split(',').some((one) => (one === '[data-no-translate]' ? 'data-no-translate' in at.attrs : one === at.tag))) return at;
        }
        return null;
      },
      querySelectorAll: (selector) => {
        const names = [...selector.matchAll(/\[([\w-]+)\]/g)].map((hit) => hit[1]);
        const out = [];
        const walk = (at) => { for (const child of at.childNodes) if (child.nodeType === 1) { if (names.some((name) => name in child.attrs)) out.push(child); walk(child); } };
        walk(node);
        return out;
      } };
    for (const child of children) { child.parentNode = node; node.childNodes.push(child); }
    return node;
  };
  const wallet = text('ウォレット ');
  const button = text('ウォレットをつなぐ');
  const post = text('投稿の本文（訳さない）');
  const body = element('body', {}, [
    element('p', {}, [wallet, element('span', {}, [text('未接続')])]),
    element('button', { 'aria-label': 'メニューを開く（CAW NAME・ウォレット・Deposit・ミント）' }, [button]),
    element('div', { 'data-no-translate': '' }, [post]),
    element('script', {}, [text('「これは」')])
  ]);
  const doc = { title: '42GRAM CAW Social（通し稽古）', documentElement: { lang: 'ja', dir: 'ltr' },
    createTreeWalker(root) {
      const list = [];
      const walk = (at) => { for (const child of at.childNodes) { if (child.nodeType === 3) list.push(child); else walk(child); } };
      walk(root);
      let index = -1;
      return { nextNode: () => list[++index] ?? null };
    } };
  return { doc, body, wallet, button, post };
}

test('the page\'s own words: read once, written in the chosen language, code-written text left alone', async () => {
  const { captureStaticText } = await import('../src/i18n/index.mjs');
  const page = fakePage();
  const words = captureStaticText(page.body, { doc: page.doc });
  assert.deepEqual(words.items.map((item) => item.key).sort(),
    ['ウォレット', 'ウォレットをつなぐ', 'メニューを開く（CAW NAME・ウォレット・Deposit・ミント）', '未接続'].sort());
  page.button.data = 'ウォレットをつなぎ直す'; // the code wrote its own words here (with T)
  inEnglish(() => words.apply());
  assert.equal(page.wallet.data, 'Wallet ', 'the space after the word stays');
  assert.equal(page.button.data, 'ウォレットをつなぎ直す');
  assert.equal(page.post.data, '投稿の本文（訳さない）');
  assert.equal(page.body.childNodes[1].attrs['aria-label'], 'Open the menu (CAW NAME · wallet · Deposit · mint)');
  assert.equal(page.doc.title, '42GRAM CAW Social (rehearsal)');
  assert.equal(page.doc.documentElement.lang, 'en');
  assert.equal(page.doc.documentElement.dir, 'ltr');
});
