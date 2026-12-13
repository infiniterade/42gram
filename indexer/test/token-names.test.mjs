// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { Interface } from 'ethers';
import { MAX_CARD_IMAGE, createNameResolver, imageFromTokenUri, nameFromTokenUri } from '../real-post-trial/token-names.mjs';

const NFT = '0x2B8878725CC7906FADb40D315A97B68C4AF95040';
const ref = (id, nft = NFT, chain = 421018) => `cawdbp:eip155:${chain}:${nft.toLowerCase()}:${id}`;
const abi = new Interface(['function tokenURI(uint256 tokenId) view returns (string)']);
const inline = (value) => 'data:application/json;base64,' + Buffer.from(JSON.stringify(value)).toString('base64');
const encode = (uri) => abi.encodeFunctionResult('tokenURI', [uri]);

test('reads the name from an inline JSON tokenURI and nothing else', () => {
  assert.equal(nameFromTokenUri(inline({ name: 'mineoshi', description: 'x', image: 'data:image/svg+xml;base64,AAAA' })), 'mineoshi');
  assert.equal(nameFromTokenUri(inline({ name: '42' })), '42');
  assert.equal(nameFromTokenUri('data:application/json,' + encodeURIComponent('{"name":"caw"}')), 'caw');
  assert.equal(nameFromTokenUri('data:application/json;utf8,' + encodeURIComponent('{"name":"x"}')), 'x');
  // Not an inline document: never followed.
  for (const uri of ['https://example.invalid/2.json', 'ipfs://bafy/2', 'data:text/html;base64,PGI+', '', null, 42]) {
    assert.equal(nameFromTokenUri(uri), null);
  }
  // Names that could mislead on screen are not shown.
  // caw.is names are 1–255 characters (CawNamesV2).
  assert.equal(nameFromTokenUri(inline({ name: 'a'.repeat(255) })), 'a'.repeat(255));
  for (const name of ['Mineoshi', 'mine oshi', 'a'.repeat(256), '', '<b>x</b>', 'ｍｉｎｅ', 7, null, { a: 1 }]) {
    assert.equal(nameFromTokenUri(inline({ name })), null);
  }
  assert.equal(nameFromTokenUri('data:application/json;base64,' + Buffer.from('not json').toString('base64')), null);
  assert.equal(nameFromTokenUri('data:application/json;base64,!!!'), null);
  assert.equal(nameFromTokenUri(inline({ name: 'a' }) + 'x'.repeat(200_000)), null);
});

test('resolves names by read-only tokenURI calls to the configured collection', async () => {
  const calls = [];
  const names = { 1: 'elon', 2: 'mineoshi', 3: 'caw' };
  const rpc = async (method, params) => {
    calls.push([method, params]);
    const id = Number(abi.decodeFunctionData('tokenURI', params[0].data)[0]);
    return encode(inline({ name: names[id] }));
  };
  const resolve = createNameResolver({ rpc, chainId: 421018, collection: NFT });
  const transfers = [{ accountRef: ref(2) }, { accountRef: ref(1) }, { accountRef: ref(2) }, { accountRef: ref(3) },
    { accountRef: ref(9, '0x' + '11'.repeat(20)) }, { accountRef: ref(4, NFT, 31337) }, { accountRef: 'junk' }, null];
  assert.deepEqual(await resolve(transfers), { [ref(2)]: 'mineoshi', [ref(1)]: 'elon', [ref(3)]: 'caw' });
  assert.equal(calls.length, 3);
  for (const [method, params] of calls) {
    assert.equal(method, 'eth_call');
    assert.equal(params[0].to, NFT);
    assert.deepEqual(Object.keys(params[0]), ['to', 'data']);
    assert.equal(params[1], 'latest');
  }
  // Answers are remembered for a while.
  await resolve(transfers);
  assert.equal(calls.length, 3);
});

test('a failed or unusable lookup shows no name and is tried again', async () => {
  let down = true, clock = 0;
  const rpc = async (method, params) => {
    const id = Number(abi.decodeFunctionData('tokenURI', params[0].data)[0]);
    if (id === 1 && down) throw new Error('offline');
    if (id === 3) return encode('https://example.invalid/3.json');
    if (id === 4) return '0x';
    return encode(inline({ name: 'name' + id }));
  };
  const resolve = createNameResolver({ rpc, chainId: 421018, collection: NFT, now: () => clock, ttl: 1000 });
  const transfers = [1, 2, 3, 4].map((id) => ({ accountRef: ref(id) }));
  assert.deepEqual(await resolve(transfers), { [ref(2)]: 'name2' });
  down = false;
  assert.deepEqual(await resolve(transfers), { [ref(1)]: 'name1', [ref(2)]: 'name2' });
  // After the keeping time, a failure keeps the earlier answer.
  clock = 5000; down = true;
  assert.deepEqual(await resolve(transfers), { [ref(1)]: 'name1', [ref(2)]: 'name2' });
});

test('a name claimed by two accounts is shown for neither', async () => {
  const rpc = async (method, params) => {
    const id = Number(abi.decodeFunctionData('tokenURI', params[0].data)[0]);
    return encode(inline({ name: id === 3 ? 'caw' : 'elon' }));
  };
  const resolve = createNameResolver({ rpc, chainId: 421018, collection: NFT });
  assert.deepEqual(await resolve([1, 2, 3].map((id) => ({ accountRef: ref(id) }))), { [ref(3)]: 'caw' });
});

test('does not wait for a slow source; the answer arrives on a later request', async () => {
  let release;
  const gate = new Promise((done) => { release = done; });
  const rpc = async () => { await gate; return encode(inline({ name: 'slow' })); };
  const resolve = createNameResolver({ rpc, chainId: 421018, collection: NFT, wait: 20 });
  assert.deepEqual(await resolve([{ accountRef: ref(1) }]), {});
  release();
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(await resolve([{ accountRef: ref(1) }]), { [ref(1)]: 'slow' });
});

test('the card picture: an inline SVG or PNG only, and the same reads give it (CAWGRAM icons, 2026-12-12)', async () => {
  const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(imageFromTokenUri(inline({ name: 'caw', image: svg })), svg);
  assert.equal(imageFromTokenUri(inline({ name: 'caw', image: png })), png);
  for (const image of ['https://example.invalid/card.svg', 'ipfs://bafy/card.svg', 'data:text/html;base64,PGI+',
    'data:image/svg+xml,<svg onload="x()"/>', 'data:image/svg+xml;base64,AA AA', 'data:image/svg+xml;base64,' + 'A'.repeat(MAX_CARD_IMAGE), '', null, 7]) {
    assert.equal(imageFromTokenUri(inline({ name: 'caw', image })), null, String(image).slice(0, 40));
  }
  assert.equal(imageFromTokenUri('https://example.invalid/1.json'), null);

  const calls = [];
  const rpc = async (method, params) => {
    calls.push(params);
    const id = Number(abi.decodeFunctionData('tokenURI', params[0].data)[0]);
    return encode(inline({ name: 'name' + id, image: id === 2 ? 'https://example.invalid/2.svg' : svg }));
  };
  const resolve = createNameResolver({ rpc, chainId: 421018, collection: NFT });
  assert.deepEqual(await resolve.cards([ref(1), ref(2), ref(1), ref(9, '0x' + '11'.repeat(20)), 'junk']), { cards: { [ref(1)]: svg }, pending: [] });
  assert.equal(calls.length, 2, 'another collection or a malformed ref is never read');
  assert.deepEqual(await resolve([{ accountRef: ref(1) }, { accountRef: ref(2) }]), { [ref(1)]: 'name1', [ref(2)]: 'name2' });
  assert.equal(calls.length, 2, 'names and pictures come from the same kept reads');

  // A card the node did not give is pending (asked again), not "no picture" (audit, 2026-12-12).
  let down = true;
  const flaky = createNameResolver({ rpc: async (method, params) => {
    const id = Number(abi.decodeFunctionData('tokenURI', params[0].data)[0]);
    if (down && id === 3) throw new Error('node down');
    return encode(inline({ name: 'name' + id, image: svg }));
  }, chainId: 421018, collection: NFT });
  assert.deepEqual(await flaky.cards([ref(1), ref(3)]), { cards: { [ref(1)]: svg }, pending: [ref(3)] });
  down = false;
  assert.deepEqual(await flaky.cards([ref(1), ref(3)]), { cards: { [ref(1)]: svg, [ref(3)]: svg }, pending: [] });
});
