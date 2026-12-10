// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Anchor V3 end to end on a REAL, disposable Anvil chain: owners only sign,
 * a third wallet (the validator) sends one batch, and the Indexer reads it back.
 * ONLY PUBLIC ANVIL DEVELOPMENT KEYS. Needs: forge build, npm install (indexer/),
 * anvil --chain-id 31337 running.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { encode } from '@ipld/dag-cbor';
import {
  ContractFactory, HDNodeWallet, JsonRpcProvider, NonceManager, getBytes, hexlify, keccak256,
  toBeHex, zeroPadValue
} from 'ethers';
import { EIP712_TYPES } from '../src/core.mjs';
import { createRpc, scanNetwork } from '../src/node.mjs';
import { openIndexDatabase, readDatabaseSnapshot } from '../src/database.mjs';
import { syncDatabase } from '../src/persistent-sync.mjs';

const RPC = process.env.CAWDBP_E2E_RPC || 'http://127.0.0.1:8545';
const MNEMONIC = 'test test test test test test test test test test test junk';
const ZERO = '0x' + '00'.repeat(32);
const SKIP_NOT_OWNER = 6;

async function artifact(name) {
  const json = JSON.parse(await readFile(new URL('../../out/' + name + '.sol/' + name + '.json', import.meta.url), 'utf8'));
  assert.ok(json.bytecode?.object?.startsWith('0x'), name + ': run forge build first');
  return json;
}
const wallet = (index, provider) =>
  HDNodeWallet.fromPhrase(MNEMONIC, undefined, "m/44'/60'/0'/0/" + index).connect(provider);

/** What the screen makes: the signed item the validator receives. */
async function sign({ signer, owner = signer, chainId, nftAddress, anchorAddress, tokenId, checkpoint,
  revision = 0n, sequence = 0n, previous = ZERO, nonce, text }) {
  const body = { kind: 'post.create', createdAt: checkpoint.timestamp, text, media: [], replyTo: null };
  const auth = {
    chainId, nftContract: nftAddress, tokenId, transferRevision: revision,
    ownershipBlock: checkpoint.number, ownershipBlockHash: checkpoint.hash, owner: owner.address,
    sequence, previousEventDigest: previous, nonce: toBeHex(nonce, 32),
    expiresAt: BigInt(checkpoint.timestamp) + 3600n, bodyDigest: keccak256(encode(body))
  };
  const signature = await signer.signTypedData(
    { name: 'CAWDBProtocol', version: '1', chainId, verifyingContract: anchorAddress }, EIP712_TYPES, auth
  );
  const envelope = hexlify(encode({
    v: 1, body, sig: getBytes(signature),
    auth: {
      chainId: Number(chainId), nftContract: getBytes(nftAddress), tokenId: getBytes(zeroPadValue(toBeHex(tokenId), 32)),
      transferRevision: Number(revision), ownershipBlock: checkpoint.number,
      ownershipBlockHash: getBytes(checkpoint.hash), owner: getBytes(owner.address), sequence: Number(sequence),
      previousEventDigest: getBytes(previous), nonce: getBytes(auth.nonce), expiresAt: Number(auth.expiresAt),
      bodyDigest: getBytes(auth.bodyDigest)
    }
  }));
  return { auth, signature, envelope, commitment: keccak256(envelope) };
}

async function main() {
  const provider = new JsonRpcProvider(RPC, 31337, { staticNetwork: true });
  const alice = wallet(0, provider), bob = wallet(1, provider), validator = wallet(2, provider);
  const deployer = new NonceManager(alice), bobTx = new NonceManager(bob), validatorTx = new NonceManager(validator);
  const { chainId } = await provider.getNetwork();
  assert.equal(chainId, 31337n, 'Anvil chain 31337 only');

  const nftArtifact = await artifact('MockIIDPNFT');
  const anchorArtifact = await artifact('CAWDBPAnchorV3');
  const nft = await new ContractFactory(nftArtifact.abi, nftArtifact.bytecode.object, deployer).deploy();
  await nft.waitForDeployment();
  const nftAddress = await nft.getAddress();
  const nftDeployment = await nft.deploymentTransaction().wait();
  const anchor = await new ContractFactory(anchorArtifact.abi, anchorArtifact.bytecode.object, deployer).deploy([nftAddress]);
  await anchor.waitForDeployment();
  const anchorAddress = await anchor.getAddress();
  const anchorDeployment = await anchor.deploymentTransaction().wait();

  const mintA = await (await nft.connect(deployer).mint(alice.address, 1n)).wait();
  const mintB = await (await nft.connect(deployer).mint(bob.address, 2n)).wait();
  const checkA = await provider.getBlock(mintA.blockNumber);
  const checkB = await provider.getBlock(mintB.blockNumber);
  const base = { chainId, nftAddress, anchorAddress };
  const a0 = await sign({ ...base, signer: alice, tokenId: 1n, checkpoint: checkA, nonce: 1n, text: 'Alice first' });
  const b0 = await sign({ ...base, signer: bob, tokenId: 2n, checkpoint: checkB, nonce: 1n, text: 'Bob first' });
  // Bob signs for Alice's name: the contract must skip it, not stop the batch.
  const forged = await sign({ ...base, signer: bob, tokenId: 1n, checkpoint: checkA, nonce: 9n, text: 'not mine' });
  const a1 = await sign({ ...base, signer: alice, tokenId: 1n, checkpoint: checkA, sequence: 1n,
    previous: a0.commitment, nonce: 2n, text: 'Alice second' });
  const items = [a0, b0, forged, a1].map(({ auth, signature, envelope }) => ({ auth, signature, envelope }));

  assert.equal(await anchor.checkEvent(items[2]), BigInt(SKIP_NOT_OWNER));
  const aliceBefore = await provider.getBalance(alice.address);
  const bobBefore = await provider.getBalance(bob.address);
  const sent = await anchor.connect(validatorTx).publishEvents(items);
  const receipt = await sent.wait();
  assert.equal(receipt.status, 1);
  assert.equal(await provider.getBalance(alice.address), aliceBefore, 'Alice paid no gas');
  assert.equal(await provider.getBalance(bob.address), bobBefore, 'Bob paid no gas');
  const outcomes = receipt.logs.map((log) => anchor.interface.parseLog(log).name);
  assert.deepEqual(outcomes, ['EventCommitted', 'EventCommitted', 'EventSkipped', 'EventCommitted']);
  console.log('1. Validator sent 4 signed items in one transaction; 3 recorded, 1 skipped (not the owner)');
  console.log('   gas used: ' + receipt.gasUsed + ' (' + (receipt.gasUsed / 3n) + ' per recorded event)');

  // A second, separate batch in the next block.
  const a2 = await sign({ ...base, signer: alice, tokenId: 1n, checkpoint: checkA, sequence: 2n,
    previous: a1.commitment, nonce: 3n, text: 'Alice third' });
  await (await anchor.connect(validatorTx).publishEvents([a2].map(({ auth, signature, envelope }) => ({ auth, signature, envelope })))).wait();
  // The owner may still send her own batch.
  const own = await sign({ ...base, signer: bob, tokenId: 2n, checkpoint: checkB, sequence: 1n,
    previous: b0.commitment, nonce: 2n, text: 'Bob sent this himself' });
  await (await anchor.connect(bobTx).publishEvents([{ auth: own.auth, signature: own.signature, envelope: own.envelope }])).wait();

  const profile = {
    chainId: 31337, anchorVersion: 3,
    genesisBlockHash: (await provider.getBlock(0)).hash,
    anchorAddress, anchorDeploymentBlock: anchorDeployment.blockNumber,
    anchorRuntimeCodeHash: keccak256(await provider.getCode(anchorAddress)),
    collections: [{ address: nftAddress, deploymentBlock: nftDeployment.blockNumber,
      runtimeCodeHash: keccak256(await provider.getCode(nftAddress)) }],
    chunkSize: 3, maxBlockCount: 200, confirmations: 0
  };
  const rpc = createRpc(RPC);
  const indexed = await scanNetwork(profile, rpc);
  assert.equal(indexed.anchorAbiVersion, 'AWP-0001-v3-draft.1');
  assert.deepEqual(indexed.anchors.map((a) => a.admission), Array(5).fill('VALID_PENDING_FINALITY'));
  assert.deepEqual(indexed.anchors.map((a) => a.publisher),
    [validator.address, validator.address, validator.address, validator.address, bob.address]);
  assert.deepEqual(indexed.posts.map((p) => p.text).sort(),
    ['Alice first', 'Alice second', 'Alice third', 'Bob first', 'Bob sent this himself']);
  console.log('2. Indexer read the batches from real receipts: 5 posts, validator shown as sender');

  const db = openIndexDatabase(':memory:', profile);
  try {
    let result;
    for (let i = 0; i < 100 && result?.status !== 'READY'; i++) result = await syncDatabase(db, { ...profile, maxBlockCount: 2 }, rpc);
    assert.equal(result?.status, 'READY');
    const stored = readDatabaseSnapshot(db);
    assert.deepEqual(stored.anchors, indexed.anchors);
    assert.deepEqual(stored.posts, indexed.posts);
  } finally { db.close(); }
  console.log('3. Persistent database matches the cold replay');
  console.log(JSON.stringify({ result: 'PASS', anchorAddress, nftAddress, batchGas: String(receipt.gasUsed),
    posts: indexed.posts.length }, null, 2));
}
main().catch((error) => {
  console.error('ANVIL_V3_E2E_FAILURE', error.stack || error.message);
  process.exitCode = 1;
});
