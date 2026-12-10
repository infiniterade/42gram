// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Full-stack E2E against a REAL, disposable Anvil EVM.
 * ONLY PUBLIC ANVIL DEVELOPMENT KEYS. NEVER use a wallet funded with real assets.
 * Needs: forge build, npm install (from indexer/), running anvil --chain-id 31337.
 * This exercises real transactions/receipts/Transfer logs and reads them back over RPC.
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
const TOKEN_ID = 123n;
const ZERO = '0x' + '00'.repeat(32);

async function artifact(name) {
  const json = JSON.parse(await readFile(new URL(
    '../../out/' + name + '.sol/' + name + '.json', import.meta.url
  ), 'utf8'));
  assert.ok(json.abi?.length, name + ' ABI must exist; run forge build first');
  assert.ok(json.bytecode?.object?.startsWith('0x'), name + ' bytecode missing');
  return json;
}
function developmentWallet(index, provider) {
  return HDNodeWallet.fromPhrase(
    MNEMONIC, undefined, "m/44'/60'/0'/0/" + index
  ).connect(provider);
}
function hexBytes32(num) { return getBytes(zeroPadValue(toBeHex(num), 32)); }

async function signedEnvelope({
  wallet, chainId, nftAddress, anchorAddress,
  ownershipBlock, ownershipBlockHash, transferRevision,
  sequence, previousEventDigest, nonce, body, expiresAt
}) {
  const bodyDigest = keccak256(encode(body));
  const event = {
    chainId, nftContract: nftAddress, tokenId: TOKEN_ID,
    transferRevision, ownershipBlock, ownershipBlockHash, owner: wallet.address,
    sequence, previousEventDigest, nonce: toBeHex(nonce, 32), expiresAt, bodyDigest
  };
  const signature = await wallet.signTypedData(
    { name: 'CAWDBProtocol', version: '1', chainId, verifyingContract: anchorAddress },
    EIP712_TYPES, event
  );
  const auth = {
    chainId: Number(chainId),
    nftContract: getBytes(nftAddress), tokenId: hexBytes32(TOKEN_ID),
    transferRevision: Number(transferRevision),
    ownershipBlock: Number(ownershipBlock), ownershipBlockHash: getBytes(ownershipBlockHash),
    owner: getBytes(wallet.address), sequence: Number(sequence),
    previousEventDigest: getBytes(previousEventDigest), nonce: getBytes(event.nonce),
    expiresAt: Number(expiresAt), bodyDigest: getBytes(bodyDigest)
  };
  const bytes = hexlify(encode({ v: 1, body, auth, sig: getBytes(signature) }));
  return { bytes, commitment: keccak256(bytes), auth };
}
async function mine(txPromise, label) {
  const tx = await txPromise;
  const receipt = await tx.wait();
  assert.equal(receipt.status, 1, label + ' transaction must succeed');
  return receipt;
}
async function main() {
  const provider = new JsonRpcProvider(RPC, 31337, { staticNetwork: true });
  const alice = developmentWallet(0, provider);
  const bob = developmentWallet(1, provider);
  // Anvil mines instantly; manage sequential nonces rather than relying on cached RPC counts.
  const aliceTx = new NonceManager(alice);
  const bobTx = new NonceManager(bob);
  const network = await provider.getNetwork();
  assert.equal(network.chainId, 31337n, 'E2E must use Anvil chain ID 31337');
  assert.ok((await provider.getBalance(alice.address)) > 0n, 'Alice needs Anvil dev funds');
  assert.ok((await provider.getBalance(bob.address)) > 0n, 'Bob needs Anvil dev funds');
  const chainId = network.chainId;
  console.log('Anvil RPC ready: chain 31337 (local, ephemeral, development keys only)');

  const nftArtifact = await artifact('MockIIDPNFT');
  const anchorArtifact = await artifact('CAWDBPAnchorV2');
  const nft = await new ContractFactory(nftArtifact.abi, nftArtifact.bytecode.object, aliceTx).deploy();
  await nft.waitForDeployment();
  const nftAddress = await nft.getAddress();
  const nftDeploymentReceipt = await nft.deploymentTransaction().wait();
  const anchor = await new ContractFactory(
    anchorArtifact.abi, anchorArtifact.bytecode.object, aliceTx
  ).deploy([nftAddress]);
  await anchor.waitForDeployment();
  const anchorAddress = await anchor.getAddress();
  const anchorDeploymentReceipt = await anchor.deploymentTransaction().wait();
  assert.equal(await anchor.allowedCollection(nftAddress), true);

  // Mint => checkpoint revision 0 => post.create
  const minted = await mine(nft.connect(aliceTx).mint(alice.address, TOKEN_ID), 'mint');
  const checkpointA = await provider.getBlock(minted.blockNumber);
  const initial = await signedEnvelope({
    wallet: alice, chainId, nftAddress, anchorAddress,
    ownershipBlock: minted.blockNumber, ownershipBlockHash: checkpointA.hash,
    transferRevision: 0n, sequence: 0n, previousEventDigest: ZERO, nonce: 1n,
    expiresAt: BigInt(checkpointA.timestamp) + 3600n,
    body: { kind: 'post.create', createdAt: checkpointA.timestamp,
      text: 'Created by Alice', media: [], replyTo: null }
  });
  await mine(anchor.connect(aliceTx).publishEvent(
    nftAddress, TOKEN_ID, 0n, initial.commitment, initial.bytes
  ), 'post.create');
  assert.equal(await anchor.nextCommitIndex(nftAddress, TOKEN_ID), 1n);
  console.log('1. Alice minted IIDP mock and created post on-chain');

  // A -> B: former owner must fail at EVM execution time (receipt status 0).
  const transferB = await mine(
    nft.connect(aliceTx).transferFrom(alice.address, bob.address, TOKEN_ID), 'A->B'
  );
  assert.equal(await nft.ownerOf(TOKEN_ID), bob.address);
  const disallowed = await anchor.connect(aliceTx).publishEvent(
    nftAddress, TOKEN_ID, 1n, initial.commitment, initial.bytes,
    { gasLimit: 500000n } // bypass gas estimation to mine the actual reverted transaction
  );
  let reverted = false;
  try { await disallowed.wait(); }
  catch { reverted = true; }
  assert.equal(reverted, true, 'Former owner EVM transaction should revert');
  const revertedReceipt = await provider.getTransactionReceipt(disallowed.hash);
  assert.equal(revertedReceipt?.status, 0, 'Former-owner transaction must be mined as failure');
  assert.equal(await anchor.nextCommitIndex(nftAddress, TOKEN_ID), 1n);
  console.log('2. NFT transferred Alice -> Bob; on-chain former-owner tx reverted');

  // B posts a signed update to Alice's original NFT-account post.
  const checkpointB = await provider.getBlock(transferB.blockNumber);
  const updated = await signedEnvelope({
    wallet: bob, chainId, nftAddress, anchorAddress,
    ownershipBlock: transferB.blockNumber, ownershipBlockHash: checkpointB.hash,
    transferRevision: 1n, sequence: 1n,
    previousEventDigest: initial.commitment, nonce: 2n,
    expiresAt: BigInt(checkpointB.timestamp) + 3600n,
    body: { kind: 'post.update', createdAt: checkpointB.timestamp,
      target: getBytes(initial.commitment), text: 'Edited by Bob', media: [] }
  });
  await mine(anchor.connect(bobTx).publishEvent(
    nftAddress, TOKEN_ID, 1n, updated.commitment, updated.bytes
  ), 'post.update');
  console.log('3. Bob edited the same NFT-account post on-chain');

  // Alice signs an old-revision message while Bob owns the NFT.
  // After B->A, AnchorV2 ownerOf check alone will accept it; Indexer must reject it.
  const staleAlice = await signedEnvelope({
    wallet: alice, chainId, nftAddress, anchorAddress,
    ownershipBlock: minted.blockNumber, ownershipBlockHash: checkpointA.hash,
    transferRevision: 0n, sequence: 2n,
    previousEventDigest: updated.commitment, nonce: 3n,
    expiresAt: BigInt(checkpointA.timestamp) + 3600n,
    body: { kind: 'post.delete', createdAt: checkpointB.timestamp,
      target: getBytes(initial.commitment) }
  });

  // B -> A revision 2.
  const transferA = await mine(
    nft.connect(bobTx).transferFrom(bob.address, alice.address, TOKEN_ID), 'B->A'
  );
  assert.equal(await nft.ownerOf(TOKEN_ID), alice.address);
  await mine(anchor.connect(aliceTx).publishEvent(
    nftAddress, TOKEN_ID, 2n, staleAlice.commitment, staleAlice.bytes
  ), 'stale revision anchor (deliberately invalid off-chain)');
  assert.equal(await anchor.nextCommitIndex(nftAddress, TOKEN_ID), 3n);
  console.log('4. NFT returned Bob -> Alice; stale signed message anchored but should be rejected by Indexer');

  // New Alice signature, revision 2; sequence is still 2 after an invalid envelope.
  const checkpointA2 = await provider.getBlock(transferA.blockNumber);
  const deletion = await signedEnvelope({
    wallet: alice, chainId, nftAddress, anchorAddress,
    ownershipBlock: transferA.blockNumber, ownershipBlockHash: checkpointA2.hash,
    transferRevision: 2n, sequence: 2n, previousEventDigest: updated.commitment,
    nonce: 4n, expiresAt: BigInt(checkpointA2.timestamp) + 3600n,
    body: { kind: 'post.delete', createdAt: checkpointA2.timestamp,
      target: getBytes(initial.commitment) }
  });
  await mine(anchor.connect(aliceTx).publishEvent(
    nftAddress, TOKEN_ID, 3n, deletion.commitment, deletion.bytes
  ), 'post.delete');
  assert.equal(await anchor.nextCommitIndex(nftAddress, TOKEN_ID), 4n);
  console.log('5. Alice deleted the post (tombstone), retaining immutable on-chain history');

  // Scan the ACTUAL EVM block/receipt/tx input/log stream via JSON-RPC, not fake fixtures.
  const rpc = createRpc(RPC);
  const profile = {
    chainId: 31337,
    genesisBlockHash: (await provider.getBlock(0)).hash,
    anchorAddress,
    anchorDeploymentBlock: anchorDeploymentReceipt.blockNumber,
    anchorRuntimeCodeHash: keccak256(await provider.getCode(anchorAddress)),
    collections: [{
      address: nftAddress, deploymentBlock: nftDeploymentReceipt.blockNumber,
      runtimeCodeHash: keccak256(await provider.getCode(nftAddress))
    }],
    chunkSize: 3, maxBlockCount: 200, confirmations: 0
  };
  const indexed = await scanNetwork(profile, rpc);
  assert.deepEqual(indexed.anchors.map((event) => event.admission), [
    'VALID_PENDING_FINALITY', 'VALID_PENDING_FINALITY',
    'INVALID', 'VALID_PENDING_FINALITY'
  ]);
  assert.equal(indexed.anchors[2].reason, 'STALE_TRANSFER_REVISION');
  assert.deepEqual(indexed.anchors.map((a) => a.commitIndex), ['0', '1', '2', '3']);
  assert.deepEqual(
    indexed.anchors.filter((a) => a.sequence !== undefined).map((a) => a.sequence),
    ['0', '1', '2']
  );
  assert.equal(indexed.transfers.length, 3, 'Mint + A->B + B->A');
  assert.deepEqual(indexed.transfers.map((t) => t.revision), ['0', '1', '2']);
  assert.equal(indexed.posts.length, 1);
  assert.equal(indexed.posts[0].text, 'Edited by Bob');
  assert.equal(indexed.posts[0].deleted, true);
  assert.equal(indexed.posts[0].postId, initial.commitment);
  assert.equal(
    indexed.posts[0].accountRef,
    'cawdbp:eip155:31337:' + nftAddress.toLowerCase() + ':123'
  );
  assert.equal(indexed.finality, 'FINALITY_UNKNOWN');
  assert.equal(indexed.trustLevel, 'UNVERIFIED_RPC');

  const repeated = await scanNetwork(profile, rpc);
  assert.deepEqual(repeated, indexed, 'Cold replay on same canonical chain must be deterministic');
  const db = openIndexDatabase(':memory:', profile);
  try {
    const incremental = { ...profile, maxBlockCount: 2 };
    let result;
    for (let attempts = 0; attempts < 100; attempts++) {
      result = await syncDatabase(db, incremental, rpc);
      if (result.status === 'READY') break;
    }
    assert.equal(result?.status, 'READY', 'incremental database must catch up');
    const stored = readDatabaseSnapshot(db);
    assert.deepEqual(stored.anchors, indexed.anchors, 'database and cold replay anchors match');
    assert.deepEqual(stored.transfers, indexed.transfers, 'database and cold replay ownership match');
    assert.deepEqual(stored.posts, indexed.posts, 'database and cold replay posts match');
    assert.equal(db.prepare('SELECT count(*) AS n FROM posts WHERE deleted=1').get().n, 1);
  } finally { db.close(); }
  console.log('6. Indexer reconstructed real receipts + calldata + NFT ownership; replay deterministic');
  console.log('7. Persistent database resumed in bounded batches and matches cold replay');
  console.log(JSON.stringify({
    result: 'PASS',
    chainId: String(chainId), anchorAddress, nftAddress,
    anchorCount: indexed.anchors.length, transferCount: indexed.transfers.length,
    validEventsPendingFinality: indexed.anchors.filter(
      (e) => e.admission === 'VALID_PENDING_FINALITY'
    ).length,
    staleSignatureRejections: indexed.anchors.filter(
      (e) => e.reason === 'STALE_TRANSFER_REVISION'
    ).length,
    postCount: indexed.posts.length, finalDeleted: indexed.posts[0].deleted,
    finality: indexed.finality, trustLevel: indexed.trustLevel,
    initialPostId: initial.commitment
  }, null, 2));
}
main().catch((error) => {
  console.error('ANVIL_E2E_FAILURE', error.stack || error.message);
  process.exitCode = 1;
});
