// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { CHAIN_42, selectInfiniteDrive } from '../src/trial-wallet-network.mjs';

test('only requests the known network and checks the resulting chain', async () => {
  const requests=[];
  const wallet={request: async r=>{requests.push(r);return r.method==='eth_chainId'?'0x66c9a':null;}};
  await selectInfiniteDrive(wallet);
  assert.deepEqual(requests,[{method:'wallet_switchEthereumChain',params:[{chainId:'0x66c9a'}]},{method:'eth_chainId'}]);
});
test('does not claim success on rejection or an unexpected chain', async () => {
  await assert.rejects(selectInfiniteDrive({request: async r=>{if(r.method==='wallet_switchEthereumChain') throw Error('rejected');}}), /rejected/);
  await assert.rejects(selectInfiniteDrive({request: async r=>r.method==='eth_chainId'?'0x7a69':null}), /切り替わりません/);
});

test('the 42GRAM screen offers to add 42 Chain when the wallet does not know it, with fixed settings only', async () => {
  const requests = [];
  let known = false;
  const wallet = { request: async (r) => {
    requests.push(r);
    if (r.method === 'wallet_switchEthereumChain' && !known) throw Object.assign(new Error('Unrecognized chain ID "0x66c9a".'), { code: 4902 });
    if (r.method === 'wallet_addEthereumChain') { known = true; return null; }
    return r.method === 'eth_chainId' ? (known ? '0x66c9a' : '0x1') : null;
  } };
  assert.deepEqual(await selectInfiniteDrive(wallet, { add: true }), { added: true });
  assert.deepEqual(requests.map((r) => r.method), ['wallet_switchEthereumChain', 'wallet_addEthereumChain', 'eth_chainId']);
  assert.deepEqual(requests[1].params, [{ chainId: '0x66c9a', chainName: '42 Chain', rpcUrls: ['https://evm-rpc.infinitedrive.xyz'],
    nativeCurrency: { name: '42', symbol: '42', decimals: 18 }, blockExplorerUrls: ['https://scan.infinitedrive.xyz'] }]);
  assert.ok(Object.isFrozen(CHAIN_42) && Object.isFrozen(CHAIN_42.rpcUrls));
  // Known already: no add. Without { add }: the trial pages never add. Any other refusal is not an add.
  assert.deepEqual(await selectInfiniteDrive(wallet, { add: true }), { added: false });
  const unknown = { request: async (r) => { if (r.method === 'wallet_switchEthereumChain') throw Object.assign(new Error('x'), { code: 4902 }); return '0x66c9a'; } };
  await assert.rejects(selectInfiniteDrive(unknown), /x/);
  const refused = { request: async (r) => { if (r.method === 'wallet_switchEthereumChain') throw Object.assign(new Error('User rejected'), { code: 4001 }); throw new Error('must not add'); } };
  await assert.rejects(selectInfiniteDrive(refused, { add: true }), /User rejected/);
});

// 2026-12-09, a tester on a phone wallet's own browser: "Invalid chain id: 0x19183991" and 「チェーンは存在しません」.
test('a wallet that answers in its own words is still asked to add the chain; one that cannot gets the settings to type in', async () => {
  const { CHAINS } = await import('../src/chains.mjs');
  const noPause = async () => {};
  // Its own words, no 4902: add, then on.
  let chain = '0x1';
  const calls = [];
  const own = { request: async (r) => {
    calls.push(r.method);
    if (r.method === 'wallet_switchEthereumChain' && chain !== '0x19183991') throw new Error('Invalid chain id: 0x19183991');
    if (r.method === 'wallet_addEthereumChain') { chain = '0x19183991'; return null; }
    return r.method === 'eth_chainId' ? chain : null;
  } };
  assert.deepEqual(await selectInfiniteDrive(own, { add: true, chain: CHAINS.testnet, pause: noPause }), { added: true });
  assert.deepEqual(calls, ['wallet_switchEthereumChain', 'wallet_addEthereumChain', 'eth_chainId']);
  // Adds without switching, and shows the new chain a moment late: switched once more, read again.
  let switched = false, reads = 0;
  let addedLate = false;
  const lateSwitch = { request: async (r) => {
    if (r.method === 'wallet_switchEthereumChain' && !addedLate) throw new Error('Chain does not exist');
    if (r.method === 'wallet_switchEthereumChain') { switched = true; return null; }
    if (r.method === 'wallet_addEthereumChain') { addedLate = true; return null; }
    if (r.method === 'eth_chainId') { reads++; return switched && reads > 2 ? '0x19183991' : '0x1'; }
    return null;
  } };
  assert.deepEqual(await selectInfiniteDrive(lateSwitch, { add: true, chain: CHAINS.testnet, pause: noPause }), { added: true });
  // Never on the chain: not taken for it.
  const never = { request: async (r) => {
    if (r.method === 'wallet_switchEthereumChain') throw new Error('Chain does not exist');
    return r.method === 'eth_chainId' ? '0x1' : null;
  } };
  await assert.rejects(selectInfiniteDrive(never, { add: true, chain: CHAINS.testnet, pause: noPause }), /42 Chain Testnet に切り替わりませんでした/);
  // Cannot add at all: the fixed settings to type in, and what the wallet said.
  const cannot = { request: async (r) => {
    if (r.method === 'wallet_switchEthereumChain') throw new Error('Invalid chain id: 0x19183991');
    if (r.method === 'wallet_addEthereumChain') throw new Error('Method not supported');
    return '0x1';
  } };
  await assert.rejects(selectInfiniteDrive(cannot, { add: true, chain: CHAINS.testnet, pause: noPause }), (e) =>
    /421018001/.test(e.message) && e.message.includes('https://evm-rpc-testnet.infinitedrive.xyz') && /TEST42/.test(e.message)
      && e.message.includes('https://testnet-scan.infinitedrive.xyz') && /Method not supported/.test(e.message));
  // The user's own no, or a request still waiting in the wallet: nothing is added.
  for (const no of [Object.assign(new Error('User rejected the request.'), { code: 4001 }), new Error('User canceled'),
    Object.assign(new Error('Request already pending'), { code: -32002 })]) {
    const asked = [];
    const wallet = { request: async (r) => { asked.push(r.method); if (r.method === 'wallet_switchEthereumChain') throw no; return '0x1'; } };
    await assert.rejects(selectInfiniteDrive(wallet, { add: true, chain: CHAINS.testnet, pause: noPause }));
    assert.deepEqual(asked, ['wallet_switchEthereumChain']);
  }
  // Refused while adding: that answer as it is.
  const refuseAdd = { request: async (r) => {
    if (r.method === 'wallet_switchEthereumChain') throw new Error('Invalid chain id: 0x19183991');
    if (r.method === 'wallet_addEthereumChain') throw Object.assign(new Error('User rejected'), { code: 4001 });
    return '0x1';
  } };
  await assert.rejects(selectInfiniteDrive(refuseAdd, { add: true, chain: CHAINS.testnet, pause: noPause }), /^Error: User rejected$/);
  // The trial pages (no { add }) still never add.
  const trial = { request: async (r) => { if (r.method === 'wallet_switchEthereumChain') throw new Error('Invalid chain id'); throw new Error('must not add'); } };
  await assert.rejects(selectInfiniteDrive(trial, { chain: CHAINS.testnet }), /Invalid chain id/);
});
