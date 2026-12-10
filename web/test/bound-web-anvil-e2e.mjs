// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The 42GRAM screen's own modules against Anchor V4 Bound, end to end on a
 * REAL, disposable Anvil chain: the writer (trial-writer.mjs) signs with the
 * envelope seal and hands events to a real validator (validator/src) through
 * its HTTP handler; the PC Indexer (indexer/src) reads the chain; the CAW
 * 預け箱 (caw-deposit.mjs) deposits and takes everything out. MetaMask is stood
 * in for by Anvil's public development keys behind a small EIP-1193 object.
 *
 * Covers the gate-C fixes on Bound: 11 (「自分で送る」 checks with the Bound ABI;
 * a rejected own send goes back to the validator with its seal), 10 (another
 * validator, checked first; 「自分で送る」 from the start with no validator),
 * new 5 (全部引き出す), 12-A/15 (the deposit box's checks on a real chain).
 *
 * ONLY PUBLIC ANVIL DEVELOPMENT KEYS. Needs: forge build; npm install in the
 * repository root, web/, indexer/ and validator/; anvil running.
 *   anvil --chain-id 421018 --port 18548 --gas-limit 30000000 &
 *   CAWDBP_E2E_RPC=http://127.0.0.1:18548 node web/test/bound-web-anvil-e2e.mjs
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { Contract, ContractFactory, HDNodeWallet, JsonRpcProvider, NonceManager, ZeroAddress, keccak256, parseEther, toBeHex } from 'ethers';
import { createTrialWriter } from '../src/trial-writer.mjs';
import { createDepositBox } from '../src/caw-deposit.mjs';
import { checkValidator } from '../src/validator-choice.mjs';
import { createBody } from '../src/protocol.mjs';
import { createRpc, validateProfile } from '../../indexer/src/profile.mjs';
import { openIndexDatabase, readDatabaseSnapshot } from '../../indexer/src/database.mjs';
import { syncDatabase } from '../../indexer/src/persistent-sync.mjs';
import { createValidator } from '../../validator/src/validator.mjs';
import { handle } from '../../validator/src/http.mjs';
import { nodeSqlite, sqlStore } from '../../validator/src/sql-store.mjs';
import { ethersChain } from '../../validator/src/chain.mjs';

const RPC = process.env.CAWDBP_E2E_RPC || 'http://127.0.0.1:18548';
const MNEMONIC = 'test test test test test test test test test test test junk';
const E = 10n ** 18n;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const step = (text) => console.log('✓ ' + text);
const artifact = async (name) => JSON.parse(await readFile(new URL('../../out/' + name + '.sol/' + name + '.json', import.meta.url), 'utf8'));

const provider = new JsonRpcProvider(RPC, undefined, { staticNetwork: true, cacheTimeout: -1 });
assert.match(await provider.send('web3_clientVersion', []), /^anvil\//i, 'only a local Anvil');
const chainId = BigInt(await provider.send('eth_chainId', []));
const dev = (i) => HDNodeWallet.fromPhrase(MNEMONIC, undefined, "m/44'/60'/0'/0/" + i).connect(provider);
const [owner, alice, bob, val1, val2] = [0, 1, 2, 3, 4].map(dev);
const tx = new Map([owner, alice, bob, val1, val2].map((w) => [w.address, new NonceManager(w)]));

// ---- contracts: a CAW stand-in, CawNamesV2 (open mint) and CAWDBPAnchorV4Bound
const [mockArt, namesArt, anchorArt] = await Promise.all(['MockCAW', 'CawNamesV2', 'CAWDBPAnchorV4Bound'].map(artifact));
const caw = await new ContractFactory(mockArt.abi, mockArt.bytecode.object, tx.get(owner.address)).deploy(18);
await caw.waitForDeployment();
const token = await caw.getAddress();
const namesDeploy = await new ContractFactory(namesArt.abi, namesArt.bytecode.object, tx.get(owner.address)).deploy({
  caw: token, mark: '', airdropRoot: '0x' + '00'.repeat(32), airdropTotal: 0n, firstMintId: 1n, launchNames: [], launchOwner: ZeroAddress });
await namesDeploy.waitForDeployment();
const nft = await namesDeploy.getAddress();
const namesBlock = (await namesDeploy.deploymentTransaction().wait()).blockNumber;
const anchorDeploy = await new ContractFactory(anchorArt.abi, anchorArt.bytecode.object, tx.get(owner.address)).deploy(token, [nft]);
await anchorDeploy.waitForDeployment();
const anchorAddress = await anchorDeploy.getAddress();
const anchorBlock = (await anchorDeploy.deploymentTransaction().wait()).blockNumber;
const anchor = new Contract(anchorAddress, anchorArt.abi, provider);
const names = new Contract(nft, namesArt.abi, provider);

// Names (8+ characters: 1,000,000 CAW each), minted by their owners.
const ids = {};
for (const [wallet, name] of [[alice, 'alicetrial'], [bob, 'bobtrial42'], [val1, 'validatorone'], [val2, 'validatortwo']]) {
  const signer = tx.get(wallet.address);
  await (await caw.connect(tx.get(owner.address)).mint(wallet.address, 50_000_000n * E)).wait();
  await (await caw.connect(signer).approve(nft, 1_000_000n * E)).wait();
  await (await names.connect(signer).mint(name)).wait();
  ids[name] = await names.idOf(name);
  await provider.send('anvil_setBalance', [wallet.address, toBeHex(parseEther('10'))]);
}
const C = {
  chainId, genesis: (await provider.send('eth_getBlockByNumber', ['0x0', false])).hash,
  namesVersion: 2, practiceToken: false,
  token, tokenCodeHash: keccak256(await provider.getCode(token)),
  nft, nftCodeHash: keccak256(await provider.getCode(nft)),
  anchor: anchorAddress, anchorCodeHash: keccak256(await provider.getCode(anchorAddress)),
  anchorVersion: 4, anchorFormat: 'bound-v1'
};
step('placed a CAW stand-in, CawNamesV2 and Anchor V4 Bound; minted four names');

// ---- the PC Indexer on this chain (bound-v1 profile)
const profile = validateProfile({
  chainId: Number(chainId), anchorVersion: 4, anchorFormat: 'bound-v1', genesisBlockHash: C.genesis,
  anchorAddress, anchorDeploymentBlock: anchorBlock, anchorRuntimeCodeHash: C.anchorCodeHash,
  collections: [{ address: nft, deploymentBlock: namesBlock, runtimeCodeHash: C.nftCodeHash }],
  chunkSize: 400, maxBlockCount: 4000, confirmations: 0, tokenAddress: token
});
const db = openIndexDatabase(':memory:', profile);
const rpc = createRpc(RPC);
async function resync() {
  let result;
  for (let i = 0; i < 50 && result?.status !== 'READY'; i++) result = await syncDatabase(db, profile, rpc);
  assert.equal(result.status, 'READY');
  return readDatabaseSnapshot(db);
}

// ---- two validators, each with its own name and wallet, reached through their HTTP handlers
function validatorFor(wallet, name) {
  const validatorName = { contract: nft, tokenId: ids[name] };
  const v = createValidator({
    config: { chainId: Number(chainId), anchorAddress, collections: [nft], dailyLimitWei: parseEther('1'), anchorVersion: 4,
      anchorFormat: 'bound-v1', validatorName, minTipWei: parseEther('0.0005'), cawPer42: 21_000_000n },
    store: sqlStore(nodeSqlite(new DatabaseSync(':memory:'))),
    chain: ethersChain({ rpcUrl: RPC, chainId: Number(chainId), anchorAddress, privateKey: wallet.privateKey,
      anchorVersion: 4, validatorName, anchorFormat: 'bound-v1' })
  });
  return { v, auto: true };
}
const validators = { 'https://validator-one.test': validatorFor(val1, 'validatorone'), 'https://validator-two.test': validatorFor(val2, 'validatortwo') };
const fetcher = async (url, init = {}) => {
  const base = Object.keys(validators).find((b) => url.startsWith(b + '/'));
  if (!base || validators[base].down) throw new TypeError('fetch failed');
  return handle(new Request(url, init), validators[base].v, { allowedOrigins: [] });
};
let running = true;
(async () => {
  while (running) {
    for (const entry of Object.values(validators)) if (entry.auto) await entry.v.flush().catch(() => null);
    await sleep(300);
  }
})();

// ---- MetaMask stand-in: Anvil's development key behind EIP-1193
function walletFor(wallet) {
  const control = { rejectNextSend: false };
  const ethereum = {
    async request({ method, params = [] }) {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [wallet.address];
      if (method === 'eth_chainId') return toBeHex(chainId);
      if (method === 'eth_signTypedData_v4') {
        const { domain, types, message } = JSON.parse(params[1]);
        delete types.EIP712Domain;
        return wallet.signTypedData(domain, types, message);
      }
      if (method === 'eth_sendTransaction') {
        if (control.rejectNextSend) { control.rejectNextSend = false; throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); }
        const t = params[0];
        const sent = await tx.get(wallet.address).sendTransaction({ to: t.to, data: t.data, gasLimit: t.gas ? BigInt(t.gas) : undefined });
        return sent.hash;
      }
      return provider.send(method, params);
    }
  };
  return { ethereum, control };
}
const KINDS = ['post.create', 'post.like'];
const storage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
async function screenFor(wallet) {
  const { ethereum, control } = walletFor(wallet);
  const writer = createTrialWriter({ ethereum, contracts: C, kinds: KINDS, pendingKey: 'pending', readUrl: RPC,
    validatorUrl: 'https://validator-one.test', storage: storage(), fetcher });
  await writer.connect();
  const box = createDepositBox({ ethereum, writer, contracts: C });
  return { writer, box, control };
}
const A = await screenFor(alice), B = await screenFor(bob);

// ---- After a reload: a connection the wallet already allows is picked up without asking (eth_accounts only)
{
  const asked = [];
  const { ethereum } = walletFor(alice);
  const watched = { request: (r) => { asked.push(r.method); return ethereum.request(r); } };
  const make = (eth, key) => createTrialWriter({ ethereum: eth, contracts: C, kinds: KINDS, pendingKey: key, readUrl: RPC,
    validatorUrl: 'https://validator-one.test', storage: storage(), fetcher });
  const again = make(watched, 'again');
  assert.equal(await again.restore(), alice.address);
  assert.equal(again.account, alice.address);
  assert.ok(!asked.includes('eth_requestAccounts'), 'restore never opens a wallet window');
  const none = make({ request: async ({ method }) => (method === 'eth_accounts' ? [] : assert.fail('nothing more is asked: ' + method)) }, 'none');
  assert.equal(await none.restore(), null);
  assert.equal(none.account, null);
  const elsewhere = make({ request: async ({ method }) => (method === 'eth_accounts' ? [alice.address] : method === 'eth_chainId' ? '0x1' : assert.fail(method)) }, 'elsewhere');
  assert.equal(await elsewhere.restore(), null);
  step('after a reload: the connection the wallet already allows is picked up without asking; none, or another chain, is left alone');
}
const nameA = ids.alicetrial, nameB = ids.bobtrial42;

// ---- 預ける (Bound): owner checks, soft cap reads, use permission for this amount only
await A.box.deposit(nameA, 100_000n, { confirm: () => true, confirmCap: () => assert.fail('within the soft cap') });
await B.box.deposit(nameB, 100_000n, { confirm: () => true });
await assert.rejects(A.box.deposit(nameB, 10n, { confirm: () => true }), /あなたのウォレットが持っている CAW NAME にだけ/);
assert.equal(await anchor.balanceOf(nft, nameA), 100_000n * E);
assert.equal(await caw.allowance(alice.address, anchorAddress), 0n);
step('預ける: Alice and Bob each put 100,000 CAW into their names; Alice cannot put CAW into Bob\'s name from the screen');

// ---- 投稿 and いいね through the validator (signed with the envelope seal; the validator sends and pays)
async function publish(screen, token, buildBody, { via = 'validator', waitSeconds = 60 } = {}) {
  const verified = await screen.writer.verify(await resync(), token);
  const body = buildBody({ createdAt: verified.block.timestamp, ctx: verified.ctx });
  const quoted = await screen.writer.quote({ verified, body });
  const prepared = await screen.writer.sign({ verified, body, quoted });
  if (via === 'direct') return { quoted, prepared, result: await screen.writer.sendDirect(prepared, { resync }) };
  return { quoted, prepared, result: await screen.writer.handOver(prepared, { resync, waitSeconds }) };
}
const alice42 = await provider.getBalance(alice.address);
const post = await publish(A, nameA, ({ createdAt }) => createBody('post.create', { text: 'Alice on Bound', createdAt }));
assert.ok(post.quoted.payment.tip > 0n, 'the validator\'s tip floor was asked for');
const postId = post.result.indexed?.postId || (await resync()).posts.find((p) => p.text === 'Alice on Bound').postId;
assert.equal(await provider.getBalance(alice.address), alice42, 'Alice paid no 42');
const aBefore = await anchor.balanceOf(nft, nameA);
await publish(B, nameB, ({ createdAt }) => createBody('post.like', { target: postId, createdAt }));
assert.ok((await anchor.balanceOf(nft, nameA)) - aBefore >= 1_600n * E, 'Alice received 80% of the like');
step('投稿 and いいね handed to the validator: recorded, Alice paid no 42 and received the like\'s 1,600 CAW');

// ---- 「自分で送る」 on Bound (audit 11)
validators['https://validator-one.test'].auto = false; // the validator is slow
await assert.rejects(publish(A, nameA, ({ createdAt }) => createBody('post.create', { text: 'waiting at the validator', createdAt }),
  { waitSeconds: 2 }), /送信待ち/);
const waiting = A.writer.pending();
assert.equal(waiting.via, 'validator');
assert.ok(waiting.item.envelopeSeal, 'the seal is kept with the waiting event');
// The owner says no in the wallet: the event goes back in the validator's line, with its seal.
A.control.rejectNextSend = true;
await assert.rejects(A.writer.sendOwn({ resync }), /（バリデーターの送信待ちに戻しました）/);
const back = await validators['https://validator-one.test'].v.status(waiting.commitment);
assert.equal(back.status, 'queued', 'the validator took it back (the Bound seal was checked)');
// Bound v2: the waiting event names validator-one's name, which only its holder may send,
// so 自分で送る signs it again with Alice's own name (same body) and sends that.
assert.equal(A.writer.resignNeeded(), true);
const own42 = await provider.getBalance(alice.address);
const ownResult = await A.writer.sendOwn({ resync });
assert.ok(ownResult.hash, 'sent from Alice\'s wallet');
assert.ok((await provider.getBalance(alice.address)) < own42, 'Alice paid the 42 herself');
const afterOwn = await resync();
assert.equal(afterOwn.posts.filter((p) => p.text === 'waiting at the validator').length, 1, 'recorded once');
assert.notEqual(ownResult.commitment, waiting.commitment, 'a new signature');
assert.ok(!afterOwn.anchors.some((x) => x.eventCommitment.toLowerCase() === waiting.commitment.toLowerCase()), 'the waiting one was not recorded');
const ownAnchor = afterOwn.anchors.find((x) => x.eventCommitment.toLowerCase() === ownResult.commitment.toLowerCase());
assert.ok(String(ownAnchor.validator).toLowerCase().endsWith(':' + String(nameA)), 'sent under Alice\'s own name: ' + ownAnchor.validator);
assert.equal((await validators['https://validator-one.test'].v.status(waiting.commitment)).status, 'withdrawn');
assert.equal(A.writer.pending(), null);
validators['https://validator-one.test'].auto = true;
step('自分で送る (Bound v2): a rejection put the event back with its seal; then Alice signed it again with her own name and sent it; recorded once');

// ---- 「送るのをやめる」: out of the validator's line, the stop lifted, never sent, no CAW taken
{
  const one = validators['https://validator-one.test'];
  one.auto = false;
  await assert.rejects(publish(A, nameA, ({ createdAt }) => createBody('post.create', { text: 'stopped before sending', createdAt }),
    { waitSeconds: 2 }), /送信待ち/);
  const held = A.writer.pending();
  assert.equal(held.via, 'validator');
  assert.equal(await A.writer.handedMoved(), false, 'still queued, well before its deadline: no full check needed');
  const caw = await anchor.balanceOf(nft, nameA);
  // The validator does not answer: nothing is lifted.
  one.down = true;
  await assert.rejects(A.writer.cancelHanded({ resync }), /返事がなく、やめられませんでした/);
  assert.equal(A.writer.pending()?.commitment, held.commitment, 'still stopped');
  one.down = false;
  const cancelled = await A.writer.cancelHanded({ resync });
  assert.equal(cancelled.verdict, 'cancelled');
  assert.equal(A.writer.pending(), null, 'the stop is lifted');
  assert.equal((await one.v.status(held.commitment)).status, 'withdrawn');
  // The validator runs again: the stopped event is not sent.
  one.auto = true;
  await sleep(1500);
  assert.equal((await one.v.status(held.commitment)).status, 'withdrawn');
  assert.ok(!(await resync()).posts.some((p) => p.text === 'stopped before sending'), 'never recorded');
  assert.equal(await anchor.balanceOf(nft, nameA), caw, 'no CAW taken');
  // The next post takes the same place in Alice's history and is recorded.
  const next = await publish(A, nameA, ({ createdAt }) => createBody('post.create', { text: 'after stopping one', createdAt }));
  assert.ok(next.result.hash);
  assert.equal(String(next.prepared.index), held.index, 'the same place as the stopped one');
  assert.ok((await resync()).posts.some((p) => p.text === 'after stopping one'));
  step('送るのをやめる: refused while the validator did not answer; then taken out of its line, never sent, no CAW taken; the next post was recorded');

  // Left waiting past its signature's deadline: the light read notices, the full check lifts the stop.
  one.auto = false;
  await assert.rejects(publish(A, nameA, ({ createdAt }) => createBody('post.create', { text: 'left past its deadline', createdAt }),
    { waitSeconds: 2 }), /送信待ち/);
  assert.equal(await A.writer.handedMoved(), false);
  await provider.send('evm_increaseTime', [901]);
  await provider.send('evm_mine', []);
  assert.equal(await A.writer.handedMoved(), true, 'past the deadline by the chain\'s clock');
  const expired = await A.writer.checkPending({ resync });
  assert.equal(expired.verdict, 'failed');
  assert.equal(expired.reason, 'EXPIRED');
  assert.equal(A.writer.pending(), null, 'nobody is left at 送信待ち after the deadline');
  one.auto = true;
  step('past the signature\'s deadline: the light read noticed, the check settled it as EXPIRED and lifted the stop');
}

// ---- another validator, checked first (audit 10)
const two = await checkValidator('https://validator-two.test', { contracts: C, fetcher });
assert.equal(two.ok, true);
const wrong = await checkValidator('https://validator-two.test', { contracts: { ...C, anchor: token }, fetcher });
assert.match(wrong.problem, /別の Deposit/);
A.writer.useValidator('https://validator-two.test');
const viaTwo = await publish(A, nameA, ({ createdAt }) => createBody('post.create', { text: 'through validator two', createdAt }));
assert.ok((await validators['https://validator-two.test'].v.status(viaTwo.prepared.signed.commitment)).status === 'committed');
step('別の送り役: validator two was checked against this chain and anchor, then recorded Alice\'s post');

// ---- 「自分で送る」 from the start: no validator (audit 10)
A.writer.useValidator(null);
const d42 = await provider.getBalance(alice.address);
const direct = await publish(A, nameA, ({ createdAt }) => createBody('post.create', { text: 'sent with no validator', createdAt }), { via: 'direct' });
assert.equal(direct.quoted.payment.tip, 0n, 'no tip without a validator');
assert.ok(direct.result.hash);
assert.ok((await provider.getBalance(alice.address)) < d42);
assert.ok((await resync()).posts.some((p) => p.text === 'sent with no validator'));
step('自分で送る from the start: signed with no tip, sent from Alice\'s wallet, recorded');

// ---- Others' records after the Indexer's read (2026-12-09): they no longer stop a write; this
// account's own new record still does (its number and last record are read from the chain).
{
  const stale = await resync();
  await B.box.deposit(nameB, 10n, { confirm: () => true }); // Bob's Deposit: a log on the Anchor after the read
  const verified = await A.writer.verify(stale, nameA);
  const body = createBody('post.create', { text: 'after Bob\'s deposit', createdAt: verified.block.timestamp });
  const quoted = await A.writer.quote({ verified, body });
  const sent = await A.writer.sendDirect(await A.writer.sign({ verified, body, quoted }), { resync });
  assert.ok(sent.hash);
  assert.ok((await resync()).posts.some((p) => p.text === 'after Bob\'s deposit'));
  const before = await resync();
  await publish(A, nameA, ({ createdAt }) => createBody('post.create', { text: 'Alice again', createdAt }), { via: 'direct' });
  await assert.rejects(A.writer.verify(before, nameA), /履歴が一致しません/);
}
step('他人の記録のあと: Bob\'s Deposit after the read did not stop Alice\'s post; Alice\'s own newer record did');

// ---- 全部引き出す (Bound withdrawAll, audit new 5)
const bobWallet = await caw.balanceOf(bob.address);
const inBob = await anchor.balanceOf(nft, nameB);
const out = await B.box.withdrawAll(nameB, { confirm: () => true });
assert.equal(out.amount, inBob);
assert.equal(await anchor.balanceRawOf(nft, nameB), 0n, 'nothing left, not even a fraction');
assert.equal(await caw.balanceOf(bob.address), bobWallet + inBob);
step('全部引き出す: Bob took everything out (' + (inBob / E) + ' CAW and its fraction)');

running = false;
db.close();
console.log('PASS: the 42GRAM screen modules on Anchor V4 Bound (deposit, validator, own send, another validator, no validator, withdraw all)');
