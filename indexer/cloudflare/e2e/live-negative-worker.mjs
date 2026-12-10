// SPDX-License-Identifier: AGPL-3.0-or-later
// Manual, read-only integration: actual IIDP and RPCs, disposable non-owner.
// It deploys nothing, sends no transaction and never uses the user's wallet.
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {Miniflare} from 'miniflare';
import {Wallet} from 'ethers';
import {build} from '../../../web/node_modules/esbuild/lib/main.js';
import {BETA_ORIGIN} from '../../auth-beta/auth-core.mjs';
const bundle=await build({entryPoints:[fileURLToPath(new URL('../../auth-beta/worker.mjs',import.meta.url))],bundle:true,
  format:'esm',platform:'browser',target:'es2022',write:false,logLevel:'silent'});
const mf=new Miniflare({modules:true,compatibilityDate:'2025-01-01',cf:false,script:bundle.outputFiles[0].text,
  d1Databases:{DB:'00000000-0000-0000-0000-000000000008'},ratelimits:{AUTH_RATE:{namespace_id:'1002',simple:{limit:10,period:60}}}});
try{
  const db=await mf.getD1Database('DB'),schema=(await readFile(new URL('../../auth-beta/schema.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
  await db.batch(schema.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
  const wallet=Wallet.createRandom();
  async function post(path,data){return mf.dispatchFetch('https://worker.example'+path,{method:'POST',
    headers:{origin:BETA_ORIGIN,'content-type':'application/json','cf-connecting-ip':'203.0.113.1'},body:JSON.stringify(data)});}
  const issue=await post('/auth/issue',{account:wallet.address,tokenId:'8'});if(issue.status!==200)throw Error('CHALLENGE_FAILED');
  const c=await issue.json(),signature=await wallet.signMessage(c.message),response=await post('/auth/login',{nonce:c.nonce,signature});
  const result=await response.json();if(response.status!==401||result.error!=='NOT_CURRENT_OWNER')throw Error('CHECK_FAILED_'+result.error);
  console.log(JSON.stringify({result:'PASS',actualChain:'421018',actualIIDP:'8',nonOwnerRejected:true,
    userWalletUsed:false,transactionSent:false,environment:'LOCAL_WORKERS_EMULATOR',cloudflareFreeTierMeasured:false}));
}finally{await mf.dispose();}

