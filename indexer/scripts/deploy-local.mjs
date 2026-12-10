// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Deploy a fresh, disposable Anvil NFT+Anchor pair for the browser demo.
 * Uses PUBLIC DEVELOPMENT mnemonic. Never use this on an external chain.
 * cd indexer && npm run deploy:local (after forge build, with Anvil on :8545).
 */
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ContractFactory, HDNodeWallet, JsonRpcProvider, NonceManager, keccak256
} from 'ethers';
const RPC_URL = process.env.CAWDBP_LOCAL_RPC || 'http://127.0.0.1:8545';
const url = new URL(RPC_URL);
if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
  url.username || url.password) throw new Error('Only localhost Anvil is allowed');
const provider = new JsonRpcProvider(RPC_URL, 31337, { staticNetwork: true });
if ((await provider.getNetwork()).chainId !== 31337n) throw new Error('Anvil chain ID mismatch');
const aliceWallet = HDNodeWallet.fromPhrase(
  'test test test test test test test test test test test junk',
  undefined, "m/44'/60'/0'/0/0"
).connect(provider);
if ((await provider.getBalance(aliceWallet.address)) === 0n) {
  throw new Error('Fresh Anvil dev mnemonic account must have test funds');
}
const alice = new NonceManager(aliceWallet);
async function artifact(name) {
  const data = JSON.parse(await readFile(new URL(
    '../../out/' + name + '.sol/' + name + '.json', import.meta.url
  ), 'utf8'));
  if (!data.bytecode?.object) throw new Error('Missing forge build artifact: ' + name);
  return data;
}
const nftJSON = await artifact('MockIIDPNFT');
const anchorJSON = await artifact('CAWDBPAnchorV2');
const nft = await new ContractFactory(nftJSON.abi, nftJSON.bytecode.object, alice).deploy();
await nft.waitForDeployment();
const nftDeployment = await nft.deploymentTransaction().wait();
const nftAddress = await nft.getAddress();
const anchor = await new ContractFactory(
  anchorJSON.abi, anchorJSON.bytecode.object, alice
).deploy([nftAddress]);
await anchor.waitForDeployment();
const anchorDeployment = await anchor.deploymentTransaction().wait();
const anchorAddress = await anchor.getAddress();
const minted = await (await nft.connect(alice).mint(aliceWallet.address, 123n)).wait();
if (minted.status !== 1 || await nft.ownerOf(123n) !== aliceWallet.address) {
  throw new Error('Mock token mint failed');
}
const genesis = await provider.getBlock(0);
const profile = {
  chainId: 31337, genesisBlockHash: genesis.hash,
  anchorAddress, anchorDeploymentBlock: anchorDeployment.blockNumber,
  anchorRuntimeCodeHash: keccak256(await provider.getCode(anchorAddress)),
  collections: [{
    address: nftAddress, deploymentBlock: nftDeployment.blockNumber,
    runtimeCodeHash: keccak256(await provider.getCode(nftAddress))
  }],
  chunkSize: 25, maxBlockCount: 2000, confirmations: 0
};
const path = fileURLToPath(new URL('../dev/network-profile.json', import.meta.url));
await mkdir(dirname(path), { recursive: true });
await writeFile(path, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({
  result: 'LOCAL_DEPLOYED', chainId: 31337,
  nftAddress, anchorAddress, nftTokenId: '123',
  mockNftOwner: aliceWallet.address,
  profileSavedAt: path,
  warning: 'PUBLIC DEV KEYS / DISPOSABLE ANVIL / NOT INFINITE DRIVE'
}, null, 2));
