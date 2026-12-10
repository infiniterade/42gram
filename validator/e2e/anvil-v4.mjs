// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Anchor V4 end to end on a REAL, disposable Anvil chain: names hold testCAW,
 * owners only sign (with the caw.is payment and a tip), the validator takes
 * them, simulates and sends one batch, and the Indexer reads it back.
 * ONLY PUBLIC ANVIL DEVELOPMENT KEYS. Needs: forge build, npm install (validator/
 * and indexer/), anvil --chain-id 31337 running.
 */
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encode } from '@ipld/dag-cbor';
import {
  ContractFactory, HDNodeWallet, JsonRpcProvider, NonceManager, formatEther, getBytes, hexlify, keccak256,
  parseEther, toBeHex, zeroPadValue
} from 'ethers';
import { ACTION_OF_KIND, EIP712_TYPES_V4 } from '../../indexer/src/core.mjs';
import { envelopeSealData } from '../../shared/bound-envelope.mjs';
import { createRpc, scanNetwork } from '../../indexer/src/node.mjs';
import { openIndexDatabase, readDatabaseSnapshot } from '../../indexer/src/database.mjs';
import { syncDatabase } from '../../indexer/src/persistent-sync.mjs';
import { createValidator } from '../src/validator.mjs';
import { nodeSqlite, sqlStore } from '../src/sql-store.mjs';
import { ethersChain } from '../src/chain.mjs';
import { buildWorker } from '../scripts/build.mjs';
import { buildWorker as buildIndexerWorker } from '../../indexer/worker/scripts/build.mjs';

const RPC = process.env.CAWDBP_E2E_RPC || 'http://127.0.0.1:8545';
const MNEMONIC = 'test test test test test test test test test test test junk';
const ZERO = '0x' + '00'.repeat(32);
const ZERO_ADDRESS = '0x' + '00'.repeat(20);
const ONE = 10n ** 18n;
const TIP = 10_500n; // 0.0005 42 at 21,000,000 CAW per 42
const VALIDATOR_NAME = 900n;
const devWallet = (index, provider) => HDNodeWallet.fromPhrase(MNEMONIC, undefined, "m/44'/60'/0'/0/" + index).connect(provider);
async function artifact(name) {
  const json = JSON.parse(await readFile(new URL('../../out/' + name + '.sol/' + name + '.json', import.meta.url), 'utf8'));
  assert.ok(json.bytecode?.object?.startsWith('0x'), name + ': run forge build first');
  return json;
}
const caw = (wei) => Number(formatEther(wei)).toLocaleString('en-US', { maximumFractionDigits: 6 });

/** What the IDGRAM screen will make: a V4 signed event with its payment. */
async function sign({ wallet, chainId, nftAddress, anchorAddress, tokenId, checkpoint, sequence = 0n, previous = ZERO,
  nonce, body, receiver = null, tip = TIP, validatorTokenId = VALIDATOR_NAME }) {
  // Sign with the checkpoint block's time, as the production screen does:
  // the wall clock can run ahead of the chain, and bound-v2 rejects a window
  // that has not opened yet on chain (SKIP_NOT_YET_VALID).
  const issuedAt = BigInt(checkpoint.timestamp);
  const expiresAt = issuedAt + 1800n;
  const receiverContract = receiver === null ? ZERO_ADDRESS : nftAddress;
  const receiverTokenId = receiver ?? 0n;
  const auth = {
    chainId, nftContract: nftAddress, tokenId, transferRevision: 0n, ownershipBlock: checkpoint.number,
    ownershipBlockHash: checkpoint.hash, owner: wallet.address, sequence, previousEventDigest: previous,
    nonce: toBeHex(nonce, 32), expiresAt, bodyDigest: keccak256(encode(body)),
    action: ACTION_OF_KIND[body.kind], receiverContract, receiverTokenId, tip,
    validatorContract: nftAddress, validatorTokenId, issuedAt
  };
  const signature = await wallet.signTypedData(
    { name: 'CAWDBProtocol', version: '3', chainId, verifyingContract: anchorAddress }, EIP712_TYPES_V4, auth);
  const envelope = hexlify(encode({
    v: 2, body, sig: getBytes(signature),
    auth: {
      chainId: Number(chainId), nftContract: getBytes(nftAddress), tokenId: getBytes(zeroPadValue(toBeHex(tokenId), 32)),
      transferRevision: 0, ownershipBlock: checkpoint.number, ownershipBlockHash: getBytes(checkpoint.hash),
      owner: getBytes(wallet.address), sequence: Number(sequence), previousEventDigest: getBytes(previous),
      nonce: getBytes(auth.nonce), expiresAt: Number(expiresAt), bodyDigest: getBytes(auth.bodyDigest),
      action: auth.action, receiverContract: getBytes(receiverContract),
      receiverTokenId: getBytes(zeroPadValue(toBeHex(receiverTokenId), 32)), tip: Number(tip),
      validatorContract: getBytes(nftAddress),
      validatorTokenId: getBytes(zeroPadValue(toBeHex(validatorTokenId), 32)), issuedAt: Number(issuedAt)
    }
  }));
  const sealData = envelopeSealData(auth, getBytes(envelope), anchorAddress, EIP712_TYPES_V4);
  const envelopeSeal = await wallet.signTypedData(sealData.domain, sealData.types, sealData.value);
  return { auth, signature, envelope, envelopeSeal, commitment: keccak256(envelope) };
}

async function main() {
  const provider = new JsonRpcProvider(RPC, 31337, { staticNetwork: true });
  const alice = devWallet(0, provider), bob = devWallet(1, provider), validatorWallet = devWallet(2, provider);
  const deployer = new NonceManager(alice), bobTx = new NonceManager(bob), validatorTx = new NonceManager(validatorWallet);
  const { chainId } = await provider.getNetwork();
  assert.equal(chainId, 31337n, 'Anvil chain 31337 only');

  // ---- contracts, names and testCAW deposits
  const [tokenArtifact, nftArtifact, anchorArtifact] = await Promise.all(
    ['MockCAW', 'MockRevisionNFT', 'CAWDBPAnchorV4Bound'].map(artifact));
  const token = await new ContractFactory(tokenArtifact.abi, tokenArtifact.bytecode.object, deployer).deploy(18);
  const nft = await new ContractFactory(nftArtifact.abi, nftArtifact.bytecode.object, deployer).deploy();
  await Promise.all([token.waitForDeployment(), nft.waitForDeployment()]);
  const nftAddress = await nft.getAddress();
  const nftDeployment = await nft.deploymentTransaction().wait();
  const anchor = await new ContractFactory(anchorArtifact.abi, anchorArtifact.bytecode.object, deployer)
    .deploy(await token.getAddress(), [nftAddress]);
  await anchor.waitForDeployment();
  const anchorAddress = await anchor.getAddress();
  const anchorDeployment = await anchor.deploymentTransaction().wait();
  const mintA = await (await nft.connect(deployer).mint(alice.address, 1n)).wait();
  const mintB = await (await nft.connect(deployer).mint(bob.address, 2n)).wait();
  await (await nft.connect(deployer).mint(validatorWallet.address, VALIDATOR_NAME)).wait();
  for (const [signer, tokenId] of [[deployer, 1n], [bobTx, 2n]]) {
    const owner = signer === deployer ? alice.address : bob.address;
    await (await token.connect(deployer).mint(owner, 100_000n * ONE)).wait();
    await (await token.connect(signer).approve(anchorAddress, 100_000n * ONE)).wait();
    await (await anchor.connect(signer).deposit(nftAddress, tokenId, 100_000n * ONE)).wait();
  }
  console.log('1. Names 1 (Alice) and 2 (Bob) each hold 100,000 testCAW; the validator holds name 900');

  // ---- the validator (as on the PC: node:sqlite store, ethers chain)
  const config = {
    chainId: 31337, anchorAddress, collections: [nftAddress], dailyLimitWei: parseEther('1'),
    anchorVersion: 4, anchorFormat: 'bound-v1', validatorName: { contract: nftAddress, tokenId: VALIDATOR_NAME },
    minTipWei: parseEther('0.0005'), cawPer42: 21_000_000n
  };
  const chain = ethersChain({ rpcUrl: RPC, chainId: 31337, anchorAddress, privateKey: validatorWallet.privateKey,
    anchorVersion: 4, anchorFormat: 'bound-v1', validatorName: config.validatorName });
  const validator = createValidator({ config, store: sqlStore(nodeSqlite(new DatabaseSync(':memory:'))), chain });
  assert.equal((await validator.health()).minTipCaw, String(TIP));

  const checkA = await provider.getBlock(mintA.blockNumber);
  const checkB = await provider.getBlock(mintB.blockNumber);
  const base = { chainId, nftAddress, anchorAddress };
  const post = await sign({ ...base, wallet: alice, tokenId: 1n, checkpoint: checkA, nonce: 1n,
    body: { kind: 'post.create', createdAt: checkA.timestamp, text: 'Alice pays 5,000 testCAW to post', media: [], replyTo: null } });
  const like = await sign({ ...base, wallet: bob, tokenId: 2n, checkpoint: checkB, nonce: 1n, receiver: 1n,
    body: { kind: 'post.like', createdAt: checkB.timestamp, target: getBytes(post.commitment) } });
  const follow = await sign({ ...base, wallet: bob, tokenId: 2n, checkpoint: checkB, sequence: 1n, previous: like.commitment,
    nonce: 2n, receiver: 1n,
    body: { kind: 'account.follow', createdAt: checkB.timestamp, targetContract: getBytes(nftAddress),
      targetTokenId: getBytes(zeroPadValue(toBeHex(1n), 32)) } });
  const lowTip = await sign({ ...base, wallet: alice, tokenId: 1n, checkpoint: checkA, sequence: 1n, previous: post.commitment,
    nonce: 9n, tip: 100n, body: { kind: 'post.create', createdAt: checkA.timestamp, text: 'too small a tip', media: [], replyTo: null } });

  for (const event of [post, like, follow]) assert.equal((await validator.accept({ envelope: event.envelope, envelopeSeal: event.envelopeSeal })).event.status, 'queued');
  await assert.rejects(validator.accept({ envelope: lowTip.envelope, envelopeSeal: lowTip.envelopeSeal }), (error) => error.code === 'TIP_TOO_LOW');
  console.log('2. Validator took a post, a like and a follow; refused a tip below its floor (' + TIP + ' CAW)');

  const val0 = await anchor.balanceOf(nftAddress, VALIDATOR_NAME);
  const alice42 = await provider.getBalance(alice.address), bob42 = await provider.getBalance(bob.address);
  const sent = await validator.flush();
  assert.equal(sent.state, 'SENT');
  assert.equal(sent.count, 3);
  // Poll for the receipt: waitForTransaction can wait for a further block, and
  // this Anvil makes blocks only when a transaction arrives.
  let receipt = null;
  for (let i = 0; i < 150 && !receipt; i++) {
    receipt = await provider.getTransactionReceipt(sent.txHash);
    if (!receipt) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(receipt, 'the batch was mined');
  assert.equal(receipt.status, 1);
  assert.equal((await validator.flush()).state, 'IDLE');
  for (const event of [post, like, follow]) assert.equal((await validator.status(event.commitment)).status, 'committed');
  assert.equal(await provider.getBalance(alice.address), alice42, 'Alice paid no 42');
  assert.equal(await provider.getBalance(bob.address), bob42, 'Bob paid no 42');

  const balance = async (tokenId) => anchor.balanceOf(nftAddress, tokenId);
  const [a1, b1, v1] = [await balance(1n), await balance(2n), await balance(VALIDATOR_NAME)];
  const paid = receipt.logs.map((log) => { try { return anchor.interface.parseLog(log); } catch { return null; } })
    .filter((x) => x?.name === 'Paid');
  assert.deepEqual(paid.map((x) => x.args.cost / ONE), [5_000n, 2_000n, 30_000n]);
  assert.equal(paid.reduce((sum, x) => sum + x.args.toValidator, 0n), 3n * TIP * ONE, 'three tips');
  // The validator name also holds CAW now, so it shares in what Bob's like and follow spread.
  assert.ok(v1 - val0 >= 3n * TIP * ONE);
  // Bob: gets all of Alice's 5,000 (the only other depositor then); pays like 2,000, follow 30,000 and two tips.
  const near = (x, y) => assert.ok((x > y ? x - y : y - x) < ONE / 1000n, x + ' ≈ ' + y);
  near(b1, (100_000n + 5_000n - 2_000n - 30_000n - 2n * TIP) * ONE);
  // Alice: post 5,000 + tip; receives 1,600 + 24,000 and the depositor shares of Bob's like (400) and follow (6,000).
  assert.ok(a1 > (100_000n - 5_000n - TIP + 1_600n + 24_000n) * ONE, 'Alice received the 80% shares and more');
  const total = await anchor.totalCaw();
  assert.ok(a1 + b1 + v1 <= total && total - (a1 + b1 + v1) < ONE / 1000n, 'balances add up to the deposits');
  console.log('3. One batch anchored all three and moved the CAW (testCAW):');
  console.log('   Alice ' + caw(a1) + ' / Bob ' + caw(b1) + ' / validator name ' + caw(v1) + ' (tips) / total ' + caw(total));
  console.log('   batch gas ' + receipt.gasUsed + ' (' + (receipt.gasUsed / 3n) + ' per event)');

  // ---- the same signed event again (as if handed twice): skipped, nothing moves
  const again = await anchor.connect(validatorTx).publishEvents(nftAddress, VALIDATOR_NAME,
    [{ auth: like.auth, signature: like.signature, envelope: like.envelope, envelopeSeal: like.envelopeSeal }]);
  const againReceipt = await again.wait();
  assert.equal(anchor.interface.parseLog(againReceipt.logs[0]).name, 'EventSkipped');
  assert.equal(anchor.interface.parseLog(againReceipt.logs[0]).args.reason, 8n);
  assert.equal(await balance(2n), b1);
  console.log('4. The same signed like sent again: skipped (order), Bob paid nothing more');

  // ---- 「自分で送る」: Alice sends her own event naming her own name; the tip comes back to her
  const own = await sign({ ...base, wallet: alice, tokenId: 1n, checkpoint: checkA, sequence: 1n, previous: post.commitment,
    nonce: 2n, validatorTokenId: 1n, body: { kind: 'post.create', createdAt: checkA.timestamp, text: 'Alice sent this herself', media: [], replyTo: null } });
  const a2before = await balance(1n);
  const ownReceipt = await (await anchor.connect(deployer).publishEvents(nftAddress, 1n,
    [{ auth: own.auth, signature: own.signature, envelope: own.envelope, envelopeSeal: own.envelopeSeal }])).wait();
  const a2 = await balance(1n);
  near(a2, a2before - 5_000n * ONE); // the 5,000 went to the others; the tip came back
  console.log('5. Alice sent one herself: paid the 5,000 post cost, her tip came back to her name');
  console.log('   single-event gas ' + ownReceipt.gasUsed);

  // ---- withdraw
  const bobWallet0 = await token.balanceOf(bob.address);
  await (await anchor.connect(bobTx).withdraw(nftAddress, 2n, 1_000n * ONE)).wait();
  assert.equal(await token.balanceOf(bob.address), bobWallet0 + 1_000n * ONE);
  console.log('6. Bob took 1,000 testCAW out of his name to his wallet');

  // ---- the same validator as a Cloudflare Worker (Miniflare: local D1 + Cron), V4 settings as in wrangler.toml
  const ORIGIN = 'https://idgram.test';
  const mf = new Miniflare({
    modules: true, scriptPath: await buildWorker(), compatibilityDate: '2025-01-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'],
    bindings: {
      CHAIN_ID: '31337', ANCHOR_VERSION: '4', ANCHOR_FORMAT: 'bound-v1', ANCHOR_ADDRESS: anchorAddress, COLLECTIONS: nftAddress,
      VALIDATOR_TOKEN_ID: String(VALIDATOR_NAME), MIN_TIP_42: '0.0005', CAW_PER_42: '21000000',
      ALLOWED_ORIGINS: ORIGIN, RPC_URL: RPC, DAILY_LIMIT_42: '1', MAX_BATCH: '50', CRON_SECONDS: '12',
      VALIDATOR_PRIVATE_KEY: validatorWallet.privateKey
    }
  });
  let viaWorker;
  try {
    const health = await (await mf.dispatchFetch('https://validator.test/v1/health')).json();
    assert.equal(health.anchorVersion, 4);
    assert.equal(health.minTipCaw, String(TIP));
    viaWorker = await sign({ ...base, wallet: alice, tokenId: 1n, checkpoint: checkA, sequence: 2n, previous: own.commitment,
      nonce: 3n, body: { kind: 'post.create', createdAt: checkA.timestamp, text: 'Alice via the Cloudflare validator', media: [], replyTo: null } });
    const tooLow = await sign({ ...base, wallet: alice, tokenId: 1n, checkpoint: checkA, sequence: 3n, previous: viaWorker.commitment,
      nonce: 4n, tip: 1n, body: { kind: 'post.create', createdAt: checkA.timestamp, text: 'tip too low', media: [], replyTo: null } });
    const hand = (event) => mf.dispatchFetch('https://validator.test/v1/events', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ envelope: event.envelope, envelopeSeal: event.envelopeSeal })
    });
    const res = await hand(viaWorker);
    assert.equal(res.status, 202, await res.clone().text());
    assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
    const refused = await hand(tooLow);
    assert.equal(refused.status, 400, await refused.clone().text());
    assert.equal((await refused.json()).error, 'TIP_TOO_LOW');
    const a3before = await balance(1n), v3before = await balance(VALIDATOR_NAME);
    await (await mf.getWorker()).scheduled({ cron: '* * * * *' });
    const status = await (await mf.dispatchFetch('https://validator.test/v1/events/' + viaWorker.commitment)).json();
    assert.equal(status.status, 'committed');
    near(await balance(1n), a3before - (5_000n + TIP) * ONE);
    assert.ok(await balance(VALIDATOR_NAME) >= v3before + TIP * ONE, 'the tip reached the validator name');
  } finally { await mf.dispose(); }
  console.log('6b. Cloudflare Worker (local D1 + Cron): took Alice\'s post over HTTP, refused a low tip, sent it, she paid 5,000 + tip');

  // ---- the Indexer
  const profile = {
    chainId: 31337, anchorVersion: 4, anchorFormat: 'bound-v1',
    genesisBlockHash: (await provider.getBlock(0)).hash,
    anchorAddress, anchorDeploymentBlock: anchorDeployment.blockNumber,
    anchorRuntimeCodeHash: keccak256(await provider.getCode(anchorAddress)),
    collections: [{ address: nftAddress, deploymentBlock: nftDeployment.blockNumber,
      runtimeCodeHash: keccak256(await provider.getCode(nftAddress)) }],
    chunkSize: 5, maxBlockCount: 500, confirmations: 0
  };
  const rpc = createRpc(RPC);
  const indexed = await scanNetwork(profile, rpc);
  assert.equal(indexed.anchorAbiVersion, 'AWP-0001-v4-bound-v1');
  assert.deepEqual(indexed.anchors.map((a) => a.admission), Array(5).fill('VALID_PENDING_FINALITY'));
  assert.deepEqual(indexed.posts.map((p) => p.text).sort(),
    ['Alice pays 5,000 testCAW to post', 'Alice sent this herself', 'Alice via the Cloudflare validator']);
  assert.equal(indexed.likes.length, 1);
  assert.equal(indexed.follows.length, 1);
  assert.deepEqual(indexed.anchors.map((a) => a.payment.action), [0, 1, 4, 0, 0]);
  assert.ok(indexed.anchors.slice(0, 3).every((a) => a.validator.endsWith(':' + VALIDATOR_NAME)));
  assert.ok(indexed.anchors[3].validator.endsWith(':1'));
  assert.ok(indexed.anchors[4].validator.endsWith(':' + VALIDATOR_NAME));
  console.log('7. Indexer read 3 posts, 1 like, 1 follow, each with its payment and who sent it');

  const db = openIndexDatabase(':memory:', profile);
  try {
    let result;
    for (let i = 0; i < 200 && result?.status !== 'READY'; i++) result = await syncDatabase(db, { ...profile, maxBlockCount: 3 }, rpc);
    assert.equal(result?.status, 'READY');
    const stored = readDatabaseSnapshot(db);
    assert.deepEqual(stored.anchors, indexed.anchors);
    assert.deepEqual(stored.posts, indexed.posts);
  } finally { db.close(); }
  console.log('8. Persistent database matches the cold replay');

  // ---- the Indexer as a Cloudflare Worker (Miniflare: local D1 + Cron), as on Cloudflare
  const indexerScript = await buildIndexerWorker();
  const indexer = new Miniflare({
    modules: true, scriptPath: indexerScript, modulesRoot: dirname(indexerScript),
    compatibilityDate: '2025-01-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'],
    // Small blob parts, so the split-and-join path is exercised; small steps, so a sync takes several.
    bindings: { PROFILE: { ...profile, chunkSize: 4, maxBlockCount: 12 }, RPC_URL: RPC, ALLOWED_ORIGINS: ORIGIN,
      READ_ORIGINS: 'https://cawgram.test', CRON_SECONDS: '30', BLOB_PART: '700' }
  });
  try {
    const call = (path, init = {}) => indexer.dispatchFetch('https://indexer.test' + path, init);
    const post = (path, body, origin = ORIGIN) => call(path, { method: 'POST',
      headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
    assert.equal((await call('/api/names-v4/snapshot')).status, 503, 'nothing published before the first sync');
    assert.equal((await post('/api/names-v4/sync', {}, null)).status, 403, 'no Origin: refused');
    assert.equal((await post('/api/names-v4/sync', {}, 'https://elsewhere.test')).status, 403, 'other Origin: refused');
    assert.equal((await post('/api/names-v4/sync', {}, 'https://cawgram.test')).status, 403, 'a read-only page: no sync');
    assert.equal((await post('/api/names-v4/chain', { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }, 'https://cawgram.test')).status, 403,
      'a read-only page: no chain reads');
    const preflight = await call('/api/names-v4/sync', { method: 'OPTIONS', headers: { origin: 'https://cawgram.test', 'access-control-request-method': 'POST' } });
    assert.equal(preflight.headers.get('access-control-allow-origin'), null, 'a read-only page: no POST preflight');
    await (await indexer.getWorker()).scheduled({ cron: '* * * * *' }); // the Cron run catches up
    let sync = await post('/api/names-v4/sync', {});
    assert.equal(sync.status, 200, await sync.clone().text());
    assert.equal(sync.headers.get('access-control-allow-origin'), ORIGIN);
    const first = await (await call('/api/names-v4/snapshot')).json();
    const same = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
    for (const key of ['anchors', 'transfers', 'posts', 'likes', 'recaws', 'follows']) same(first[key], indexed[key]);
    assert.equal(first.scannedBlocks, first.asOfBlockNumber - first.scanFrom + 1);
    // Nothing new: the next sync only moves the block it is current at, with the same content.
    await provider.send('evm_mine', []);
    sync = await post('/api/names-v4/sync', {});
    assert.equal(sync.status, 200);
    const second = await (await call('/api/names-v4/snapshot')).json();
    assert.ok(second.asOfBlockNumber > first.asOfBlockNumber);
    for (const key of ['anchors', 'transfers', 'posts', 'likes', 'recaws', 'follows']) same(second[key], first[key]);
    // A new event: Bob posts himself (he names his own name), and the next sync replays it.
    const bobNext = await sign({ ...base, wallet: bob, tokenId: 2n, checkpoint: checkB, sequence: 2n, previous: follow.commitment,
      nonce: 3n, validatorTokenId: 2n, body: { kind: 'post.create', createdAt: checkB.timestamp, text: 'Bob, read by the Cloudflare Indexer', media: [], replyTo: null } });
    await (await anchor.connect(bobTx).publishEvents(nftAddress, 2n,
      [{ auth: bobNext.auth, signature: bobNext.signature, envelope: bobNext.envelope, envelopeSeal: bobNext.envelopeSeal }])).wait();
    sync = await post('/api/names-v4/sync', {});
    assert.equal(sync.status, 200);
    const third = await (await call('/api/names-v4/snapshot')).json();
    assert.ok(third.posts.some((p) => p.text === 'Bob, read by the Cloudflare Indexer'));
    assert.equal(third.anchors.at(-1).admission, 'VALID_PENDING_FINALITY');
    // The PC Indexer reads the same chain to the same answer.
    const pcDb = openIndexDatabase(':memory:', profile);
    try {
      let result;
      for (let i = 0; i < 200 && result?.status !== 'READY'; i++) result = await syncDatabase(pcDb, { ...profile, maxBlockCount: 50 }, rpc);
      const pc = readDatabaseSnapshot(pcDb);
      for (const key of ['anchors', 'transfers', 'posts', 'likes', 'recaws', 'follows']) same(third[key], pc[key]);
    } finally { pcDb.close(); }
    // The screen's other two requests.
    const forCawgram = await call('/api/names-v4/idgram-state', { headers: { origin: 'https://cawgram.test' } });
    assert.equal(forCawgram.headers.get('access-control-allow-origin'), 'https://cawgram.test', 'CAWGRAM may read');
    assert.equal(forCawgram.headers.get('access-control-allow-methods'), 'GET');
    const state = await (await call('/api/names-v4/idgram-state')).json();
    assert.equal(state.mode, 'MAINNET_READ_ONLY');
    assert.equal(state.profile.anchorAddress, anchorAddress);
    assert.equal(state.snapshot.posts.length, third.posts.length);
    assert.equal(typeof state.blockTimes, 'object', 'block times of the ReCAWs (none here)');
    const read = await (await post('/api/names-v4/chain', { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] })).json();
    assert.match(read.result, /^0x[0-9a-f]+$/);
    const refused = await (await post('/api/names-v4/chain', { jsonrpc: '2.0', id: 2, method: 'eth_sendRawTransaction', params: ['0x00'] })).json();
    assert.ok(refused.error, 'only reads are passed on');
    const health = await (await call('/health')).json();
    assert.equal(health.status, 'READY');
    // While a sync is reading (the Cron run every minute), the last snapshot is still given out;
    // after a sync found something wrong (HALTED), nothing is, until a sync publishes again.
    const d1 = await indexer.getD1Database('DB');
    await d1.prepare("UPDATE metadata SET status='SYNCING' WHERE id=1").run();
    assert.equal((await call('/api/names-v4/snapshot')).status, 200, 'served during a sync');
    assert.equal((await call('/api/names-v4/idgram-state')).status, 200);
    await d1.prepare("UPDATE metadata SET status='HALTED' WHERE id=1").run();
    assert.equal((await call('/api/names-v4/snapshot')).status, 503, 'not served when halted');
    assert.equal((await (await call('/api/names-v4/snapshot')).json()).error, 'HALTED');
    sync = await post('/api/names-v4/sync', {});
    assert.equal(sync.status, 200, 'a good sync publishes again');
    assert.equal((await call('/api/names-v4/snapshot')).status, 200);
  } finally { await indexer.dispose(); }
  console.log('9. Cloudflare Indexer (local D1 + Cron): caught up, same answer as the PC Indexer, reused an unchanged replay, read a new post; sync only for listed pages');

  const gasPrice = 5_000_000_000n; // Infinite Drive
  console.log(JSON.stringify({
    result: 'PASS', anchorAddress, batchOf3Gas: String(receipt.gasUsed), singleGas: String(ownReceipt.gasUsed),
    at5gwei: { perEventInBatchOf3: formatEther(receipt.gasUsed * gasPrice / 3n), single: formatEther(ownReceipt.gasUsed * gasPrice) }
  }, null, 2));
}
main().catch((error) => {
  console.error('ANVIL_V4_E2E_FAILURE', error.stack || error.message);
  process.exitCode = 1;
});
