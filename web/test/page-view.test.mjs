// SPDX-License-Identifier: AGPL-3.0-or-later
// What 42GRAM and 42Channel ask the Indexer for (page-view.mjs, idgram-view), and how they fall
// back to the whole snapshot when the Indexer has no views (2026-12-06).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { FOLLOW_PAGE, LIST_VIEWS, MAX_IDS, PAGE, pageOf, unreadOf, viewKey, viewQuery } from '../src/page-view.mjs';
import { parseRoute } from '../src/router.mjs';
import { readViewQuery } from '../../indexer/src/page-views.mjs';
import { SITES } from '../src/site-config.mjs';
import { siteMode } from '../src/view-mode.mjs';

const REF = 'cawdbp:eip155:421018001:0x685d8cfae1c6205f117569941c144454b6733eeb:4';
const ask = (hash, options) => Object.fromEntries(viewQuery(parseRoute(hash), options));

test('each page asks for its own list, 30 at a time (50 for follow lists), as the Indexer reads it', () => {
  assert.equal(PAGE, 30);
  assert.equal(FOLLOW_PAGE, 50);
  assert.deepEqual(ask('#/', { viewer: REF, limit: 30, seen: [5, 0, 1] }), { view: 'home', limit: '30', viewer: REF, seen: '5.0.1' });
  assert.deepEqual(ask('#/u/' + encodeURIComponent(REF) + '?q=cafe', { limit: 60, pins: ['0x' + 'aa'.repeat(32)] }),
    { view: 'account', ref: REF, q: 'cafe', pins: '0x' + 'aa'.repeat(32), limit: '60' });
  assert.deepEqual(ask('#/u/' + encodeURIComponent(REF) + '/followers', { limit: 50 }), { view: 'follows', ref: REF, list: 'followers', limit: '50' });
  assert.deepEqual(ask('#/post/0x' + 'ab'.repeat(32), { limit: 30 }), { view: 'post', id: '0x' + 'ab'.repeat(32), limit: '30' });
  assert.deepEqual(ask('#/q/QxUuzHreFFB', { limit: 30 }), { view: 'post', short: 'QxUuzHreFFB', limit: '30' });
  assert.deepEqual(ask('#/search?q=a%20b', { limit: 30 }), { view: 'search', q: 'a b', limit: '30' });
  assert.deepEqual(ask('#/notifications', { viewer: REF, limit: 30 }), { view: 'notifications', limit: '30', viewer: REF });
  assert.deepEqual(ask('#/settings', { viewer: REF, limit: 30 }), { view: 'none', senders: '1', viewer: REF });
  assert.deepEqual(ask('#/mint', { limit: 30 }), { view: 'none' });
  // Bookmarks: the ids of the first `limit`, newest first, never more than MAX_IDS.
  const ids = Array.from({ length: 400 }, (_, i) => '0x' + String(i).padStart(64, '0'));
  assert.equal(ask('#/bookmarks', { limit: 60, bookmarks: ids }).ids.split(',').length, 60);
  assert.equal(ask('#/bookmarks', { limit: 900, bookmarks: ids }).ids.split(',').length, MAX_IDS);
  // About to write: the CAW NAMEs and the events, with the page's own view.
  assert.deepEqual(ask('#/', { limit: 30, write: { accounts: [REF], events: ['0x' + 'cc'.repeat(32)] } }),
    { view: 'home', limit: '30', write: REF, events: '0x' + 'cc'.repeat(32) });
  // Every query reads as the Indexer reads it.
  for (const hash of ['#/', '#/notifications', '#/search?q=x', '#/u/' + encodeURIComponent(REF), '#/post/0x' + 'ab'.repeat(32), '#/settings']) {
    assert.doesNotThrow(() => readViewQuery(viewQuery(parseRoute(hash), { viewer: REF, limit: 30 })), hash);
  }
});

test('one 「もっと見る」 count per list: the page, the account, the words searched', () => {
  assert.equal(viewKey(parseRoute('#/')), 'home');
  assert.equal(viewKey(parseRoute('#/u/x?q=a')), 'account|x|a');
  assert.notEqual(viewKey(parseRoute('#/u/x?q=a')), viewKey(parseRoute('#/u/x?q=b')));
  assert.equal(viewKey(parseRoute('#/post/0xAB')), 'post|0xab');
  assert.equal(viewKey(parseRoute('#/mint')), 'none');
  assert.equal(pageOf(parseRoute('#/u/x/following')), 50);
  // Who liked a post (2026-12-09): its own list, 50 at a time, read with the Indexer's likers view.
  const id = '0x' + 'ab'.repeat(32);
  assert.deepEqual(parseRoute('#/post/' + id + '/likes'), { view: 'likes', id });
  assert.equal(viewKey(parseRoute('#/post/' + id + '/likes')), 'likes|' + id);
  assert.equal(pageOf(parseRoute('#/post/' + id + '/likes')), 50);
  const likers = viewQuery(parseRoute('#/post/' + id + '/likes'), { limit: 50, viewer: REF });
  assert.equal(likers.get('view'), 'likers');
  assert.deepEqual(readViewQuery(likers), { ...readViewQuery(likers), view: 'likers', id, limit: 50 });
  assert.deepEqual([...LIST_VIEWS].sort(), ['account', 'bookmarks', 'follows', 'home', 'likes', 'notifications', 'post', 'search']);
});

test('unread notifications from the Indexer; none once the newest has been seen here', () => {
  assert.equal(unreadOf({ unread: 4, newest: [9, 0, 0] }, [5, 0, 0]), 4);
  assert.equal(unreadOf({ unread: 4, newest: [9, 0, 0] }, [9, 0, 0]), 0);
  assert.equal(unreadOf(undefined, null), null);
});

test('only the sites with a Worker Indexer ask for views; the others read the whole snapshot', () => {
  const testnet = siteMode(SITES.testnet);
  assert.equal(testnet.viewUrl, SITES.testnet.indexer + '/api/names-v4/idgram-view');
  assert.equal(testnet.stateUrl, SITES.testnet.indexer + '/api/names-v4/idgram-state');
});

test('42GRAM and 42Channel read views, and the whole snapshot from an Indexer without them (404)', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /let viewsOn = Boolean\(MODE\.viewUrl\);/);
  assert.match(main, /if \(response\.status === 404\) viewsOn = false;/);
  assert.match(main, /response = await fetch\(MODE\.stateUrl, \{ cache: 'no-store' \}\);/);
  // A write is checked against the history of its CAW NAMEs at the same block.
  assert.match(main, /async function syncedSnapshot\(want = \{\}\)/);
  assert.match(main, /write: viewsOn && accounts\.length \? \{ accounts, events: want\?\.events \|\| \[\] \} : null/);
  assert.match(main, /feed\.append\(moreButton\(route\)\)/);
  const chain = await readFile(new URL('../src/bbs-chain.mjs', import.meta.url), 'utf8');
  assert.match(chain, /if \(response\.status === 404\) viewsOn = false; \/\/ an Indexer from before idgram-view/);
  assert.match(chain, /async function synced\(want = \{\}\)/);
  // Every check of a write names its CAW NAME and the events it waits for (trial-writer.mjs want()).
  const writer = await readFile(new URL('../src/trial-writer.mjs', import.meta.url), 'utf8');
  assert.equal((writer.match(/await resync\(\)/g) || []).length, 0);
  assert.match(writer, /index === BigInt\(accountHistory\(snapshot, ctx\.accountRef\)\.events\)/);
});

test('ホーム → フォロー中 and 🔔 go to the Indexer as it reads them (2026-12-06)', () => {
  assert.deepEqual(parseRoute('#/following'), { view: 'home', feed: 'following' });
  assert.equal(viewKey(parseRoute('#/following')), 'home|following');
  assert.equal(viewKey(parseRoute('#/')), 'home');
  assert.deepEqual(ask('#/following', { viewer: REF, limit: 30 }), { view: 'home', feed: 'following', limit: '30', viewer: REF });
  const other = (n) => REF.replace(/:4$/, ':' + n);
  const bells = [{ ref: other(7), since: 1796000000 }, { ref: other(12), since: 0 }, { ref: 'cawdbp:eip155:1:0x' + '11'.repeat(20) + ':5', since: 3 }];
  const q = ask('#/notifications', { viewer: REF, limit: 30, bells });
  // A CAW NAME of the viewer's own collection is just its number.
  assert.equal(q.bells, '7@1796000000,12@0,cawdbp:eip155:1:0x' + '11'.repeat(20) + ':5@3');
  const read = readViewQuery(viewQuery(parseRoute('#/notifications'), { viewer: REF, limit: 30, bells }));
  assert.deepEqual([...read.bells], bells.map((b) => [b.ref, b.since]));
  assert.equal(readViewQuery(viewQuery(parseRoute('#/following'), { viewer: REF, limit: 30 })).feed, 'following');
  // Nobody to notify without a viewer; a viewer's own name is never one of them.
  assert.equal(ask('#/', { limit: 30, bells }).bells, undefined);
  assert.equal(readViewQuery(new URLSearchParams({ view: 'home', bells: '7@1' })).bells.size, 0);
  assert.equal(readViewQuery(new URLSearchParams({ view: 'home', viewer: REF, bells: '4@1,7@x,8' })).bells.size, 1);
});
