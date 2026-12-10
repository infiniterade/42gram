// SPDX-License-Identifier: AGPL-3.0-or-later
// Rehearsal of the production mint rules and the CAW 預け箱 on a disposable
// local Anvil (chain 421018, NOT a fork, never connected to Infinite Drive):
// names-mint.mjs and caw-deposit.mjs, as the IDGRAM screen uses them, against
// the real CawNamesV2 and CAWDBPAnchorV4 code, with an 18-decimal CAW
// stand-in (MockCAW) in place of CAW and Anvil's unlocked development account
// in place of MetaMask.
//   forge build; (cd web && npm install)
//   anvil --chain-id 421018 --port 18547 --gas-limit 10000000 &
//   node web/test/names-mint-anvil-e2e.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { AbiCoder, Contract, ContractFactory, JsonRpcProvider, ZeroAddress, concat, getAddress, keccak256 } from 'ethers';
import { NOT_PLACED, createNamesMinter, mintPendingMessage } from '../src/names-mint.mjs';
import { PRODUCTION } from '../src/production-contracts.mjs';
import { DEPOSIT_NOT_PLACED, createDepositBox } from '../src/caw-deposit.mjs';
import { rejectReason } from '../../indexer/real-post-trial/chain-reads.mjs';

const RPC = process.env.NAMES_MINT_E2E_RPC || 'http://127.0.0.1:18547';
const provider = new JsonRpcProvider(RPC, 421018, { staticNetwork: true, cacheTimeout: -1 });
assert.match(await provider.send('web3_clientVersion', []), /^anvil\//i, 'only a local Anvil');
assert.equal(BigInt(await provider.send('eth_chainId', [])), 421018n);
const [me, other] = (await provider.send('eth_accounts', [])).map((a) => getAddress(a));
const signer = await provider.getSigner(me);
const E = 10n ** 18n;
const DEAD = '0x000000000000000000000000000000000000dEaD';
const artifact = async (file, name) => JSON.parse(await readFile(new URL('../../out/' + file + '/' + name + '.json', import.meta.url), 'utf8'));

// A CAW stand-in (18 decimals) and the real CawNamesV2 with a delivery list of two QL1 names.
const mock = await artifact('MockCAW.sol', 'MockCAW');
const caw = await new ContractFactory(mock.abi, mock.bytecode.object, signer).deploy(18);
await caw.waitForDeployment();
const cawAddress = await caw.getAddress();
await (await caw.mint(me, 2_000_000_000n * E)).wait();

const list = [{ tokenId: 1n, owner: other, name: 'ryoshi' }, { tokenId: 2n, owner: me, name: 'ql1friend' }];
const coder = AbiCoder.defaultAbiCoder();
const leaves = list.map(({ tokenId, owner, name }) => keccak256(concat([keccak256(coder.encode(['uint256', 'address', 'string'], [tokenId, owner, name]))])));
// OpenZeppelin's MerkleProof hashes each pair in sorted order.
const [low, high] = [...leaves].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
const root = keccak256(concat([low, high]));
const v2 = await artifact('CawNamesV2.sol', 'CawNamesV2');
const deployed = await new ContractFactory(v2.abi, v2.bytecode.object, signer).deploy({
  caw: cawAddress, mark: '', airdropRoot: root, airdropTotal: 2n, firstMintId: 3n, launchNames: [], launchOwner: ZeroAddress
});
await deployed.waitForDeployment();
const namesAddress = await deployed.getAddress();
const names = new Contract(namesAddress, v2.abi, signer);

// The production constants with this chain's contracts written in, as the owner will after placing them.
const contracts = {
  ...PRODUCTION,
  genesis: (await provider.send('eth_getBlockByNumber', ['0x0', false])).hash,
  token: cawAddress, tokenCodeHash: keccak256(await provider.getCode(cawAddress)),
  nft: namesAddress, nftCodeHash: keccak256(await provider.getCode(namesAddress))
};
const store = new Map();
const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
const ethereum = { request: ({ method, params = [] }) => provider.send(method, params) };
let lose = false;
const wallet = {
  // The page's wallet: sends as Anvil's development account; `lose` drops the answer after sending.
  async sendUncheckedTransaction(tx) {
    const hash = await signer.sendUncheckedTransaction(tx);
    if (lose) { lose = false; throw new Error('the answer was lost'); }
    return hash;
  }
};
// Reads go through the same rules as the page's reading server (chain-reads.mjs):
// only reads of the placed contracts (the names, CAW, and the Anchor once placed)
// and a few chain facts are passed on.
const readable = [namesAddress, cawAddress];
class PageReader extends JsonRpcProvider {
  async _send(payload) {
    const list = Array.isArray(payload) ? payload : [payload];
    const refused = list.map((p) => rejectReason(p, readable)).find(Boolean);
    if (refused) throw new Error('the reading server would refuse ' + list.map((p) => p.method).join(',') + ': ' + refused);
    return super._send(payload);
  }
}
const reader = new PageReader(RPC, 421018, { staticNetwork: true, batchMaxCount: 1, cacheTimeout: -1 });
const writer = { reader, provider, signer: wallet, account: me, pending: () => null };
const minter = createNamesMinter({ ethereum, writer, contracts, pendingKey: 'production-mint', storage });
const nonce = () => provider.getTransactionCount(me, 'latest');

// Before the production contracts are placed, the screen says so and reads nothing.
const unplaced = createNamesMinter({ ethereum, writer, contracts: PRODUCTION, pendingKey: 'unplaced', storage });
await assert.rejects(unplaced.mint('belle', { confirm: () => true }), (e) => e.message === NOT_PLACED);

// 1. Closed until both QL1 names are delivered: names and prices can be checked, nothing is sent.
assert.equal(minter.maxLength, 255);
assert.deepEqual(await minter.openState(), { open: false, delivered: 0n, total: 2n });
const long = 'caw'.repeat(85);
assert.equal(long.length, 255);
assert.equal(await minter.availability(long), 'free');
const before = await nonce();
await assert.rejects(minter.mint(long, { confirm: () => assert.fail('not asked while closed') }), /QL1 の CAW NAME を配っている途中です（0 \/ 2 個）/);
assert.equal(await nonce(), before);

// Anyone may deliver the listed names.
const proofOf = (i) => [leaves[1 - i]];
await (await names.airdrop(list.map((entry, i) => ({ ...entry, proof: proofOf(i) })))).wait();
assert.deepEqual(await minter.openState(), { open: true, delivered: 2n, total: 2n });
assert.equal(await minter.availability('ryoshi'), 'taken');

// 2. A 255-character name: the use permission for exactly its price, then the mint.
const deadBefore = await caw.balanceOf(DEAD);
const asked = [];
const statuses = [];
const first = await minter.mint(long, { confirm: (x) => { asked.push(x); return true; }, onStatus: (text) => statuses.push(text) });
assert.deepEqual(first, { tokenId: '3' }, 'minted names start at firstMintId');
assert.deepEqual(asked, [{ price: 1_000_000n * E, approve: true }]);
assert.ok(statuses.some((text) => text.startsWith('1/2 ')) && statuses.some((text) => text.startsWith('2/2 ')));
assert.equal(await names.ownerOf(3n), me);
assert.equal(await names.nameOf(3n), long);
assert.equal((await caw.balanceOf(DEAD)) - deadBefore, 1_000_000n * E, 'the price is burned to 0x…dEaD');
assert.equal(await caw.allowance(me, namesAddress), 0n, 'no permission is left over');
assert.equal(minter.pending(), null);

// 3. A 5-character name costs 200,000,000 CAW; a taken name, 256 characters and
//    capital letters stop before anything is sent.
assert.deepEqual(await minter.mint('belle', { confirm: (x) => { asked.push(x); return true; } }), { tokenId: '4' });
assert.deepEqual(asked[1], { price: 200_000_000n * E, approve: true });
const sent = await nonce();
await assert.rejects(minter.mint('belle', { confirm: () => true }), /@belle はもう使われています/);
await assert.rejects(minter.mint('a'.repeat(256), { confirm: () => true }), /255文字までです/);
await assert.rejects(minter.mint('Belle', { confirm: () => true }), /小文字の英字/);
assert.equal(await minter.mint('neverminted', { confirm: () => false }), null, 'no is no');
assert.equal(await nonce(), sent);

// 4. The wallet's answer is lost after sending: new sends stop until the chain shows what happened.
lose = true;
await assert.rejects(minter.mint('lostanswer', { confirm: () => true }), /前の送信結果を確認/);
assert.equal(minter.pending().kind, 'approve');
await assert.rejects(minter.mint('lostanswer', { confirm: () => true }), /新しい送信は止めています/);
// As the message says, wait a moment first: until then the lost send may still be
// pending, and the check rightly answers 'wait'.
for (let i = 0; i < 100 && (await reader.getTransactionCount(me, 'pending')) > (await reader.getTransactionCount(me, 'latest')); i++) {
  await new Promise((done) => setTimeout(done, 100));
}
const found = await minter.checkPending();
assert.equal(found.verdict, 'done');
assert.match(mintPendingMessage(found).text, /^CAW の使用許可は、チェーンに記録されていました/);
assert.deepEqual(await minter.mint('lostanswer', { confirm: (x) => { asked.push(x); return true; } }), { tokenId: '5' });
assert.equal(asked.at(-1).approve, false, 'the permission already on chain is used');

// 5. The CAW 預け箱 (Anchor V4 for these names, paid with the CAW stand-in).
const unplacedBox = createDepositBox({ ethereum, writer, contracts: PRODUCTION });
await assert.rejects(unplacedBox.balances(3n), (e) => e.message === DEPOSIT_NOT_PLACED);
const v4 = await artifact('CAWDBPAnchorV4.sol', 'CAWDBPAnchorV4');
const anchor = await new ContractFactory(v4.abi, v4.bytecode.object, signer).deploy(cawAddress, [namesAddress]);
await anchor.waitForDeployment();
const anchorAddress = await anchor.getAddress();
readable.push(anchorAddress);
const box = createDepositBox({ ethereum, writer, contracts: { ...contracts, anchor: anchorAddress, anchorCodeHash: keccak256(await provider.getCode(anchorAddress)) } });
assert.equal(box.tokenWord, 'CAW');
const walletBefore = await caw.balanceOf(me);
const deposited = [];
const put = await box.deposit(3n, 100_000n, { confirm: (x) => { deposited.push(x); return true; } });
assert.equal(put.amount, 100_000n * E);
assert.deepEqual(deposited, [{ amount: 100_000n * E, approve: true }]);
assert.deepEqual(await box.balances(3n), { name: 100_000n * E, wallet: walletBefore - 100_000n * E });
assert.equal(await caw.allowance(me, anchorAddress), 0n, 'the use permission was this amount only');
await box.withdraw(3n, 40_000n, { confirm: () => true });
assert.deepEqual(await box.balances(3n), { name: 60_000n * E, wallet: walletBefore - 60_000n * E });
const boxNonce = await nonce();
await assert.rejects(box.withdraw(3n, 60_001n, { confirm: () => true }), /Deposit した CAW が足りません（残高 60,000 CAW）/);
await assert.rejects(box.withdraw(1n, 1n, { confirm: () => true }), /Withdraw できるのは、この CAW NAME の持ち主のウォレットだけです/);
await assert.rejects(box.deposit(3n, 999_999_999_999n, { confirm: () => true }), /ウォレットの CAW が足りません/);
assert.equal(await box.deposit(3n, 1n, { confirm: () => false }), null, 'no is no');
assert.equal(await nonce(), boxNonce);
await box.withdraw(3n, 60_000n, { confirm: () => true });
assert.deepEqual(await box.balances(3n), { name: 0n, wallet: walletBefore });

// 6. Not enough CAW: stops before anything is sent.
await (await caw.transfer(other, await caw.balanceOf(me))).wait();
const broke = await nonce();
await assert.rejects(minter.mint('nocaw', { confirm: () => true }), /^Error: CAW が足りません。$/);
assert.equal(await nonce(), broke);

console.log('names-mint and the CAW 預け箱 on Anvil: closed until delivered, 255 characters, price burned, lost answer recovered, deposit and withdraw — all checks passed');
