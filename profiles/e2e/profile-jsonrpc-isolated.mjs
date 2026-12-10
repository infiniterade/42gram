// SPDX-License-Identifier: AGPL-3.0-or-later
// Disposable chain 18545 and in-memory Worker. Never touches the user's live local data.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JsonRpcProvider, ContractFactory, HDNodeWallet, NonceManager, parseUnits } from 'ethers';
import { Miniflare } from 'miniflare';
import { buildWorker } from '../scripts/build.mjs';
import { saveProfile, fetchProfiles } from '../../web/src/profile-client.mjs';
const provider = new JsonRpcProvider('http://127.0.0.1:18545', 31337, { staticNetwork: true, cacheTimeout: -1 });
assert.equal((await provider.getNetwork()).chainId, 31337n);
assert.match(await provider.send('web3_clientVersion', []), /^anvil\//i);
const dev = HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', undefined, "m/44'/60'/0'/0/0").connect(provider);
const deployer = new NonceManager(dev);
async function deploy(name, args) {
  const a = JSON.parse(await readFile(new URL('../../out/' + name + '.sol/' + name + '.json', import.meta.url), 'utf8'));
  const c = await new ContractFactory(a.abi, a.bytecode.object, deployer).deploy(...args);
  await c.waitForDeployment();
  return c;
}
const caw = await deploy('MockCAW', [18]);
const names = await deploy('CawNames', [await caw.getAddress(), '']);
await (await caw.mint(dev.address, parseUnits('5000000', 18))).wait();
await (await caw.approve(await names.getAddress(), parseUnits('5000000', 18))).wait();
await (await names.mint('mineoshi')).wait();
const nft = (await names.getAddress()).toLowerCase();
const account = 'cawdbp:eip155:31337:' + nft + ':1';
const mf = new Miniflare({ modules: true, scriptPath: await buildWorker(), compatibilityDate: '2025-01-01', cf: false,
  host: '127.0.0.1', port: 18788, d1Databases: { DB: crypto.randomUUID() },
  bindings: { CHAIN_ID: '31337', RPC_URL: 'http://127.0.0.1:18545', ACCOUNT_COLLECTIONS: nft, ALLOWED_ORIGINS: 'http://127.0.0.1:15173' } });
try {
  await mf.ready;
  const db = await mf.getD1Database('DB');
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  for (const stmt of schema.split(';').map(s => s.replace(/--[^\n]*/g, '').trim()).filter(Boolean)) await db.prepare(stmt).run();
  const signer = await provider.getSigner(0);
  await saveProfile('http://127.0.0.1:18788', signer, { account, owner: dev.address, name: '表示名テスト', bio: '', avatar: null });
  const result = await fetchProfiles('http://127.0.0.1:18788', [account]);
  assert.equal(result[account].name, '表示名テスト');
  console.log(JSON.stringify({ result: 'PASS', mode: 'ISOLATED_LOCAL_ONLY', checks: ['Anvil JSON-RPC signer', 'actual profile Worker', 'NFT ownership verification', 'profile saved and read back'] }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ message: error.shortMessage || error.message, code: error.code, rpcMessage: error.info?.error?.message }, null, 2));
  process.exitCode = 1;
} finally { await mf.dispose(); }
