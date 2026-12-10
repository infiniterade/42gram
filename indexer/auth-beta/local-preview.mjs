// SPDX-License-Identifier: AGPL-3.0-or-later
// LOCAL PREVIEW ONLY. No deployment, no public listener, no persistence.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { createIIDABetaAuth, LOCAL_PREVIEW_ORIGIN } from './auth-core.mjs';

const db=new DatabaseSync(':memory:');
db.exec(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
// Minimal D1-style adapter for the disposable in-memory SQLite preview only.
const binding={withSession(){return {
  prepare(sql){return {bind(...values){return {
    runSync(){db.prepare(sql).run(...values);return {success:true};},
    async run(){return this.runSync();},async first(){return db.prepare(sql).get(...values)||null;}
  };}};},
  async batch(statements){db.exec('BEGIN IMMEDIATE');try{const results=statements.map(s=>s.runSync());db.exec('COMMIT');return results;}catch(error){db.exec('ROLLBACK');throw error;}}
};}};
const auth=createIIDABetaAuth({db:binding,origin:LOCAL_PREVIEW_ORIGIN});
const assets=new Map([
  ['/',['text/html; charset=utf-8',await readFile(new URL('./preview/index.html',import.meta.url))]],
  ['/app.mjs',['text/javascript; charset=utf-8',await readFile(new URL('./preview/app.mjs',import.meta.url))]],
  ['/style.css',['text/css; charset=utf-8',await readFile(new URL('./preview/style.css',import.meta.url))]]
]);
const handlers=new Map([['/auth/issue',auth.issue],['/auth/login',auth.login],['/auth/authorize',auth.authorize],['/auth/logout',auth.logout]]);
const headers={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',
  'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"};
function reply(res,status,body,type='application/json; charset=utf-8'){
  res.writeHead(status,{...headers,'content-type':type});res.end(type.startsWith('application/json')?JSON.stringify(body):body);
}
const server=createServer(async(req,res)=>{
  try{
    if(req.headers.host!=='127.0.0.1:8788')return reply(res,403,{error:'FORBIDDEN'});
    const path=new URL(req.url,LOCAL_PREVIEW_ORIGIN).pathname;
    if(req.method==='GET'&&assets.has(path)){const [type,body]=assets.get(path);return reply(res,200,body,type);}
    if(req.method!=='POST'||!handlers.has(path))return reply(res,404,{error:'NOT_FOUND'});
    if(req.headers.origin!==LOCAL_PREVIEW_ORIGIN||!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))return reply(res,403,{error:'FORBIDDEN'});
    let size=0,parts=[];for await(const chunk of req){size+=chunk.length;if(size>2048)return reply(res,413,{error:'REQUEST_TOO_LARGE'});parts.push(chunk);}
    let input;try{input=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{return reply(res,400,{error:'INVALID_REQUEST'});}
    if(!input||typeof input!=='object'||Array.isArray(input))return reply(res,400,{error:'INVALID_REQUEST'});
    // The browser's exact origin is supplied by the HTTP layer, not its JSON.
    const result=await handlers.get(path)({...input,origin:req.headers.origin});
    return reply(res,200,result??{ok:true});
  }catch(error){
    const known=new Set(['INVALID_ACCOUNT','INVALID_TOKEN','INVALID_CHALLENGE','EXPIRED_CHALLENGE','INVALID_SIGNATURE','NOT_CURRENT_OWNER',
      'RPC_UNAVAILABLE','RPC_DISAGREEMENT','RPC_OUT_OF_SYNC','STALE_CHAIN','NETWORK_MISMATCH','IIDP_CODE_CHANGED',
      'IIDP_IMPLEMENTATION_CHANGED','CONTRACT_WALLET_UNSUPPORTED','OWNER_UNAVAILABLE','CHECKPOINT_CHANGED','OWNERSHIP_CHANGED',
      'INVALID_SESSION','REAUTH_REQUIRED','AUTH_STORE_UNAVAILABLE','ORIGIN_MISMATCH']);
    return reply(res,400,{error:known.has(error?.code)?error.code:'UNAVAILABLE'});
  }
});
server.requestTimeout=15000;server.headersTimeout=10000;
server.listen(8788,'127.0.0.1',()=>console.log('LOCAL REAL IIDP LOGIN PREVIEW: http://127.0.0.1:8788/ — no transactions, memory only.'));

