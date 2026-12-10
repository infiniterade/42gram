// SPDX-License-Identifier: AGPL-3.0-or-later
// Development experiment only: no HTTP handler, database, login session, or
// production support. Anvil and a disposable non-proxy ERC-721 are required.
import { randomBytes } from 'node:crypto';
import { getAddress, id, Interface, toBeHex, verifyMessage, zeroPadValue } from 'ethers';

const SLOT='0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const TRANSFER_TOPIC=id('Transfer(address,address,uint256)');
const iface=new Interface(['function ownerOf(uint256 tokenId) view returns (address)']);
const hash=/^0x[0-9a-f]{64}$/i, quantity=/^0x(?:0|[1-9a-f][0-9a-f]*)$/i;
const fail=code=>{const error=new Error(code);error.code=code;throw error;};
const isUint256=value=>typeof value==='string' && /^(0|[1-9][0-9]{0,77})$/.test(value) && BigInt(value)<2n**256n;
function validLocalUrl(value){
  try{const u=new URL(value);return u.protocol==='http:' && u.hostname==='127.0.0.1' && !u.username && !u.password && !u.search && !u.hash && u.pathname==='/';}catch{return false;}
}

/** This test-only function intentionally cannot produce a durable login session. */
export function createLocalAuthTrial({rpcUrl,collectionAddress,fetchImpl=fetch,now=Date.now}={}){
  if(!validLocalUrl(rpcUrl) || typeof fetchImpl!=='function' || typeof now!=='function')fail('LOCAL_ONLY');
  let collection;try{collection=getAddress(collectionAddress);}catch{fail('INVALID_COLLECTION');}
  const challenges=new Map();let rpcId=0;
  async function rpc(method,params=[]){
    const id=++rpcId;let response,data;
    try{
      response=await fetchImpl(rpcUrl,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id,method,params}),signal:AbortSignal.timeout(5000)});
      if(!response.ok)throw new Error();data=await response.json();
      if(data?.jsonrpc!=='2.0' || data.id!==id || data.error || !Object.hasOwn(data,'result'))throw new Error();
    }catch{fail('LOCAL_RPC_UNAVAILABLE');}
    return data.result;
  }
  function issue({address,tokenId}={}){
    let account;try{account=getAddress(address);}catch{fail('INVALID_ACCOUNT');}
    if(!isUint256(tokenId))fail('INVALID_TOKEN');
    const time=now();if(!Number.isSafeInteger(time) || time<0)fail('INVALID_CLOCK');
    for(const [id,entry] of challenges)if(entry.expiresAt<=time)challenges.delete(id);
    if(challenges.size>=1000)fail('TRIAL_CAPACITY');
    const nonce=randomBytes(16).toString('hex'),expiresAt=time+120000;
    const message=`127.0.0.1:8787 wants you to sign in with your Ethereum account:\n${account}\n\n`+
      `Local test only: prove control of mock NFT ${collection} token ${tokenId}. No transaction.\n\n`+
      `URI: http://127.0.0.1:8787/\nVersion: 1\nChain ID: 31337\nNonce: ${nonce}\n`+
      `Issued At: ${new Date(time).toISOString()}\nExpiration Time: ${new Date(expiresAt).toISOString()}`;
    challenges.set(nonce,{account,tokenId,message,expiresAt});
    return {mode:'LOCAL_ONLY',nonce,message,expiresAt};
  }
  async function verify({nonce,signature}={}){
    if(typeof nonce!=='string' || !/^[0-9a-f]{32}$/.test(nonce))fail('INVALID_CHALLENGE');
    const entry=challenges.get(nonce);challenges.delete(nonce); // consume before awaiting RPC
    if(!entry)fail('INVALID_CHALLENGE');
    if(now()>=entry.expiresAt)fail('EXPIRED_CHALLENGE');
    if(typeof signature!=='string' || !/^0x[0-9a-f]{130}$/i.test(signature))fail('INVALID_SIGNATURE');
    let recovered;try{recovered=getAddress(verifyMessage(entry.message,signature));}catch{fail('INVALID_SIGNATURE');}
    if(recovered!==entry.account)fail('INVALID_SIGNATURE');
    const result=await checkOwnership({account:entry.account,tokenId:entry.tokenId});
    if(now()>=entry.expiresAt)fail('EXPIRED_CHALLENGE');
    return result;
  }
  async function checkOwnership({account,tokenId}={}){
    try{account=getAddress(account);}catch{fail('INVALID_ACCOUNT');}
    if(!isUint256(tokenId))fail('INVALID_TOKEN');
    if(await rpc('eth_chainId')!=='0x7a69')fail('LOCAL_CHAIN_REQUIRED');
    const block=await rpc('eth_getBlockByNumber',['latest',false]);
    if(!block || !hash.test(block.hash || '') || !quantity.test(block.number || ''))fail('INVALID_LOCAL_BLOCK');
    const at=block.number;
    const [implementation,nftCode,walletCode,ownerData]=await Promise.all([
      rpc('eth_getStorageAt',[collection,SLOT,at]),rpc('eth_getCode',[collection,at]),
      rpc('eth_getCode',[account,at]),
      rpc('eth_call',[{to:collection,data:iface.encodeFunctionData('ownerOf',[BigInt(tokenId)])},at])
    ]);
    if(typeof implementation!=='string' || !/^0x0{64}$/i.test(implementation))fail('UNSUPPORTED_COLLECTION_PROXY');
    if(typeof nftCode!=='string' || !/^0x(?:[0-9a-f]{2})+$/i.test(nftCode))fail('INVALID_COLLECTION');
    if(walletCode!=='0x')fail('UNSUPPORTED_CONTRACT_WALLET');
    if(typeof ownerData!=='string' || !/^0x0{24}[0-9a-f]{40}$/i.test(ownerData))fail('OWNER_UNAVAILABLE');
    if(getAddress('0x'+ownerData.slice(-40).toLowerCase())!==account)fail('NOT_CURRENT_OWNER');
    const confirmed=await rpc('eth_getBlockByNumber',[at,false]);
    if(!confirmed || typeof confirmed.hash!=='string' || confirmed.hash.toLowerCase()!==block.hash.toLowerCase())fail('LOCAL_BLOCK_CHANGED');
    if(await rpc('eth_chainId')!=='0x7a69')fail('LOCAL_CHAIN_REQUIRED');
    return {mode:'LOCAL_ONLY',result:'MOCK_OWNERSHIP_CONFIRMED',account,
      nftContract:collection,tokenId,blockNumber:at,blockHash:block.hash,
      trustLevel:'UNVERIFIED_RPC',finality:'FINALITY_UNKNOWN'};
  }
  // Only for the disposable non-proxy mock. A session cannot survive even an
  // A→B→A transfer, provided the local RPC returns complete canonical logs.
  async function checkContinuity({account,tokenId,blockNumber,blockHash}={}){
    if(typeof blockNumber!=='string' || !quantity.test(blockNumber) || !hash.test(blockHash || ''))fail('INVALID_LOCAL_BLOCK');
    const current=await checkOwnership({account,tokenId});
    const first=BigInt(blockNumber),last=BigInt(current.blockNumber);
    if(last<first || last-first>1000n)fail('LOCAL_HISTORY_UNAVAILABLE');
    const initial=await rpc('eth_getBlockByNumber',[blockNumber,false]);
    if(!initial || typeof initial.hash!=='string' || initial.hash.toLowerCase()!==blockHash.toLowerCase())fail('LOCAL_BLOCK_CHANGED');
    if(last>first){
      const logs=await rpc('eth_getLogs',[{address:collection,fromBlock:'0x'+(first+1n).toString(16),toBlock:current.blockNumber,
        topics:[TRANSFER_TOPIC,null,null,zeroPadValue(toBeHex(BigInt(tokenId)),32)]}]);
      if(!Array.isArray(logs))fail('LOCAL_HISTORY_UNAVAILABLE');
      if(logs.length)fail('OWNERSHIP_CHANGED');
    }
    const end=await rpc('eth_getBlockByNumber',[current.blockNumber,false]);
    if(!end || typeof end.hash!=='string' || end.hash.toLowerCase()!==current.blockHash.toLowerCase())fail('LOCAL_BLOCK_CHANGED');
    if(await rpc('eth_chainId')!=='0x7a69')fail('LOCAL_CHAIN_REQUIRED');
    return current;
  }
  return {issue,verify,checkContinuity};
}

