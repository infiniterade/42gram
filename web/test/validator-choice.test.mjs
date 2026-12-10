// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkValidator, choiceKey, readChoice, saveChoice, validatorBase } from '../src/validator-choice.mjs';

const C = { chainId: 421018n, anchor: '0x' + 'ab'.repeat(20), anchorVersion: 4, anchorFormat: 'bound-v1' };
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m }; };

test('a validator address is https (or this PC), without query, fragment or login', () => {
  assert.equal(validatorBase(' https://v.example/ '), 'https://v.example');
  assert.equal(validatorBase('https://v.example/relay/'), 'https://v.example/relay');
  assert.equal(validatorBase('http://127.0.0.1:8791'), 'http://127.0.0.1:8791');
  for (const bad of ['', 'v.example', 'http://v.example', 'https://v.example/?x=1', 'https://v.example/#a', 'https://u:p@v.example', 'javascript:alert(1)']) {
    assert.throws(() => validatorBase(bad), /https:\/\//, bad);
  }
});

test('the choice is kept per page in this browser; anything odd reads as the page\'s own', () => {
  const storage = memory();
  assert.deepEqual(readChoice(storage, 'production'), { kind: 'default' });
  saveChoice(storage, 'production', { kind: 'custom', url: 'https://v.example/' });
  assert.deepEqual(readChoice(storage, 'production'), { kind: 'custom', url: 'https://v.example' });
  assert.deepEqual(readChoice(storage, 'rehearsal'), { kind: 'default' }, 'another page keeps its own');
  saveChoice(storage, 'production', { kind: 'self' });
  assert.deepEqual(readChoice(storage, 'production'), { kind: 'self' });
  saveChoice(storage, 'production', { kind: 'default' });
  assert.equal(storage.m.has(choiceKey('production')), false);
  storage.setItem(choiceKey('production'), JSON.stringify({ kind: 'custom', url: 'http://evil.example' }));
  assert.deepEqual(readChoice(storage, 'production'), { kind: 'default' });
  storage.setItem(choiceKey('production'), '{broken');
  assert.deepEqual(readChoice(storage, 'production'), { kind: 'default' });
});

test('another validator is used only when it works for this chain, this anchor and this format', async () => {
  const health = (body, status = 200) => async () => ({ ok: status === 200, status, json: async () => body });
  const good = { chainId: '421018', anchorAddress: C.anchor.toUpperCase().replace('0X', '0x'), anchorVersion: 4, anchorFormat: 'bound-v1', minTipCaw: '10500' };
  assert.deepEqual(await checkValidator('https://v.example', { contracts: C, fetcher: health(good) }), { ok: true, minTipCaw: 10500n, validatorName: null });
  for (const [change, words] of [[{ chainId: '1' }, /別のチェーン/], [{ anchorAddress: '0x' + 'cd'.repeat(20) }, /別の Deposit/],
    [{ anchorVersion: 3 }, /別の Deposit/], [{ anchorFormat: undefined }, /署名形式/], [{ minTipCaw: 'x' }, /チップの下限/]]) {
    const answer = await checkValidator('https://v.example', { contracts: C, fetcher: health({ ...good, ...change }) });
    assert.equal(answer.ok, false);
    assert.match(answer.problem, words);
  }
  assert.match((await checkValidator('https://v.example', { contracts: C, fetcher: health(good, 503) })).problem, /使える状態ではありません/);
  assert.match((await checkValidator('https://v.example', { contracts: C, fetcher: async () => { throw new Error('down'); } })).problem, /つながりません/);
});
