// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Miniflare} from 'miniflare';
import {Wallet} from 'ethers';
import {build} from '../../../web/node_modules/esbuild/lib/main.js';
import {BETA_ORIGIN} from '../../auth-beta/auth-core.mjs';
import {IIDP_BETA_PROFILE as profile} from '../../auth-beta/iidp-owner.mjs';

test('bundled Worker verifies a signed IIDP-shaped login using D1 and rate limiter',async()=>{
  const wallet=Wallet.createRandom(),proxy=(await readFile(new URL('../../auth-beta/fixtures/proxy.hex',import.meta.url),'utf8')).trim();
  const impl=(await readFile(new URL('../../auth-beta/fixtures/implementation.hex',import.meta.url),'utf8')).trim();
  const bundle=await build({entryPoints:[fileURLToPath(new URL('../../auth-beta/worker.mjs',import.meta.url))],bundle:true,
    format:'esm',platform:'browser',target:'es2022',write:false,logLevel:'silent'});
  const rpc=async request=>{
    const req=await request.json(),n='0x20',hash='0x'+'1'.repeat(64),timestamp='0x'+Math.floor(Date.now()/1000).toString(16);let result;
    switch(req.method){
      case 'eth_blockNumber':result=n;break;
      case 'eth_chainId':result=profile.chainId;break;
      case 'eth_getBlockByNumber':result=req.params[0]==='0x0'?{number:'0x0',hash:profile.genesis}:{number:n,hash,timestamp};break;
      case 'eth_getStorageAt':result='0x'+'0'.repeat(24)+profile.implementation.slice(2).toLowerCase();break;
      case 'eth_getCode':result=req.params[0].toLowerCase()===profile.collection.toLowerCase()?proxy:
        req.params[0].toLowerCase()===profile.implementation.toLowerCase()?impl:'0x';break;
      case 'eth_call':result='0x'+'0'.repeat(24)+wallet.address.slice(2).toLowerCase();break;
      case 'eth_getLogs':result=[];break;
      default:throw Error('unexpected RPC');
    }
    return Response.json({jsonrpc:'2.0',id:req.id,result});
  };
  const mf=new Miniflare({modules:true,compatibilityDate:'2025-01-01',cf:false,script:bundle.outputFiles[0].text,
    d1Databases:{DB:'00000000-0000-0000-0000-000000000007'},ratelimits:{AUTH_RATE:{namespace_id:'1001',simple:{limit:10,period:60}}},outboundService:rpc});
  try{
    const db=await mf.getD1Database('DB'),schema=(await readFile(new URL('../../auth-beta/schema.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
    await db.batch(schema.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
    async function post(path,data){return mf.dispatchFetch('https://worker.example'+path,{method:'POST',
      headers:{origin:BETA_ORIGIN,'content-type':'application/json','cf-connecting-ip':'203.0.113.1'},body:JSON.stringify(data)});}
    const start=await post('/auth/issue',{account:wallet.address,tokenId:'8'});assert.equal(start.status,200);
    const challenge=await start.json(),signature=await wallet.signMessage(challenge.message);
    const login=await post('/auth/login',{nonce:challenge.nonce,signature});assert.equal(login.status,200);
    const {sessionToken}=await login.json(),check=await post('/auth/authorize',{sessionToken});assert.equal(check.status,200);
    assert.equal((await check.json()).account,wallet.address);
    assert.equal((await post('/auth/logout',{sessionToken})).status,200);
    assert.equal((await post('/auth/authorize',{sessionToken})).status,401);
    for(let i=0;i<5;i++)assert.equal((await post('/auth/issue',{account:wallet.address,tokenId:'8'})).status,200);
    assert.equal((await post('/auth/issue',{account:wallet.address,tokenId:'8'})).status,429);
  }finally{await mf.dispose();}
});

