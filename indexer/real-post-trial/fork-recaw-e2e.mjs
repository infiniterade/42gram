// SPDX-License-Identifier: AGPL-3.0-or-later
// NEVER points at a remote send endpoint: strictly requires local Anvil before
// constructing any signer. Impersonation and all transactions stay in the fork.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Contract, JsonRpcProvider, Wallet, NonceManager, keccak256 } from 'ethers';
import { backupDatabase } from '../src/backup.mjs';
import { openIndexDatabase, readDatabaseSnapshot } from '../src/database.mjs';
import { createRpc } from '../src/node.mjs';
import { syncDatabase } from '../src/persistent-sync.mjs';
import { createBody, deriveWriteContext } from '../../web/src/protocol.mjs';
import { signTrialEvent, TRIAL_NFT, TRIAL_ANCHOR } from '../../web/src/mainnet-trial-signature.mjs';
import { summarizeSocial, buildTimeline } from '../../web/src/social.mjs';

const URL = 'http://127.0.0.1:18545';
const FORK_BLOCK = 4366224;
const OWNER = '0x2493c525577701eA4833dE6D08d7e86405B54200';
const p = new JsonRpcProvider(URL, 421018, { staticNetwork:true, cacheTimeout:-1 });
const rpc = createRpc(URL);
const profile = JSON.parse(await readFile(new globalThis.URL('./mainnet-readonly-data/profile.json',import.meta.url),'utf8'));
const same = (a,b) => String(a).toLowerCase() === String(b).toLowerCase();
const assertSafe = async () => {
  assert.match(await p.send('web3_clientVersion',[]),/^anvil\//i);
  assert.equal(BigInt(await p.send('eth_chainId',[])),421018n);
  const genesis=await p.send('eth_getBlockByNumber',['0x0',false]);
  assert(same(genesis.hash,profile.genesisBlockHash));
  assert.equal(Number(BigInt(await p.send('eth_blockNumber',[]))),FORK_BLOCK);
  assert(same(keccak256(await p.getCode(TRIAL_NFT)),profile.collections[0].runtimeCodeHash));
  assert(same(keccak256(await p.getCode(TRIAL_ANCHOR)),profile.anchorRuntimeCodeHash));
};
await assertSafe();
const dest = new globalThis.URL('./fork-only-data/',import.meta.url);
await mkdir(dest,{recursive:true});
const source = new DatabaseSync(fileURLToPath(new globalThis.URL('./mainnet-readonly-data/observation.sqlite',import.meta.url)),{readOnly:true});
const path = fileURLToPath(new globalThis.URL('./observation.sqlite',dest));
try { backupDatabase(source,profile,path); } finally { source.close(); }
const db = openIndexDatabase(path,profile);
try {
  let snapshot = readDatabaseSnapshot(db);
  assert.equal(snapshot.asOfBlockNumber,FORK_BLOCK,'Fork must start at the copied snapshot block');
  const wallet=Wallet.fromPhrase('test test test test test test test test test test test junk').connect(p);
  const txWallet=new NonceManager(wallet);
  const nft = new Contract(TRIAL_NFT,['function ownerOf(uint256) view returns(address)','function transferFrom(address,address,uint256)'],p);
  assert(same(await nft.ownerOf(2),OWNER));
  await p.send('anvil_setBalance',[OWNER,'0x56BC75E2D63100000']);
  await p.send('anvil_impersonateAccount',[OWNER]);
  const owner = await p.getSigner(OWNER);
  const moved = await nft.connect(owner).transferFrom(OWNER,wallet.address,2n,{gasLimit:500000});
  assert.equal((await moved.wait()).status,1);
  assert.equal((await syncDatabase(db,profile,rpc)).status,'READY');
  snapshot = readDatabaseSnapshot(db);
  const target = snapshot.posts.find(x => x.text === 'Hello, world' && !x.deleted)?.postId;
  assert(target);
  const anchor = new Contract(TRIAL_ANCHOR,['function nextCommitIndex(address,uint256) view returns(uint64)','function publishEvent(address,uint256,uint64,bytes32,bytes)'],txWallet);
  for (const kind of ['post.recaw','post.unrecaw']) {
    const head=Number(BigInt(await p.send('eth_blockNumber',[])));
    assert.equal(snapshot.asOfBlockNumber,head);
    const block=await p.getBlock(head);
    const ctx=deriveWriteContext({snapshot,chainId:421018,nftContract:TRIAL_NFT,tokenId:2n,owner:wallet.address,chainHead:head});
    const body=createBody(kind,{target,createdAt:block.timestamp});
    const signed=await signTrialEvent({signer:wallet,owner:wallet.address,token:2n,ctx,block,body,nonce:randomBytes(32)});
    const index=await anchor.nextCommitIndex(TRIAL_NFT,2n);
    assert.equal(index,BigInt(snapshot.anchors.filter(x=>same(x.accountRef,ctx.accountRef)).length));
    const tx=await anchor.publishEvent(TRIAL_NFT,2n,index,signed.commitment,signed.bytes,{gasLimit:1000000});
    assert.equal((await tx.wait()).status,1);
    assert.equal((await syncDatabase(db,profile,rpc)).status,'READY');
    snapshot=readDatabaseSnapshot(db);
    assert.equal(snapshot.anchors.find(x=>same(x.eventCommitment,signed.commitment))?.admission,'VALID_PENDING_FINALITY');
    const expected=kind === 'post.recaw' ? 1 : 0;
    const idgram=summarizeSocial(snapshot).recaws(target), cawgram=summarizeSocial(snapshot).recaws(target);
    assert.equal(idgram,expected); assert.equal(cawgram,expected);
    assert.equal(buildTimeline(snapshot).filter(x=>x.type==='recaw'&&same(x.post.postId,target)).length,expected);
    console.log(JSON.stringify({action:kind,result:'PASS_LOCAL_FORK_ONLY',sharedRecawCount:idgram,block:snapshot.asOfBlockNumber}));
  }
} finally { db.close(); p.destroy(); }
