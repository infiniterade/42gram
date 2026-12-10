// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { Wallet } from 'ethers';
import { createLocalAuthTrial } from '../auth-trial/local-auth.mjs';

const alice=Wallet.createRandom(),bob=Wallet.createRandom();
const collection='0x'+'12'.repeat(20),zero='0x'+'00'.repeat(32),blockHash='0x'+'ab'.repeat(32);
function fixture(){
  const state={owner:alice.address,chain:'0x7a69',proxy:zero,nftCode:'0x6000',walletCode:'0x',changed:false,time:Date.UTC(2026,0,1)};
  const fetchImpl=async(_url,options)=>{
    const request=JSON.parse(options.body);let result;
    switch(request.method){
      case 'eth_chainId': result=state.chain;break;
      case 'eth_getBlockByNumber': result={number:'0x10',hash:state.changed&&request.params[0]!=='latest'?'0x'+'cd'.repeat(32):blockHash};break;
      case 'eth_getStorageAt': result=state.proxy;break;
      case 'eth_getCode': result=request.params[0].toLowerCase()===collection.toLowerCase()?state.nftCode:state.walletCode;break;
      case 'eth_call': if(state.onCall)state.onCall();result='0x'+'0'.repeat(24)+state.owner.slice(2).toLowerCase();break;
      default:throw new Error('unexpected RPC');
    }
    return {ok:true,json:async()=>({jsonrpc:'2.0',id:request.id,result})};
  };
  return {state,auth:createLocalAuthTrial({rpcUrl:'http://127.0.0.1:8545/',collectionAddress:collection,fetchImpl,now:()=>state.time})};
}
async function signed(auth,wallet=alice,tokenId='8'){
  const request=auth.issue({address:wallet.address,tokenId});
  return {nonce:request.nonce,signature:await wallet.signMessage(request.message),message:request.message};
}

test('confirms a signed mock NFT owner and consumes the one-use challenge',async()=>{
  const {auth}=fixture(),proof=await signed(auth);
  assert.match(proof.message,/Chain ID: 31337/);assert.match(proof.message,/token 8/);
  const result=await auth.verify(proof);
  assert.equal(result.mode,'LOCAL_ONLY');assert.equal(result.result,'MOCK_OWNERSHIP_CONFIRMED');
  assert.equal(result.account,alice.address);assert.equal(result.tokenId,'8');
  assert.equal(result.finality,'FINALITY_UNKNOWN');
  await assert.rejects(auth.verify(proof),e=>e.code==='INVALID_CHALLENGE');
});
test('a signature cannot be moved to another token or address',async()=>{
  const {auth}=fixture(),first=await signed(auth),second=auth.issue({address:alice.address,tokenId:'9'});
  await assert.rejects(auth.verify({nonce:second.nonce,signature:first.signature}),e=>e.code==='INVALID_SIGNATURE');
  const third=auth.issue({address:bob.address,tokenId:'8'});
  await assert.rejects(auth.verify({nonce:third.nonce,signature:first.signature}),e=>e.code==='INVALID_SIGNATURE');
});
test('a transfer changes who can prove current mock NFT ownership',async()=>{
  const {auth,state}=fixture();await auth.verify(await signed(auth));state.owner=bob.address;
  await assert.rejects(auth.verify(await signed(auth)),e=>e.code==='NOT_CURRENT_OWNER');
  assert.equal((await auth.verify(await signed(auth,bob))).account,bob.address);
});
test('expired and concurrently reused challenges fail closed',async()=>{
  const {auth,state}=fixture(),expired=await signed(auth);state.time+=120000;
  await assert.rejects(auth.verify(expired),e=>e.code==='EXPIRED_CHALLENGE');
  const proof=await signed(auth);
  const result=await Promise.allSettled([auth.verify(proof),auth.verify(proof)]);
  assert.equal(result.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(result.find(x=>x.status==='rejected').reason.code,'INVALID_CHALLENGE');
});
test('a challenge expiring during the ownership check cannot create a proof',async()=>{
  const {auth,state}=fixture(),signedProof=await signed(auth);
  state.onCall=()=>{state.time+=120000;};
  await assert.rejects(auth.verify(signedProof),e=>e.code==='EXPIRED_CHALLENGE');
});
test('wrong chains, proxies, contract wallets, and changing blocks are rejected',async()=>{
  for(const [change,code] of [
    [{chain:'0x66c9a'},'LOCAL_CHAIN_REQUIRED'],[{proxy:'0x'+'01'.repeat(32)},'UNSUPPORTED_COLLECTION_PROXY'],
    [{walletCode:'0x6000'},'UNSUPPORTED_CONTRACT_WALLET'],[{nftCode:'0x'},'INVALID_COLLECTION'],
    [{changed:true},'LOCAL_BLOCK_CHANGED']
  ]){
    const {auth,state}=fixture();Object.assign(state,change);
    await assert.rejects(auth.verify(await signed(auth)),e=>e.code===code);
  }
});
test('only a literal loopback endpoint and valid token IDs are accepted',()=>{
  for(const rpcUrl of ['https://example.com/','http://localhost:8545/','http://127.0.0.1.evil.test/','http://127.0.0.1:8545/path']){
    assert.throws(()=>createLocalAuthTrial({rpcUrl,collectionAddress:collection}),e=>e.code==='LOCAL_ONLY');
  }
  const {auth}=fixture();
  for(const tokenId of ['-1','01','1.2',(2n**256n).toString()])assert.throws(()=>auth.issue({address:alice.address,tokenId}),e=>e.code==='INVALID_TOKEN');
});

