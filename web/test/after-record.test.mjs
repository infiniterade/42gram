// SPDX-License-Identifier: AGPL-3.0-or-later
// After a record (2026-12-11, the owner: a ❤ on ホーム showed only after 更新): the page reads its list
// again with the record, drops the lists kept from before, and never shows a read of a page that was
// asked for before the one already on screen.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8');
const between = (from, to) => {
  const start = main.indexOf(from);
  assert.ok(start >= 0, from);
  const end = main.indexOf(to, start + from.length);
  assert.ok(end > start, to);
  return main.slice(start, end);
};

test('each page shows only its newest read: a slower, earlier read does not replace it', () => {
  const body = between('async function refresh({ quiet = false, write = null } = {}) {', '\n}\n');
  assert.match(body, /const asked = views\.ask\(\);/);
  // the order is checked before anything on screen changes (the rules: view-order.test.mjs)
  const check = body.indexOf('if (!views.show(key, asked)) return info;');
  assert.ok(check > 0);
  for (const change of ['viewShown = key;', 'state.snapshot = withoutSpaces(info.snapshot);', 'renderFeed();']) {
    assert.ok(body.indexOf(change) > check, change);
  }
  // a read of another page is kept for that page only when it is that page's newest (2026-12-13)
  const away = body.indexOf('if (viewsOn && viewKey(state.route) !== key) { if (!write) views.keep(key, info, asked); return info; }');
  assert.ok(away > 0 && away < check);
  // a read with a write's history is not kept, and the older kept list of its page goes
  assert.match(body, /if \(write\) views\.forget\(key\);\s*else views\.keep\(key, info, asked\);/);
  // nothing else keeps or drops lists
  assert.doesNotMatch(main, /viewCache|readShown|readsAsked/);
});

test('after a record, the page drops the kept lists and reads its own again with the record', () => {
  const after = between('async function afterRecord(commitment = null) {', '\n}\n');
  assert.match(after, /views\.drop\(\);/);
  assert.match(after, /events: commitment \? \[commitment\] : \[\]/);
  assert.match(after, /await refresh\(\{ quiet: true, write \}\)/);
  // reads only: nothing is signed or sent there
  assert.doesNotMatch(after, /sign|send|publish|handOver/i);
  const publish = between('async function publishMainnet(buildBody) {', '\n}\n');
  assert.match(publish, /sent = await writer\.sendDirect\(prepared/);
  assert.match(publish, /sent = await writer\.handOver\(prepared/);
  assert.equal(publish.match(/await afterRecord\(sent\?\.commitment\);/g).length, 2);
  // the record's own checks come first: afterRecord runs only once the writer has returned
  assert.ok(publish.indexOf('await afterRecord(sent?.commitment);') > publish.indexOf('writer.handOver(prepared'));
  const own = between('async function sendOwnClick() {', '\n}\n');
  assert.match(own, /await afterRecord\(result\.commitment\);/);
});
