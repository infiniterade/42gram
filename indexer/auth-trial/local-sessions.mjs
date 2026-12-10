// SPDX-License-Identifier: AGPL-3.0-or-later
// Local-only test harness. This is not a web session implementation.
import { createHash, randomBytes } from 'node:crypto';
import { getAddress } from 'ethers';
import { createLocalAuthTrial } from './local-auth.mjs';

const fail=code=>{const error=new Error(code);error.code=code;throw error;};
const hashToken=token=>createHash('sha256').update(token,'utf8').digest('hex');
const validToken=token=>typeof token==='string' && /^[0-9a-f]{64}$/.test(token);

export function createLocalSessionTrial({db,rpcUrl,collectionAddress,fetchImpl=fetch,now=Date.now}={}){
  if(!db || typeof db.prepare!=='function')fail('TRIAL_DATABASE_REQUIRED');
  const auth=createLocalAuthTrial({rpcUrl,collectionAddress,fetchImpl,now});
  const collection=getAddress(collectionAddress);
  const clock=()=>{const value=now();if(!Number.isSafeInteger(value)||value<0)fail('INVALID_CLOCK');return value;};
  async function login(proof){
    const verified=await auth.verify(proof);
    const expiresAt=clock()+5*60*1000;
    const token=randomBytes(32).toString('hex'),tokenHash=hashToken(token);
    try{
      const result=await db.prepare(`INSERT INTO cawdbp_trial_auth_sessions
        (token_hash,mode,chain_id,nft_contract,account,token_id,block_number,block_hash,expires_at)
        VALUES (?,'LOCAL_ONLY','31337',?,?,?,?,?,?)`)
        .bind(tokenHash,verified.nftContract,verified.account,verified.tokenId,verified.blockNumber,verified.blockHash,expiresAt).run();
      if(!result.success)fail('TRIAL_SESSION_STORE_FAILED');
    }catch(e){if(e.code==='TRIAL_SESSION_STORE_FAILED')throw e;fail('TRIAL_SESSION_STORE_FAILED');}
    // Callers must treat the returned token as secret; never log it.
    return {mode:'LOCAL_ONLY',sessionToken:token,expiresAt};
  }
  async function read(tokenHash){
    try{return await db.prepare(`SELECT mode,chain_id,nft_contract,account,token_id,block_number,block_hash,expires_at,revoked
      FROM cawdbp_trial_auth_sessions WHERE token_hash=?`).bind(tokenHash).first();}
    catch{fail('TRIAL_SESSION_STORE_FAILED');}
  }
  async function logout(token){
    if(!validToken(token))fail('INVALID_TRIAL_SESSION');
    try{const result=await db.prepare('UPDATE cawdbp_trial_auth_sessions SET revoked=1 WHERE token_hash=?').bind(hashToken(token)).run();
      if(!result.success)fail('TRIAL_SESSION_STORE_FAILED');}
    catch(e){if(e.code==='TRIAL_SESSION_STORE_FAILED')throw e;fail('TRIAL_SESSION_STORE_FAILED');}
  }
  async function authorize(token){
    if(!validToken(token))fail('INVALID_TRIAL_SESSION');
    const tokenHash=hashToken(token),row=await read(tokenHash);
    if(!row || row.mode!=='LOCAL_ONLY' || row.chain_id!=='31337' || row.nft_contract!==collection ||
        row.revoked!==0 || !Number.isSafeInteger(row.expires_at) || row.expires_at<=clock())fail('INVALID_TRIAL_SESSION');
    let ownership;
    try{ownership=await auth.checkContinuity({account:row.account,tokenId:row.token_id,blockNumber:row.block_number,blockHash:row.block_hash});}
    catch(error){
      if(['NOT_CURRENT_OWNER','OWNERSHIP_CHANGED','LOCAL_BLOCK_CHANGED','UNSUPPORTED_COLLECTION_PROXY'].includes(error.code))await logout(token);
      throw error;
    }
    // Another caller may have logged out while the RPC checks were running.
    const fresh=await read(tokenHash);
    if(!fresh || fresh.revoked!==0 || fresh.expires_at<=clock() || JSON.stringify(fresh)!==JSON.stringify(row))fail('INVALID_TRIAL_SESSION');
    return {mode:'LOCAL_ONLY',result:'MOCK_SESSION_VALID',account:ownership.account,nftContract:ownership.nftContract,
      tokenId:ownership.tokenId,blockNumber:ownership.blockNumber,blockHash:ownership.blockHash,
      trustLevel:'UNVERIFIED_RPC',finality:'FINALITY_UNKNOWN'};
  }
  return {issue:auth.issue,login,authorize,logout};
}

