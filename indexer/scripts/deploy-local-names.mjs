// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Deploy a disposable Anvil setup where caw.is usernames are the accounts:
 * mock CAW (18 decimals) -> CawNames -> Anchor V2 allowing only CawNames.
 * Dev account 0 mints "idgramtest" (#1) and dev account 1 mints "cawfriend" (#2)
 * by burning mock CAW. A mock art NFT (#1 to account 0, #2 to account 1) is
 * deployed for trying NFT profile icons with the profile Worker. Uses the PUBLIC DEVELOPMENT mnemonic; never use it on
 * an external chain. cd indexer && npm run deploy:local:names (after forge build).
 * Set CAW_NAMES_MARK_FILE=path/to/mark.svg (or .png) to draw that image in the
 * upper half of the NFT cards instead of the built-in at-sign mark.
 */
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ContractFactory, HDNodeWallet, JsonRpcProvider, NonceManager, keccak256, parseUnits
} from 'ethers';
import { markDataUriFromFile } from '../src/mark-data-uri.mjs';

const RPC_URL = process.env.CAWDBP_LOCAL_RPC || 'http://127.0.0.1:8545';
const url = new URL(RPC_URL);
if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
  url.username || url.password) throw new Error('Only localhost Anvil is allowed');
const provider = new JsonRpcProvider(RPC_URL, 31337, { staticNetwork: true, cacheTimeout: -1 });
if ((await provider.getNetwork()).chainId !== 31337n) throw new Error('Anvil chain ID mismatch');
const devWallet = (index) => HDNodeWallet.fromPhrase(
  'test test test test test test test test test test test junk',
  undefined, "m/44'/60'/0'/0/" + index
).connect(provider);
const deployerWallet = devWallet(0);
if ((await provider.getBalance(deployerWallet.address)) === 0n) {
  throw new Error('Fresh Anvil dev mnemonic account must have test funds');
}
const deployer = new NonceManager(deployerWallet);
async function artifact(name) {
  const data = JSON.parse(await readFile(new URL(
    '../../out/' + name + '.sol/' + name + '.json', import.meta.url
  ), 'utf8'));
  if (!data.bytecode?.object) throw new Error('Missing forge build artifact: ' + name);
  return data;
}
async function deploy(name, args) {
  const json = await artifact(name);
  const contract = await new ContractFactory(json.abi, json.bytecode.object, deployer).deploy(...args);
  await contract.waitForDeployment();
  const receipt = await contract.deploymentTransaction().wait();
  return { contract, address: await contract.getAddress(), block: receipt.blockNumber };
}

const caw = await deploy('MockCAW', [18]);
const mark = await markDataUriFromFile(process.env.CAW_NAMES_MARK_FILE);
const names = await deploy('CawNames', [caw.address, mark]);
const anchor = await deploy('CAWDBPAnchorV2', [[names.address]]);
const art = await deploy('MockArtNFT', []);

const accounts = [
  { wallet: devWallet(0), name: 'idgramtest' },
  { wallet: devWallet(1), name: 'cawfriend' }
];
const minted = [];
for (const { wallet, name } of accounts) {
  const signer = wallet.address === deployerWallet.address ? deployer : new NonceManager(wallet);
  await (await caw.contract.connect(deployer).mint(wallet.address, parseUnits('5000000', 18))).wait();
  await (await caw.contract.connect(signer).approve(names.address, parseUnits('5000000', 18))).wait();
  const receipt = await (await names.contract.connect(signer).mint(name)).wait();
  if (receipt.status !== 1) throw new Error('Name mint failed: ' + name);
  const tokenId = await names.contract.idOf(name);
  if (await names.contract.ownerOf(tokenId) !== wallet.address) throw new Error('Name owner mismatch');
  minted.push({ name, tokenId: tokenId.toString(), owner: wallet.address });
  await (await art.contract.connect(deployer).mint(wallet.address, tokenId)).wait();
}

const genesis = await provider.getBlock(0);
const profile = {
  chainId: 31337, genesisBlockHash: genesis.hash,
  anchorAddress: anchor.address, anchorDeploymentBlock: anchor.block,
  anchorRuntimeCodeHash: keccak256(await provider.getCode(anchor.address)),
  collections: [{
    address: names.address, deploymentBlock: names.block,
    runtimeCodeHash: keccak256(await provider.getCode(names.address))
  }],
  chunkSize: 25, maxBlockCount: 2000, confirmations: 0,
  // Read by the local dev bridge only: the account the local UI writes as, and
  // the handle label ("@name@ID") since this setup stands in for Infinite Drive.
  localTokenId: minted[0].tokenId,
  handleLabel: 'ID',
  // Suggested avatar collection for the local profile form (mock art #1, #2).
  localAvatarContract: art.address
};
const path = fileURLToPath(new URL('../dev/network-profile.json', import.meta.url));
await mkdir(dirname(path), { recursive: true });
await writeFile(path, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({
  result: 'LOCAL_NAMES_DEPLOYED', chainId: 31337,
  mockCaw: caw.address, cawNames: names.address, anchorAddress: anchor.address, mockArt: art.address,
  names: minted, burnedTo: '0x000000000000000000000000000000000000dEaD',
  profileSavedAt: path,
  warning: 'PUBLIC DEV KEYS / DISPOSABLE ANVIL / MOCK CAW / NOT INFINITE DRIVE'
}, null, 2));
