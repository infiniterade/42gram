// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Real Anvil reorg + two separate localhost peer processes.
 * Tests untrusted peer feed against independently scanned canonical RPC history.
 * Standard Anvil TEST mnemonic ONLY; never connect real wallets or live networks.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { encode } from '@ipld/dag-cbor';
import {
  ContractFactory, HDNodeWallet, JsonRpcProvider, NonceManager,
  getBytes, hexlify, keccak256, toBeHex, zeroPadValue
} from 'ethers';
import { EIP712_TYPES } from '../src/core.mjs';
import { createRpc, scanNetwork, saveSnapshotAtomic } from '../src/node.mjs';
import {
  comparePeerWithLocal, fetchUntrustedPeerView, reconcileWithCanonicalChain
} from '../src/recovery.mjs';

const RPC_URL = process.env.CAWDBP_E2E_RPC || 'http://127.0.0.1:8545';
const MNEMONIC = 'test test test test test test test test test test test junk';
const ZERO = '0x' + '00'.repeat(32);
const TOKEN_ID = 123n;
const cliPath = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

async function artifact(name) {
  const j = JSON.parse(await readFile(new URL(
    '../../out/' + name + '.sol/' + name + '.json', import.meta.url
  ), 'utf8'));
  assert.ok(j.abi?.length && j.bytecode?.object?.startsWith('0x'));
  return j;
}
function devWallet(index, provider) {
  return HDNodeWallet.fromPhrase(
    MNEMONIC, undefined, "m/44'/60'/0'/0/" + index
  ).connect(provider);
}
async function mine(transactionPromise, message) {
  const tx = await transactionPromise;
  const receipt = await tx.wait();
  assert.equal(receipt.status, 1, message);
  return receipt;
}
async function sign({
  wallet, anchorAddress, nftAddress, chainId,
  checkpoint, revision, sequence, previous, nonce, body
}) {
  const bodyDigest = keccak256(encode(body));
  const msg = {
    chainId, nftContract: nftAddress, tokenId: TOKEN_ID, transferRevision: revision,
    ownershipBlock: checkpoint.number, ownershipBlockHash: checkpoint.hash,
    owner: wallet.address, sequence, previousEventDigest: previous,
    nonce: toBeHex(nonce, 32), expiresAt: BigInt(checkpoint.timestamp) + 3600n,
    bodyDigest
  };
  const signature = await wallet.signTypedData({
    name: 'CAWDBProtocol', version: '1',
    chainId, verifyingContract: anchorAddress
  }, EIP712_TYPES, msg);
  const auth = {
    chainId: Number(chainId), nftContract: getBytes(nftAddress),
    tokenId: getBytes(zeroPadValue(toBeHex(TOKEN_ID), 32)),
    transferRevision: Number(revision), ownershipBlock: Number(checkpoint.number),
    ownershipBlockHash: getBytes(checkpoint.hash), owner: getBytes(wallet.address),
    sequence: Number(sequence), previousEventDigest: getBytes(previous),
    nonce: getBytes(msg.nonce), expiresAt: Number(msg.expiresAt),
    bodyDigest: getBytes(bodyDigest)
  };
  const envelope = hexlify(encode({ v: 1, body, auth, sig: getBytes(signature) }));
  return { envelope, commitment: keccak256(envelope) };
}
async function nextFreePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function startPeer(path) {
  const port = await nextFreePort();
  const child = spawn(process.execPath, [cliPath, 'serve'], {
    env: {
      ...process.env,
      CAWDBP_SNAPSHOT: path,
      CAWDBP_HOST: '127.0.0.1', CAWDBP_PORT: String(port)
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  const origin = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw Error('Peer exited: ' + stderr);
    try {
      const response = await fetch(origin + '/v1/sync/status');
      if (response.ok) {
        return {
          origin, child,
          async stop() {
            if (child.exitCode === null) {
              child.kill('SIGTERM');
              await Promise.race([
                once(child, 'exit').catch(() => {}),
                new Promise((resolve) => setTimeout(resolve, 3000))
              ]);
              if (child.exitCode === null) child.kill('SIGKILL');
            }
          }
        };
      }
    } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  child.kill('SIGKILL');
  throw Error('Peer did not respond: ' + stderr);
}
async function run() {
  const provider = new JsonRpcProvider(RPC_URL, 31337, { staticNetwork: true });
  const rpc = createRpc(RPC_URL);
  const chainId = BigInt(await rpc('eth_chainId'));
  assert.equal(chainId, 31337n, 'Anvil-only test');
  const alice = devWallet(0, provider);
  const bob = devWallet(1, provider);
  const aliceTx = new NonceManager(alice), bobTx = new NonceManager(bob);
  assert.ok((await provider.getBalance(alice.address)) > 0n);
  const nftArtifacts = await artifact('MockIIDPNFT');
  const anchorArtifacts = await artifact('CAWDBPAnchorV2');
  const nft = await new ContractFactory(nftArtifacts.abi, nftArtifacts.bytecode.object, aliceTx).deploy();
  await nft.waitForDeployment();
  const nftDeployBlock = (await nft.deploymentTransaction().wait()).blockNumber;
  const nftAddress = await nft.getAddress();
  const anchor = await new ContractFactory(
    anchorArtifacts.abi, anchorArtifacts.bytecode.object, aliceTx
  ).deploy([nftAddress]);
  await anchor.waitForDeployment();
  const anchorDeployBlock = (await anchor.deploymentTransaction().wait()).blockNumber;
  const anchorAddress = await anchor.getAddress();

  const minted = await mine(nft.connect(aliceTx).mint(alice.address, TOKEN_ID), 'Mint NFT');
  const mintedHeader = await rpc('eth_getBlockByNumber', [toBeHex(minted.blockNumber), false]);
  const checkpoint = {
    number: minted.blockNumber, hash: mintedHeader.hash, timestamp: Number(BigInt(mintedHeader.timestamp))
  };
  const original = await sign({
    wallet: alice, anchorAddress, nftAddress, chainId,
    checkpoint, revision: 0n, sequence: 0n, previous: ZERO, nonce: 1n,
    body: { kind: 'post.create', createdAt: checkpoint.timestamp,
      text: 'Immutable original', media: [], replyTo: null }
  });
  await mine(anchor.connect(aliceTx).publishEvent(
    nftAddress, TOKEN_ID, 0n, original.commitment, original.envelope
  ), 'Create post');

  const profile = {
    chainId: 31337,
    genesisBlockHash: (await rpc('eth_getBlockByNumber', ['0x0', false])).hash,
    anchorAddress, anchorDeploymentBlock: anchorDeployBlock,
    anchorRuntimeCodeHash: keccak256(await provider.getCode(anchorAddress)),
    collections: [{
      address: nftAddress, deploymentBlock: nftDeployBlock,
      runtimeCodeHash: keccak256(await provider.getCode(nftAddress))
    }],
    chunkSize: 2, maxBlockCount: 200, confirmations: 0
  };
  const common = await scanNetwork(profile, rpc);
  assert.equal(common.anchors.length, 1);
  assert.equal(common.posts[0].deleted, false);

  const checkpointId = await rpc('evm_snapshot');
  assert.ok(checkpointId, 'Anvil evm_snapshot must work');

  // Branch A: Alice -> Bob, Bob updates the original post.
  const transferB = await mine(
    nft.connect(aliceTx).transferFrom(alice.address, bob.address, TOKEN_ID), 'A->B'
  );
  const transferBHeader = await rpc('eth_getBlockByNumber', [
    toBeHex(transferB.blockNumber), false
  ]);
  const bobCheckpoint = {
    number: transferB.blockNumber,
    hash: transferBHeader.hash, timestamp: Number(BigInt(transferBHeader.timestamp))
  };
  const updated = await sign({
    wallet: bob, anchorAddress, nftAddress, chainId,
    checkpoint: bobCheckpoint, revision: 1n, sequence: 1n,
    previous: original.commitment, nonce: 2n,
    body: { kind: 'post.update', createdAt: bobCheckpoint.timestamp,
      target: getBytes(original.commitment), text: 'Orphaned Bob update', media: [] }
  });
  await mine(anchor.connect(bobTx).publishEvent(
    nftAddress, TOKEN_ID, 1n, updated.commitment, updated.envelope
  ), 'Branch A Bob update');
  const branchA = await scanNetwork(profile, rpc);
  assert.equal(branchA.anchors.length, 2);
  assert.equal(branchA.posts[0].text, 'Orphaned Bob update');
  assert.equal(branchA.posts[0].deleted, false);
  assert.equal(branchA.transfers.length, 2);

  const temp = await mkdtemp(join(tmpdir(), 'cawdbp-reorg-'));
  const peers = [];
  try {
    const branchAFile = join(temp, 'peer-a.json');
    await saveSnapshotAtomic(branchAFile, branchA);
    const peerA = await startPeer(branchAFile);
    peers.push(peerA);
    // Two independent cold scans of the actual chain, matched via HTTP peer pages.
    const secondScanA = await scanNetwork(profile, rpc);
    assert.equal(
      comparePeerWithLocal(await fetchUntrustedPeerView(peerA.origin), secondScanA).status,
      'PEER_MATCHES_INDEPENDENT_CHAIN_REPLAY'
    );
    const oldFirstPage = await fetch(peerA.origin + '/v1/sync/anchors?limit=1');
    const oldCursor = (await oldFirstPage.json()).nextCursor;
    assert.ok(oldCursor, 'Branch A has 2 Anchor events, cursor must exist');

    // Roll back Anvil chain+state to the point before Bob's transfer.
    assert.equal(await rpc('evm_revert', [checkpointId]), true);
    assert.equal(await nft.ownerOf(TOKEN_ID), alice.address);
    assert.equal(await anchor.nextCommitIndex(nftAddress, TOKEN_ID), 1n);

    // Branch B: Alice deletes original post, no transfer to Bob.
    // NonceManager from reverted branch is intentionally discarded.
    const freshProvider = new JsonRpcProvider(RPC_URL, 31337, { staticNetwork: true });
    const aliceFresh = new NonceManager(devWallet(0, freshProvider));
    const deletion = await sign({
      wallet: alice, anchorAddress, nftAddress, chainId,
      checkpoint, revision: 0n, sequence: 1n,
      previous: original.commitment, nonce: 3n,
      body: { kind: 'post.delete', createdAt: checkpoint.timestamp,
        target: getBytes(original.commitment) }
    });
    await mine(anchor.connect(aliceFresh).publishEvent(
      nftAddress, TOKEN_ID, 1n, deletion.commitment, deletion.envelope
    ), 'Branch B Alice deletion');
    // Ensure old tip height exists in new fork (same height, differing hash).
    const headNow = Number(BigInt(await rpc('eth_blockNumber')));
    if (headNow < branchA.asOfBlockNumber) {
      for (let i = headNow; i < branchA.asOfBlockNumber; i++) await rpc('evm_mine');
    }
    const branchB = await scanNetwork(profile, rpc);
    assert.equal(branchB.asOfBlockNumber, branchA.asOfBlockNumber);
    assert.notEqual(branchB.asOfBlockHash.toLowerCase(), branchA.asOfBlockHash.toLowerCase());
    assert.equal(branchB.anchors.length, 2);
    assert.equal(branchB.transfers.length, 1, 'Orphaned Bob transfer must disappear');
    assert.equal(branchB.posts[0].deleted, true);
    assert.equal(branchB.posts[0].text, 'Immutable original');
    assert.equal(branchB.anchors.some((x) => x.eventCommitment === updated.commitment), false);

    const recovered = await reconcileWithCanonicalChain(profile, rpc, branchA);
    assert.equal(recovered.status, 'REORG_REBUILT');
    assert.deepEqual(recovered.next, branchB);
    assert.equal((await reconcileWithCanonicalChain(profile, rpc, recovered.next)).status,
      'CANONICAL_RESCANNED');
    await assert.rejects(
      reconcileWithCanonicalChain(profile, rpc, {
        ...branchA, finality: 'FINALIZED_TO_HEIGHT'
      }),
      (err) => err.code === 'FINALITY_VIOLATION'
    );

    // Stale peer on orphaned branch must be rejected without adopting data.
    const oldPeerView = await fetchUntrustedPeerView(peerA.origin);
    assert.throws(
      () => comparePeerWithLocal(oldPeerView, branchB),
      (err) => err.code === 'PEER_FORK'
    );

    const branchBFile = join(temp, 'peer-b.json');
    await saveSnapshotAtomic(branchBFile, recovered.next);
    const peerB = await startPeer(branchBFile);
    peers.push(peerB);
    const independentB = await scanNetwork(profile, rpc);
    const freshPeerView = await fetchUntrustedPeerView(peerB.origin);
    const convergence = comparePeerWithLocal(freshPeerView, independentB);
    assert.equal(convergence.status, 'PEER_MATCHES_INDEPENDENT_CHAIN_REPLAY');

    // Tampered peer payload cannot overwrite validated local history.
    freshPeerView.posts[0].text = 'FORGED BY PEER';
    assert.throws(
      () => comparePeerWithLocal(freshPeerView, independentB),
      (err) => err.code === 'PEER_DIVERGENCE'
    );

    // Cursor from old branch must not work on recovered branch.
    const oldCursorResponse = await fetch(
      peerB.origin + '/v1/sync/anchors?limit=1&cursor=' + encodeURIComponent(oldCursor)
    );
    assert.equal(oldCursorResponse.status, 409);
    assert.equal((await oldCursorResponse.json()).error, 'CURSOR_REORGED');
    console.log(JSON.stringify({
      result: 'PASS', chainId: String(chainId),
      scenario: 'Anvil snapshot -> fork A Transfer+update -> revert -> fork B delete',
      orphanedTip: branchA.asOfBlockHash, canonicalTip: branchB.asOfBlockHash,
      stalePeerRejected: true, tamperedPeerRejected: true,
      oldCursorHttpStatus: 409, recomputedFromGenesis: true,
      peerProcessCount: peers.length, validCanonicalAnchors: independentB.anchors.length,
      canonicalTransfers: independentB.transfers.length,
      orphanUpdateMissing: true, postDeleted: independentB.posts[0].deleted,
      finality: independentB.finality, trustLevel: independentB.trustLevel,
      convergence: convergence.status
    }, null, 2));
  } finally {
    await Promise.all(peers.map((p) => p.stop()));
    await rm(temp, { recursive: true, force: true });
  }
}
run().catch((err) => {
  console.error('REORG_PEER_E2E_FAILURE', err.stack || String(err));
  process.exitCode = 1;
});
