// SPDX-License-Identifier: AGPL-3.0-or-later
// Experimental core for real IIDP. No HTTP endpoint or deployment is
// provided. Do not use publicly until operational/security review is done.
import { getAddress, verifyMessage } from 'ethers';
import { createIIDPOwnerVerifier, IIDP_BETA_PROFILE, validTokenId } from './iidp-owner.mjs';
export const BETA_ORIGIN='https://iidam-test.dapperpoppy8194.chatgpt.site';
export const LOCAL_PREVIEW_ORIGIN='http://127.0.0.1:8788';
const fail=code=>{const e=new Error(code);e.code=code;throw e;};
const randomHex=length=>Array.from(crypto.getRandomValues(new Uint8Array(length)),x=>x.toString(16).padStart(2,'0')).join('');
async function hashToken(token){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
}
const isSession=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const isNonce=x=>typeof x==='string'&&/^[0-9a-f]{32}$/.test(x);
export function createIIDABetaAuth({db,fetchImpl=fetch,now=Date.now,origin=BETA_ORIGIN}={}){
  if(!db||typeof db.withSession!=='function')fail('PRIMARY_D1_REQUIRED');
  if(![BETA_ORIGIN,LOCAL_PREVIEW_ORIGIN].includes(origin))fail('INVALID_ORIGIN_CONFIG');
  const observer=createIIDPOwnerVerifier({fetchImpl,now});
  const primary=()=>db.withSession('first-primary');
  const clock=()=>{const n=now();if(!Number.isSafeInteger(n)||n<0)fail('INVALID_CLOCK');return n;};
  const checkOrigin=requestOrigin=>{if(requestOrigin!==origin)fail('ORIGIN_MISMATCH');};
  async function issue({origin:requestOrigin,account,tokenId}={}){
    checkOrigin(requestOrigin);try{account=getAddress(account);}catch{fail('INVALID_ACCOUNT');}
    if(!validTokenId(tokenId))fail('INVALID_TOKEN');
    const issued=clock(),expiresAt=issued+120000,nonce=randomHex(16);
    const message=`${new URL(origin).host} wants you to sign in with your Ethereum account:\n${account}\n\n`+
      `Sign in to IIDAM beta with IIDP ${IIDP_BETA_PROFILE.collection} token ${tokenId}. No transaction.\n\n`+
      `URI: ${origin}${origin===LOCAL_PREVIEW_ORIGIN?'/':'/register'}\nVersion: 1\nChain ID: 421018\nNonce: ${nonce}\n`+
      `Issued At: ${new Date(issued).toISOString()}\nExpiration Time: ${new Date(expiresAt).toISOString()}`;
    try{const session=primary();const result=await session.batch([
      session.prepare('DELETE FROM iidam_beta_challenges WHERE rowid IN (SELECT rowid FROM iidam_beta_challenges WHERE expires_at<=? LIMIT 100)').bind(issued),
      session.prepare('DELETE FROM iidam_beta_sessions WHERE rowid IN (SELECT rowid FROM iidam_beta_sessions WHERE expires_at<=? LIMIT 100)').bind(issued),
      session.prepare('INSERT INTO iidam_beta_challenges (nonce,account,token_id,message,expires_at) VALUES (?,?,?,?,?)').bind(nonce,account,tokenId,message,expiresAt)
    ]);if(!Array.isArray(result)||result.length!==3||result.some(x=>!x?.success))fail('AUTH_STORE_UNAVAILABLE');}
    catch(e){if(e.code==='AUTH_STORE_UNAVAILABLE')throw e;fail('AUTH_STORE_UNAVAILABLE');}
    return {nonce,message,expiresAt};
  }
  async function login({origin,nonce,signature}={}){
    checkOrigin(origin);if(!isNonce(nonce))fail('INVALID_CHALLENGE');
    let challenge;
    try{challenge=await primary().prepare('DELETE FROM iidam_beta_challenges WHERE nonce=? RETURNING account,token_id,message,expires_at').bind(nonce).first();}
    catch{fail('AUTH_STORE_UNAVAILABLE');}
    if(!challenge)fail('INVALID_CHALLENGE');
    if(!Number.isSafeInteger(challenge.expires_at)||clock()>=challenge.expires_at)fail('EXPIRED_CHALLENGE');
    if(typeof signature!=='string'||!/^0x[0-9a-f]{130}$/i.test(signature))fail('INVALID_SIGNATURE');
    let signer;try{signer=getAddress(verifyMessage(challenge.message,signature));}catch{fail('INVALID_SIGNATURE');}
    if(signer!==challenge.account)fail('INVALID_SIGNATURE');
    const checked=await observer.check({account:signer,tokenId:challenge.token_id});
    if(clock()>=challenge.expires_at)fail('EXPIRED_CHALLENGE');
    const sessionToken=randomHex(32),tokenHash=await hashToken(sessionToken),expiresAt=clock()+120000;
    try{const result=await primary().prepare(`INSERT INTO iidam_beta_sessions
      (token_hash,account,token_id,block_number,block_hash,expires_at) VALUES (?,?,?,?,?,?)`)
      .bind(tokenHash,signer,challenge.token_id,checked.blockNumber,checked.blockHash,expiresAt).run();
      if(!result.success)fail('AUTH_STORE_UNAVAILABLE');}
    catch(e){if(e.code==='AUTH_STORE_UNAVAILABLE')throw e;fail('AUTH_STORE_UNAVAILABLE');}
    // Secret: the caller must never log or persist this bearer token.
    return {sessionToken,expiresAt,account:signer,tokenId:challenge.token_id,trustLevel:checked.trustLevel,finality:checked.finality};
  }
  async function read(tokenHash){
    try{return await primary().prepare('SELECT account,token_id,block_number,block_hash,expires_at,revoked FROM iidam_beta_sessions WHERE token_hash=?').bind(tokenHash).first();}
    catch{fail('AUTH_STORE_UNAVAILABLE');}
  }
  async function logout({origin,sessionToken}={}){
    checkOrigin(origin);if(!isSession(sessionToken))fail('INVALID_SESSION');
    try{const result=await primary().prepare('UPDATE iidam_beta_sessions SET revoked=1 WHERE token_hash=?').bind(await hashToken(sessionToken)).run();
      if(!result.success)fail('AUTH_STORE_UNAVAILABLE');}
    catch(e){if(e.code==='AUTH_STORE_UNAVAILABLE')throw e;fail('AUTH_STORE_UNAVAILABLE');}
  }
  async function authorize({origin,sessionToken}={}){
    checkOrigin(origin);if(!isSession(sessionToken))fail('INVALID_SESSION');
    const digest=await hashToken(sessionToken),row=await read(digest);
    if(!row||row.revoked!==0||!Number.isSafeInteger(row.expires_at)||clock()>=row.expires_at)fail('INVALID_SESSION');
    let checked;
    try{checked=await observer.check({account:row.account,tokenId:row.token_id,since:{blockNumber:row.block_number,blockHash:row.block_hash}});}
    catch(e){if(['NOT_CURRENT_OWNER','OWNERSHIP_CHANGED','CHECKPOINT_CHANGED','IIDP_CODE_CHANGED','IIDP_IMPLEMENTATION_CHANGED'].includes(e.code))await logout({origin,sessionToken});throw e;}
    const fresh=await read(digest);
    if(!fresh||fresh.revoked!==0||clock()>=fresh.expires_at||JSON.stringify(fresh)!==JSON.stringify(row))fail('INVALID_SESSION');
    return {account:checked.account,tokenId:checked.tokenId,chainId:checked.chainId,
      asOfBlock:checked.blockNumber,trustLevel:checked.trustLevel,finality:checked.finality};
  }
  return {issue,login,authorize,logout};
}

