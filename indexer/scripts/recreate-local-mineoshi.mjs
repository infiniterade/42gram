// SPDX-License-Identifier: AGPL-3.0-or-later
// Recreate the previously chosen test name only on the new, disposable local chain.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Contract, JsonRpcProvider } from 'ethers';
const network = JSON.parse(await readFile(new URL('../dev/network-profile.json', import.meta.url), 'utf8'));
assert.equal(network.chainId, 31337);
const provider = new JsonRpcProvider('http://127.0.0.1:8545', 31337, { cacheTimeout: -1 });
assert.equal((await provider.getNetwork()).chainId, 31337n);
assert.match(await provider.send('web3_clientVersion', []), /^anvil\//i);
const signer = await provider.getSigner(0);
assert.equal((await signer.getAddress()).toLowerCase(), '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
const names = new Contract(network.collections[0].address, ['function idOf(string) view returns(uint256)', 'function ownerOf(uint256) view returns(address)', 'function mint(string) returns(uint256)'], signer);
assert.equal(await names.idOf('mineoshi'), 0n);
assert.equal((await (await names.mint('mineoshi')).wait()).status, 1);
const token = await names.idOf('mineoshi');
assert.equal(token, 3n);
assert.equal((await names.ownerOf(token)).toLowerCase(), (await signer.getAddress()).toLowerCase());
console.log('Recreated mineoshi #3 on LOCAL TEST CHAIN 31337 only. Earlier test history was not restored.');
