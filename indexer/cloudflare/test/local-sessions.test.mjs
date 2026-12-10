// SPDX-License-Identifier: AGPL-3.0-or-later
import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { Wallet } from 'ethers';
import { createLocalSessionTrial } from '../../auth-trial/local-sessions.mjs';

const alice=Wallet.createRandom(),bob=Wallet.createRandom(),collection='0x'+'12'.repeat(20),zero='0x'+'00'.repeat(32);
const blockHash=n=>'0x'+BigInt(n).toString(16).padStart(64,'0');
let mf,db;
before(async()=>{
  mf=new Miniflare({modules:true,compatibilityDate:'2025-01-01',cf:false,script:'export default {fetch(){return new Response("LOCAL ONLY")}}',
    d1Databases:{DB:'00000000-0000-0000-0000-000000000005'}});
  db=await mf.getD1Database('DB');
  const schema=(await readFile(new URL('../trial-auth-schema.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
  await db.batch(schema.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
});
after(async()=>{await mf?.dispose();});
beforeEach(async()=>{await db.prepare('DELETE FROM cawdbp_trial_auth_sessions').run();});
function fixture(){
  const state={owner:alice.address,height:16,logs:[],time:Date.UTC(2026,0,1),reorg:false,down:false,onCall:null};
  const fetchImpl=async(_url,options)=>{
    if(state.down)throw new Error('offline');
    const request=JSON.parse(options.body);if(state.onCall)await state.onCall(request.method);
    let result;
    switch(request.method){
      case 'eth_chainId':result='0x7a69';break;
      case 'eth_getBlockByNumber':{
        const n=request.params[0]==='latest'?state.height:Number(BigInt(request.params[0]));
        result={number:'0x'+n.toString(16),hash:state.reorg && n===16?blockHash(999):blockHash(n)};break;
      }
      case 'eth_getStorageAt':result=zero;break;
      case 'eth_getCode':result=request.params[0].toLowerCase()===collection.toLowerCase()?'0x6000':'0x';break;
      case 'eth_call':result='0x'+'0'.repeat(24)+state.owner.slice(2).toLowerCase();break;
      case 'eth_getLogs':result=state.logs;break;
      default:throw new Error('unexpected RPC');
    }
    return {ok:true,json:async()=>({jsonrpc:'2.0',id:request.id,result})};
  };
  const make=(extra={})=>createLocalSessionTrial({db,rpcUrl:'http://127.0.0.1:8545/',collectionAddress:collection,fetchImpl,now:()=>state.time,...extra});
  return {state,make,service:make()};
}
async function proof(service,wallet=alice){const c=service.issue({address:wallet.address,tokenId:'8'});return {nonce:c.nonce,signature:await wallet.signMessage(c.message)};}
async function login(service,wallet=alice){return (await service.login(await proof(service,wallet))).sessionToken;}

test('sessions survive a service restart without storing the bearer token',async()=>{
  const {service,make}=fixture(),token=await login(service);
  const row=await db.prepare('SELECT token_hash FROM cawdbp_trial_auth_sessions').first();
  assert.equal(row.token_hash.length,64);assert.notEqual(row.token_hash,token);
  const view=await make().authorize(token);assert.equal(view.mode,'LOCAL_ONLY');assert.equal(view.account,alice.address);
});
test('one-use challenges cannot start concurrent sessions',async()=>{
  const {service}=fixture(),signed=await proof(service);
  const results=await Promise.allSettled([service.login(signed),service.login(signed)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.find(x=>x.status==='rejected').reason.code,'INVALID_CHALLENGE');
  const row=await db.prepare('SELECT count(*) AS n FROM cawdbp_trial_auth_sessions').first();assert.equal(row.n,1);
});
test('transfer away revokes the old session and lets the new owner sign in',async()=>{
  const {service,state}=fixture(),old=await login(service);state.height++;state.owner=bob.address;state.logs=[{}];
  await assert.rejects(service.authorize(old),e=>e.code==='NOT_CURRENT_OWNER');
  state.owner=alice.address;state.height++;
  await assert.rejects(service.authorize(old),e=>e.code==='INVALID_TRIAL_SESSION');
  state.owner=bob.address;const next=await login(service,bob);
  assert.equal((await service.authorize(next)).account,bob.address);
});
test('an A→B→A transfer invalidates an unused session even if ownership returns',async()=>{
  const {service,state}=fixture(),token=await login(service);
  state.height+=2;state.logs=[{},{}]; // current owner remains Alice
  await assert.rejects(service.authorize(token),e=>e.code==='OWNERSHIP_CHANGED');
  state.logs=[];await assert.rejects(service.authorize(token),e=>e.code==='INVALID_TRIAL_SESSION');
});
test('expired, logged-out, wrong-contract and malformed sessions are refused',async()=>{
  const {service,state,make}=fixture(),token=await login(service);
  await assert.rejects(make({collectionAddress:'0x'+'34'.repeat(20)}).authorize(token),e=>e.code==='INVALID_TRIAL_SESSION');
  await assert.rejects(service.authorize('wrong'),e=>e.code==='INVALID_TRIAL_SESSION');
  await service.logout(token);await assert.rejects(service.authorize(token),e=>e.code==='INVALID_TRIAL_SESSION');
  const later=await login(service);state.time+=300001;
  await assert.rejects(service.authorize(later),e=>e.code==='INVALID_TRIAL_SESSION');
});
test('a logout during an ownership check prevents that authorization',async()=>{
  const {service,state}=fixture(),token=await login(service);
  let release,started;const gate=new Promise(resolve=>{release=resolve;}),entered=new Promise(resolve=>{started=resolve;});
  state.onCall=async method=>{if(method==='eth_call'){started();await gate;}};
  const check=service.authorize(token);await entered;await service.logout(token);release();
  await assert.rejects(check,e=>e.code==='INVALID_TRIAL_SESSION');
});
test('RPC outage and a changed checkpoint do not authorize access',async()=>{
  const {service,state}=fixture(),token=await login(service);state.down=true;
  await assert.rejects(service.authorize(token),e=>e.code==='LOCAL_RPC_UNAVAILABLE');
  state.down=false;state.reorg=true;
  await assert.rejects(service.authorize(token),e=>e.code==='LOCAL_BLOCK_CHANGED');
  state.reorg=false;await assert.rejects(service.authorize(token),e=>e.code==='INVALID_TRIAL_SESSION');
});

