// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeBatch, acceptedActions, readProcessedLog, splitMarker, nameFromCard, searchText, ACTION_PROCESSED, PROCESS_SELECTOR } from '../src/decode.mjs';
import { loadFixture } from './helpers.mjs';

const fx = loadFixture('ql1-sample.json.gz');
const logsOf = (hash) => fx.logs.filter((l) => l.transactionHash.toLowerCase() === hash.toLowerCase());

test('every recorded batch decodes, and every ActionProcessed log finds its action', () => {
  let accepted = 0, rejected = 0, multi = 0;
  for (const tx of fx.txs) {
    const actions = decodeBatch(tx.input);
    assert.ok(actions && actions.length > 0, 'decodes ' + tx.hash);
    if (actions.length > 1) multi += 1;
    for (const a of actions) {
      assert.ok(a.type >= 0 && a.type <= 4, 'type ' + a.type);
      assert.match(a.cawId, /^0x[0-9a-f]{64}$/);
      assert.match(a.sender, /^0x[0-9a-f]{40}$/); // the signer; early batches were sent by a relayer
    }
    const r = acceptedActions(actions, logsOf(tx.hash));
    assert.equal(r.unmatchedLogs, 0, 'no ActionProcessed log without its action in ' + tx.hash);
    accepted += r.accepted.length; rejected += r.rejected;
  }
  assert.equal(accepted, fx.processedLogs);
  assert.ok(rejected > 0, 'the sample has rejected actions');
  assert.ok(multi > 0, 'the sample has batches with several actions');
});

test('a like and a recaw point at the post they are about, by cawId and author', () => {
  const posts = new Map();
  let checked = 0;
  for (const tx of fx.txs) {
    const { accepted } = acceptedActions(decodeBatch(tx.input), logsOf(tx.hash));
    for (const a of accepted) {
      if (a.type === 0) posts.set(a.cawId, a.senderId);
      if ((a.type === 1 || a.type === 2) && posts.has(a.cawId)) { assert.equal(a.receiverId, posts.get(a.cawId)); checked += 1; }
      if (a.type === 3 || a.type === 4) assert.ok(a.receiverId > 0);
    }
  }
  assert.ok(checked > 5);
});

test('inputs that are not a processActions call are not read', () => {
  assert.equal(decodeBatch('0x'), null);
  assert.equal(decodeBatch('0xa9059cbb' + '00'.repeat(64)), null);
  const one = fx.txs[0].input;
  assert.equal(decodeBatch(one.slice(0, one.length - 64)), null, 'cut short');
  assert.equal(decodeBatch(PROCESS_SELECTOR + 'zz'), null);
  assert.equal(readProcessedLog({ topics: ['0x' + '11'.repeat(32)], data: '0x' }), null);
  assert.equal(readProcessedLog({ topics: [ACTION_PROCESSED], data: '0x1234', logIndex: '0x0' }), null);
});

test('reply and quote markers are read only from the last line', () => {
  const id = '0x' + 'ab'.repeat(32);
  const b64 = Buffer.from(id.slice(2), 'hex').toString('base64url');
  assert.deepEqual(splitMarker('hello\n[caw:reply:' + b64 + ']'), { body: 'hello', kind: 'reply', parent: id });
  assert.deepEqual(splitMarker('[caw:quote:' + b64 + ']'), { body: '', kind: 'quote', parent: id });
  assert.equal(splitMarker('[caw:reply:' + b64 + ']\nnot last').kind, null);
  assert.equal(splitMarker('x\n[caw:reply:' + b64.slice(1) + ']').kind, null, 'too short');
  assert.equal(splitMarker('x\n[caw:like:' + b64 + ']').kind, null);
  assert.deepEqual(splitMarker('plain'), { body: 'plain', kind: null, parent: null });
});

test('names come from the cards', () => {
  const [id, card] = Object.entries(fx.cards)[0];
  assert.match(nameFromCard(card), /^[a-z0-9_]+$/, 'card ' + id);
  assert.equal(nameFromCard('data:application/json,' + encodeURIComponent('{"name":"neptune"}')), 'neptune');
  assert.equal(nameFromCard('data:application/json,' + encodeURIComponent('{"name":"<b>x</b>"}')), null);
  assert.equal(nameFromCard('https://example.com/x.json'), null);
  assert.equal(nameFromCard('data:application/json;base64,!!!'), null);
});

test('search text treats hiragana as katakana, as IDGRAM does', () => {
  assert.equal(searchText('ひらがな ＡＢＣ'), 'ヒラガナ abc');
});

test('the picture on a CawName card: an inline SVG or PNG only (2026-12-12)', async () => {
  const { imageFromCard, MAX_CARD_IMAGE } = await import('../src/decode.mjs');
  const card = (doc) => 'data:application/json;base64,' + Buffer.from(JSON.stringify(doc)).toString('base64');
  const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  assert.equal(imageFromCard(card({ name: 'neptune', image: svg })), svg);
  for (const image of ['https://example.invalid/x.svg', 'data:image/svg+xml,<svg/>', 'data:text/html;base64,PGI+',
    'data:image/svg+xml;base64,' + 'A'.repeat(MAX_CARD_IMAGE), null, 1]) {
    assert.equal(imageFromCard(card({ name: 'neptune', image })), null, String(image).slice(0, 30));
  }
  assert.equal(imageFromCard('https://example.invalid/1.json'), null);
  assert.equal(imageFromCard(null), null);
  const fx = loadFixture('ql1-sample.json.gz');
  assert.match(imageFromCard(fx.cards['190']), /^data:image\/svg\+xml;base64,/, 'a recorded QL1 card');
});
