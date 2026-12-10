// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { accountHref, parseRoute, routeHref } from '../src/router.mjs';
import { matchesSearch, normalizeForSearch, searchTerms } from '../src/search.mjs';
import { buildNotifications, countUnread } from '../src/notifications.mjs';
import { followLists } from '../src/social.mjs';
import { emptyFollowText } from '../src/follow-list.mjs';

test('hash routes round-trip and in-page anchors stay on home', () => {
  const ref = 'cawdbp:eip155:31337:0xabc:1';
  assert.deepEqual(parseRoute(routeHref('account', ref)), { view: 'account', id: ref, query: '' });
  // An account page searching its own posts (the top bar's 「検索」).
  assert.deepEqual(parseRoute(accountHref(ref, 'ReCAW ねこ')), { view: 'account', id: ref, query: 'ReCAW ねこ' });
  assert.equal(accountHref(ref), routeHref('account', ref));
  assert.equal(accountHref('elonmusk', 'a&b'), '#/u/elonmusk?q=a%26b');
  assert.deepEqual(parseRoute(routeHref('search', 'ReCAW ねこ')), { view: 'search', query: 'ReCAW ねこ' });
  assert.deepEqual(parseRoute(routeHref('search')), { view: 'search', query: '' });
  assert.deepEqual(parseRoute('#/notifications'), { view: 'notifications' });
  assert.deepEqual(parseRoute('#/bookmarks'), { view: 'bookmarks' });
  assert.deepEqual(parseRoute('#/bookmarks/x'), { view: 'home' });
  assert.deepEqual(parseRoute(routeHref('follows', ref, 'followers')), { view: 'follows', id: ref, list: 'followers' });
  assert.deepEqual(parseRoute(routeHref('follows', ref)), { view: 'follows', id: ref, list: 'following' });
  assert.equal(routeHref('follows', 'me', 'nope'), '#/u/me/following');
  for (const hash of ['', '#', '#main', '#about', '#/', '#/nope', '#/u/', '#/u/%E0%A4%A', '#/u/me/likes', '#/u/me/followers/x']) {
    assert.deepEqual(parseRoute(hash), { view: 'home' }, hash);
  }
});

test('search ignores case, width and hiragana / katakana', () => {
  assert.equal(normalizeForSearch('ＣＡＷ ネコ'), 'caw ネコ');
  assert.equal(normalizeForSearch('ねこ'), 'ネコ');
  const terms = searchTerms('  caw   ねこ ');
  assert.deepEqual(terms, ['caw', 'ネコ']);
  assert.equal(matchesSearch(terms, 'CAWと', 'ネコの話'), true);
  assert.equal(matchesSearch(terms, 'CAWだけ'), false);
  assert.equal(matchesSearch([], 'anything'), false);
});

test('notifications: likes, reCAWs, replies to own posts and new followers, newest first', () => {
  const me = 'acct:me', other = 'acct:other';
  const snapshot = {
    anchors: [
      { admission: 'VALID_PENDING_FINALITY', kind: 'post.create', eventCommitment: '0xA1', position: [1, 0, 0] },
      { admission: 'VALID_PENDING_FINALITY', kind: 'post.create', eventCommitment: '0xb2', position: [4, 0, 0] },
      { admission: 'VALID_PENDING_FINALITY', kind: 'post.create', eventCommitment: '0xc3', position: [6, 0, 0] }
    ],
    posts: [
      { postId: '0xa1', accountRef: me, deleted: false, replyTo: null, text: 'mine' },
      { postId: '0xb2', accountRef: other, deleted: false, replyTo: '0xA1', text: 'reply' },
      { postId: '0xc3', accountRef: me, deleted: false, replyTo: '0xa1', text: 'self reply' }
    ],
    likes: [{ accountRef: other, postId: '0xa1', position: [2, 0, 0] }, { accountRef: me, postId: '0xa1', position: [3, 0, 0] }],
    recaws: [{ accountRef: other, postId: '0xA1', position: [5, 0, 0] }],
    follows: [{ accountRef: other, target: me, position: [7, 0, 0] }, { accountRef: me, target: other, position: [8, 0, 0] }]
  };
  const items = buildNotifications(snapshot, me);
  assert.deepEqual(items.map((item) => [item.type, item.actor, item.position[0]]),
    [['follow', other, 7], ['recaw', other, 5], ['reply', other, 4], ['like', other, 2]]);
  assert.equal(countUnread(items, null), 4);
  assert.equal(countUnread(items, [4, 0, 0]), 2);
  assert.equal(countUnread(items, [9, 0, 0]), 0);
  assert.deepEqual(buildNotifications(snapshot, null), []);
  assert.deepEqual(buildNotifications({}, me), []);
});

test('follow lists: who an account follows and who follows it, newest first', () => {
  const snapshot = { follows: [
    { accountRef: 'a', target: 'b', position: [3, 0, 0] },
    { accountRef: 'a', target: 'c', position: [9, 1, 0] },
    { accountRef: 'c', target: 'a', position: [5, 0, 0] },
    { accountRef: 'b', target: 'a', position: [9, 0, 2] }
  ] };
  assert.deepEqual(followLists(snapshot, 'a'), { following: ['c', 'b'], followers: ['b', 'c'] });
  assert.deepEqual(followLists(snapshot, 'z'), { following: [], followers: [] });
  assert.deepEqual(followLists({}, 'a'), { following: [], followers: [] });
  assert.match(emptyFollowText('following', true), /フォローする/);
  assert.equal(emptyFollowText('followers'), 'まだフォロワーはいません。');
});

test('CAW NAME rules, prices and the names a wallet holds', async () => {
  const { nameProblem, priceOfLength, formatCaw, wholeCaw, ownedAccounts, PRICE_TABLE } = await import('../src/caw-names.mjs');
  assert.deepEqual(parseRoute('#/mint'), { view: 'mint' });
  assert.deepEqual(parseRoute(routeHref('post', 'demo-1')), { view: 'post', id: 'demo-1' });
  assert.deepEqual(parseRoute('#/post/'), { view: 'home' });
  assert.deepEqual(parseRoute(routeHref('login')), { view: 'login' });
  assert.equal(nameProblem('belle2'), null);
  assert.match(nameProblem(''), /入力/);
  assert.match(nameProblem('Belle'), /小文字/);
  assert.match(nameProblem('be_lle'), /a〜z/);
  assert.match(nameProblem('あ'), /a〜z/);
  assert.match(nameProblem('a'.repeat(33)), /32文字/);
  assert.equal(priceOfLength(1), 1_000_000_000_000n);
  assert.equal(priceOfLength(5), 200_000_000n);
  assert.equal(priceOfLength(8), 1_000_000n);
  assert.equal(priceOfLength(32), 1_000_000n);
  assert.throws(() => priceOfLength(33));
  // CawNamesV2 (production) allows 255 characters at the 8-or-more price.
  assert.equal(nameProblem('a'.repeat(255), 255), null);
  assert.match(nameProblem('a'.repeat(256), 255), /255文字/);
  assert.equal(priceOfLength(255, 255), 1_000_000n);
  assert.throws(() => priceOfLength(256, 255));
  assert.equal(PRICE_TABLE.length, 8);
  assert.equal(formatCaw(1234567n), '1,234,567');
  assert.equal(wholeCaw(4_000_000n * 10n ** 18n + 5n), 4_000_000n);
  const ref = (id) => 'cawdbp:eip155:31337:0xnames:' + id;
  const transfers = [
    { accountRef: ref(1), to: '0xAAA' }, { accountRef: ref(2), to: '0xbbb' },
    { accountRef: ref(10), to: '0xaaa' }, { accountRef: ref(2), to: '0xAaA' }, { accountRef: ref(1), to: '0xccc' }
  ];
  assert.deepEqual(ownedAccounts(transfers, '0xaaa').map((a) => a.tokenId), ['2', '10']);
  assert.deepEqual(ownedAccounts(transfers, ''), []);
});
