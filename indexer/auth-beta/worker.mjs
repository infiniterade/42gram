// SPDX-License-Identifier: AGPL-3.0-or-later
// Unpublished adapter. It fails closed without both the D1 and rate-limit
// bindings. Deploy only after review of README.md's remaining requirements.
import { BETA_ORIGIN, createIIDABetaAuth } from './auth-core.mjs';
const paths=new Map([['/auth/issue','issue'],['/auth/login','login'],['/auth/authorize','authorize'],['/auth/logout','logout']]);
const clientErrors=new Set(['INVALID_ACCOUNT','INVALID_TOKEN','INVALID_CHALLENGE','EXPIRED_CHALLENGE','INVALID_SIGNATURE',
  'NOT_CURRENT_OWNER','CONTRACT_WALLET_UNSUPPORTED','INVALID_SESSION','REAUTH_REQUIRED','OWNERSHIP_CHANGED']);
const cors={'access-control-allow-origin':BETA_ORIGIN,'access-control-allow-methods':'POST, OPTIONS',
  'access-control-allow-headers':'content-type','access-control-max-age':'600','vary':'Origin',
  'cache-control':'no-store','x-content-type-options':'nosniff'};
const json=(status,value)=>Response.json(value,{status,headers:cors});
async function boundedJson(request){
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))return null;
  if(!request.body)return null;const reader=request.body.getReader();let size=0,chunks=[];
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2048){await reader.cancel();return null;}chunks.push(value);}
  const all=new Uint8Array(size);let offset=0;for(const chunk of chunks){all.set(chunk,offset);offset+=chunk.byteLength;}
  try{const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(all));return data&&typeof data==='object'&&!Array.isArray(data)?data:null;}catch{return null;}
}
export function createBetaHttpHandler({makeAuth=env=>createIIDABetaAuth({db:env.DB})}={}){
  return async function handle(request,env){
    const origin=request.headers.get('origin');if(origin!==BETA_ORIGIN)return new Response(null,{status:403,headers:{'cache-control':'no-store'}});
    const path=new URL(request.url).pathname;
    if(!paths.has(path))return json(404,{error:'NOT_FOUND'});
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
    if(request.method!=='POST')return json(405,{error:'METHOD_NOT_ALLOWED'});
    if(!env?.DB||!env?.AUTH_RATE||typeof env.AUTH_RATE.limit!=='function')return json(503,{error:'SERVICE_UNAVAILABLE'});
    // CF-Connecting-IP must be supplied by the Cloudflare edge. Never log it.
    const ip=request.headers.get('cf-connecting-ip');if(!ip||ip.length>64)return json(503,{error:'SERVICE_UNAVAILABLE'});
    try{const rate=await env.AUTH_RATE.limit({key:ip});if(rate?.success!==true)return json(429,{error:'RATE_LIMITED'});}
    catch{return json(503,{error:'SERVICE_UNAVAILABLE'});}
    const body=await boundedJson(request);if(!body)return json(400,{error:'INVALID_REQUEST'});
    try{
      const auth=makeAuth(env),result=await auth[paths.get(path)]({...body,origin});
      return json(200,result??{ok:true});
    }catch(error){
      const code=clientErrors.has(error?.code)?error.code:'SERVICE_UNAVAILABLE';
      return json(code==='SERVICE_UNAVAILABLE'?503:401,{error:code});
    }
  };
}
export default {fetch:createBetaHttpHandler()};

