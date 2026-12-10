// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keccak256 } from 'ethers';
import { NAMES_TRIAL } from '../src/names-trial-contracts.mjs';
import { expectedRuntime } from '../src/names-trial-core.mjs';

const profile = JSON.parse(readFileSync(new URL('../../indexer/real-post-trial/names-trial-profile.json', import.meta.url), 'utf8'));
const artifacts = JSON.parse(readFileSync(new URL('../src/names-trial-artifacts.json', import.meta.url), 'utf8'));

test('the post page and the Indexer profile name the same contracts', () => {
  assert.equal(BigInt(profile.chainId), NAMES_TRIAL.chainId);
  assert.equal(profile.genesisBlockHash, NAMES_TRIAL.genesis);
  assert.equal(profile.anchorAddress, NAMES_TRIAL.anchor);
  assert.equal(profile.anchorRuntimeCodeHash, NAMES_TRIAL.anchorCodeHash);
  assert.equal(profile.collections.length, 1);
  assert.equal(profile.collections[0].address, NAMES_TRIAL.nft);
  assert.equal(profile.collections[0].runtimeCodeHash, NAMES_TRIAL.nftCodeHash);
  // testCAW: read by the mint screen through this PC's server (not used by the Indexer).
  assert.equal(profile.tokenAddress, NAMES_TRIAL.token);
});

test('the code hashes are those of this build, placed by the owner with testCAW 0xe2A8…', () => {
  assert.equal(keccak256(expectedRuntime(artifacts.anchor)), NAMES_TRIAL.anchorCodeHash);
  assert.equal(keccak256(expectedRuntime(artifacts.names, '0xe2A80F2354dC9761552209D7Df40A23c804Daa7B')), NAMES_TRIAL.nftCodeHash);
  // testCAW's minter (written into its code) is the owner's wallet that placed it.
  assert.equal(keccak256(expectedRuntime(artifacts.token, '0x2493c525577701eA4833dE6D08d7e86405B54200')), NAMES_TRIAL.tokenCodeHash);
});
