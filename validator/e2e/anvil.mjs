// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Validator end to end on a REAL, disposable Anvil chain, in both places it runs:
 *   1. the PC server (node:sqlite + timer), 2. the Cloudflare Worker (Miniflare: D1 + Cron).
 * Owners only sign; the validator wallet sends the batches; the Indexer reads them back.
 * ONLY PUBLIC ANVIL DEVELOPMENT KEYS. Needs: forge build, npm install (validator/ and
 * indexer/), npm run build (validator/), anvil --chain-id 31337 running.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { encode } from '@ipld/dag-cbor';
import { Miniflare } from 'miniflare';
import {
  ContractFactory, HDNodeWallet, JsonRpcProvider, NonceManager, getBytes, hexlify, keccak256, toBeHex, zeroPadValue
} from 'ethers';
import { EIP712_TYPES } from '../../indexer/src/core.mjs';
import { createRpc, scanNetwork } from '../../indexer/src/node.mjs';
import { startServer } from '../src/server.mjs';
import { OUTFILE } from '../scripts/build.mjs';

const RPC = process.env.CAWDBP_E2E_RPC || 'http://127.0.0.1:8545';
const MNEMONIC = 'test test test test test test test test test test test junk';
const ZERO = '0x' + '00'.repeat(32);
const ORIGIN = 'https://idgram.test';
// Anvil development key #2: public, worthless outside this local chain.
const VALIDATOR_INDEX = 2;

const devWallet = (index, provider) => HDNodeWallet.fromPhrase(MNEMONIC, undefined, "m/44'/60'/0'/0/" + index).connect(provider);
async function artifact(name) {
  const json = JSON.parse(await readFile(new URL('../../out/' + name + '.sol/' + name + '.json', import.meta.url), 'utf8'));
  return json;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sign({ wallet, chainId, nftAddress, anchorAddress, tokenId, checkpoint, sequence = 0n, previous = ZERO, nonce, text }) {
  const body = { kind: 'post.create', createdAt: checkpoint.timestamp, text, media: [], replyTo: null };
  const expiresAt = BigInt(Math.floor(Date.now() / 1000)) + 1800n;
  const auth = {
    chainId, nftContract: nftAddress, tokenId, transferRevision: 0n, ownershipBlock: checkpoint.number,
    ownershipBlockHash: checkpoint.hash, owner: wallet.address, sequence, previousEventDigest: previous,
    nonce: toBeHex(nonce, 32), expiresAt, bodyDigest: keccak256(encode(body))
  };
  const signature = await wallet.signTypedData(
    { name: 'CAWDBProtocol', version: '1', chainId, verifyingContract: anchorAddress }, EIP712_TYPES, auth);
  const envelope = hexlify(encode({
    v: 1, body, sig: getBytes(signature),
    auth: {
      chainId: Number(chainId), nftContract: getBytes(nftAddress), tokenId: getBytes(zeroPadValue(toBeHex(tokenId), 32)),
      transferRevision: 0, ownershipBlock: checkpoint.number, ownershipBlockHash: getBytes(checkpoint.hash),
      owner: getBytes(wallet.address), sequence: Number(sequence), previousEventDigest: getBytes(previous),
      nonce: getBytes(auth.nonce), expiresAt: Number(expiresAt), bodyDigest: getBytes(auth.bodyDigest)
    }
  }));
  return { envelope, commitment: keccak256(envelope) };
}

async function waitFor(check, label, seconds = 60) {
  for (let i = 0; i < seconds * 2; i++) {
    const value = await check();
    if (value) return value;
    await sleep(500);
  }
  throw new Error('Timed out: ' + label);
}

async function main() {
  const provider = new JsonRpcProvider(RPC, 31337, { staticNetwork: true });
  const { chainId } = await provider.getNetwork();
  assert.equal(chainId, 31337n, 'Anvil chain 31337 only');
  const alice = devWallet(0, provider), bob = devWallet(1, provider), validatorWallet = devWallet(VALIDATOR_INDEX, provider);
  const deployer = new NonceManager(alice);
  const nftA = await artifact('MockIIDPNFT'), anchorA = await artifact('CAWDBPAnchorV3');
  const nft = await new ContractFactory(nftA.abi, nftA.bytecode.object, deployer).deploy();
  await nft.waitForDeployment();
  const nftAddress = await nft.getAddress();
  const nftDeployment = await nft.deploymentTransaction().wait();
  const anchor = await new ContractFactory(anchorA.abi, anchorA.bytecode.object, deployer).deploy([nftAddress]);
  await anchor.waitForDeployment();
  const anchorAddress = await anchor.getAddress();
  const anchorDeployment = await anchor.deploymentTransaction().wait();
  const checkA = await provider.getBlock((await (await nft.connect(deployer).mint(alice.address, 1n)).wait()).blockNumber);
  const checkB = await provider.getBlock((await (await nft.connect(deployer).mint(bob.address, 2n)).wait()).blockNumber);
  const base = { chainId, nftAddress, anchorAddress };
  const env = {
    CHAIN_ID: '31337', ANCHOR_ADDRESS: anchorAddress, COLLECTIONS: nftAddress, ALLOWED_ORIGINS: ORIGIN,
    RPC_URL: RPC, DAILY_LIMIT_42: '1', MAX_BATCH: '50'
  };
  const before = { alice: await provider.getBalance(alice.address), bob: await provider.getBalance(bob.address) };

  // ---- 1. PC server ----
  const pc = await startServer({
    env: { ...env, VALIDATOR_PRIVATE_KEY: validatorWallet.privateKey }, port: 0, flushSeconds: 2, log: () => {}
  });
  const post = (url, envelope) => fetch(url + '/v1/events', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ envelope })
  });
  const statusOf = async (url, commitment) => (await fetch(url + '/v1/events/' + commitment)).json();
  const a0 = await sign({ ...base, wallet: alice, tokenId: 1n, checkpoint: checkA, nonce: 1n, text: 'Alice via PC validator' });
  const a1 = await sign({ ...base, wallet: alice, tokenId: 1n, checkpoint: checkA, sequence: 1n, previous: a0.commitment, nonce: 2n, text: 'Alice again (waited in line)' });
  const b0 = await sign({ ...base, wallet: bob, tokenId: 2n, checkpoint: checkB, nonce: 1n, text: 'Bob via PC validator' });
  const forged = await sign({ ...base, wallet: bob, tokenId: 1n, checkpoint: checkA, nonce: 9n, text: 'not mine' });
  try {
    const refused = await post(pc.url, forged.envelope);
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).error, 'NOT_OWNER');
    for (const event of [a0, a1, b0]) assert.equal((await post(pc.url, event.envelope)).status, 202);
    for (const event of [a0, a1, b0]) {
      await waitFor(async () => (await statusOf(pc.url, event.commitment)).status === 'committed', 'PC commit');
    }
    const health = await (await fetch(pc.url + '/v1/health')).json();
    assert.equal(health.address, validatorWallet.address);
    assert.ok(BigInt(health.spentTodayWei) > 0n);
  } finally { await pc.close(); }
  console.log('1. PC validator: 3 signed events recorded in one batch; Bob\'s signature for Alice\'s name refused');

  // ---- 2. Cloudflare Worker (Miniflare, local D1 + Cron) ----
  const mf = new Miniflare({
    modules: true, scriptPath: OUTFILE, compatibilityDate: '2025-01-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'], bindings: { ...env, VALIDATOR_PRIVATE_KEY: validatorWallet.privateKey, CRON_SECONDS: '12' }
  });
  try {
    const workerPost = (envelope) => mf.dispatchFetch('https://validator.test/v1/events', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ envelope })
    });
    const workerStatus = async (commitment) => (await mf.dispatchFetch('https://validator.test/v1/events/' + commitment)).json();
    const a2 = await sign({ ...base, wallet: alice, tokenId: 1n, checkpoint: checkA, sequence: 2n, previous: a1.commitment, nonce: 3n, text: 'Alice via Cloudflare validator' });
    const b1 = await sign({ ...base, wallet: bob, tokenId: 2n, checkpoint: checkB, sequence: 1n, previous: b0.commitment, nonce: 2n, text: 'Bob via Cloudflare validator' });
    for (const event of [a2, b1]) {
      const res = await workerPost(event.envelope);
      assert.equal(res.status, 202, await res.clone().text());
      assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
    }
    const worker = await mf.getWorker();
    await worker.scheduled({ cron: '* * * * *' });
    for (const event of [a2, b1]) assert.equal((await workerStatus(event.commitment)).status, 'committed');
  } finally { await mf.dispose(); }
  console.log('2. Cloudflare Worker (local): accepted over HTTP, sent and settled by the Cron run');

  assert.equal(await provider.getBalance(alice.address), before.alice, 'Alice paid no gas');
  assert.equal(await provider.getBalance(bob.address), before.bob, 'Bob paid no gas');

  // ---- 3. Indexer reads it all back ----
  const indexed = await scanNetwork({
    chainId: 31337, anchorVersion: 3, genesisBlockHash: (await provider.getBlock(0)).hash,
    anchorAddress, anchorDeploymentBlock: anchorDeployment.blockNumber,
    anchorRuntimeCodeHash: keccak256(await provider.getCode(anchorAddress)),
    collections: [{ address: nftAddress, deploymentBlock: nftDeployment.blockNumber, runtimeCodeHash: keccak256(await provider.getCode(nftAddress)) }],
    chunkSize: 5, maxBlockCount: 500, confirmations: 0
  }, createRpc(RPC));
  assert.deepEqual(indexed.anchors.map((a) => a.admission), Array(5).fill('VALID_PENDING_FINALITY'));
  assert.ok(indexed.anchors.every((a) => a.publisher === validatorWallet.address));
  assert.deepEqual(indexed.posts.map((p) => p.text).sort(), [
    'Alice again (waited in line)', 'Alice via Cloudflare validator', 'Alice via PC validator',
    'Bob via Cloudflare validator', 'Bob via PC validator'
  ]);
  console.log('3. Indexer: 5 valid posts; owners paid no gas; sender is the validator wallet');
  console.log(JSON.stringify({ result: 'PASS', anchorAddress, nftAddress, validator: validatorWallet.address, posts: indexed.posts.length }, null, 2));
}
main().catch((error) => {
  console.error('VALIDATOR_E2E_FAILURE', error.stack || error.message);
  process.exitCode = 1;
});
