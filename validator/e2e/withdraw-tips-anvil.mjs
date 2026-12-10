// SPDX-License-Identifier: AGPL-3.0-or-later
// scripts/withdraw-tips.mjs end to end on a disposable local Anvil (never a
// real chain): a CAW stand-in, CawNamesV2 and CAWDBPAnchorV4Bound are placed,
// a validator wallet mints its name and gets "tips" in the name's deposit box,
// and the script itself runs as the owner runs it (settings file, key file,
// the y/N question on stdin).
//   forge build; (cd validator && npm ci)
//   anvil &        (chain 31337 on 8545, or CAWDBP_E2E_RPC)
//   node e2e/withdraw-tips-anvil.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Contract, ContractFactory, HDNodeWallet, JsonRpcProvider, NonceManager, Wallet, ZeroAddress, toBeHex, parseEther } from 'ethers';

const RPC = process.env.CAWDBP_E2E_RPC || 'http://127.0.0.1:8545';
const E = 10n ** 18n;
const provider = new JsonRpcProvider(RPC, undefined, { staticNetwork: true, cacheTimeout: -1 });
assert.match(await provider.send('web3_clientVersion', []), /^anvil\//i, 'only a local Anvil');
const chainId = BigInt(await provider.send('eth_chainId', []));
const owner = new NonceManager(HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', undefined, "m/44'/60'/0'/0/0").connect(provider));
const artifact = (name) => JSON.parse(readFileSync(new URL('../../out/' + name + '.sol/' + name + '.json', import.meta.url), 'utf8'));
const [mockArt, namesArt, anchorArt] = ['MockCAW', 'CawNamesV2', 'CAWDBPAnchorV4Bound'].map(artifact);
const deploy = async (art, ...args) => { const c = await new ContractFactory(art.abi, art.bytecode.object, owner).deploy(...args); await c.waitForDeployment(); return c; };

const caw = await deploy(mockArt, 18);
const names = await deploy(namesArt, { caw: await caw.getAddress(), mark: '', airdropRoot: '0x' + '00'.repeat(32), airdropTotal: 0n,
  firstMintId: 1n, launchNames: [], launchOwner: ZeroAddress });
const anchor = await deploy(anchorArt, await caw.getAddress(), [await names.getAddress()]);
const [nft, anchorAddress] = [await names.getAddress(), await anchor.getAddress()];

// The validator wallet: its name (1,000,000 CAW) and 25,000 CAW of "tips" in the name's box; nothing left in the wallet.
const validator = Wallet.createRandom().connect(provider);
await provider.send('anvil_setBalance', [validator.address, toBeHex(parseEther('1'))]);
await (await caw.mint(validator.address, 1_025_000n * E)).wait();
await (await caw.connect(validator).approve(nft, 1_000_000n * E)).wait();
await (await names.connect(validator).mint('42gramsender')).wait();
const tokenId = await names.idOf('42gramsender');
await (await caw.connect(validator).approve(anchorAddress, 25_000n * E)).wait();
await (await anchor.connect(validator).deposit(nft, tokenId, 25_000n * E)).wait();
assert.equal(await caw.balanceOf(validator.address), 0n);
const box = () => anchor.balanceOf(nft, tokenId);
const me = Wallet.createRandom().address;

const dir = mkdtempSync(join(tmpdir(), 'withdraw-tips-'));
const keyFile = join(dir, 'validator-key-test.txt');
writeFileSync(keyFile, validator.privateKey + '\n');
const settingsFile = join(dir, 'validator.test.json');
const settings = { CHAIN_ID: String(chainId), RPC_URL: RPC, ANCHOR_ADDRESS: anchorAddress, COLLECTIONS: nft,
  VALIDATOR_TOKEN_ID: String(tokenId), VALIDATOR_KEY_FILE: keyFile };
writeFileSync(settingsFile, JSON.stringify(settings));
const script = fileURLToPath(new URL('../scripts/withdraw-tips.mjs', import.meta.url));
function run(args, answer = 'y', file = settingsFile) {
  const out = spawnSync(process.execPath, [script, file, ...args], { input: answer + '\n', encoding: 'utf8', timeout: 60_000 });
  const text = out.stdout + out.stderr;
  assert.ok(!text.toLowerCase().includes(validator.privateKey.slice(2).toLowerCase()), 'the key is never shown');
  return { ok: out.status === 0, text };
}

// Refused before anything is sent.
let r = run([me], 'n');
assert.equal(r.ok, false); assert.match(r.text, /やめました。何も送っていません/);
assert.match(r.text, /送り役の名前: @42gramsender #/); assert.match(r.text, /預け箱にあるチップ: 25,000 MCAW|預け箱にあるチップ: 25,000 /);
r = run([validator.address]); assert.equal(r.ok, false); assert.match(r.text, /送り役のウォレット自身には送れません/);
r = run([anchorAddress]); assert.match(r.text, /コントラクトの住所には送れません/);
r = run(['0x000000000000000000000000000000000000dEaD']); assert.match(r.text, /送れません/);
r = run([me, '30000']); assert.equal(r.ok, false); assert.match(r.text, /それより多くは引き出せません/);
r = run([me, '0']); assert.match(r.text, /1 以上の整数か all/);
const stranger = Wallet.createRandom();
const strangerKey = join(dir, 'stranger.txt'); writeFileSync(strangerKey, stranger.privateKey);
const strangerSettings = join(dir, 'stranger.json'); writeFileSync(strangerSettings, JSON.stringify({ ...settings, VALIDATOR_KEY_FILE: strangerKey }));
r = run([me], 'y', strangerSettings); assert.match(r.text, /送り役のウォレットのものではありません/);
const withSecret = join(dir, 'secret.json'); writeFileSync(withSecret, JSON.stringify({ ...settings, VALIDATOR_PRIVATE_KEY: '0x00' }));
r = run([me], 'y', withSecret); assert.match(r.text, /秘密鍵を書かないでください/);
assert.equal(await box(), 25_000n * E); assert.equal(await caw.balanceOf(me), 0n);

// Part, then all.
r = run([me, '10,000']); assert.ok(r.ok, r.text); assert.match(r.text, /に 10,000 .* を送りました/);
assert.equal(await box(), 15_000n * E); assert.equal(await caw.balanceOf(me), 10_000n * E);
r = run([me]); assert.ok(r.ok, r.text);
assert.equal(await box(), 0n); assert.equal(await caw.balanceOf(me), 25_000n * E); assert.equal(await caw.balanceOf(validator.address), 0n);
r = run([me]); assert.equal(r.ok, false); assert.match(r.text, /引き出せるチップがありません/);

// A run stopped after the withdrawal leaves CAW in the wallet: the next run sends just that (one send).
await (await caw.mint(validator.address, 500n * E)).wait();
r = run([me]); assert.ok(r.ok, r.text); assert.match(r.text, /これも一緒に送ります/); assert.match(r.text, /1 回送ります（送金）/);
assert.equal(await caw.balanceOf(me), 25_500n * E); assert.equal(await caw.balanceOf(validator.address), 0n);
console.log('PASS: withdraw-tips.mjs took the tips out of the validator name\'s box and sent them on, refused every wrong case, and never showed the key.');
