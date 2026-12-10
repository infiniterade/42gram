// SPDX-License-Identifier: AGPL-3.0-or-later
// The rehearsal (通し稽古) placement pages, end to end, on a disposable local
// Anvil (chain 421018, NOT a fork, never connected to Infinite Drive). The two
// pages are built exactly as `npm run build:place-rehearsal` builds them (the
// production placement code with the rehearsal constants), and additionally
// with this Anvil chain's genesis and a testCAW placed here in place of 42
// Chain's (names-trial-contracts.mjs). A stand-in for MetaMask forwards to
// a fresh wallet each run (impersonated on Anvil), the rehearsal wallet: an
// earlier run's placement is then never found by this run's restore scan.
//   forge build; (cd web && npm install)
//   anvil --chain-id 421018 --port 18547 --gas-limit 10000000 &   (Infinite Drive's block gas limit)
//   node web/test/place-rehearsal-anvil-e2e.mjs
// Covers: names page (new start, all three steps, a reload half way), restore
// from the chain in a browser with no record, then the anchor page, and the
// result read back from the chain independently of the pages.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Contract, ContractFactory, JsonRpcProvider, Wallet, getAddress, keccak256, toBeHex } from 'ethers';
import { rehearsalConstants } from '../scripts/build-place-rehearsal.mjs';
import { NAMES_TRIAL } from '../src/names-trial-contracts.mjs';

const RPC = process.env.PLACE_REHEARSAL_E2E_RPC || 'http://127.0.0.1:18547';
const provider = new JsonRpcProvider(RPC, 421018, { staticNetwork: true, cacheTimeout: -1 });
assert.match(await provider.send('web3_clientVersion', []), /^anvil\//i, 'only a local Anvil');
assert.equal(BigInt(await provider.send('eth_chainId', [])), 421018n);
const dev = getAddress((await provider.send('eth_accounts', []))[0]);
const signer = await provider.getSigner(dev);
const me = Wallet.createRandom().address;
await provider.send('anvil_setBalance', [me, toBeHex(100n * 10n ** 18n)]);
await provider.send('anvil_impersonateAccount', [me]);
const E = 10n ** 18n;
const DEAD = '0x000000000000000000000000000000000000dEaD';
const artifact = async (file, name) => JSON.parse(await readFile(new URL('../../out/' + file + '/' + name + '.json', import.meta.url), 'utf8'));

// testCAW on Anvil, placed by the development account (its minter); the rehearsal wallet gets the 3,000,000 the launch burns.
const testCaw = await artifact('TestCAW.sol', 'TestCAW');
const token = await new ContractFactory(testCaw.abi, testCaw.bytecode.object, signer).deploy();
await token.waitForDeployment();
const tokenAddress = await token.getAddress();
await (await token.mint(me, 3_100_000n * E)).wait();
const deadBefore = await token.balanceOf(DEAD);

// Build both pages: the rehearsal constants (as build-place-rehearsal.mjs) plus this chain's.
const dir = await mkdtemp(join(tmpdir(), 'place-rehearsal-e2e-'));
const constants = join(dir, 'names-trial-contracts.mjs');
const anvilTrial = { ...NAMES_TRIAL, chainId: undefined, genesis: (await provider.send('eth_getBlockByNumber', ['0x0', false])).hash,
  token: tokenAddress, tokenCodeHash: keccak256(await provider.getCode(tokenAddress)) };
await writeFile(constants, 'export const NAMES_TRIAL = Object.freeze({ ...' + JSON.stringify(anvilTrial) + ', chainId: 421018n });\n');
const anvilConstants = { name: 'anvil-constants', setup(b) { b.onResolve({ filter: /names-trial-contracts\.mjs$/ }, () => ({ path: constants })); } };
async function bundle(entry) {
  const out = join(dir, entry.replace(/\W/g, '_') + '.js');
  await build({ entryPoints: [fileURLToPath(new URL('../src/' + entry, import.meta.url))], bundle: true, format: 'esm', outfile: out,
    logLevel: 'error', plugins: [anvilConstants, rehearsalConstants(me)] });
  return (await readFile(out, 'utf8')).replace(/^export \{[^}]*\};?\s*$/m, '');
}
const namesCode = await bundle('names-production-deploy.mjs');
const anchorCode = await bundle('names-production-anchor-deploy.mjs');
assert.ok(namesCode.includes(tokenAddress), 'the names page uses this chain\'s testCAW');

// A tiny page: the elements the scripts use (the ids of the rehearsal HTML).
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
const pageIds = { names: await htmlIds('place-names.html'), anchor: await htmlIds('place-anchor.html') };
// MetaMask with the rehearsal wallet selected (Anvil sends for it: impersonated).
const ethereum = { on() {}, request: ({ method, params = [] }) =>
  (['eth_requestAccounts', 'eth_accounts'].includes(method) ? Promise.resolve([me.toLowerCase()]) : provider.send(method, params)) };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function openPage(kind, store) {
  const els = Object.fromEntries(pageIds[kind].map((id) => [id, new Element(id)]));
  const ctx = {
    window: { ethereum }, document: { getElementById: (id) => els[id], createElement: () => new Element() },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    navigator: { clipboard: { writeText: async () => {} } }, location: { reload() {} }, atob, btoa, TextEncoder, TextDecoder,
    Uint8Array, ArrayBuffer, URL, console, setTimeout, clearTimeout, crypto: globalThis.crypto, fetch: globalThis.fetch
  };
  vm.runInNewContext(kind === 'names' ? namesCode : anchorCode, ctx, { timeout: 30000 });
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

// 1. Names page, a new start: launcher, then (after a reload) the exact approval and the launch.
const store = new Map();
let page = await openPage('names', store);
assert.match(page.settings.textContent, new RegExp(tokenAddress), 'the fixed settings show testCAW');
assert.match(page.settings.textContent, new RegExp(me), 'the launch names go to the rehearsal wallet');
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
const bound = await artifact('CAWDBPAnchorV4Bound.sol', 'CAWDBPAnchorV4Bound');
const anchor = new Contract(profile.anchorAddress, bound.abi, provider);
assert.equal(keccak256(await provider.getCode(profile.anchorAddress)), profile.anchorRuntimeCodeHash);
assert.equal(await anchor.totalCaw(), 0n);
console.log(JSON.stringify({ names: namesAddress, anchor: profile.anchorAddress, token: tokenAddress }, null, 1));
console.log('PASS: the rehearsal placement pages placed CawNamesV2 and AnchorV4Bound with testCAW on Anvil, restored from the chain, and read back.');
