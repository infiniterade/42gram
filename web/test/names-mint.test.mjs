// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { Interface, keccak256 } from 'ethers';
import { MINT_STOPPED, NOT_PLACED, NO_FEE, walletSaid, contractsPlaced, createNamesMinter, maxNameLength, mintPendingMessage, tokenWord } from '../src/names-mint.mjs';
import { PRODUCTION } from '../src/production-contracts.mjs';
import { UNAUTHORIZED } from '../src/trial-writer.mjs';
import { NAMES_TRIAL, NAMES_V4 } from '../src/names-trial-contracts.mjs';

const ME = '0x2493c525577701eA4833dE6D08d7e86405B54200';
const OTHER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const NFT_CODE = '0x6001600101', TOKEN_CODE = '0x6002600202';
const C = { chainId: 421018n, genesis: '0x' + 'cd'.repeat(32), nft: '0x2c18e5b70723C345E02aB5937F8CF75d54DAe556',
  nftCodeHash: keccak256(NFT_CODE), token: '0xe2A80F2354dC9761552209D7Df40A23c804Daa7B', tokenCodeHash: keccak256(TOKEN_CODE),
  namesVersion: 1, practiceToken: true };
// Production rules: CawNamesV2 (1-255 characters, open after the delivery) and real CAW.
const PROD = { ...C, namesVersion: 2, practiceToken: false };
const names = new Interface([
  'function caw() view returns (address)', 'function isAvailable(string) view returns (bool)', 'function priceOf(uint256) view returns (uint256)',
  'function idOf(string) view returns (uint256)', 'function ownerOf(uint256) view returns (address)', 'function mint(string) returns (uint256)',
  'function mintOpen() view returns (bool)', 'function airdropped() view returns (uint256)', 'function airdropTotal() view returns (uint256)',
  'event NameMinted(uint256 indexed tokenId, address indexed owner, string name, uint256 burnedCaw)']);
const token = new Interface(['function minter() view returns (address)', 'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function mint(address,uint256)']);
const E = 10n ** 18n;

/** A tiny chain: testCAW balances and permissions, names, and what the wallet sends. */
function setup({ minter = ME, codes = {}, answer = 'ok', contracts = C, delivery = { open: true, delivered: 3896n, total: 3896n } } = {}) {
  const chain = { balance: 0n, allowance: 0n, ids: new Map([['ryoshi', 1n]]), owners: new Map([[1n, ME]]), nonce: 7, coins: E / 5n, sent: [], receipts: new Map(), answer,
    delivery, reads: 0 };
  const reader = {
    async call(tx) {
      chain.reads++;
      const to = tx.to.toLowerCase();
      if (to === C.nft.toLowerCase()) {
        const f = names.parseTransaction({ data: tx.data });
        const a = [...f.args];
        const out = { caw: () => [C.token], isAvailable: () => [!chain.ids.has(a[0])], priceOf: () => [(a[0] >= 8n ? 1_000_000n : 20_000_000n) * E],
          idOf: () => [chain.ids.get(a[0]) ?? 0n], ownerOf: () => [chain.owners.get(a[0]) ?? OTHER],
          mintOpen: () => [chain.delivery.open], airdropped: () => [chain.delivery.delivered], airdropTotal: () => [chain.delivery.total] }[f.name]();
        return names.encodeFunctionResult(f.name, out);
      }
      const f = token.parseTransaction({ data: tx.data });
      // Real CAW (xERC20) has no minter(): asking it would fail.
      if (f.name === 'minter' && contracts.practiceToken === false) throw new Error('execution reverted');
      const out = { minter: [minter], balanceOf: [chain.balance], allowance: [chain.allowance] }[f.name];
      return token.encodeFunctionResult(f.name, out);
    },
    async getCode(address) { return codes[address] ?? (address === C.nft ? NFT_CODE : address === C.token ? TOKEN_CODE : '0x'); },
    async send(method) { assert.equal(method, 'eth_getBlockByNumber'); return { hash: C.genesis }; },
    async estimateGas() { return 100000n; },
    async getTransactionCount() { return chain.nonce; },
    async getFeeData() { return { gasPrice: 10n ** 9n, maxFeePerGas: 2n * 10n ** 9n }; },
    async getBlock() { return { number: 100, timestamp: 1_000_000 + (chain.later || 0) }; },
    async getTransactionReceipt(hash) { return chain.receipts.get(hash) ?? null; },
    async getTransaction() { return null; }
  };
  const signer = {
    async sendUncheckedTransaction(tx) {
      if (chain.answer === 'reject') { const e = new Error('rejected'); e.code = 4001; throw e; }
      if (chain.answer === 'unauthorized') {
        // As ethers passes on MetaMask's answer: the code is in info.error.
        throw Object.assign(new Error('could not coalesce error'), { code: 'UNKNOWN_ERROR',
          info: { error: { code: 4100, message: 'The requested account and/or method has not been authorized by the user.' } } });
      }
      chain.sent.push(tx);
      const hash = '0x' + String(chain.sent.length).padStart(64, '0');
      if (chain.answer === 'lose') throw new Error('lost');
      const to = tx.to.toLowerCase();
      const logs = [];
      if (to === C.token.toLowerCase()) {
        const f = token.parseTransaction({ data: tx.data });
        if (f.name === 'approve') chain.allowance = f.args[1]; else chain.balance += f.args[1];
      } else {
        const f = names.parseTransaction({ data: tx.data });
        const id = BigInt(chain.ids.size + 1);
        chain.ids.set(f.args[0], id); chain.owners.set(id, ME); chain.balance -= chain.allowance; chain.allowance = 0n;
        logs.push({ address: C.nft, ...names.encodeEventLog('NameMinted', [id, ME, f.args[0], 1_000_000n * E]) });
      }
      chain.nonce++;
      chain.receipts.set(hash, { status: 1, logs });
      return hash;
    }
  };
  const storage = new Map();
  const store = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) };
  let postWaiting = false;
  const writer = { reader, account: ME, signer, provider: { send: async () => ({ hash: C.genesis }), getBalance: async () => chain.coins },
    pending: () => (postWaiting ? {} : null) };
  const ethereum = { request: async ({ method }) => (method === 'eth_chainId' ? '0x66c9a' : [ME.toLowerCase()]) };
  const minterApi = createNamesMinter({ ethereum, writer, contracts, pendingKey: 'k', storage: store });
  return { chain, minter: minterApi, storage, setPostWaiting: (v) => { postWaiting = v; } };
}

test('making testCAW, then the use permission and the mint, each after a yes', async () => {
  const { chain, minter } = setup();
  const asked = [];
  assert.equal(await minter.canMakeToken(), true);
  assert.deepEqual(await minter.makeToken('belle', { confirm: (x) => { asked.push(x); return true; } }), { amount: 20_000_000n * E });
  assert.equal(chain.balance, 20_000_000n * E);
  assert.deepEqual(await minter.makeToken('belle', { confirm: () => assert.fail('nothing is missing') }), { amount: 0n });
  const result = await minter.mint('belle', { confirm: (x) => { asked.push(x); return true; } });
  assert.deepEqual(result, { tokenId: '2' });
  assert.deepEqual(asked[1], { price: 20_000_000n * E, approve: true });
  assert.equal(chain.sent.length, 3);
  assert.equal(minter.pending(), null);
  assert.equal(await minter.availability('belle'), 'taken');
});

test('no is no: nothing is sent', async () => {
  const { chain, minter } = setup();
  assert.equal(await minter.makeToken('belle', { confirm: () => false }), null);
  chain.balance = 20_000_000n * E;
  assert.equal(await minter.mint('belle', { confirm: () => false }), null);
  assert.equal(chain.sent.length, 0);
});

test('a rejection in the wallet leaves no stop', async () => {
  const { chain, minter } = setup({ answer: 'reject' });
  chain.balance = 20_000_000n * E;
  await assert.rejects(minter.mint('belle', { confirm: () => true }), /拒否されました。送信していません/);
  assert.equal(minter.pending(), null);
});

test('a lost answer stops new sends until the chain shows what happened', async () => {
  const { chain, minter } = setup({ answer: 'lose' });
  chain.balance = 20_000_000n * E;
  await assert.rejects(minter.mint('belle', { confirm: () => true }), (e) => /前の送信結果を確認/.test(e.message) && e.message.endsWith('（MetaMask の答え：lost）'));
  assert.equal(minter.pending().kind, 'approve');
  assert.equal(minter.pending().said, '（MetaMask の答え：lost）');
  await assert.rejects(minter.mint('belle', { confirm: () => true }), (e) => e.message === MINT_STOPPED);
  await assert.rejects(minter.makeToken('belle', { confirm: () => true }), (e) => e.message === MINT_STOPPED);
  // The answer was lost but it was sent: the chain shows the permission.
  chain.allowance = 20_000_000n * E;
  assert.equal((await minter.checkPending()).verdict, 'done');
  assert.equal(minter.pending(), null);
  assert.equal((await minter.checkPending()).verdict, 'none');
});

test('a send whose result is unknown waits, then is released when nothing used the nonce for long', async () => {
  const { chain, minter } = setup({ answer: 'lose' });
  chain.balance = 20_000_000n * E; chain.allowance = 20_000_000n * E;
  // The wallet's answer is lost and nothing reaches the chain.
  await assert.rejects(minter.mint('belle', { confirm: () => true }), /前の送信結果を確認/);
  assert.equal((await minter.checkPending()).verdict, 'wait');
  chain.later = 300;
  assert.deepEqual(await minter.checkPending(), { verdict: 'retry', kind: 'mint', name: 'belle', token: 'testCAW' });
  assert.equal(minter.pending(), null);
});

test('a post waiting for its result stops the mint too', async () => {
  const { chain, minter, setPostWaiting } = setup();
  chain.balance = 20_000_000n * E;
  setPostWaiting(true);
  await assert.rejects(minter.mint('belle', { confirm: () => true }), (e) => e.message === MINT_STOPPED);
  assert.equal(chain.sent.length, 0);
});

test('checks before anything is sent', async () => {
  const other = setup({ minter: OTHER });
  assert.equal(await other.minter.canMakeToken(), false);
  await assert.rejects(other.minter.makeToken('belle', { confirm: () => true }), /testCAW を作れません/);
  const wrong = setup({ codes: { [C.token]: '0x60ff' } });
  wrong.chain.balance = 20_000_000n * E;
  await assert.rejects(wrong.minter.mint('belle', { confirm: () => true }), /コントラクトを確認できません/);
  const taken = setup();
  taken.chain.balance = 20_000_000n * E;
  await assert.rejects(taken.minter.mint('ryoshi', { confirm: () => true }), /もう使われています/);
  await assert.rejects(taken.minter.mint('Belle', { confirm: () => true }), /小文字の英字/);
  for (const s of [other, wrong, taken]) assert.equal(s.chain.sent.length, 0);
});

test('plain words for what was found', () => {
  assert.match(mintPendingMessage({ verdict: 'done', kind: 'mint', name: 'belle' }).text, /@belle のミントは、チェーンに記録されていました/);
  assert.equal(mintPendingMessage({ verdict: 'wait' }).ok, false);
  assert.match(mintPendingMessage({ verdict: 'failed' }).text, /失敗/);
  assert.match(mintPendingMessage({ verdict: 'retry' }).text, /届いていませんでした/);
});

test('CAW NAME TEST (CawNames) keeps names to 32 characters', async () => {
  const { chain, minter } = setup();
  assert.equal(minter.maxLength, 32);
  chain.balance = 1_000_000n * E;
  await assert.rejects(minter.mint('a'.repeat(33), { confirm: () => true }), /32文字までです/);
  assert.deepEqual(await minter.openState(), { open: true, delivered: null, total: null });
  assert.equal(chain.sent.length, 0);
});

test('production rules: closed until every QL1 name is delivered, then names up to 255 characters for real CAW', async () => {
  const { chain, minter } = setup({ contracts: PROD, delivery: { open: false, delivered: 120n, total: 3896n } });
  assert.equal(minter.maxLength, 255);
  assert.equal(minter.tokenWord, 'CAW');
  assert.equal(minter.practice, false);
  const long = 'a'.repeat(255);
  chain.balance = 1_000_000n * E;
  assert.deepEqual(await minter.openState(), { open: false, delivered: 120n, total: 3896n });
  // Free names and their price can still be checked while closed.
  assert.equal(await minter.availability(long), 'free');
  await assert.rejects(minter.mint(long, { confirm: () => assert.fail('nothing is asked while closed') }),
    /QL1 の CAW NAME を配っている途中です（120 \/ 3,896 個）/);
  assert.equal(chain.sent.length, 0);
  assert.equal(minter.pending(), null);

  // Real CAW cannot be made here, and the screen never asks the token for it.
  const reads = chain.reads;
  assert.equal(await minter.canMakeToken(), false);
  assert.equal(chain.reads, reads);
  await assert.rejects(minter.makeToken('belle', { confirm: () => true }), /CAW はこの画面では作れません/);

  chain.delivery = { open: true, delivered: 3896n, total: 3896n };
  const asked = [];
  assert.deepEqual(await minter.mint(long, { confirm: (x) => { asked.push(x); return true; } }), { tokenId: '2' });
  assert.deepEqual(asked, [{ price: 1_000_000n * E, approve: true }]);
  assert.equal(chain.sent.length, 2, 'the use permission (this price only), then the mint');
  assert.equal(token.parseTransaction({ data: chain.sent[0].data }).args[1], 1_000_000n * E);
  assert.equal(names.parseTransaction({ data: chain.sent[1].data }).args[0], long);
  await assert.rejects(minter.mint('a'.repeat(256), { confirm: () => true }), /255文字までです/);
  chain.balance = 0n;
  await assert.rejects(minter.mint('b'.repeat(40), { confirm: () => true }), /^Error: CAW が足りません。$/);
  assert.equal(chain.sent.length, 2);
});

test('production before the contracts are placed: says so and reads nothing', async () => {
  assert.equal(contractsPlaced(PRODUCTION), false);
  const { chain, minter } = setup({ contracts: PRODUCTION });
  assert.equal(minter.placed, false);
  assert.equal(minter.maxLength, 255);
  assert.equal(await minter.canMakeToken(), false);
  for (const action of [() => minter.mint('belle', { confirm: () => true }), () => minter.openState(), () => minter.availability('belle'),
    () => minter.balanceOf(ME)]) {
    await assert.rejects(action(), (e) => e.message === NOT_PLACED);
  }
  assert.equal(chain.reads, 0);
  assert.equal(chain.sent.length, 0);
});

test('which rules each set of contracts uses', () => {
  assert.equal(maxNameLength(NAMES_TRIAL), 32);
  assert.equal(maxNameLength(NAMES_V4), 32);
  assert.equal(maxNameLength(PRODUCTION), 255);
  assert.equal(tokenWord(NAMES_V4), 'testCAW');
  assert.equal(tokenWord(PRODUCTION), 'CAW');
  assert.equal(contractsPlaced(NAMES_V4), true);
});

test('plain words for the production token', () => {
  assert.match(mintPendingMessage({ verdict: 'done', kind: 'approve', token: 'CAW' }).text, /^CAW の使用許可は、チェーンに記録されていました/);
  assert.match(mintPendingMessage({ verdict: 'done', kind: 'approve' }).text, /^testCAW の使用許可/);
});

test('no 42 for the fee: a plain message before anything is kept or sent', async () => {
  const { chain, minter } = setup();
  chain.balance = 20_000_000n * E;
  for (const coins of [0n, 100000n * 12n / 10n * 10n ** 9n - 1n]) {
    chain.coins = coins;
    await assert.rejects(minter.mint('belle', { confirm: () => true }), (e) => e.message === NO_FEE);
    assert.equal(chain.sent.length, 0);
    assert.equal(minter.pending(), null);
  }
  chain.coins = E / 5n;
  assert.deepEqual(await minter.mint('belle', { confirm: () => true }), { tokenId: '2' });
});

test('what the wallet said is shown short and plain', () => {
  assert.equal(walletSaid(null), '');
  assert.equal(walletSaid({ info: { error: { message: 'Internal JSON-RPC error.' } }, message: 'could not coalesce error' }), '（MetaMask の答え：Internal JSON-RPC error.）');
  assert.equal(walletSaid({ message: '<b>x</b>\n  y' }), '（MetaMask の答え：b x /b y）');
  assert.equal(walletSaid({ message: 'a'.repeat(300) }).length, '（MetaMask の答え：'.length + 161 + 1);
});

test('the wallet has not allowed this site (4100): nothing was sent, no stop, plain steps', async () => {
  const { chain, minter } = setup({ answer: 'unauthorized' });
  chain.balance = 20_000_000n * E;
  await assert.rejects(minter.mint('belle', { confirm: () => true }), (e) => e.message === UNAUTHORIZED);
  assert.equal(minter.pending(), null);
  assert.equal(chain.sent.length, 0);
  chain.answer = 'ok';
  assert.deepEqual(await minter.mint('belle', { confirm: () => true }), { tokenId: '2' });
});

test('which wallet answers count as "not allowed here" (nothing sent)', async () => {
  const { isUnauthorized, isRejection } = await import('../src/trial-writer.mjs');
  assert.ok(isUnauthorized({ code: 4100 }) && isUnauthorized({ info: { error: { code: 4100 } } }) && isUnauthorized({ error: { code: 4100 } }));
  for (const other of [null, {}, { code: 4001 }, { code: -32603 }, { info: { error: { code: -32000 } } }]) assert.equal(isUnauthorized(other), false);
  assert.equal(isRejection({ code: 4100 }), false);
});
