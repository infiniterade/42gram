// SPDX-License-Identifier: AGPL-3.0-or-later
// The testnet placement, end to end, on a disposable local Anvil with the 42 Chain Testnet's
// chain id (421018001; NOT a fork, never connected to the testnet). The pages are built exactly
// as `npm run build:place-testnet` builds them (the production placement code with the testnet
// constants), and additionally with this Anvil chain's genesis in place of the testnet's
// (chains.mjs). A stand-in for MetaMask forwards to a fresh wallet each run (impersonated).
//   forge build; (cd web && npm install)
//   anvil --chain-id 421018001 --port 18548 --gas-limit 10000000 &
//   node web/test/place-testnet-anvil-e2e.mjs
// Covers: /testnet-token/ (place TestCAWFaucet, check its code, claim, claim again too soon),
// then the names page (all three steps, paid with the claimed testCAW) and the anchor page, and
// the result read back from the chain independently of the pages.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Contract, JsonRpcProvider, Wallet, getAddress, keccak256, toBeHex } from 'ethers';
import { testnetConstants } from '../scripts/build-place-testnet.mjs';
import { CHAINS } from '../src/chains.mjs';

const RPC = process.env.PLACE_TESTNET_E2E_RPC || 'http://127.0.0.1:18548';
const provider = new JsonRpcProvider(RPC, 421018001, { staticNetwork: true, cacheTimeout: -1 });
assert.match(await provider.send('web3_clientVersion', []), /^anvil\//i, 'only a local Anvil');
assert.equal(BigInt(await provider.send('eth_chainId', [])), CHAINS.testnet.id);
const me = Wallet.createRandom().address;
await provider.send('anvil_impersonateAccount', [me]);
const E = 10n ** 18n;
const DEAD = '0x000000000000000000000000000000000000dEaD';
const artifact = async (file, name) => JSON.parse(await readFile(new URL('../../out/' + file + '/' + name + '.json', import.meta.url), 'utf8'));

// chains.mjs with this Anvil's genesis as the testnet's (everything else the same file).
const dir = await mkdtemp(join(tmpdir(), 'place-testnet-e2e-'));
const genesis = (await provider.send('eth_getBlockByNumber', ['0x0', false])).hash;
const chainsSource = (await readFile(new URL('../src/chains.mjs', import.meta.url), 'utf8'))
  .replace("genesis: '" + CHAINS.testnet.genesis + "'", "genesis: '" + genesis + "'")
  .replace("from './names-trial-contracts.mjs'", 'from ' + JSON.stringify(fileURLToPath(new URL('../src/names-trial-contracts.mjs', import.meta.url))));
assert.ok(chainsSource.includes(genesis), 'the Anvil genesis is written in');
const chainsFile = join(dir, 'chains.mjs');
await writeFile(chainsFile, chainsSource);
const anvilChains = { name: 'anvil-chains', setup(b) { b.onResolve({ filter: /chains\.mjs$/ }, (args) => (args.path.endsWith('names-trial-contracts.mjs') ? null : { path: chainsFile })); } };
async function bundle(entry, plugins) {
  const out = join(dir, entry.replace(/\W/g, '_') + '.js');
  await build({ entryPoints: [fileURLToPath(new URL('../src/' + entry, import.meta.url))], bundle: true, format: 'esm', outfile: out,
    logLevel: 'error', plugins: [anvilChains, ...plugins] });
  return (await readFile(out, 'utf8')).replace(/^export \{[^}]*\};?\s*$/m, '');
}

// A tiny page: the elements the scripts use (the ids of the pages).
class Element {
  constructor(id = '') {
    Object.assign(this, { id, value: '', checked: false, disabled: false, hidden: false, src: '', href: '', textContent: '', className: '',
      dataset: {}, children: [], events: {} });
  }
  addEventListener(name, fn) { this.events[name] = fn; }
  replaceChildren(...items) { this.children = items; }
  append(...items) { this.children.push(...items); }
  setAttribute() {}
  querySelector(selector) { this.parts ??= {}; return (this.parts[selector] ??= new Element()); }
  async click() { return this.events.click?.({ target: this }); }
  async change() { return this.events.change?.({ target: this }); }
}
const htmlIds = async (file) => [...(await readFile(new URL('../../indexer/real-post-trial/' + file, import.meta.url), 'utf8'))
  .matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
const pageIds = { token: await htmlIds('testnet-token.html'), names: await htmlIds('place-names.html'), anchor: await htmlIds('place-anchor.html') };
// MetaMask with the testnet wallet selected (Anvil sends for it: impersonated).
const ethereum = { on() {}, request: ({ method, params = [] }) =>
  (['eth_requestAccounts', 'eth_accounts'].includes(method) ? Promise.resolve([me.toLowerCase()]) : provider.send(method, params)) };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const code = {};
async function openPage(kind, store) {
  const els = Object.fromEntries(pageIds[kind].map((id) => [id, new Element(id)]));
  const ctx = {
    window: { ethereum }, document: { getElementById: (id) => els[id], createElement: () => new Element() },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    navigator: { clipboard: { writeText: async () => {} } }, location: { reload() {} }, atob, btoa, TextEncoder, TextDecoder,
    Uint8Array, ArrayBuffer, URL, console, setTimeout, clearTimeout, crypto: globalThis.crypto, fetch: globalThis.fetch
  };
  vm.runInNewContext(code[kind], ctx, { timeout: 30000 });
  await settle();
  return els;
}
const states = (els) => els.steps.children.map((li) => li.dataset.state || '-').join(' ');
async function confirmStep(els, label) {
  els.ack.checked = true; await els.ack.change();
  assert.equal(els.go.disabled, false, label + ' can be confirmed: ' + els.status.textContent);
  await els.go.events.click();
  assert.equal(els.status.dataset.kind, 'ok', label + ': ' + els.status.textContent);
}

const waitFor = async (test, label) => { for (let i = 0; i < 150 && !test(); i++) await new Promise((r) => setTimeout(r, 200)); assert.ok(test(), label); };

// 0. /testnet-token/: place TestCAWFaucet, its code checked against the build; claim; a second claim is refused.
code.token = await bundle('testnet-token.mjs', []);
const store = new Map();
let page = await openPage('token', store);
assert.match(page.chain.textContent, /421018001/);
// A wallet with no TEST42 is told where to get it, and nothing is sent.
await page.connect.click();
assert.equal(page.gas.textContent, '0 TEST42');
page.ack.checked = true; await page.ack.change();
await page.go.events.click();
assert.equal(page.status.dataset.kind, 'error');
assert.match(page.status.textContent, /TEST42 がありません。.*testnet-faucet\.xenia88\.xyz/);
assert.equal(await provider.getTransactionCount(me, 'latest'), 0, 'nothing sent without gas');
await provider.send('anvil_setBalance', [me, toBeHex(100n * 10n ** 18n)]);
page = await openPage('token', store);
await page.connect.click();
assert.equal(page.gas.textContent, '100 TEST42');
await waitFor(() => page.status.dataset.kind, 'connected: ' + page.status.textContent);
assert.equal(page.status.dataset.kind, 'ok', 'connect: ' + page.status.textContent);
page.ack.checked = true; await page.ack.change();
assert.equal(page.go.disabled, false);
await page.go.events.click();
assert.equal(page.status.dataset.kind, 'ok', 'place: ' + page.status.textContent);
const tokenRecord = JSON.parse(page.record.value);
const tokenAddress = getAddress(tokenRecord.token);
assert.equal(tokenRecord.minter, me);
assert.equal(tokenRecord.tokenCodeHash, keccak256(await provider.getCode(tokenAddress)));
assert.equal(page.next.textContent, 'npm run build:place-testnet -- ' + me + ' ' + tokenAddress + ' ' + tokenRecord.tokenCodeHash);
await page.claim.events.click();
assert.equal(page.status.dataset.kind, 'ok', 'claim: ' + page.status.textContent);
const faucet = await artifact('TestCAWFaucet.sol', 'TestCAWFaucet');
const token = new Contract(tokenAddress, faucet.abi, provider);
assert.equal(await token.balanceOf(me), 10_000_000n * E);
await page.claim.events.click();
assert.equal(page.status.dataset.kind, 'error', 'a second claim the same day is refused before sending');
assert.equal(await token.balanceOf(me), 10_000_000n * E);
// A reload finds the token again (this browser's record, checked on chain).
page = await openPage('token', store);
await page.connect.click();
assert.equal(page.status.dataset.kind, 'ok', 'restored: ' + page.status.textContent);
assert.equal(getAddress(JSON.parse(page.record.value).token), tokenAddress);
const deadBefore = await token.balanceOf(DEAD);

// The two placement pages, with the token page's record (as npm run build:place-testnet -- <its values>).
const values = { owner: me, token: tokenAddress, tokenCodeHash: tokenRecord.tokenCodeHash };
code.names = await bundle('names-production-deploy.mjs', [testnetConstants(values)]);
code.anchor = await bundle('names-production-anchor-deploy.mjs', [testnetConstants(values)]);
assert.ok(code.names.includes(tokenAddress), 'the names page uses the testnet testCAW');

// 1. Names page, a new start: launcher, then (after a reload) the exact approval and the launch.
page = await openPage('names', store);
assert.match(page.settings.textContent, new RegExp(tokenAddress), 'the fixed settings show testCAW');
assert.match(page.settings.textContent, new RegExp(me), 'the launch names go to the testnet wallet');
assert.match(page.settings.textContent, /42 Chain Testnet（chainId 421018001）/);
await page.connect.click();
assert.equal(page.account.textContent, me);
assert.equal(page['owner-warning'].hidden, true);
await page['start-new'].click();
assert.equal(states(page), 'next - -');
await confirmStep(page, 'launcher');
assert.equal(states(page), 'done next -');
page = await openPage('names', store);
await page.connect.click();
assert.equal(states(page), 'done next -', 'after a reload the page knows the launcher is placed');
await confirmStep(page, 'approve');
await confirmStep(page, 'launch');
assert.equal(states(page), 'done done done');
const namesRecord = JSON.parse(page.record.value);
const namesAddress = getAddress(namesRecord.namesV2.address);
assert.equal(namesRecord.burn.verdict, 'exact', 'the page saw exactly 3,000,000 burned: ' + JSON.stringify(namesRecord.burn));
// The card is drawn after the page settles (tokenURI is a heavy read).
for (let i = 0; i < 100 && page.card.hidden; i++) await new Promise((resolve) => setTimeout(resolve, 200));
assert.equal(page.card.hidden, false, 'the elonmusk card is drawn');
assert.ok(page.card.src.startsWith('data:image/svg+xml;base64,'));

// 2. Restore from the chain, in a browser with no record: the same placement is found and adopted, nothing is sent.
const nonceBefore = await provider.getTransactionCount(me, 'latest');
const fresh = new Map();
page = await openPage('names', fresh);
await page.connect.click();
await page['start-restore'].click();
await page['scan-button'].click();
assert.equal(page.status.dataset.kind, 'ok', 'restore: ' + page.status.textContent);
assert.equal(states(page), 'done done done');
assert.equal(getAddress(JSON.parse(page.record.value).namesV2.address), namesAddress);
assert.equal(await provider.getTransactionCount(me, 'latest'), nonceBefore, 'restoring sends nothing');

// 3. Anchor page: the names record is carried over on this PC, one send.
page = await openPage('anchor', store);
await page.connect.click();
assert.equal(getAddress(page['names-address'].value), namesAddress);
assert.equal(page['names-status'].dataset.kind, 'ok', 'names checked: ' + page['names-status'].textContent + ' / ' + page.status.textContent);
await confirmStep(page, 'anchor');
assert.equal(page['step-anchor'].dataset.state, 'done');
assert.equal(page['step-anchor'].querySelector('.mark').textContent, '✓ 済み');
const record = JSON.parse(page.record.value);
const profile = record.indexerProfile;
assert.equal(getAddress(profile.tokenAddress), tokenAddress);
assert.equal(profile.anchorFormat, 'bound-v3');
assert.equal(getAddress(profile.collections[0].address), namesAddress);

// 4. The result on chain, read independently of the pages.
const v2 = await artifact('CawNamesV2.sol', 'CawNamesV2');
const names = new Contract(namesAddress, v2.abi, provider);
assert.equal(getAddress(await names.caw()), tokenAddress);
assert.equal(getAddress(await names.ownerOf(1)), me);
assert.equal(getAddress(await names.ownerOf(2)), me);
assert.equal(await names.nameOf(1), 'elonmusk');
assert.equal(await names.nameOf(2), 'donaldtrump');
assert.equal(await names.nameOf(3), '42gramsender');
assert.equal(await names.firstMintId(), 4n);
assert.equal(await names.airdropTotal(), 0n);
assert.equal(await names.mintOpen(), true);
assert.equal(await token.balanceOf(DEAD) - deadBefore, 3_000_000n * E, 'exactly 3,000,000 testCAW burned');
assert.equal(await token.balanceOf(me), 7_000_000n * E, 'the rest of the claim stays with the owner');
const bound = await artifact('CAWDBPAnchorV4Bound.sol', 'CAWDBPAnchorV4Bound');
const anchor = new Contract(profile.anchorAddress, bound.abi, provider);
assert.equal(keccak256(await provider.getCode(profile.anchorAddress)), profile.anchorRuntimeCodeHash);
assert.equal(await anchor.totalCaw(), 0n);
console.log(JSON.stringify({ names: namesAddress, anchor: profile.anchorAddress, token: tokenAddress }, null, 1));
assert.equal(profile.chainId, 421018001);
console.log('PASS: on a 421018001 Anvil, the testnet pages placed TestCAWFaucet (claimed once a day), CawNamesV2 and AnchorV4Bound, restored from the chain, and read back.');
