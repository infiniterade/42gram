// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Posting keys (bound-v3, docs/DELEGATION.md) end to end on a REAL, disposable
 * Anvil chain, with the 42GRAM screen's own modules: the holder permits a key
 * from the writer (trial-writer.mjs holderTransaction, the data from
 * posting-key.mjs); a browser with no wallet signs with that key and hands the
 * records to a real validator (validator/src, bound-v3); the PC Indexer
 * (indexer/src, bound-v3) reads the chain. Then the limits: the scope (checked
 * by the page, and an OTHER kind the contract cannot see is made invalid by the
 * Indexer), the daily cap, revoking one key and all keys, and the expiry.
 *
 * ONLY PUBLIC ANVIL DEVELOPMENT KEYS. Needs: forge build (RC3, BOUND_VERSION 3);
 * npm install in web/, indexer/ and validator/; anvil running.
 *   anvil --chain-id 421018 --port 18549 --gas-limit 30000000 &
 *   CAWDBP_E2E_RPC=http://127.0.0.1:18549 node web/test/posting-key-anvil-e2e.mjs
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { ContractFactory, Contract, HDNodeWallet, JsonRpcProvider, NonceManager, Wallet, ZeroAddress, keccak256, parseEther, toBeHex } from 'ethers';
import { createTrialWriter } from '../src/trial-writer.mjs';
import { createDepositBox } from '../src/caw-deposit.mjs';
import { createBody } from '../src/protocol.mjs';
import { signMainnetEvent } from '../src/mainnet-trial-signature.mjs';
import { DEFAULT_SCOPE, indexedStatus, makeKey, permitData, revokeAllData, revokeData, scopeOf, signerOf } from '../src/posting-key.mjs';
import { createRpc, validateProfile } from '../../indexer/src/profile.mjs';
import { openIndexDatabase, readDatabaseSnapshot } from '../../indexer/src/database.mjs';
import { syncDatabase } from '../../indexer/src/persistent-sync.mjs';
import { createValidator } from '../../validator/src/validator.mjs';
import { handle } from '../../validator/src/http.mjs';
import { nodeSqlite, sqlStore } from '../../validator/src/sql-store.mjs';
import { ethersChain } from '../../validator/src/chain.mjs';

const RPC = process.env.CAWDBP_E2E_RPC || 'http://127.0.0.1:18549';
const MNEMONIC = 'test test test test test test test test test test test junk';
const E = 10n ** 18n;
const FORMAT = 'bound-v3';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const step = (text) => console.log('✓ ' + text);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const artifact = async (name) => JSON.parse(await readFile(new URL('../../out/' + name + '.sol/' + name + '.json', import.meta.url), 'utf8'));

const provider = new JsonRpcProvider(RPC, undefined, { staticNetwork: true, cacheTimeout: -1 });
assert.match(await provider.send('web3_clientVersion', []), /^anvil\//i, 'only a local Anvil');
const chainId = BigInt(await provider.send('eth_chainId', []));
const dev = (i) => HDNodeWallet.fromPhrase(MNEMONIC, undefined, "m/44'/60'/0'/0/" + i).connect(provider);
const [owner, alice, val1] = [0, 1, 3].map(dev);
const tx = new Map([owner, alice, val1].map((w) => [w.address, new NonceManager(w)]));

// ---- contracts: a CAW stand-in, CawNamesV2 (open mint) and CAWDBPAnchorV4Bound (RC2, posting keys)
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
assert.equal(await anchor.BOUND_VERSION(), 3n, 'the RC2 anchor (posting keys)');
const names = new Contract(nft, namesArt.abi, provider);
const ids = {};
for (const [wallet, name] of [[alice, 'alicetrial'], [val1, 'validatorone']]) {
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
  anchorVersion: 4, anchorFormat: FORMAT
};
step('placed a CAW stand-in, CawNamesV2 and Anchor V4 Bound RC3 (BOUND_VERSION 3); minted two names');

// ---- the PC Indexer (bound-v3) and a validator (bound-v3), reached through its HTTP handler
const profile = validateProfile({
  chainId: Number(chainId), anchorVersion: 4, anchorFormat: FORMAT, genesisBlockHash: C.genesis,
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
const validatorName = { contract: nft, tokenId: ids.validatorone };
const validator = createValidator({
  config: { chainId: Number(chainId), anchorAddress, collections: [nft], dailyLimitWei: parseEther('1'), anchorVersion: 4,
    anchorFormat: FORMAT, validatorName, minTipWei: parseEther('0.0005'), cawPer42: 21_000_000n },
  store: sqlStore(nodeSqlite(new DatabaseSync(':memory:'))),
  chain: ethersChain({ rpcUrl: RPC, chainId: Number(chainId), anchorAddress, privateKey: val1.privateKey,
    anchorVersion: 4, validatorName, anchorFormat: FORMAT })
});
const BASE = 'https://validator-one.test';
const fetcher = async (url, init = {}) => {
  if (!url.startsWith(BASE + '/')) throw new TypeError('fetch failed');
  return handle(new Request(url, init), validator, { allowedOrigins: [] });
};
let running = true;
(async () => { while (running) { await validator.flush().catch(() => null); await sleep(300); } })();

// ---- the holder's screen (MetaMask stand-in) and the phone's screen (no wallet at all)
const storage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const KINDS = ['post.create', 'post.like', 'post.delete', 'post.update'];
const ethereum = {
  async request({ method, params = [] }) {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [alice.address];
    if (method === 'eth_chainId') return toBeHex(chainId);
    if (method === 'eth_signTypedData_v4') {
      const { domain, types, message } = JSON.parse(params[1]);
      delete types.EIP712Domain;
      return alice.signTypedData(domain, types, message);
    }
    if (method === 'eth_sendTransaction') {
      const t = params[0];
      return (await tx.get(alice.address).sendTransaction({ to: t.to, data: t.data, gasLimit: t.gas ? BigInt(t.gas) : undefined })).hash;
    }
    return provider.send(method, params);
  }
};
const holder = createTrialWriter({ ethereum, contracts: C, kinds: KINDS, pendingKey: 'pending', readUrl: RPC, validatorUrl: BASE, storage: storage(), fetcher });
await holder.connect();
const phone = createTrialWriter({ ethereum: undefined, contracts: C, kinds: KINDS, pendingKey: 'pending', readUrl: RPC, validatorUrl: BASE, storage: storage(), fetcher });
assert.equal(phone.delegating, true);
const nameA = ids.alicetrial;
await createDepositBox({ ethereum, writer: holder, contracts: C }).deposit(nameA, 200_000n, { confirm: () => true, confirmCap: () => true });

// The phone makes its key (kept in the browser; here in memory).
let record = makeKey({ chainId: String(chainId), anchor: anchorAddress, nft, tokenId: nameA });
let key = { address: record.address, signer: signerOf(record) };
// After a revoke the phone makes a new key (RC3: a revoked key is never permitted again).
function newPhoneKey() {
  record = makeKey({ chainId: String(chainId), anchor: anchorAddress, nft, tokenId: nameA });
  key = { address: record.address, signer: signerOf(record) };
}
assert.equal((await phone.readKey(nameA, key.address)).state, 'none');
// Before the holder permits it, the phone cannot write.
await assert.rejects(phone.verify(await resync(), nameA, { key }), (error) => error.code === 'DELEGATE_NOT_LIVE');

// ---- the holder permits it in MetaMask: 90 days, 50,000 CAW a day, the suggested scope (no edit, no delete)
async function permit(cap, scope = DEFAULT_SCOPE, days = 90) {
  const { data } = permitData({ nft, tokenId: nameA, key: key.address, days, cap, scope, now: await holder.chainTime() });
  return holder.holderTransaction({ token: nameA, data });
}
const permitted = await permit(50_000n);
assert.equal(Number(permitted.receipt.status), 1);
const live = await phone.readKey(nameA, key.address);
assert.equal(live.state, 'live');
assert.equal(live.left, 50_000n);
let snapshot = await resync();
const entry = () => snapshot.delegations.find((d) => same(d.key, key.address));
assert.equal(indexedStatus(entry(), Math.floor(Date.now() / 1000)).state, 'live', 'the Indexer shows it live');
step('the holder permitted the phone\'s key from the screen (setDelegate): live on the chain and in the Indexer');

// ---- the phone posts with the key: no wallet, signed in the page, handed to the validator
async function write(screen, buildBody, { withKey = key } = {}) { // `key` at call time (newPhoneKey)
  const verified = await screen.verify(await resync(), nameA, { key: withKey });
  const body = buildBody({ createdAt: verified.block.timestamp, ctx: verified.ctx });
  const quoted = await screen.quote({ verified, body });
  const prepared = await screen.sign({ verified, body, quoted });
  return { quoted, prepared, result: await screen.handOver(prepared, { resync, waitSeconds: 60 }) };
}
const alice42 = await provider.getBalance(alice.address);
const first = await write(phone, ({ createdAt }) => createBody('post.create', { text: 'from a phone, no MetaMask', createdAt }));
assert.ok(first.result.hash);
assert.equal(first.prepared.signed.fields.owner, alice.address, 'the holder is the signed owner');
snapshot = await resync();
const anchored = snapshot.anchors.find((x) => same(x.eventCommitment, first.prepared.signed.commitment));
assert.equal(anchored.admission, 'VALID_PENDING_FINALITY');
assert.ok(same(anchored.signer, key.address), 'the Indexer records the key as the signer');
assert.ok(snapshot.posts.some((p) => p.text === 'from a phone, no MetaMask'));
assert.equal(await provider.getBalance(alice.address), alice42, 'Alice signed nothing and paid no 42');
assert.equal(phone.pending(), null);
const spent1 = first.quoted.total;
assert.equal((await phone.readKey(nameA, key.address)).spentToday, spent1, 'the contract counted the post and its tip');
assert.equal(BigInt(entry().spent), spent1, 'the Indexer counted the same');
step('the phone posted with its key (no wallet): recorded, the key as signer, ' + spent1 + ' CAW counted for today');

// A ❤ with the key: within the scope.
const postId = snapshot.posts.find((p) => p.text === 'from a phone, no MetaMask').postId;
await write(phone, ({ createdAt }) => createBody('post.like', { target: postId, createdAt }));
step('a ❤ with the key: recorded');

// ---- the scope: the page refuses a delete (not given); one signed anyway is made invalid by the Indexer
await assert.rejects(write(phone, ({ createdAt }) => createBody('post.delete', { target: postId, createdAt })),
  (error) => error.code === 'DELEGATE_SCOPE');
{
  // Signed around the page's check and handed over: the contract sees only OTHER (7), which is given.
  const verified = await phone.verify(await resync(), nameA, { key });
  const body = createBody('post.delete', { target: postId, createdAt: verified.block.timestamp });
  const health = await (await fetcher(BASE + '/v1/health')).json();
  const signed = await signMainnetEvent({ signer: key.signer, signerAddress: key.address, nft, anchor: anchorAddress, kinds: KINDS,
    owner: alice.address, token: nameA, ctx: verified.ctx, block: verified.block, body, nonce: crypto.getRandomValues(new Uint8Array(32)),
    payment: { action: 7, receiverContract: ZeroAddress, receiverTokenId: 0n, tip: BigInt(health.minTipCaw) },
    anchorFormat: FORMAT, chainId, validatorName });
  const answer = await validator.accept({ envelope: signed.bytes, envelopeSeal: signed.envelopeSeal }).catch((error) => ({ error }));
  if (!answer?.error) {
    for (let i = 0; i < 40 && (await validator.status(signed.commitment)).status !== 'committed'; i++) await sleep(300);
    snapshot = await resync();
    const outside = snapshot.anchors.find((x) => same(x.eventCommitment, signed.commitment));
    assert.equal(outside.admission, 'INVALID');
    assert.equal(outside.reason, 'DELEGATE_SCOPE');
    assert.ok(!snapshot.posts.find((p) => p.postId === postId).deleted, 'the post was not deleted');
    step('a delete signed around the page: the contract took it (OTHER is given), the Indexer made it invalid (DELEGATE_SCOPE); the post stays');
  } else step('a delete signed around the page: the validator refused it (' + (answer.error.code || answer.error.message) + ')');
}

// ---- the daily cap: set again with room for one post; the next one is refused by the page
assert.ok((await phone.readKey(nameA, key.address)).spentToday > spent1, 'the post and the ❤ were counted');
await permit(spent1 + 100n);
assert.equal((await phone.readKey(nameA, key.address)).spentToday, 0n, 'setting again starts the day\'s count again');
await write(phone, ({ createdAt }) => createBody('post.create', { text: 'within the new cap', createdAt }));
assert.equal((await phone.readKey(nameA, key.address)).left, 100n);
await assert.rejects(write(phone, ({ createdAt }) => createBody('post.create', { text: 'over the cap', createdAt })),
  (error) => error.code === 'DELEGATE_LIMIT' && /上限/.test(error.message));
// The contract agrees (checkEvent 17), for one signed around the page's check.
{
  const verified = await phone.verify(await resync(), nameA, { key });
  const body = createBody('post.create', { text: 'over the cap, around the page', createdAt: verified.block.timestamp });
  const health = await (await fetcher(BASE + '/v1/health')).json();
  const signed = await signMainnetEvent({ signer: key.signer, signerAddress: key.address, nft, anchor: anchorAddress, kinds: KINDS,
    owner: alice.address, token: nameA, ctx: verified.ctx, block: verified.block, body, nonce: crypto.getRandomValues(new Uint8Array(32)),
    payment: { action: 0, receiverContract: ZeroAddress, receiverTokenId: 0n, tip: BigInt(health.minTipCaw) },
    anchorFormat: FORMAT, chainId, validatorName });
  const answer = await validator.accept({ envelope: signed.bytes, envelopeSeal: signed.envelopeSeal }).catch((error) => ({ error }));
  assert.ok(answer?.error, 'the validator refuses it before sending');
  assert.match(String(answer.error.code || answer.error.message), /DELEGATE_DAILY_LIMIT/);
}
step('the daily cap: the page refused a post over it; the validator refused one signed around the page');

// ---- the holder writes with MetaMask as before (no key): unaffected by the key's cap
const own = await write(holder, ({ createdAt }) => createBody('post.create', { text: 'Alice in MetaMask', createdAt }), { withKey: null });
assert.ok(own.result.hash);
step('the holder still writes in MetaMask, outside the key\'s cap');

// ---- revoke this key: the phone stops at once
await permit(50_000n);
await holder.holderTransaction({ token: nameA, data: revokeData({ nft, tokenId: nameA, key: key.address }) });
assert.equal((await phone.readKey(nameA, key.address)).state, 'revoked');
await assert.rejects(write(phone, ({ createdAt }) => createBody('post.create', { text: 'after revoking', createdAt })),
  (error) => error.code === 'DELEGATE_NOT_LIVE');
snapshot = await resync();
assert.equal(entry(), undefined, 'the Indexer forgets a key taken back one by one');
// RC3 (review 2026-12-07 L-2): the same key cannot be permitted again; the phone makes a new one.
await assert.rejects(permit(50_000n));
assert.equal((await phone.readKey(nameA, key.address)).state, 'revoked');
step('取り消す: the key stopped at once (chain and Indexer), and it cannot be permitted again');

// ---- revoke all keys (a lost phone): every key set before stops; a key set after works
newPhoneKey();
await permit(50_000n);
const second = makeKey({ chainId: String(chainId), anchor: anchorAddress, nft, tokenId: nameA });
await holder.holderTransaction({ token: nameA, data: permitData({ nft, tokenId: nameA, key: second.address, days: 30, cap: 50_000n, scope: scopeOf(['post']), now: await holder.chainTime() }).data });
await holder.holderTransaction({ token: nameA, data: revokeAllData({ nft, tokenId: nameA }) });
assert.equal((await phone.readKey(nameA, key.address)).state, 'revoked');
assert.equal((await phone.readKey(nameA, second.address)).state, 'revoked');
snapshot = await resync();
assert.equal(indexedStatus(entry(), Math.floor(Date.now() / 1000)).state, 'old');
await assert.rejects(write(phone, ({ createdAt }) => createBody('post.create', { text: 'after revoking all', createdAt })),
  (error) => error.code === 'DELEGATE_NOT_LIVE');
await assert.rejects(permit(50_000n));
newPhoneKey();
await permit(50_000n);
const again = await write(phone, ({ createdAt }) => createBody('post.create', { text: 'a new key after revoking all', createdAt }));
assert.ok(again.result.hash);
step('すべて取り消す: both keys stopped (chain and Indexer); the old key cannot be permitted again; a new key works');

// ---- the expiry: a key past its expiresAt stops
await permit(50_000n, DEFAULT_SCOPE, 1);
await provider.send('evm_increaseTime', [86400 + 60]);
await provider.send('evm_mine', []);
assert.equal((await phone.readKey(nameA, key.address)).state, 'expired');
await assert.rejects(phone.verify(await resync(), nameA, { key }), (error) => error.code === 'DELEGATE_NOT_LIVE');
step('期限: past its expiry the key cannot write');

// The key is not the holder: it can never withdraw.
const keyWallet = new Wallet(record.privateKey, provider);
await provider.send('anvil_setBalance', [keyWallet.address, toBeHex(parseEther('1'))]);
await assert.rejects(anchor.connect(keyWallet).withdraw(nft, nameA, 1n));
step('the key cannot withdraw the Deposit');

running = false;
db.close();
console.log('PASS: posting keys on Anchor V4 Bound RC3 (permit, post with no wallet, scope, daily cap, revoke, revoke all, no re-permit of a revoked key, expiry)');
