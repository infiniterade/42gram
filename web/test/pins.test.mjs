// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Wallet } from 'ethers';
import {
  PIN_LIMITS, normalizePinList, pinListRequestBody, pinListTypedData, profileDomain, verifyPinListSignature
} from '../src/profile-schema.mjs';
import { fetchPinLists, savePinList } from '../src/profile-client.mjs';

const C = '0x' + '11'.repeat(20);
const ref = (n, chain = 421018) => `cawdbp:eip155:${chain}:${C}:${n}`;
const P1 = '0x' + 'a'.repeat(64), P2 = '0x' + 'b'.repeat(64), P3 = '0x' + 'c'.repeat(64);

test('a pin list: up to two post IDs, order kept, signed in the profile domain', async () => {
  assert.equal(PIN_LIMITS.maxPinned, 2);
  const wallet = Wallet.createRandom();
  const fields = normalizePinList({ account: ref(1), owner: wallet.address, pinned: [P2.toUpperCase().replace('0X', '0x'), P1], updatedAt: 100 });
  assert.deepEqual(fields.pinned, [P2, P1], 'lowercase, first stays first');
  const { domain, types, message } = pinListTypedData(fields);
  assert.deepEqual(domain, profileDomain(421018));
  assert.deepEqual(Object.keys(types), ['PinList']);
  const signature = await wallet.signTypedData(domain, types, message);
  assert.equal(verifyPinListSignature(fields, signature), wallet.address);
  assert.throws(() => verifyPinListSignature({ ...fields, pinned: [P1, P2] }, signature), /INVALID_SIGNATURE|署名/);
  assert.deepEqual(pinListRequestBody(fields, signature), { account: ref(1), owner: wallet.address, pinned: [P2, P1], updatedAt: 100, signature });
  for (const pinned of [[P1, P2, P3], [P1, P1], ['0x1234'], [123], 'x']) {
    assert.throws(() => normalizePinList({ account: ref(1), owner: wallet.address, pinned, updatedAt: 100 }), (e) => e.code === 'INVALID_PINS');
  }
  assert.deepEqual(normalizePinList({ account: ref(1), owner: wallet.address, pinned: [], updatedAt: 100 }).pinned, []);
});

test('the client reads pin lists (dropping anything malformed) and saves a signed list', async () => {
  const lists = { [ref(1)]: [P1, 'nope', P2, P3], [ref(2)]: [], bad: [P1], [ref(3)]: 'x' };
  const read = await fetchPinLists('https://p.test', async (url) => {
    assert.equal(url, 'https://p.test/v1/pins');
    return { ok: true, json: async () => ({ lists }) };
  });
  assert.deepEqual(read, { [ref(1)]: [P1, P2] }, 'at most two; empty and malformed lists dropped');

  const wallet = Wallet.createRandom();
  let sent;
  const saved = await savePinList('https://p.test', wallet, { account: ref(1), owner: wallet.address, pinned: [P1] }, async (url, init) => {
    assert.equal(url, 'https://p.test/v1/pins');
    assert.equal(init.method, 'PUT');
    sent = JSON.parse(init.body);
    return { ok: true, json: async () => ({ ok: true, pinned: sent.pinned }) };
  });
  assert.deepEqual(saved, [P1]);
  const fields = normalizePinList(sent);
  assert.equal(verifyPinListSignature(fields, sent.signature), wallet.address);
  await assert.rejects(savePinList('https://p.test', wallet, { account: ref(1), owner: wallet.address, pinned: [P1, P2, P3] }, async () => {
    throw new Error('must not be sent');
  }), (e) => e.code === 'INVALID_PINS' && /2件まで/.test(e.message));
});

test('the screen: pinned posts first on the account page (own, not deleted), and the 「…」 menu item', () => {
  const main = readFileSync(new URL('../src/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /const PIN_MAX = 2;/);
  assert.match(main, /filter\(\(p\) => p && p\.accountRef === ref && !p\.deleted\)/, 'only its own, not deleted');
  assert.match(main, /const pins = terms\.length \? \[\] : pinnedPosts\(ref\);/, 'not while searching');
  assert.match(main, /'固定された投稿'/);
  assert.match(main, /pinnedNow \? T\('固定を外す'\) : T\('プロフィールに固定する'\)/);
  assert.match(main, /loadBlockLists\(\), loadPinLists\(\)/);
});
