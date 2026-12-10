// SPDX-License-Identifier: AGPL-3.0-or-later
import test, {before,beforeEach,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare} from 'miniflare';
import {Wallet} from 'ethers';
import {createIIDPOwnerVerifier,IIDP_BETA_PROFILE as profile} from '../../auth-beta/iidp-owner.mjs';
import {createIIDABetaAuth,BETA_ORIGIN} from '../../auth-beta/auth-core.mjs';
import {createBetaHttpHandler} from '../../auth-beta/worker.mjs';

const alice=Wallet.createRandom(),bob=Wallet.createRandom(),zero='0x'+'00'.repeat(32);
const hash=n=>'0x'+BigInt(n).toString(16).padStart(64,'0');
let mf,db,proxyCode,implementationCode;
before(async()=>{
  proxyCode=(await readFile(new URL('../../auth-beta/fixtures/proxy.hex',import.meta.url),'utf8')).trim();
  implementationCode=(await readFile(new URL('../../auth-beta/fixtures/implementation.hex',import.meta.url),'utf8')).trim();
  mf=new Miniflare({modules:true,compatibilityDate:'2025-01-01',cf:false,script:'export default {fetch(){return new Response("LOCAL TEST ONLY")}}',
    d1Databases:{DB:'00000000-0000-0000-0000-000000000006'}});
  db=await mf.getD1Database('DB');
  const schema=(await readFile(new URL('../../auth-beta/schema.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
  await db.batch(schema.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
});
after(async()=>{await mf?.dispose();});
beforeEach(async()=>{await db.batch([db.prepare('DELETE FROM iidam_beta_challenges'),db.prepare('DELETE FROM iidam_beta_sessions')]);});

function fixture(){
  const state={owner:alice.address,head:32,time:Date.UTC(2026,0,1),changed:false,logs:[],otherOwner:null,proxy:proxyCode,
    implementation:implementationCode,slot:'0x'+'0'.repeat(24)+profile.implementation.slice(2).toLowerCase(),walletCode:'0x',chain:profile.chainId,down:false,onCall:null,requests:[],blockTime:null,otherHead:null};
  const fetchImpl=async(url,options)=>{
    if(state.down)throw Error('offline');const request=JSON.parse(options.body),other=url.includes('infinitepanda');
    state.requests.push({url,method:request.method});if(state.onCall)await state.onCall(request.method);
    let result;
    switch(request.method){
      case 'eth_blockNumber':result='0x'+(other&&state.otherHead!==null?state.otherHead:state.head).toString(16);break;
      case 'eth_chainId':result=state.chain;break;
      case 'eth_getBlockByNumber':{
        const n=Number(BigInt(request.params[0]));
        result=n===0?{number:'0x0',hash:profile.genesis}:{number:request.params[0],hash:state.changed&&n===32?hash(999):hash(n),timestamp:'0x'+Math.floor((state.blockTime??state.time)/1000).toString(16)};break;
      }
      case 'eth_getStorageAt':result=state.slot;break;
      case 'eth_getCode':{
        const addr=request.params[0].toLowerCase();
        result=addr===profile.collection.toLowerCase()?state.proxy:addr===profile.implementation.toLowerCase()?state.implementation:state.walletCode;break;
      }
      case 'eth_call':result='0x'+'0'.repeat(24)+(other&&state.otherOwner?state.otherOwner:state.owner).slice(2).toLowerCase();break;
      case 'eth_getLogs':result=state.logs;break;
      default:throw Error('unexpected rpc method');
    }
    return {ok:true,json:async()=>({jsonrpc:'2.0',id:request.id,result})};
  };
  const make=()=>createIIDABetaAuth({db,fetchImpl,now:()=>state.time});
  return {state,fetchImpl,make,auth:make()};
}
async function proof(auth,wallet=alice,tokenId='8'){
  const c=await auth.issue({origin:BETA_ORIGIN,account:wallet.address,tokenId});
  return {origin:BETA_ORIGIN,nonce:c.nonce,signature:await wallet.signMessage(c.message)};
}
async function login(auth,wallet=alice){return auth.login(await proof(auth,wallet));}

test('real IIDP profile performs read-only observations with two RPC sources',async()=>{
  const {state,fetchImpl}=fixture(),r=await createIIDPOwnerVerifier({fetchImpl,now:()=>state.time}).check({account:alice.address,tokenId:'8'});
  assert.equal(r.chainId,'421018');assert.equal(r.account,alice.address);assert.equal(r.finality,'FINALITY_UNKNOWN');
  assert.equal(new Set(state.requests.map(x=>x.url)).size,2);
  assert(state.requests.every(x=>['eth_blockNumber','eth_chainId','eth_getBlockByNumber','eth_getCode','eth_getStorageAt','eth_call'].includes(x.method)));
});
test('signed real-IIDP-shaped login persists a hashed short session across service instances',async()=>{
  const {auth,make}=fixture(),session=await login(auth);
  const row=await db.prepare('SELECT token_hash FROM iidam_beta_sessions').first();assert.notEqual(row.token_hash,session.sessionToken);
  const actual=await make().authorize({origin:BETA_ORIGIN,sessionToken:session.sessionToken});
  assert.equal(actual.account,alice.address);assert.equal(actual.tokenId,'8');assert.equal(actual.chainId,'421018');
});
test('two concurrent submissions cannot reuse a persistent challenge',async()=>{
  const {auth}=fixture(),p=await proof(auth),r=await Promise.allSettled([auth.login(p),auth.login(p)]);
  assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal(r.find(x=>x.status==='rejected').reason.code,'INVALID_CHALLENGE');
});
test('a challenge survives service restart but expires and is scoped to origin and token',async()=>{
  const {auth,make,state}=fixture(),p=await proof(auth);
  await assert.rejects(make().login({...p,origin:'https://evil.example'}),e=>e.code==='ORIGIN_MISMATCH');
  assert.equal((await make().login(p)).account,alice.address);
  const expired=await proof(auth);state.time+=120000;
  await assert.rejects(auth.login(expired),e=>e.code==='EXPIRED_CHALLENGE');
  const another=await auth.issue({origin:BETA_ORIGIN,account:alice.address,tokenId:'9'});
  const old=await proof(auth,alice,'8');
  await assert.rejects(auth.login({origin:BETA_ORIGIN,nonce:another.nonce,signature:old.signature}),e=>e.code==='INVALID_SIGNATURE');
});
test('issuing a challenge prunes expired challenges and sessions',async()=>{
  const {auth,state}=fixture();await login(auth);await proof(auth);state.time+=120001;
  await proof(auth);
  const old=await db.prepare('SELECT count(*) AS n FROM iidam_beta_sessions').first();
  const remaining=await db.prepare('SELECT count(*) AS n FROM iidam_beta_challenges').first();
  assert.equal(old.n,0);assert.equal(remaining.n,1);
});
test('ownership transfer revokes the old session; a fresh owner can log in',async()=>{
  const {auth,state}=fixture(),session=await login(auth);state.head++;state.owner=bob.address;state.logs=[{}];
  await assert.rejects(auth.authorize({origin:BETA_ORIGIN,sessionToken:session.sessionToken}),e=>e.code==='NOT_CURRENT_OWNER');
  state.owner=alice.address;
  await assert.rejects(auth.authorize({origin:BETA_ORIGIN,sessionToken:session.sessionToken}),e=>e.code==='INVALID_SESSION');
  state.owner=bob.address;const next=await login(auth,bob);assert.equal(next.account,bob.address);
});
test('an observed A→B→A transfer revokes the prior session',async()=>{
  const {auth,state}=fixture(),session=await login(auth);state.head+=2;state.logs=[{},{}];
  await assert.rejects(auth.authorize({origin:BETA_ORIGIN,sessionToken:session.sessionToken}),e=>e.code==='OWNERSHIP_CHANGED');
  state.logs=[];await assert.rejects(auth.authorize({origin:BETA_ORIGIN,sessionToken:session.sessionToken}),e=>e.code==='INVALID_SESSION');
});
test('refuses mismatched providers, changed proxy, wrong chain and smart-contract wallets',async()=>{
  for(const [changes,code] of [[{otherOwner:bob.address},'RPC_DISAGREEMENT'],[{proxy:'0x6000'},'IIDP_CODE_CHANGED'],
    [{slot:zero},'IIDP_IMPLEMENTATION_CHANGED'],[{chain:'0x7a69'},'NETWORK_MISMATCH'],[{walletCode:'0x6000'},'CONTRACT_WALLET_UNSUPPORTED'],[{down:true},'RPC_UNAVAILABLE']]){
    const {auth,state}=fixture();Object.assign(state,changes);await assert.rejects(auth.login(await proof(auth)),e=>e.code===code);
  }
});
test('a stale head and nodes that are far out of sync are refused',async()=>{
  const a=fixture();a.state.blockTime=a.state.time-120001;
  await assert.rejects(a.auth.login(await proof(a.auth)),e=>e.code==='STALE_CHAIN');
  const b=fixture();b.state.otherHead=b.state.head+21;
  await assert.rejects(b.auth.login(await proof(b.auth)),e=>e.code==='RPC_OUT_OF_SYNC');
});
test('a valid signature from a wallet that does not own the NFT is rejected',async()=>{
  const {auth}=fixture();await assert.rejects(auth.login(await proof(auth,bob)),e=>e.code==='NOT_CURRENT_OWNER');
});
test('expired sessions and changed checkpoints fail closed',async()=>{
  const {auth,state}=fixture(),old=await login(auth);state.time+=120000;
  await assert.rejects(auth.authorize({origin:BETA_ORIGIN,sessionToken:old.sessionToken}),e=>e.code==='INVALID_SESSION');
  const next=await login(auth);state.changed=true;
  await assert.rejects(auth.authorize({origin:BETA_ORIGIN,sessionToken:next.sessionToken}),e=>e.code==='CHECKPOINT_CHANGED');
});
test('logout racing with ownership validation wins',async()=>{
  const {auth,state}=fixture(),session=await login(auth);let release,started;
  const gate=new Promise(resolve=>{release=resolve;}),entered=new Promise(resolve=>{started=resolve;});
  state.onCall=async method=>{if(method==='eth_call'){started();await gate;}};
  const check=auth.authorize({origin:BETA_ORIGIN,sessionToken:session.sessionToken});await entered;
  await auth.logout({origin:BETA_ORIGIN,sessionToken:session.sessionToken});release();
  await assert.rejects(check,e=>e.code==='INVALID_SESSION');
});
test('HTTP adapter enforces origin, rate binding, bounded JSON and no-store responses',async()=>{
  const {auth}=fixture(),handler=createBetaHttpHandler({makeAuth:()=>auth}),env={DB:db,AUTH_RATE:{limit:async()=>({success:true})}};
  const req=(path,body,options={})=>new Request('https://example-worker.invalid'+path,{method:'POST',
    headers:{origin:BETA_ORIGIN,'content-type':'application/json','cf-connecting-ip':'203.0.113.1',...options.headers},body:typeof body==='string'?body:JSON.stringify(body)});
  assert.equal((await handler(req('/auth/issue',{account:alice.address,tokenId:'8'},{headers:{origin:'https://evil.example'}}),env)).status,403);
  assert.equal((await handler(req('/auth/issue',{}),{DB:db})).status,503);
  assert.equal((await handler(req('/auth/issue',{}),{DB:db,AUTH_RATE:{limit:async()=>({success:false})}})).status,429);
  assert.equal((await handler(req('/auth/issue','x'.repeat(2049)),env)).status,400);
  assert.equal((await handler(req('/auth/issue',{}, {headers:{'content-type':'text/plain'}}),env)).status,400);
  const response=await handler(req('/auth/issue',{account:alice.address,tokenId:'8',origin:'https://evil.example'}),env);
  assert.equal(response.status,200);assert.equal(response.headers.get('access-control-allow-origin'),BETA_ORIGIN);
  assert.equal(response.headers.get('cache-control'),'no-store');
});
test('HTTP login uses signed real-IIDP-shaped proof and rechecks each authorization',async()=>{
  const {auth,state}=fixture(),handler=createBetaHttpHandler({makeAuth:()=>auth}),env={DB:db,AUTH_RATE:{limit:async()=>({success:true})}};
  async function post(path,data){return handler(new Request('https://example-worker.invalid'+path,{method:'POST',
    headers:{origin:BETA_ORIGIN,'content-type':'application/json','cf-connecting-ip':'203.0.113.1'},body:JSON.stringify(data)}),env);}
  const issued=await (await post('/auth/issue',{account:alice.address,tokenId:'8'})).json();
  const signed=await alice.signMessage(issued.message),loginResponse=await post('/auth/login',{nonce:issued.nonce,signature:signed});
  assert.equal(loginResponse.status,200);const {sessionToken}=await loginResponse.json();
  assert.equal((await post('/auth/authorize',{sessionToken})).status,200);
  state.owner=bob.address;state.head++;state.logs=[{}];
  const rejected=await post('/auth/authorize',{sessionToken});assert.equal(rejected.status,401);assert.equal((await rejected.json()).error,'NOT_CURRENT_OWNER');
});

