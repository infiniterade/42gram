// SPDX-License-Identifier: AGPL-3.0-or-later
// 🔔 (bells.mjs, 2026-12-06): the accounts whose new posts a CAW NAME wants among its
// notifications, kept in this browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BELLS_KEY, MAX_BELLS, bellsParam, createBells } from '../src/bells.mjs';

const fakeStorage = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), data };
};
const ME = 'cawdbp:eip155:421018001:0x685d8cfae1c6205f117569941c144454b6733eeb:4';
const other = (n) => ME.replace(/:4$/, ':' + n);

test('turned on and off per CAW NAME, from now on, remembered in this browser', () => {
  const storage = fakeStorage();
  let clock = 1796000000500;
  const bells = createBells(storage, () => clock);
  assert.equal(bells.has(ME, other(7)), false);
  assert.equal(bells.set(ME, other(7), true), true);
  clock += 60000;
  assert.equal(bells.set(ME, other(8), true), true);
  assert.deepEqual(bells.list(ME), [{ ref: other(7), since: 1796000000 }, { ref: other(8), since: 1796000060 }]);
  assert.deepEqual(bells.list(other(9)), []);
  // Again on keeps the first time; your own name cannot be one.
  assert.equal(bells.set(ME, other(7), true), true);
  assert.equal(bells.list(ME)[0].since, 1796000000);
  assert.equal(bells.set(ME, ME, true), false);
  // Read back by another page of this browser.
  assert.deepEqual(createBells(storage).list(ME), bells.list(ME));
  assert.equal(bells.set(ME, other(7), false), true);
  assert.equal(bells.set(ME, other(8), false), true);
  assert.deepEqual(bells.list(ME), []);
  assert.deepEqual(JSON.parse(storage.data.get(BELLS_KEY)), {});
});

test('at most MAX_BELLS; a full list makes room from the accounts no longer followed', () => {
  const bells = createBells(fakeStorage(), () => 0);
  for (let i = 0; i < MAX_BELLS; i++) assert.equal(bells.set(ME, other(100 + i), true), true);
  assert.equal(bells.set(ME, other(7), true), false);
  assert.equal(bells.set(ME, other(7), true, { keep: (ref) => ref !== other(100) }), true);
  assert.equal(bells.has(ME, other(100)), false);
  assert.equal(bells.list(ME).length, MAX_BELLS);
});

test('a broken store means none; the address writes numbers for the own collection', () => {
  assert.deepEqual(createBells(fakeStorage({ [BELLS_KEY]: '{oops' })).list(ME), []);
  assert.deepEqual(createBells(fakeStorage({ [BELLS_KEY]: JSON.stringify({ [ME]: { [other(5)]: -1, [other(6)]: 'x', [other(7)]: 9, [ME]: 1 } }) })).list(ME),
    [{ ref: other(7), since: 9 }]);
  assert.equal(bellsParam(ME, [{ ref: other(7), since: 9 }, { ref: 'cawdbp:eip155:1:0x' + '22'.repeat(20) + ':3', since: 0 }]),
    '7@9,cawdbp:eip155:1:0x' + '22'.repeat(20) + ':3@0');
});
