// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEPOSIT_NOT_PLACED, createDepositBox, depositConfirmText, depositPlaced, depositWords, withdrawConfirmText } from '../src/caw-deposit.mjs';
import { PRODUCTION } from '../src/production-contracts.mjs';
import { NAMES_V4 } from '../src/names-trial-contracts.mjs';

test('the trial box keeps its testCAW words', () => {
  assert.equal(depositPlaced(NAMES_V4), true);
  const words = depositWords(NAMES_V4);
  assert.equal(words.walletLabel, 'ウォレットの testCAW');
  assert.match(words.lead, /testCAW は価値のない試験用です。$/);
  const text = depositConfirmText({ contracts: NAMES_V4, who: '@belle@ID', amountText: '100,000 CAW', approve: true });
  assert.match(text, /^@belle@ID に 100,000 CAW を Deposit します。/);
  assert.match(text, /この画面の CAW は、価値のない試験用の testCAW です。/);
  assert.match(text, /確認が2回出ます。\n1回目：CAW を使ってよいという許可（この枚数だけ）\n2回目：Deposit$/);
});

test('production words say real CAW and never testCAW', () => {
  const words = depositWords(PRODUCTION);
  assert.equal(words.walletLabel, 'ウォレットの CAW');
  assert.match(words.lead, /引かれた CAW は戻りません。残りは、CAW NAME の持ち主がいつでも Withdraw できます。$/);
  const text = depositConfirmText({ contracts: PRODUCTION, who: '@belle@ID', amountText: '100,000 CAW', approve: false });
  assert.match(text, /^@belle@ID に 100,000 CAW を Deposit します。/);
  assert.match(text, /本物の CAW です。/);
  assert.match(text, /確認が1回出ます（Deposit）。$/);
  for (const shown of [words.lead, words.walletLabel, text]) assert.doesNotMatch(shown, /testCAW|tCAW|試験/);
  assert.match(withdrawConfirmText({ who: '@belle@ID', amountText: '5 CAW' }), /^@belle@ID に Deposit した CAW から 5 CAW を Withdraw して、あなたのウォレットに戻します。/);
});

test('production before Anchor V4 is placed: says so and reads nothing', async () => {
  let reads = 0;
  const reader = new Proxy({}, { get: () => () => { reads++; throw new Error('nothing is read'); } });
  const ethereum = { request: async () => { reads++; throw new Error('nothing is asked'); } };
  const writer = { reader, account: '0x1111111111111111111111111111111111111111', signer: {}, pending: () => null };
  assert.equal(depositPlaced(PRODUCTION), false);
  // Names and token placed, but no Anchor V4 yet: still not usable.
  const half = { ...NAMES_V4, practiceToken: false, anchor: null, anchorCodeHash: null };
  assert.equal(depositPlaced(half), false);
  for (const contracts of [PRODUCTION, half]) {
    const box = createDepositBox({ ethereum, writer, contracts });
    assert.equal(box.placed, false);
    assert.equal(box.tokenWord, 'CAW');
    for (const action of [() => box.balances(1n), () => box.deposit(1n, 5n), () => box.withdraw(1n, 5n)]) {
      await assert.rejects(action(), (e) => e.message === DEPOSIT_NOT_PLACED);
    }
  }
  assert.equal(reads, 0);
});

// A small fake chain for the deposit box: one wallet (ME), its name #3, someone else's name #4.
import { Interface, keccak256 } from 'ethers';
import { anchorV4BoundInterface } from '../src/anchor-v3.mjs';
import { DEPOSIT_NOT_OWNER, DEPOSIT_UNREADABLE, cawText } from '../src/caw-deposit.mjs';

const E = 10n ** 18n;
const SCALE = 1n << 128n;
const ME = '0x1111111111111111111111111111111111111111', OTHER = '0x2222222222222222222222222222222222222222';
const ANCHOR_CODE = '0x60016002', TOKEN_CODE = '0x60036004';
const anchorI = new Interface([...anchorV4BoundInterface.fragments, 'function totalCaw() view returns (uint256)',
  'function balanceRawOf(address,uint256) view returns (uint256)']);
const tokenI = new Interface(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)']);
const nftI = new Interface(['function ownerOf(uint256) view returns (address)']);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

function boxOn({ bound = false } = {}) {
  const C = { ...NAMES_V4, anchorCodeHash: keccak256(ANCHOR_CODE), tokenCodeHash: keccak256(TOKEN_CODE),
    ...(bound ? { anchorFormat: 'bound-v1' } : {}) };
  const chain = { owners: new Map([[3n, ME], [4n, OTHER]]), names: new Map([[3n, 0n], [4n, 0n]]), total: 0n,
    wallet: 1_000_000_000n * E, allowance: 0n, sent: [], failTotal: false, afterSend: () => {} };
  const answer = (iface, name, values) => iface.encodeFunctionResult(name, values);
  const reader = {
    async call(tx) {
      if (same(tx.to, C.anchor)) {
        const f = anchorI.parseTransaction({ data: tx.data });
        if (f.name === 'totalCaw') { if (chain.failTotal) throw new Error('rpc down'); return answer(anchorI, 'totalCaw', [chain.total]); }
        if (f.name === 'balanceOf') return answer(anchorI, 'balanceOf', [chain.names.get(f.args[1]) ?? 0n]);
        if (f.name === 'balanceRawOf') return answer(anchorI, 'balanceRawOf', [(chain.names.get(f.args[1]) ?? 0n) * SCALE + 7n]);
        if (f.name === 'token') return answer(anchorI, 'token', [C.token]);
      }
      if (same(tx.to, C.token)) {
        const f = tokenI.parseTransaction({ data: tx.data });
        if (f.name === 'balanceOf') return answer(tokenI, 'balanceOf', [chain.wallet]);
        if (f.name === 'allowance') return answer(tokenI, 'allowance', [chain.allowance]);
      }
      if (same(tx.to, C.nft)) {
        const f = nftI.parseTransaction({ data: tx.data });
        return answer(nftI, 'ownerOf', [chain.owners.get(f.args[0])]);
      }
      throw new Error('unexpected call');
    },
    getCode: async (address) => (same(address, C.anchor) ? ANCHOR_CODE : TOKEN_CODE),
    estimateGas: async () => 100000n,
    getTransactionReceipt: async () => ({ status: 1 })
  };
  const signer = {
    async sendUncheckedTransaction(tx) {
      const iface = same(tx.to, C.token) ? tokenI : anchorI;
      const f = iface.parseTransaction({ data: tx.data });
      chain.sent.push(f.name);
      if (f.name === 'approve') chain.allowance = f.args[1];
      if (f.name === 'deposit') {
        chain.names.set(f.args[1], chain.names.get(f.args[1]) + f.args[2]); chain.total += f.args[2];
        chain.wallet -= f.args[2]; chain.allowance -= f.args[2];
      }
      if (f.name === 'withdraw') { chain.names.set(f.args[1], chain.names.get(f.args[1]) - f.args[2]); chain.wallet += f.args[2]; }
      if (f.name === 'withdrawAll') { chain.wallet += chain.names.get(f.args[1]); chain.names.set(f.args[1], 0n); }
      chain.afterSend(f.name);
      return '0x' + String(chain.sent.length).padStart(64, '0');
    }
  };
  const ethereum = { request: async ({ method }) => (method === 'eth_chainId' ? '0x66c9a' : [ME]) };
  const box = createDepositBox({ ethereum, writer: { reader, signer, account: ME, pending: () => null }, contracts: C });
  return { box, chain };
}

test('a deposit goes only into a name the wallet holds, read again right before each send (audit 12-A)', async () => {
  const { box, chain } = boxOn();
  await assert.rejects(box.deposit(4n, 10n, { confirm: () => true }), (e) => e.message === DEPOSIT_NOT_OWNER);
  assert.deepEqual(chain.sent, []);
  // The name leaves this wallet while the use permission is being sent: the deposit itself is not sent.
  chain.afterSend = (name) => { if (name === 'approve') chain.owners.set(3n, OTHER); };
  await assert.rejects(box.deposit(3n, 10n, { confirm: () => true }), /持ち主が、あなたのウォレットではなくなっています。.*使用許可だけは送信済み/);
  assert.deepEqual(chain.sent, ['approve']);
  assert.equal(chain.names.get(3n), 0n);
});

test('the soft cap counts the whole 預け箱 (totalCaw) in wei, and stops when it cannot be read (audit 15)', async () => {
  const { box, chain } = boxOn();
  let asked = null;
  // 99,999,999.4 CAW in the name: one more CAW is over the 100,000,000 per-name guideline (rounding once hid this).
  chain.names.set(3n, 99_999_999n * E + 4n * E / 10n);
  chain.total = chain.names.get(3n);
  assert.equal(await box.deposit(3n, 1n, { confirm: () => true, confirmCap: (cap) => { asked = cap; return false; } }), null);
  assert.equal(asked.overPerName, true);
  assert.equal(asked.overTotal, false);
  assert.deepEqual(chain.sent, []);
  // Other people's deposits count too: the whole box at 9,999,999,999.6 CAW.
  chain.names.set(3n, 0n);
  chain.total = 9_999_999_999n * E + 6n * E / 10n;
  asked = null;
  assert.equal(await box.deposit(3n, 1n, { confirm: () => true, confirmCap: (cap) => { asked = cap; return false; } }), null);
  assert.equal(asked.overTotal, true);
  assert.equal(asked.totalAfter, 10_000_000_000n * E + 6n * E / 10n);
  // Within both: no extra question; the deposit goes through.
  chain.total = 5_000n * E;
  const done = await box.deposit(3n, 1_000n, { confirm: () => true, confirmCap: () => assert.fail('not over the cap') });
  assert.equal(done.amount, 1_000n * E);
  assert.deepEqual(chain.sent, ['approve', 'deposit']);
  // The totals cannot be read: nothing is sent, and the screen says why.
  chain.failTotal = true;
  await assert.rejects(box.deposit(3n, 1n, { confirm: () => true, confirmCap: () => true }), (e) => e.message === DEPOSIT_UNREADABLE);
  assert.deepEqual(chain.sent, ['approve', 'deposit']);
});

test('less than 1 CAW is shown as it is and can be taken out with 全部引き出す (audit new 5)', async () => {
  for (const bound of [false, true]) {
    const { box, chain } = boxOn({ bound });
    chain.names.set(3n, 6n * E / 10n);
    assert.equal(cawText(chain.names.get(3n)), '0.6');
    await assert.rejects(box.withdraw(3n, 1n, { confirm: () => true }), /残高 0\.6 CAW.*全部 Withdraw/);
    const asked = [];
    const out = await box.withdrawAll(3n, { confirm: (x) => { asked.push(x); return true; } });
    assert.equal(out.amount, 6n * E / 10n);
    assert.deepEqual(asked, [{ amount: 6n * E / 10n, all: true }]);
    assert.deepEqual(chain.sent, [bound ? 'withdrawAll' : 'withdraw']);
    assert.equal(chain.names.get(3n), 0n);
  }
  assert.match(withdrawConfirmText({ who: '@belle@ID', amountText: '0.6 CAW', all: true }), /全部（0\.6 CAW、1 CAW 未満の端数も含む）/);
});

test('amounts are cut down, never rounded up', () => {
  assert.equal(cawText(0n), '0');
  assert.equal(cawText(1234n * E + 56789n * E / 100000n), '1,234.5678');
  assert.equal(cawText(99_999n * E + 999_999_999_999_999_999n), '99,999.9999');
  assert.equal(cawText(10n), '0.0001 未満');
  assert.equal(cawText(100_000n * E), '100,000');
});
