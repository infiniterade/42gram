// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { activeSenders, knownSenders, validatorNameRef } from '../src/validator-stats.mjs';
import { checkValidator } from '../src/validator-choice.mjs';
import { modeOf } from '../src/view-mode.mjs';

const C = '0x' + 'ab'.repeat(20);
const ref = (n) => `cawdbp:eip155:421018:${C}:${n}`;
const anchor = (author, validator, tip, at, publisher = '0xV1') =>
  ({ accountRef: ref(author), validator: ref(validator), payment: { action: 0, receiver: null, tip: String(tip) }, anchoredAt: String(at), publisher });

test('senders from the chain: counts, tips, last time and wallets; 自分で送る is not a sender', () => {
  const list = activeSenders([
    anchor(10, 3, 5, 1000), anchor(11, 3, 7, 1500, '0xV2'), anchor(12, 5, 1, 1200),
    anchor(13, 13, 0, 1600), // 自分で送る: the author's own name
    { accountRef: ref(14), validator: null, payment: null }, // V2/V3 or invalid: nothing to count
    { ...anchor(15, 3, 'x', 'y') } // a tip or time it cannot read still counts the event
  ]);
  assert.deepEqual(list.map((s) => s.ref), [ref(3), ref(5)]);
  assert.equal(list[0].events, 3);
  assert.equal(list[0].tipsCaw, 12n);
  assert.equal(list[0].lastAt, 1500);
  assert.deepEqual(list[0].wallets, ['0xV1', '0xV2']);
  assert.deepEqual(activeSenders(undefined), []);
});

test('the CAW NAME a sender names in /v1/health, as an account key', () => {
  assert.equal(validatorNameRef(421018, { contract: C.toUpperCase().replace('0X', '0x'), tokenId: '3' }), ref(3));
  assert.equal(validatorNameRef(421018, null), null);
  assert.equal(validatorNameRef(421018, { contract: 'nope', tokenId: '3' }), null);
});

test('known senders: the site\'s own first, then others; https only, no repeats', () => {
  assert.deepEqual(knownSenders('https://a.example/', [{ url: 'https://b.example' }, 'https://a.example', 'http://evil.example', 'nope']), [
    { url: 'https://a.example', own: true }, { url: 'https://b.example', own: false }
  ]);
  const mode = modeOf('rehearsal');
  assert.equal(mode.knownValidators[0].url, mode.validatorUrl);
  assert.equal(mode.knownValidators[0].own, true);
});

test('checking a sender also returns the CAW NAME its tips go to', async () => {
  const contracts = { chainId: 421018, anchor: C, anchorVersion: 4, anchorFormat: 'bound-v1' };
  const body = { chainId: 421018, anchorAddress: C, anchorVersion: 4, anchorFormat: 'bound-v1', minTipCaw: '10', validatorName: { contract: C, tokenId: '3' } };
  const answer = await checkValidator('https://v.example', { contracts, fetcher: async () => ({ ok: true, json: async () => body }) });
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.validatorName, { contract: C, tokenId: '3' });
});

test('the screen: 送り役の一覧 in 設定, and a notice under the post box when the sender does not answer', () => {
  const main = readFileSync(new URL('../src/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /box\.append\(validatorList\(\(choice\) => choose\(choice\)\)\);/);
  assert.match(main, /'チェーンの記録にある送り役'/);
  assert.doesNotMatch(main, /件・チップ '/, 'the tips a sender received are not listed');
  assert.match(main, /T\('送り役（バリデーター）が使えません：\{senderDown\} ', \{ senderDown \}\)/);
  assert.match(main, /setInterval\(\(\) => \{ if \(!document\.hidden\) checkSender\(\); \}, 5 \* 60 \* 1000\)/);
  // Declared before anything can draw the post box.
  assert.ok(main.indexOf('let senderDown = null;') < main.indexOf('function renderComposer()'));
  const config = readFileSync(new URL('../src/site-config.mjs', import.meta.url), 'utf8');
  assert.equal((config.match(/validators: \[\]/g) || []).length, 3, 'production, rehearsal and testnet');
});
