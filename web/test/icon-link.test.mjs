// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { findOwnedNft, iconLinkHref, parseIconLink } from '../src/icon-link.mjs';
import { parseRoute } from '../src/router.mjs';

const AVATARS = '0x3a3C000000000000000000000000000000000003';

test('#/icon/<contract>/<token ID> is read as that NFT, and nothing else is', () => {
  assert.deepEqual(parseIconLink('#/icon/' + AVATARS + '/12'), { contract: AVATARS, tokenId: '12' });
  assert.deepEqual(parseIconLink('#/icon/' + AVATARS + '/0012'), { contract: AVATARS, tokenId: '12' });
  assert.deepEqual(parseIconLink('#/icon/' + AVATARS.toLowerCase() + '/0'), { contract: AVATARS.toLowerCase(), tokenId: '0' });
  const max = ((1n << 256n) - 1n).toString();
  assert.deepEqual(parseIconLink('#/icon/' + AVATARS + '/' + max), { contract: AVATARS, tokenId: max });
  for (const bad of [
    '', '#/', '#/icon', '#/icon/' + AVATARS, '#/icon/' + AVATARS + '/', '#/icon/' + AVATARS + '/12/', '#/icon/' + AVATARS + '/12?x=1',
    '#/icon/' + AVATARS + '/-1', '#/icon/' + AVATARS + '/1e3', '#/icon/' + AVATARS + '/0x0c', '#/icon/' + AVATARS + '/' + (1n << 256n),
    '#/icon/' + AVATARS.slice(0, -1) + '/12', '#/icon/' + AVATARS + '0/12', '#/icon/0x' + 'g'.repeat(40) + '/12',
    '#/icon/' + AVATARS + '/1' + '0'.repeat(78), '#/ICON/' + AVATARS + '/12', 'https://42g.pages.dev/#/icon/' + AVATARS + '/12',
    null, undefined
  ]) assert.equal(parseIconLink(bad), null, String(bad));
});

test('the link is made the same way, and only for an NFT', () => {
  assert.equal(iconLinkHref(AVATARS, 12), '#/icon/' + AVATARS + '/12');
  assert.equal(iconLinkHref(AVATARS, '7'), '#/icon/' + AVATARS + '/7');
  assert.deepEqual(parseIconLink(iconLinkHref(AVATARS, 99n)), { contract: AVATARS, tokenId: '99' });
  assert.throws(() => iconLinkHref('0x1234', 1));
  assert.throws(() => iconLinkHref(AVATARS, -1));
});

test('the router does not treat the link as a page (the page reads it first and shows the home page)', () => {
  assert.deepEqual(parseRoute('#/icon/' + AVATARS + '/12'), { view: 'home' });
});

test('only an NFT in the wallet\'s own list is chosen; contracts compare without letter case', () => {
  const list = [
    { contract: '0x1111111111111111111111111111111111111111', tokenId: '12', name: 'other' },
    { contract: AVATARS, tokenId: '12', name: '42gAvatar #12' },
    { contract: AVATARS, tokenId: '120', name: '42gAvatar #120' }
  ];
  assert.equal(findOwnedNft(list, AVATARS.toLowerCase(), '12')?.name, '42gAvatar #12');
  assert.equal(findOwnedNft(list, AVATARS.toUpperCase().replace('0X', '0x'), '120')?.name, '42gAvatar #120');
  assert.equal(findOwnedNft(list, AVATARS, '1'), null);
  assert.equal(findOwnedNft(list, '0x2222222222222222222222222222222222222222', '12'), null);
  assert.equal(findOwnedNft(null, AVATARS, '12'), null);
  assert.equal(findOwnedNft([], AVATARS, '12'), null);
});

test('the page reads the link before drawing, and chooses only from the list or the typed numbers', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8');
  // read before `state` (its route) is made, and again on each hashchange
  assert.ok(main.indexOf('let pendingIcon = takeIconLink();') < main.indexOf('const state = {'));
  assert.match(main, /window\.addEventListener\('hashchange', \(\) => \{\n  const icon = takeIconLink\(\);/);
  // nothing is saved by the link: applyPendingIcon never calls saveProfile / storeProfile
  const start = main.indexOf('async function applyPendingIcon()');
  const body = main.slice(start, main.indexOf('async function saveProfile()'));
  assert.ok(start > 0 && body.length > 0);
  assert.doesNotMatch(body, /saveProfile\(|storeProfile\(/);
  // chosen only from the wallet's own list (read for this link), else the numbers are typed in
  assert.match(body, /const list = await iconListFor\(holder\);/);
  assert.match(body, /findOwnedNft\(list, want\.contract, want\.tokenId\)/);
  // it asks for the wallet only once the wallet this site was allowed has been looked for (2026-12-11)
  assert.match(body, /!walletChecked \|\| state\.busy \|\| state\.profileService === 'unknown' \? 'wait'/);
  assert.match(main, /restoreWallet\(\)\.finally\(\(\) => \{ walletChecked = true; if \(pendingIcon\) setTimeout\(applyPendingIcon, 0\); \}\);/);
});
