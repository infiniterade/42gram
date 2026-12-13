// SPDX-License-Identifier: AGPL-3.0-or-later
// The order of 42GRAM's reads of the Indexer and the lists kept from them (view-order.mjs, main.mjs refresh).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createViewOrder } from '../src/view-order.mjs';

// What main.mjs refresh does with an answer: on the page it was read for, shown (and kept unless it
// carried a write's history); on another page, only kept.
function arrive(views, { page, here, n, answer, write = false }) {
  if (page !== here) { if (!write) views.keep(page, answer, n); return 'away'; }
  if (!views.show(page, n)) return 'stale';
  if (write) views.forget(page);
  else views.keep(page, answer, n);
  return 'shown';
}

test('on its page, a slower read asked for earlier is not shown after a later one', () => {
  const views = createViewOrder();
  const first = views.ask(), second = views.ask();
  assert.equal(arrive(views, { page: 'home', here: 'home', n: second, answer: 'B' }), 'shown');
  assert.equal(arrive(views, { page: 'home', here: 'home', n: first, answer: 'A' }), 'stale');
  assert.equal(views.get('home'), 'B');
});

test('a slower read that comes back after the page was left never replaces the newer kept list (2026-12-13)', () => {
  const views = createViewOrder();
  const slow = views.ask();          // ホーム opened: its read is slow
  const fresh = views.ask();         // 更新: comes back first and is shown
  assert.equal(arrive(views, { page: 'home', here: 'home', n: fresh, answer: 'with the like' }), 'shown');
  // the viewer goes to another page; the slow read comes back now
  assert.equal(arrive(views, { page: 'home', here: 'notifications', n: slow, answer: 'before the like' }), 'away');
  // back on ホーム, the kept list is the newer one (ensureView shows it without reading again)
  assert.equal(views.get('home'), 'with the like');
});

test('a read kept while the page was away counts: an older read coming back on the page is not shown', () => {
  const views = createViewOrder();
  const older = views.ask(), newer = views.ask();
  assert.equal(arrive(views, { page: 'home', here: 'search', n: newer, answer: 'new' }), 'away');
  assert.equal(views.get('home'), 'new');
  // the viewer is back on ホーム (shown from what was kept); the older read comes back
  assert.equal(arrive(views, { page: 'home', here: 'home', n: older, answer: 'old' }), 'stale');
  assert.equal(views.get('home'), 'new');
});

test('after a record, reads already on their way are not kept; reads asked for after it are', () => {
  const views = createViewOrder();
  const before = views.ask();
  assert.equal(arrive(views, { page: 'home', here: 'home', n: before, answer: 'kept' }), 'shown');
  const onTheWay = views.ask();       // a read of another page, still on its way
  views.drop();                       // afterRecord
  assert.equal(views.has('home'), false);
  assert.equal(arrive(views, { page: 'account', here: 'home', n: onTheWay, answer: 'before the record' }), 'away');
  assert.equal(views.has('account'), false);
  const after = views.ask();
  assert.equal(arrive(views, { page: 'account', here: 'home', n: after, answer: 'after the record' }), 'away');
  assert.equal(views.get('account'), 'after the record');
});

test('a read with a write\'s history is shown, not kept, and the older kept list of its page goes', () => {
  const views = createViewOrder();
  const plain = views.ask();
  arrive(views, { page: 'home', here: 'home', n: plain, answer: 'plain' });
  const write = views.ask();
  assert.equal(arrive(views, { page: 'home', here: 'home', n: write, answer: 'with history', write: true }), 'shown');
  assert.equal(views.has('home'), false);
  // the plain read is now older than what was shown: not kept either if it came back again
  assert.equal(views.keep('home', 'plain', plain), false);
});

test('only the last lists are kept, the oldest going first', () => {
  const views = createViewOrder({ size: 2 });
  for (const page of ['a', 'b', 'c']) views.keep(page, page, views.ask());
  assert.equal(views.size, 2);
  assert.equal(views.has('a'), false);
  assert.deepEqual([views.get('b'), views.get('c')], ['b', 'c']);
});
