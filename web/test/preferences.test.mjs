// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PREFERENCES_KEY, TIME_ZONES, createPreferences, formatFullTime, formatPostTime
} from '../src/preferences.mjs';

const fakeStorage = (seed = {}) => {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    map
  };
};

test('defaults: Japanese and Asia/Tokyo', () => {
  const prefs = createPreferences(fakeStorage());
  assert.equal(prefs.language, 'ja');
  assert.equal(prefs.timeZone, 'Asia/Tokyo');
});

test('choices persist and are read back by a new store', () => {
  const storage = fakeStorage();
  createPreferences(storage).set({ language: 'en', timeZone: 'America/New_York' });
  assert.deepEqual(JSON.parse(storage.map.get(PREFERENCES_KEY)), { language: 'en', timeZone: 'America/New_York', autoTranslate: false, translateTo: null });
  const again = createPreferences(storage);
  assert.equal(again.language, 'en');
  assert.equal(again.timeZone, 'America/New_York');
});

test('自動で翻訳する (docs/TRANSLATION.md): off until chosen, kept with the rest, only true or false', () => {
  const storage = fakeStorage();
  assert.equal(createPreferences(storage).autoTranslate, false);
  createPreferences(storage).set({ autoTranslate: true });
  const again = createPreferences(storage);
  assert.equal(again.autoTranslate, true);
  again.set({ timeZone: 'UTC' });
  assert.equal(createPreferences(storage).autoTranslate, true);
  again.set({ autoTranslate: 'yes' });
  assert.equal(createPreferences(storage).autoTranslate, true);
  const odd = createPreferences(fakeStorage({ [PREFERENCES_KEY]: '{"autoTranslate":"on"}' }));
  assert.equal(odd.autoTranslate, false);
});

test('翻訳する言語 (docs/TRANSLATION.md): the display language (null) until chosen, a language code, kept with the rest', () => {
  const storage = fakeStorage();
  assert.equal(createPreferences(storage).translateTo, null);
  createPreferences(storage).set({ translateTo: 'zh-Hant' });
  const again = createPreferences(storage);
  assert.equal(again.translateTo, 'zh-Hant');
  again.set({ timeZone: 'UTC', language: 'en' });
  assert.equal(createPreferences(storage).translateTo, 'zh-Hant');
  again.set({ translateTo: 'ko' });
  assert.equal(createPreferences(storage).translateTo, 'ko');
  for (const bad of ['Korean', 'ko-KR-x', '', 7, '<b>']) {
    again.set({ translateTo: bad });
    assert.equal(createPreferences(storage).translateTo, 'ko', String(bad));
  }
  again.set({ translateTo: null });
  assert.equal(createPreferences(storage).translateTo, null);
  const odd = createPreferences(fakeStorage({ [PREFERENCES_KEY]: '{"translateTo":"../x"}' }));
  assert.equal(odd.translateTo, null);
});

test('invalid saved or set values fall back, never stick', () => {
  const storage = fakeStorage({ [PREFERENCES_KEY]: '{"language":"fr","timeZone":"Mars/Olympus"}' });
  const prefs = createPreferences(storage);
  assert.equal(prefs.language, 'ja');
  assert.equal(prefs.timeZone, 'Asia/Tokyo');
  prefs.set({ language: 'xx', timeZone: 'Nowhere' });
  assert.equal(prefs.language, 'ja');
  assert.equal(prefs.timeZone, 'Asia/Tokyo');
  // A half-broken storage (throws) still leaves working in-memory prefs.
  const broken = createPreferences({ getItem() { throw new Error('off'); }, setItem() { throw new Error('off'); } });
  assert.equal(broken.set({ language: 'en' }).language, 'en');
});

test('every offered timezone is a real IANA zone', () => {
  assert.ok(TIME_ZONES.includes('Asia/Tokyo') && TIME_ZONES.includes('UTC'));
  for (const zone of TIME_ZONES) new Intl.DateTimeFormat('en-US', { timeZone: zone });
});

test('post times honor the timezone: the same second reads differently', () => {
  // 2026-11-19T00:30:00Z — 09:30 in Tokyo, 19:30 the day before in New York.
  const seconds = Date.UTC(2026, 10, 19, 0, 30) / 1000;
  const now = Date.UTC(2026, 10, 19, 12, 0);
  const tokyo = formatPostTime(seconds, { timeZone: 'Asia/Tokyo', now });
  const utc = formatPostTime(seconds, { timeZone: 'UTC', now });
  const york = formatPostTime(seconds, { timeZone: 'America/New_York', now });
  assert.match(tokyo, /11\/19 09:30/);
  assert.match(utc, /11\/19 00:30/);
  assert.match(york, /11\/18 19:30/);
  assert.notEqual(tokyo, utc);
});

test('post times add the year only for other years (in that timezone)', () => {
  const now = Date.UTC(2026, 0, 1, 0, 30); // 2026-01-01 09:30 in Tokyo
  // 2025-12-31T16:00Z is already 2026 in Tokyo but still 2025 in UTC.
  const seconds = Date.UTC(2025, 11, 31, 16, 0) / 1000;
  assert.doesNotMatch(formatPostTime(seconds, { timeZone: 'Asia/Tokyo', now }), /2026\//);
  assert.match(formatPostTime(seconds, { timeZone: 'UTC', now }), /2025\//);
  const old = formatPostTime(Date.UTC(2020, 5, 1) / 1000, { timeZone: 'UTC', now });
  assert.match(old, /2020\//);
});

test('full times carry the timezone offset of the picked zone', () => {
  const seconds = Date.UTC(2026, 10, 19, 0, 30) / 1000;
  assert.match(formatFullTime(seconds, { timeZone: 'Asia/Tokyo' }), /9:30/);
  assert.match(formatFullTime(seconds, { timeZone: 'UTC' }), /\s0:30/);
});

test('the chosen language is kept with the timezone; nothing chosen means the browser\'s language', () => {
  assert.equal(createPreferences(fakeStorage(), { preferred: ['en-GB'] }).language, 'en');
  assert.equal(createPreferences(fakeStorage(), { preferred: ['fr-FR', 'de'] }).language, 'ja');
  const storage = fakeStorage({ [PREFERENCES_KEY]: '{"language":"ja","timeZone":"UTC"}' });
  assert.equal(createPreferences(storage, { preferred: ['en-US'] }).language, 'ja', 'a choice in 設定 wins');
});

test('account page strings: 「投稿 N 件」 and its search, in both languages', async () => {
  const { T, setLanguage } = await import('../src/i18n/index.mjs');
  setLanguage('ja');
  assert.equal(T('投稿 {n} 件', { n: 9 }), '投稿 9 件');
  setLanguage('en');
  try {
    assert.equal(T('投稿 {n} 件', { n: 9 }), '9 posts');
    assert.equal(T('投稿 {n} 件', { n: 1 }), '1 post');
    assert.equal(T('{name} の投稿を検索', { name: '@belle' }), 'Search posts by @belle');
    assert.equal(T('「{q}」を含む投稿は見つかりませんでした。', { q: 'caw' }).trim(), 'No posts containing “caw”.');
  } finally { setLanguage('ja'); }
});

test('account page: 「投稿 N 件」 in the top bar and a search box over its posts', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../src/main.mjs', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../production.html', import.meta.url), 'utf8');
  assert.match(html, /<p class="view-sub" id="view-sub" hidden><\/p>/);
  assert.doesNotMatch(html, /account-search-btn/, 'no button: the box is there from the start');
  assert.match(main, /form\.hidden = !on;/);
  // A view (idgram-view): the Indexer's count of the account's posts and ReCAWs.
  assert.match(main, /renderAccountSearch\(ref, partial \? state\.snapshot\.counts\?\.accounts\?\.\[ref\]\?\.items \?\? all\.length : all\.length\)/);
  assert.match(main, /!item\.post\.deleted && matchesSearch\(terms, item\.post\.text\)/);
  assert.match(main, /renderAccountSearch\(null, 0\)/, 'other pages hide it');
});
