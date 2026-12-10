// SPDX-License-Identifier: AGPL-3.0-or-later
/** Real Anvil transaction integration of the exact browser signing SDK. */
import assert from 'node:assert/strict';
import { HDNodeWallet, JsonRpcProvider, NonceManager, Contract } from 'ethers';
import { readFile, mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRpc } from '../src/node.mjs';
import { openIndexDatabase, readDatabaseSnapshot, profileFingerprint } from '../src/database.mjs';
import { makeDatabaseApiHandler } from '../src/database-api.mjs';
import { syncDatabase } from '../src/persistent-sync.mjs';
import { createLocalAuthTrial } from '../auth-trial/local-auth.mjs';
import { createLocalSessionTrial } from '../auth-trial/local-sessions.mjs';
import {
  createBody, deriveWriteContext, signEnvelope
} from '../../web/src/protocol.mjs';

const RPC = 'http://127.0.0.1:8545';
const API = 'http://127.0.0.1:8787/v1/local/state';
// Token #8 is a freshly minted TEST NFT on disposable Anvil, not real IIDP #8.
const TEST_TOKEN_ID = '8';
// No 250 ms request cache: back-to-back transactions from one account need fresh nonces.
const provider = new JsonRpcProvider(RPC, 31337, { staticNetwork: true, cacheTimeout: -1 });
const wallet = HDNodeWallet.fromPhrase(
  'test test test test test test test test test test test junk',
  undefined, "m/44'/60'/0'/0/0"
).connect(provider);
const signer = new NonceManager(wallet);
const anchorABI = [
  'function publishEvent(address nftContract,uint256 tokenId,uint64 expectedCommitIndex,bytes32 eventCommitment,bytes envelopeBytes)',
  'function nextCommitIndex(address nftContract,uint256 tokenId) view returns(uint64)'
];
async function state() {
  const response = await fetch(API);
  assert.equal(response.status, 200, 'Local Indexer HTTP endpoint should be available');
  const result = await response.json();
  assert.equal(result.mode, 'LOCAL_ONLY');
  return result;
}
async function send(kind, target, text, { session, sessions, signingWallet = wallet, txSigner = signer, tokenId = TEST_TOKEN_ID } = {}) {
  // Harness-only gate: there is no public login/posting endpoint here.
  if (sessions) {
    const checked = await sessions.authorize(session);
    assert.equal(checked.account.toLowerCase(), signingWallet.address.toLowerCase());
    assert.equal(checked.tokenId, tokenId);
  }
  const data = await state();
  const { chainId, nftContract, anchorAddress } = data.profile;
  const testTokenId = tokenId;
  assert.equal(chainId, 31337);
  const snapshot = data.snapshot;
  const latest = Number(BigInt(await provider.send('eth_blockNumber', [])));
  assert.equal(latest, snapshot.asOfBlockNumber);
  const checkpoint = await provider.getBlock(snapshot.asOfBlockNumber);
  assert.equal(checkpoint.hash.toLowerCase(), snapshot.asOfBlockHash.toLowerCase());
  const ctx = deriveWriteContext({
    snapshot, chainId, nftContract, tokenId: testTokenId,
    owner: signingWallet.address, chainHead: latest
  });
  const nonce = new Uint8Array(32).fill(Number(ctx.sequence) + 1);
  const body = createBody(kind, { text, target, createdAt: checkpoint.timestamp });
  const signed = await signEnvelope({
    signer: signingWallet, chainId, nftContract, tokenId: BigInt(testTokenId),
    anchorAddress, owner: signingWallet.address, revision: ctx.revision,
    sequence: ctx.sequence, previousEventDigest: ctx.previousEventDigest,
    ownershipBlock: snapshot.asOfBlockNumber, ownershipBlockHash: checkpoint.hash,
    blockTimestamp: checkpoint.timestamp, body, nonceBytes: nonce
  });
  const anchor = new Contract(anchorAddress, anchorABI, txSigner);
  const index = await anchor.nextCommitIndex(nftContract, BigInt(testTokenId));
  const receipt = await (await anchor.publishEvent(
    nftContract, BigInt(testTokenId), index, signed.commitment, signed.envelopeBytes
  )).wait();
  assert.equal(receipt.status, 1);
  const indexed = (await state()).snapshot;
  const entry = indexed.anchors.find((e) => e.eventCommitment === signed.commitment);
  assert.equal(entry?.admission, 'VALID_PENDING_FINALITY',
    'Real Anvil Anchor event should pass independent Indexer verification');
  return { signed, indexed };
}
async function main() {
  assert.equal((await provider.getNetwork()).chainId, 31337n);
  const initial = await state();
  assert.equal(initial.snapshot.anchors.length, 0);
  assert.equal(initial.snapshot.transfers.length, 1);
  const mock = new Contract(initial.profile.nftContract, ['function mint(address,uint256)'], signer);
  assert.equal((await (await mock.mint(wallet.address, BigInt(TEST_TOKEN_ID))).wait()).status, 1);
  const profile = JSON.parse(await readFile(new URL('../dev/network-profile.json', import.meta.url), 'utf8'));
  assert.equal(profile.chainId, 31337);
  assert.equal(profile.collections[0].address.toLowerCase(), initial.profile.nftContract.toLowerCase());
  const dir = await mkdtemp(join(tmpdir(), 'cawdbp-ui-persistent-'));
  const dbPath = join(dir, 'test.sqlite');
  let db, server, d1Trial, sessions, aliceSession;
  try {
    async function startMockSession(testWallet) {
      const challenge=sessions.issue({address:testWallet.address,tokenId:TEST_TOKEN_ID});
      return (await sessions.login({nonce:challenge.nonce,signature:await testWallet.signMessage(challenge.message)})).sessionToken;
    }
    if (process.env.CAWDBP_TEST_D1 === '1') {
      const { createLocalTrialBridge } = await import('../cloudflare/e2e/local-indexer-d1.mjs');
      d1Trial = await createLocalTrialBridge();
      sessions=createLocalSessionTrial({db:d1Trial.sessionDatabase,rpcUrl:RPC,collectionAddress:profile.collections[0].address});
      aliceSession=await startMockSession(wallet);
      assert.equal((await sessions.authorize(aliceSession)).account,wallet.address);
    }
    const first = await send('post.create', null, 'CAWDBP UI signing SDK says hello ✨', {sessions,session:aliceSession});
    assert.equal(first.indexed.posts[0].deleted, false);
    assert.equal(first.indexed.posts[0].text, 'CAWDBP UI signing SDK says hello ✨');
    db = openIndexDatabase(dbPath, profile);
    assert.equal((await syncDatabase(db, profile, createRpc(RPC))).status, 'READY');
    db.close(); db = undefined; db = openIndexDatabase(dbPath, profile);
    assert.equal(readDatabaseSnapshot(db).posts[0].text, 'CAWDBP UI signing SDK says hello ✨');
    const fingerprint = profileFingerprint(profile);
    const accountRef = readDatabaseSnapshot(db).posts[0].accountRef;
    if (d1Trial) {
      await d1Trial.importIndexedSnapshot(readDatabaseSnapshot(db),fingerprint,1);
      const result=await d1Trial.readAccount(fingerprint,accountRef);
      assert.equal(result.mode,'SIMULATED');
      assert.equal(result.records[0].postId,first.signed.commitment);
      assert.equal(result.records[0].text,'CAWDBP UI signing SDK says hello ✨');
    }
    server = createServer(makeDatabaseApiHandler(db));
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const accountUrl = `http://127.0.0.1:${server.address().port}/v1/accounts/31337/${profile.collections[0].address}/${TEST_TOKEN_ID}/posts`;
    async function persistedPosts() {
      const response = await fetch(accountUrl);
      assert.equal(response.status, 200);
      return (await response.json()).records;
    }
    assert.equal((await persistedPosts())[0].postId, first.signed.commitment);
    assert.equal((await persistedPosts())[0].text, 'CAWDBP UI signing SDK says hello ✨');
    const second = await send('post.update', first.signed.commitment, 'NFT account edited', {sessions,session:aliceSession});
    assert.equal(second.indexed.posts[0].text, 'NFT account edited');
    assert.equal((await syncDatabase(db, profile, createRpc(RPC))).status, 'READY');
    assert.equal((await persistedPosts())[0].text, 'NFT account edited');
    if (d1Trial) {
      await d1Trial.importIndexedSnapshot(readDatabaseSnapshot(db),fingerprint,2);
      assert.equal((await d1Trial.readAccount(fingerprint,accountRef)).records[0].text,'NFT account edited');
    }
    const third = await send('post.delete', first.signed.commitment, '', {sessions,session:aliceSession});
    assert.equal(third.indexed.posts[0].deleted, true);
    assert.equal(third.indexed.posts[0].postId, first.signed.commitment);
    assert.equal(third.indexed.anchors.length, 3);
    assert.deepEqual(third.indexed.anchors.map((e) => e.sequence), ['0', '1', '2']);
    assert.equal((await syncDatabase(db, profile, createRpc(RPC))).status, 'READY');
    assert.deepEqual(await persistedPosts(), []);
    if (d1Trial) {
      await d1Trial.importIndexedSnapshot(readDatabaseSnapshot(db),fingerprint,3);
      assert.deepEqual((await d1Trial.readAccount(fingerprint,accountRef)).records,[]);
    }
    // Authenticate only against the disposable mock contract and dev keys.
    // The proof creates no session and performs no action on an external chain.
    const auth=createLocalAuthTrial({rpcUrl:RPC,collectionAddress:profile.collections[0].address});
    async function localProof(testWallet) {
      const challenge=auth.issue({address:testWallet.address,tokenId:TEST_TOKEN_ID});
      return {nonce:challenge.nonce,signature:await testWallet.signMessage(challenge.message)};
    }
    assert.equal((await auth.verify(await localProof(wallet))).result,'MOCK_OWNERSHIP_CONFIRMED');
    const receiver=HDNodeWallet.fromPhrase('test test test test test test test test test test test junk',undefined,"m/44'/60'/0'/0/1").connect(provider);
    const transferable=new Contract(initial.profile.nftContract,['function transferFrom(address,address,uint256)'],signer);
    assert.equal((await (await transferable.transferFrom(wallet.address,receiver.address,BigInt(TEST_TOKEN_ID))).wait()).status,1);
    await assert.rejects(auth.verify(await localProof(wallet)),error=>error.code==='NOT_CURRENT_OWNER');
    assert.equal((await auth.verify(await localProof(receiver))).account,receiver.address);
    if(sessions){
      await assert.rejects(send('post.create', null, 'must not be sent', {sessions,session:aliceSession}),error=>error.code==='NOT_CURRENT_OWNER');
      const receiverSession=await startMockSession(receiver);
      assert.equal((await sessions.authorize(receiverSession)).account,receiver.address);
      const fourth=await send('post.create', null, 'New owner test post',
        {sessions,session:receiverSession,signingWallet:receiver,txSigner:new NonceManager(receiver)});
      assert.equal(fourth.indexed.posts.find(p=>p.postId===fourth.signed.commitment)?.text,'New owner test post');
      assert.equal((await syncDatabase(db, profile, createRpc(RPC))).status, 'READY');
      await d1Trial.importIndexedSnapshot(readDatabaseSnapshot(db),fingerprint,4);
      assert.deepEqual((await d1Trial.readAccount(fingerprint,accountRef)).records.map(p=>p.text),['New owner test post']);
      // Transfer B→A→B without using B's session between transfers.
      assert.equal((await (await transferable.connect(receiver).transferFrom(receiver.address,wallet.address,BigInt(TEST_TOKEN_ID))).wait()).status,1);
      assert.equal((await (await transferable.transferFrom(wallet.address,receiver.address,BigInt(TEST_TOKEN_ID))).wait()).status,1);
      await assert.rejects(sessions.authorize(receiverSession),error=>error.code==='OWNERSHIP_CHANGED');
      await assert.rejects(sessions.authorize(receiverSession),error=>error.code==='INVALID_TRIAL_SESSION');
    }
    // caw.is social actions between two mock NFT accounts: #123 (deploy-local,
    // dev account 0) likes, reCAWs and follows a post of #8 (now dev account 1).
    const receiverSigner = new NonceManager(receiver);
    const target = await send('post.create', null, 'Social target post',
      { signingWallet: receiver, txSigner: receiverSigner });
    const postId = target.signed.commitment;
    const ref = (token) => 'cawdbp:eip155:31337:' + profile.collections[0].address.toLowerCase() + ':' + token;
    const liker = { tokenId: '123' };
    await send('post.like', postId, '', liker);
    await send('post.recaw', postId, '', liker);
    const followed = await send('account.follow', ref(TEST_TOKEN_ID), '', liker);
    assert.deepEqual(followed.indexed.likes.map((x) => [x.accountRef, x.postId]), [[ref(123), postId]]);
    assert.deepEqual(followed.indexed.recaws.map((x) => [x.accountRef, x.postId]), [[ref(123), postId]]);
    assert.deepEqual(followed.indexed.follows.map((x) => [x.accountRef, x.target]), [[ref(123), ref(TEST_TOKEN_ID)]]);
    assert.equal((await syncDatabase(db, profile, createRpc(RPC))).status, 'READY');
    assert.deepEqual(readDatabaseSnapshot(db).follows.map((x) => x.target), [ref(TEST_TOKEN_ID)]);
    await send('post.unlike', postId, '', liker);
    const unfollowed = await send('account.unfollow', ref(TEST_TOKEN_ID), '', liker);
    assert.deepEqual([unfollowed.indexed.likes, unfollowed.indexed.follows], [[], []]);
    assert.equal(unfollowed.indexed.recaws.length, 1);
    const unrecawed = await send('post.unrecaw', postId, '', liker);
    assert.deepEqual(unrecawed.indexed.recaws, []);
    assert.deepEqual(unrecawed.indexed.anchors.filter((a) => a.accountRef === ref(123)).map((a) => a.kind),
      ['post.like', 'post.recaw', 'account.follow', 'post.unlike', 'account.unfollow', 'post.unrecaw']);
    console.log(JSON.stringify({
      result: 'PASS', mode: 'LOCAL_ONLY', chainId: 31337, nft: 'MOCK_IIDP', tokenId: TEST_TOKEN_ID,
      scenario: 'browser signing SDK -> Anvil Anchor -> SQLite index -> restart -> NFT account API',
      initialOwnerEvents: 3, newOwnerEvents: sessions ? 1 : 0,
      createdAndEditedAndDeleted: true, persistedAcrossRestart: true,
      simulatedD1Included: Boolean(d1Trial),
      localOwnershipProofAndTransferChecked: true,
      localSessionRevocationChecked: Boolean(sessions),
      loginBeforePostingAndNewOwnerPostChecked: Boolean(sessions),
      socialActionsChecked: true,
      finality: third.indexed.finality, trustLevel: third.indexed.trustLevel
    }, null, 2));
  } finally {
    await d1Trial?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) await rm(dbPath + suffix, { force: true });
    await rmdir(dir);
  }
}
main().catch((error) => {
  console.error('LOCAL_UI_E2E_FAILURE', error.stack || String(error));
  process.exitCode = 1;
});
