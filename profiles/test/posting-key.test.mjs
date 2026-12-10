// SPDX-License-Identifier: AGPL-3.0-or-later
// A posting key may sign a CAW NAME's profile, pins and blocks when its holder gave it
// 「プロフィール・固定・ブロック」 (bit 12, 2026-12-06): the Worker reads the key from the chain on
// every write. Runs the Worker's fetch() in Node, on a stand-in D1 (indexer/test/fake-d1.mjs) and
// a made-up chain answering eth_call (worker.test.mjs runs the rest on Miniflare).
import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Interface, Wallet, getAddress } from 'ethers';
import worker from '../src/worker.mjs';
import { fakeD1 } from '../../indexer/test/fake-d1.mjs';
import {
  PROFILE_KEY_BIT, blockListRequestBody, blockListTypedData, normalizeBlockList, normalizePinList, normalizeProfile,
  pinListRequestBody, pinListTypedData, profileRequestBody, profileTypedData
} from '../../web/src/profile-schema.mjs';

const CHAIN = 421018001;
const NAMES = '0x685d8cfae1c6205f117569941c144454b6733eeb';
const ANCHOR = '0xc486cb8aad8122e9062bdafcaddb85e5a0f86b8a';
const ORIGIN = 'https://42g-testnet.pages.dev';
const holder = new Wallet('0x' + '01'.padStart(64, '0'));
const stranger = new Wallet('0x' + '02'.padStart(64, '0'));
const key = new Wallet('0x' + '03'.padStart(64, '0'));
const ref = (token) => `cawdbp:eip155:${CHAIN}:${NAMES}:${token}`;
const abi = new Interface([
  'function ownerOf(uint256) view returns (address)',
  'function delegationOf(address,uint256,address) view returns (uint64,uint64,uint64,uint32,uint32,uint64,uint64)',
  'function delegateEpoch(address,uint256) view returns (uint32)',
  'function transferRevision(uint256) view returns (uint64)'
]);
const SCOPE = 0b1_1100_1011_1111; // the suggested scope, with bit 12
const now = () => Math.floor(Date.now() / 1000);

// The made-up chain: every name is the holder's; keys by token.
let keys, epochs, revisions;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (!url.startsWith('https://rpc.test')) return realFetch(input, init);
  const calls = JSON.parse(init.body);
  const answers = calls.map((call) => {
    const { to, data } = call.params[0];
    const name = abi.parseTransaction({ data }).name;
    const args = abi.decodeFunctionData(name, data);
    let result;
    if (name === 'ownerOf') result = abi.encodeFunctionResult(name, [holder.address]);
    if (name === 'transferRevision') result = abi.encodeFunctionResult(name, [revisions.get(String(args[0])) ?? 0n]);
    if (name === 'delegateEpoch') result = abi.encodeFunctionResult(name, [epochs.get(String(args[1])) ?? 0n]);
    if (name === 'delegationOf') {
      assert.equal(to.toLowerCase(), ANCHOR);
      const d = keys.get(String(args[1]) + ':' + getAddress(args[2]));
      result = abi.encodeFunctionResult(name, d ? [d.revision, d.expiresAt, 1500000n, d.epoch, d.scope, 0n, 0n] : [0n, 0n, 0n, 0n, 0n, 0n, 0n]);
    }
    return { jsonrpc: '2.0', id: call.id, result };
  });
  return new Response(JSON.stringify(answers), { headers: { 'content-type': 'application/json' } });
};
after(() => { globalThis.fetch = realFetch; });

let env;
beforeEach(async () => {
  keys = new Map(); epochs = new Map(); revisions = new Map();
  const DB = fakeD1();
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/--[^\n]*/g, '');
  await DB.batch(schema.split(';').map((sql) => sql.trim()).filter(Boolean).map((sql) => DB.prepare(sql)));
  env = { DB, CHAIN_ID: String(CHAIN), ACCOUNT_COLLECTIONS: NAMES, RPC_URL: 'https://rpc.test', ALLOWED_ORIGINS: ORIGIN,
    ANCHOR_ADDRESS: ANCHOR, MEDIA_UPLOADS: 'off' };
});
const allow = (token, signer, over = {}) => keys.set(String(token) + ':' + signer.address,
  { revision: 0n, expiresAt: BigInt(now() + 86400), epoch: 0n, scope: SCOPE, ...over });
const call = async (method, path, body) => {
  const response = await worker.fetch(new Request('https://photos.test' + path, { method,
    headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: response.status, body: await response.json() };
};
async function pin(token, signer, pinned = ['0x' + 'ab'.repeat(32)]) {
  const fields = normalizePinList({ account: ref(token), owner: holder.address, pinned, updatedAt: now() });
  const { domain, types, message } = pinListTypedData(fields);
  return call('PUT', '/v1/pins', pinListRequestBody(fields, await signer.signTypedData(domain, types, message)));
}

test('the holder signs, as before', async () => {
  const answer = await pin(1, holder);
  assert.deepEqual([answer.status, answer.body.ok], [200, true]);
});

test('a live key given 「プロフィール・固定・ブロック」 signs pins, blocks and the profile; the holder stays the owner', async () => {
  allow(2, key);
  const pinned = await pin(2, key);
  assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
  const lists = await call('GET', '/v1/pins');
  assert.deepEqual(lists.body.lists[ref(2)], ['0x' + 'ab'.repeat(32)]);
  const blockFields = normalizeBlockList({ account: ref(2), owner: holder.address, blocked: [ref(9)], updatedAt: now() });
  const b = blockListTypedData(blockFields);
  const blocked = await call('PUT', '/v1/blocks', blockListRequestBody(blockFields, await key.signTypedData(b.domain, b.types, b.message)));
  assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
  const profileFields = normalizeProfile({ account: ref(2), owner: holder.address, name: 'key signed', bio: '', avatar: null, updatedAt: now() });
  const p = profileTypedData(profileFields);
  const saved = await call('PUT', '/v1/profiles', profileRequestBody(profileFields, await key.signTypedData(p.domain, p.types, p.message)));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.profile.owner, holder.address);
});

test('a key the chain does not allow now is refused (KEY_NOT_ALLOWED)', async () => {
  const refused = async (token, over) => {
    allow(token, key, over);
    const answer = await pin(token, key);
    assert.deepEqual([answer.status, answer.body.error], [403, 'KEY_NOT_ALLOWED'], Object.keys(over).join() || 'chain');
  };
  await refused(3, { scope: SCOPE & ~(1 << PROFILE_KEY_BIT) }); // not given the profile (a key permitted before)
  await refused(4, { expiresAt: BigInt(now() - 1) }); // past its time
  epochs.set('5', 1n); await refused(5, {}); // 「すべての鍵を取り消す」 after it was set
  revisions.set('6', 1n); await refused(6, {}); // the name moved after it was set
  const never = await pin(7, key); // never set
  assert.deepEqual([never.status, never.body.error], [403, 'KEY_NOT_ALLOWED']);
});

test('someone else\'s signature is no key; without ANCHOR_ADDRESS only the holder signs', async () => {
  const other = await pin(8, stranger);
  assert.deepEqual([other.status, other.body.error], [403, 'KEY_NOT_ALLOWED']);
  delete env.ANCHOR_ADDRESS;
  allow(10, key);
  const off = await pin(10, key);
  assert.deepEqual([off.status, off.body.error], [401, 'INVALID_SIGNATURE']);
  assert.equal((await pin(11, holder)).status, 200);
});
