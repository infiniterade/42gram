// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { BOARD_PLACE_KEY, boardPlace, forgetBoardPlace, keepBoardPlace } from '../src/bbs-return.mjs';

const memory = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
};

test('the way back from 42GRAM: the board keeps its place, 42GRAM reads it for an hour', () => {
  const storage = memory();
  assert.equal(boardPlace(storage, 1000), null);
  keepBoardPlace(storage, '#/t/QxUuzHreFFB/12', 1000);
  assert.equal(boardPlace(storage, 1000), '/bbs/#/t/QxUuzHreFFB/12');
  assert.equal(boardPlace(storage, 1000 + 59 * 60 * 1000), '/bbs/#/t/QxUuzHreFFB/12');
  assert.equal(boardPlace(storage, 1000 + 61 * 60 * 1000), null);
  forgetBoardPlace(storage);
  assert.equal(boardPlace(storage, 1000), null);
});

test('only a board route goes in the link', () => {
  const storage = memory();
  keepBoardPlace(storage, 'javascript:alert(1)', 1);
  assert.equal(boardPlace(storage, 1), '/bbs/#/');
  keepBoardPlace(storage, '', 1);
  assert.equal(boardPlace(storage, 1), '/bbs/#/');
  storage.setItem(BOARD_PLACE_KEY, JSON.stringify({ place: '#/t/x?<b>', at: 1 }));
  assert.equal(boardPlace(storage, 1), null);
  storage.setItem(BOARD_PLACE_KEY, 'not json');
  assert.equal(boardPlace(storage, 1), null);
});

test('the 42GRAM menu has 「掲示板」, to /bbs/ of the same site (where the board is built)', async () => {
  const { readFileSync } = await import('node:fs');
  const page = readFileSync(new URL('../production.html', import.meta.url), 'utf8');
  assert.match(page, /<a class="rail-link" data-nav="bbs" href="\/bbs\/"><span class="label">掲示板<\/span><\/a>/);
  // 2026-12-02: 「CAW NAME 切替」 in the menu too (#/login, its own icon), after プロフィール; not in the phones'
  // tab bar since 2026-12-06 (five there; it is in the side panel).
  assert.match(page, /<a class="rail-link rail-link-pc write-only" data-nav="login" href="#\/login"><span class="label">CAW NAME 切替<\/span><\/a>/);
  assert.ok(page.indexOf('data-nav="login"') > page.indexOf('data-nav="account"'));
  const config = readFileSync(new URL('../vite.bbs.config.mjs', import.meta.url), 'utf8');
  assert.match(config, /production: 'dist-production\/bbs', rehearsal: 'dist-rehearsal\/bbs'/);
  const shell = readFileSync(new URL('../src/shell.mjs', import.meta.url), 'utf8');
  assert.match(shell, /bbs: 'board'/);
});

test('an open 42GRAM tab follows a CAW NAME chosen on the board, only one its wallet owns and not mid-write', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../src/main.mjs', import.meta.url), 'utf8');
  const listener = main.slice(main.indexOf("window.addEventListener('storage'"), main.indexOf("logInAs(event.newValue, { elsewhere: true })"));
  assert.match(listener, /event\.key !== accountStoreKey\(\)/);
  assert.match(listener, /state\.busy/);
  assert.match(listener, /ownedAccounts\(state\.snapshot\.transfers, state\.wallet\)/);
});

test('42GRAM shows the common timeline (posts in a space left out) and links its own board only; no words are checked', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../src/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /const BOARD_HOSTS = MODE\.site \? siteBoardHosts\(SITES\[MODE\.site\]\) : \[\];/);
  assert.match(main, /state\.snapshot = withoutSpaces\(info\.snapshot\);/);
  assert.match(main, /boardLinkParts\(text, BOARD_HOSTS\)/);
  // The old marker check of the post boxes is gone (a post's place is its space, not its words).
  assert.doesNotMatch(main, /boardTopicProblem|parseTopicText/);
  // 42GRAM's own posts are written with no space (the common timeline).
  assert.doesNotMatch(main, /createBody\('post\.create', \{[^}]*\bspace\b/);
});

test('phones keep six in the tab bar (設定 since 2026-12-09); ブックマーク (and 設定) are in the side panel there (2026-12-06)', async () => {
  const { readFileSync } = await import('node:fs');
  const page = readFileSync(new URL('../production.html', import.meta.url), 'utf8');
  const nav = page.slice(page.indexOf('<nav class="rail-nav"'), page.indexOf('</nav>'));
  const links = [...nav.matchAll(/<a class="([^"]*)" data-nav="([a-z]+)"/g)];
  assert.deepEqual(links.filter(([, cls]) => !cls.split(' ').includes('rail-link-pc')).map(([, , name]) => name),
    ['home', 'search', 'notifications', 'bbs', 'account', 'settings']);
  assert.match(page, /<p class="names-links phone-links"><a href="#\/bookmarks">ブックマーク<\/a><a href="#\/settings">設定<\/a><\/p>/);
});
