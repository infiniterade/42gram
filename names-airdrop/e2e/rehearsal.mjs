// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Delivery rehearsal on a REAL, disposable Anvil chain: the operator deploys
 * CawNamesV2 through CawNamesV2Launcher, which mints the launch names
 * (elonmusk and donaldtrump in exclude.json) for the operator in the same
 * transaction; then every batch is sent, and every name, the closed mint, the
 * skipped repeats and the minted IDs are checked. Prints the gas.
 *
 *   anvil --chain-id 31337 --gas-limit 10000000 &   (forge build first; npm install here)
 *   node e2e/rehearsal.mjs                          a made-up QL1-shaped list
 *   node e2e/rehearsal.mjs --list list.json         a list from build-list.mjs
 *   options: --batch 60 (names per transaction; Infinite Drive's block gas limit is 10,000,000)
 *            --mark FILE (card mark, default assets/caw-round-mark.png; "none" for the built-in @)
 *
 * ONLY PUBLIC ANVIL DEVELOPMENT KEYS.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Contract, ContractFactory, HDNodeWallet, JsonRpcProvider, NonceManager, parseEther } from 'ethers';
import { batches, buildList, loadList } from '../src/list.mjs';
import { syntheticSnapshot } from '../src/synthetic.mjs';

const RPC = process.env.CAWDBP_E2E_RPC || 'http://127.0.0.1:8545';
const MNEMONIC = 'test test test test test test test test test test test junk';
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
};
const batchSize = Number(option('batch', '60'));
const markFile = option('mark', new URL('../../assets/caw-round-mark.png', import.meta.url).pathname);
const mark = markFile === 'none' ? '' : 'data:image/png;base64,' + (await readFile(markFile)).toString('base64');

async function artifact(file, name) {
  const json = JSON.parse(await readFile(new URL('../../out/' + file + '/' + name + '.json', import.meta.url), 'utf8'));
  assert.ok(json.bytecode?.object?.startsWith('0x'), name + ': run forge build first');
  return json;
}

const listPath = option('list');
const exclude = JSON.parse(await readFile(new URL('../exclude.json', import.meta.url), 'utf8'));
const list = listPath ? JSON.parse(await readFile(listPath, 'utf8')) : buildList(syntheticSnapshot(), exclude);
const tree = loadList(list);
const { root, total, firstMintId } = list.deploy;
const leftOut = list.leftOut.names;

const provider = new JsonRpcProvider(RPC, undefined, { batchMaxCount: 50 });
const network = await provider.getNetwork();
assert.equal(network.chainId, 31337n, 'only a local Anvil chain (31337)');
const devWallet = (i) => new NonceManager(HDNodeWallet.fromPhrase(MNEMONIC, undefined, "m/44'/60'/0'/0/" + i).connect(provider));
const signer = devWallet(0);
const operator = devWallet(1);
const me = await signer.getAddress();
const operatorAddress = await operator.getAddress();

const cawArtifact = await artifact('MockCAW.sol', 'MockCAW');
const namesArtifact = await artifact('CawNamesV2.sol', 'CawNamesV2');
const launcherArtifact = await artifact('CawNamesV2Launcher.sol', 'CawNamesV2Launcher');
const caw = await new ContractFactory(cawArtifact.abi, cawArtifact.bytecode.object, signer).deploy(18);
await caw.waitForDeployment();
const launchNames = list.deploy.launchNames ?? [];

// 1. The operator deploys the names contract; the launch names are minted first.
const launcher = await new ContractFactory(launcherArtifact.abi, launcherArtifact.bytecode.object, operator).deploy();
await launcher.waitForDeployment();
await (await caw.mint(operatorAddress, parseEther('10000000'))).wait();
await (await caw.connect(operator).approve(await launcher.getAddress(), parseEther('10000000'))).wait();
const settings = {
  caw: await caw.getAddress(), mark, airdropRoot: root, airdropTotal: total, firstMintId,
  launchNames: launchNames.map((x) => ({ tokenId: x.tokenId, name: x.name })),
  launchOwner: '0x0000000000000000000000000000000000000000'
};
const deployReceipt = await (await launcher.launch(settings)).wait();
assert.equal(deployReceipt.status, 1);
const names = new Contract(await launcher.names(), namesArtifact.abi, signer);
assert.equal(await names.mintOpen(), false);
for (const { tokenId, name } of launchNames) {
  assert.equal(await names.idOf(name), BigInt(tokenId), name + ' keeps its QL1 number');
  assert.equal(await names.ownerOf(tokenId), operatorAddress, name + ' belongs to the operator');
}
let launchCost = 0n;
for (const { name } of launchNames) launchCost += await names.priceOf(name.length);
assert.equal(await caw.balanceOf('0x000000000000000000000000000000000000dEaD'), launchCost, 'the launch names burned the normal price');

await (await caw.mint(me, parseEther('1000000000000'))).wait();
await (await caw.approve(await names.getAddress(), parseEther('1000000000000'))).wait();

// 2. Every batch; minting stays closed until the last one.
const parts = batches(tree, batchSize);
const gas = [];
const started = Date.now();
for (let i = 0; i < parts.length; i++) {
  if (i === parts.length - 1) {
    await assert.rejects(names.mint.staticCall('notyet' + 'x'.repeat(10)), /AirdropNotFinished|reverted/);
  }
  const receipt = await (await names.airdrop(parts[i])).wait();
  assert.equal(receipt.status, 1);
  gas.push(Number(receipt.gasUsed));
}
const seconds = (Date.now() - started) / 1000;
assert.equal(await names.airdropped(), BigInt(total));
assert.equal(await names.mintOpen(), true);

// Every listed name is with its listed owner, under its QL1 ID.
const all = parts.flat();
for (let i = 0; i < all.length; i += 200) {
  const slice = all.slice(i, i + 200);
  const got = await Promise.all(slice.map((d) => Promise.all([names.ownerOf(d.tokenId), names.nameOf(d.tokenId)])));
  slice.forEach((d, k) => {
    assert.equal(got[k][0], d.owner, 'owner of #' + d.tokenId);
    assert.equal(got[k][1], d.name, 'name of #' + d.tokenId);
  });
}

// Sending a batch again changes nothing.
const repeat = await (await names.airdrop(parts[0])).wait();
assert.equal(await names.airdropped(), BigInt(total));

// Listed names are taken; left-out names are free, and minted names start at firstMintId.
await assert.rejects(names.mint.staticCall(all[0].name), /NameTaken|reverted/);
let minted = null;
const free = leftOut.find((x) => x.reason === 'contract-owner' && /^[a-z0-9]{1,255}$/.test(x.name));
if (free) {
  assert.equal(await names.isAvailable(free.name), true);
  await (await names.mint(free.name)).wait();
  minted = { name: free.name, tokenId: (await names.idOf(free.name)).toString() };
  assert.equal(minted.tokenId, firstMintId, 'minted names start at firstMintId');
}

const longest = all.find((d) => d.name.length === Math.max(...all.map((x) => x.name.length)));
const card = await names.tokenURI(longest.tokenId);
assert.ok(card.startsWith('data:application/json;base64,'));
assert.equal(await names.mark(), mark);
if (process.env.CARD_DIR) {
  // Save a few cards as SVG files to look at.
  const { writeFile } = await import('node:fs/promises');
  for (const id of [...launchNames.map((x) => BigInt(x.tokenId)), all[0].tokenId, longest.tokenId]) {
    const json = JSON.parse(Buffer.from((await names.tokenURI(id)).slice(29), 'base64').toString());
    await writeFile(process.env.CARD_DIR + '/card-' + id + '.svg', Buffer.from(json.image.slice(26), 'base64'));
  }
}

const sum = gas.reduce((a, b) => a + b, 0);
console.log(JSON.stringify({
  names: total,
  leftOut: list.leftOut.counts,
  firstMintId,
  batchSize,
  batches: gas.length,
  gas: {
    launch: Number(deployReceipt.gasUsed),
    total: sum,
    perName: Math.round(sum / total),
    largestBatch: Math.max(...gas),
    repeatBatch: Number(repeat.gasUsed)
  },
  launchNames: Object.fromEntries(await Promise.all(launchNames.map(async ({ name }) => [name, (await names.idOf(name)).toString()]))),
  minted,
  seconds
}, null, 1));
console.log('PASS: launch names minted at deployment; every listed name delivered; minting stayed closed until the last batch.');
