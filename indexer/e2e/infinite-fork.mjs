// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Disposable Anvil fork only. Never connect a real wallet or send a transaction
 * to the upstream RPC. Local impersonation and NFT transfer affect the fork only.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Contract, ContractFactory, HDNodeWallet, JsonRpcProvider, NonceManager, getBytes, keccak256 } from 'ethers';
import { createBody, signEnvelope } from '../../web/src/protocol.mjs';
import { decodeSignedEnvelope, verifyAnchorEvidence, ANCHOR_TOPIC } from '../src/core.mjs';
import { createRpc } from '../src/node.mjs';
import { openIndexDatabase, readDatabaseStatus } from '../src/database.mjs';
import { syncDatabase } from '../src/persistent-sync.mjs';

const LOCAL = 'http://127.0.0.1:18545';
const UPSTREAM = 'https://evm-rpc.infinitedrive.xyz';
const IIDP = '0x7D2593daE4c8dB8c0924cCD6212cE0A01d02b39C';
const SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const provider = new JsonRpcProvider(LOCAL, 31337, { staticNetwork: true });
const rpc = createRpc(LOCAL);
// Read-only and explicitly restricted to these two upstream methods.
async function sourceRead(method, params) {
  assert(['eth_chainId', 'eth_getBlockByNumber'].includes(method));
  const response = await fetch(UPSTREAM, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15000) });
  assert.equal(response.ok, true, 'Upstream read-only RPC unavailable');
  const data = await response.json();
  assert.ok(data.result && !data.error, 'Upstream did not return a result');
  return data.result;
}
async function main() {
  assert.equal(await rpc('eth_chainId', []), '0x7a69', 'Local chain ID must be 31337');
  const metadata = await rpc('anvil_metadata', []);
  assert.match(metadata.clientVersion, /^anvil\//);
  const fork = metadata.forkedNetwork;
  assert.ok(fork && Number.isSafeInteger(fork.forkBlockNumber));
  assert.equal(BigInt(await sourceRead('eth_chainId', [])), 421018n);
  const sourceBlock = await sourceRead('eth_getBlockByNumber', ['0x' + fork.forkBlockNumber.toString(16), false]);
  assert.equal(sourceBlock.hash.toLowerCase(), fork.forkBlockHash.toLowerCase(), 'Fork must match Infinite Drive');

  const implementation = await rpc('eth_getStorageAt', [IIDP, SLOT, 'latest']);
  assert.match(implementation, /^0x[0-9a-f]{64}$/i);
  assert.notEqual(BigInt(implementation), 0n, 'IIDP proxy detection must remain active');
  const token = new Contract(IIDP, ['function ownerOf(uint256) view returns(address)',
    'function transferFrom(address,address,uint256)'], provider);
  const realOwnerAtFork = await token.ownerOf(8n);
  assert.equal(await provider.getCode(realOwnerAtFork), '0x', 'Fork experiment requires an EOA owner');
  const artifactPath = process.env.CAWDBP_FORK_ANCHOR_ARTIFACT;
  const artifact = JSON.parse(await readFile(artifactPath || new URL('../../out/CAWDBPAnchorV2.sol/CAWDBPAnchorV2.json', import.meta.url), 'utf8'));
  const wallet = HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', undefined, "m/44'/60'/0'/0/0").connect(provider);
  const testSigner = new NonceManager(wallet);
  assert.notEqual(realOwnerAtFork.toLowerCase(), wallet.address.toLowerCase());
  const anchor = await new ContractFactory(artifact.abi, artifact.bytecode.object, testSigner).deploy([IIDP]);
  await anchor.waitForDeployment();
  const anchorReceipt = await anchor.deploymentTransaction().wait();
  const anchorAddress = await anchor.getAddress();

  // ONLY the disposable fork simulates transfer to a public Anvil test key.
  await provider.send('anvil_setBalance', [realOwnerAtFork, '0x56bc75e2d63100000']);
  await provider.send('anvil_impersonateAccount', [realOwnerAtFork]);
  let transfer;
  try {
    const simulatedOwner = await provider.getSigner(realOwnerAtFork);
    transfer = await (await token.connect(simulatedOwner).transferFrom(realOwnerAtFork, wallet.address, 8n)).wait();
  } finally { await provider.send('anvil_stopImpersonatingAccount', [realOwnerAtFork]); }
  assert.equal(transfer.status, 1);
  assert.equal((await token.ownerOf(8n)).toLowerCase(), wallet.address.toLowerCase());
  const checkpoint = await provider.getBlock(transfer.blockNumber);
  const body = createBody('post.create', { text: 'IIDP 8 fork-only test 🎁', createdAt: checkpoint.timestamp });
  const signed = await signEnvelope({ signer: wallet, chainId: 31337, nftContract: IIDP, tokenId: 8n,
    anchorAddress, owner: wallet.address, revision: 0n, sequence: 0n,
    previousEventDigest: '0x' + '00'.repeat(32), ownershipBlock: transfer.blockNumber,
    ownershipBlockHash: checkpoint.hash, blockTimestamp: checkpoint.timestamp, body, nonceBytes: new Uint8Array(32).fill(7) });
  const tx = await anchor.connect(testSigner).publishEvent(IIDP, 8n, 0n, signed.commitment, signed.envelopeBytes);
  const receipt = await tx.wait();
  assert.equal(receipt.status, 1);
  const rawTx = await rpc('eth_getTransactionByHash', [tx.hash]);
  const rawReceipt = await rpc('eth_getTransactionReceipt', [tx.hash]);
  const log = rawReceipt.logs.find(item => item.address.toLowerCase() === anchorAddress.toLowerCase() && item.topics[0].toLowerCase() === ANCHOR_TOPIC.toLowerCase());
  assert.ok(log, 'Anchor event was not emitted');
  const evidence = verifyAnchorEvidence({ log, tx: rawTx, receipt: rawReceipt, anchorAddress });
  const decoded = decodeSignedEnvelope(getBytes(evidence.envelope), { chainId: 31337, nftContract: IIDP, tokenId: 8n, anchorAddress });
  assert.equal(decoded.body.text, body.text);
  assert.equal(decoded.commitment, signed.commitment);

  // Real IIDP remains fail-closed: a valid signature cannot establish proxy history.
  const genesis = await rpc('eth_getBlockByNumber', ['0x0', false]);
  const profile = { chainId: 31337, genesisBlockHash: genesis.hash, anchorAddress,
    anchorDeploymentBlock: anchorReceipt.blockNumber, anchorRuntimeCodeHash: keccak256(await provider.getCode(anchorAddress)),
    collections: [{ address: IIDP, deploymentBlock: fork.forkBlockNumber, runtimeCodeHash: keccak256(await provider.getCode(IIDP)) }],
    chunkSize: 1, maxBlockCount: 5, confirmations: 0 };
  const db = openIndexDatabase(':memory:', profile);
  try {
    await assert.rejects(() => syncDatabase(db, profile, rpc), error => error.code === 'UNSUPPORTED_COLLECTION_PROXY');
    assert.equal(readDatabaseStatus(db).status, 'SYNCING');
  } finally { db.close(); }
  console.log(JSON.stringify({ result: 'PASS', mode: 'DISPOSABLE_ANVIL_FORK_ONLY',
    upstreamChainId: 421018, localChainId: 31337, forkBlockNumber: fork.forkBlockNumber,
    actualIidpContractCode: true, tokenId: '8', simulatedOwnershipTransfer: true,
    validSignatureAndTransactionCalldata: true, historicalRevisionWasSimulated: true,
    indexerRejectsProxySafely: true, publicChainTransactionsSent: false }, null, 2));
}
main().catch(error => { console.error('INFINITE_FORK_TEST_FAILED', error.stack || String(error)); process.exitCode = 1; });
