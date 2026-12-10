// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrialWriter } from '../src/trial-writer.mjs';
import { REHEARSAL } from '../src/production-contracts.mjs';

const ACCOUNT = '0x6e8488bc0ce0b6b1a5d58a1b2d48c4a9d585475d';
/** A wallet (EIP-1193) that starts on another chain and records what the page asked. */
function fakeWallet({ chainId = '0x1', canSwitch = true } = {}) {
  const asked = [];
  let chain = chainId;
  return {
    asked,
    async request({ method, params }) {
      asked.push(method);
      switch (method) {
        case 'eth_requestAccounts': case 'eth_accounts': return [ACCOUNT];
        case 'eth_chainId': return chain;
        case 'net_version': return String(BigInt(chain));
        case 'wallet_switchEthereumChain':
          if (!canSwitch) throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
          chain = params[0].chainId; return null;
        case 'eth_getBlockByNumber': return { hash: REHEARSAL.genesis, number: '0x0' };
        default: throw new Error('not expected: ' + method);
      }
    }
  };
}
const make = (ethereum) => createTrialWriter({ ethereum, contracts: REHEARSAL, pendingKey: 'test', readUrl: 'http://127.0.0.1:9/',
  validatorUrl: 'http://127.0.0.1:9/', storage: new Map(), fetcher: async () => { throw new Error('offline'); } });
const switchTo42 = (wallet) => () => wallet.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + REHEARSAL.chainId.toString(16) }] });

test('one press of 「ウォレットをつなぐ」 connects and switches the wallet to 42 Chain', async () => {
  const wallet = fakeWallet({ chainId: '0x1' });
  const account = await make(wallet).connect({ switchChain: switchTo42(wallet) });
  assert.equal(account.toLowerCase(), ACCOUNT);
  assert.ok(wallet.asked.indexOf('eth_requestAccounts') < wallet.asked.indexOf('wallet_switchEthereumChain'), 'connect first, then switch');
});

test('already on 42 Chain: no switch is asked', async () => {
  const wallet = fakeWallet({ chainId: '0x' + REHEARSAL.chainId.toString(16) });
  await make(wallet).connect({ switchChain: switchTo42(wallet) });
  assert.equal(wallet.asked.includes('wallet_switchEthereumChain'), false);
});

test('a refused switch is reported, and without a switcher the old message stays', async () => {
  const refused = fakeWallet({ chainId: '0x1', canSwitch: false });
  await assert.rejects(make(refused).connect({ switchChain: switchTo42(refused) }), /User rejected/);
  const plain = fakeWallet({ chainId: '0x1' });
  await assert.rejects(make(plain).connect(), /42 Chainに切り替える/);
});
