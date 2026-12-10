// SPDX-License-Identifier: AGPL-3.0-or-later
// Read-only IIDP ownership observation. Two matching RPC responses are not
// proof of provider independence, finality, or safety of unverified code.
import { getAddress, keccak256, id, toBeHex, zeroPadValue } from 'ethers';

export const IIDP_BETA_PROFILE=Object.freeze({
  chainId:'0x66c9a', collection:'0x7D2593daE4c8dB8c0924cCD6212cE0A01d02b39C',
  genesis:'0xcdf6d330ca32a6e9d7597c5cf220d77993793a6ea4bc0d8f723ec71f958741ea',
  proxyHash:'0x4ffba495a1d3b724ff1f8201045b62beb0072dcefc7cafc7f8b06dc82d65367e',
  implementation:'0x101430A871AC939b4A0ED16A65FB1a25dd629B7B',
  implementationHash:'0xd899a3e953640ca16a580d3ac5c9a37eb92cf599d5b5f2eef6d5e0e2896589fe'
});
const URLS=Object.freeze(['https://evm-rpc.infinitedrive.xyz','https://evm-rpc.infinitepanda.xyz']);
const SLOT='0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const TRANSFER=id('Transfer(address,address,uint256)');
const hash=/^0x[0-9a-f]{64}$/i,quantity=/^0x(?:0|[1-9a-f][0-9a-f]*)$/i;
const fail=code=>{const e=new Error(code);e.code=code;throw e;};
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
export const validTokenId=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,77})$/.test(x)&&BigInt(x)<2n**256n;

export function createIIDPOwnerVerifier({fetchImpl=fetch,now=Date.now}={}){
  if(typeof fetchImpl!=='function'||typeof now!=='function')fail('INVALID_RPC_CONFIG');
  let nextId=0;
  async function rpc(url,method,params=[]){
    const requestId=++nextId;let data;
    try{
      const response=await fetchImpl(url,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:requestId,method,params}),signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error();data=await response.json();
      if(data?.jsonrpc!=='2.0'||data.id!==requestId||data.error||data.result===null||data.result===undefined)throw Error();
    }catch{fail('RPC_UNAVAILABLE');}
    return data.result;
  }
  async function check({account,tokenId,since=null}={}){
    try{account=getAddress(account);}catch{fail('INVALID_ACCOUNT');}
    if(!validTokenId(tokenId))fail('INVALID_TOKEN');
    if(since!==null && (!since||typeof since.blockNumber!=='string'||!quantity.test(since.blockNumber)||!hash.test(since.blockHash||'')))fail('INVALID_CHECKPOINT');
    const heads=await Promise.all(URLS.map(url=>rpc(url,'eth_blockNumber')));
    if(heads.some(x=>typeof x!=='string'||!quantity.test(x)))fail('RPC_INVALID_RESPONSE');
    const heights=heads.map(BigInt),height=heights[0]<heights[1]?heights[0]:heights[1];
    if((heights[0]>heights[1]?heights[0]-heights[1]:heights[1]-heights[0])>20n)fail('RPC_OUT_OF_SYNC');
    const block='0x'+height.toString(16);
    const tokenWord=zeroPadValue(toBeHex(BigInt(tokenId)),32);
    const items=await Promise.all(URLS.map(async url=>{
      const [chain,genesis,header,proxy,implementationSlot,owner,walletCode]=await Promise.all([
        rpc(url,'eth_chainId'),rpc(url,'eth_getBlockByNumber',['0x0',false]),rpc(url,'eth_getBlockByNumber',[block,false]),
        rpc(url,'eth_getCode',[IIDP_BETA_PROFILE.collection,block]),rpc(url,'eth_getStorageAt',[IIDP_BETA_PROFILE.collection,SLOT,block]),
        rpc(url,'eth_call',[{to:IIDP_BETA_PROFILE.collection,data:'0x6352211e'+tokenWord.slice(2)},block]),rpc(url,'eth_getCode',[account,block])
      ]);
      if(!equal(chain,IIDP_BETA_PROFILE.chainId)||!equal(genesis?.hash,IIDP_BETA_PROFILE.genesis))fail('NETWORK_MISMATCH');
      if(!hash.test(header?.hash||'')||!equal(header?.number,block)||!quantity.test(header?.timestamp||''))fail('RPC_INVALID_RESPONSE');
      const timestamp=Number(BigInt(header.timestamp))*1000,current=now();
      if(!Number.isSafeInteger(timestamp)||!Number.isSafeInteger(current)||current-timestamp>120000||timestamp-current>60000)fail('STALE_CHAIN');
      if(typeof proxy!=='string'||!/^0x(?:[0-9a-f]{2})+$/i.test(proxy)||!equal(keccak256(proxy),IIDP_BETA_PROFILE.proxyHash))fail('IIDP_CODE_CHANGED');
      if(typeof implementationSlot!=='string'||!/^0x0{24}[0-9a-f]{40}$/i.test(implementationSlot)||
        !equal('0x'+implementationSlot.slice(-40),IIDP_BETA_PROFILE.implementation))fail('IIDP_IMPLEMENTATION_CHANGED');
      if(typeof owner!=='string'||!/^0x0{24}[0-9a-f]{40}$/i.test(owner))fail('OWNER_UNAVAILABLE');
      if(walletCode!=='0x')fail('CONTRACT_WALLET_UNSUPPORTED');
      const implementationCode=await rpc(url,'eth_getCode',[IIDP_BETA_PROFILE.implementation,block]);
      if(typeof implementationCode!=='string'||!/^0x(?:[0-9a-f]{2})+$/i.test(implementationCode)||
        !equal(keccak256(implementationCode),IIDP_BETA_PROFILE.implementationHash))fail('IIDP_CODE_CHANGED');
      return {header:header.hash,timestamp:header.timestamp,owner};
    }));
    if(!equal(items[0].header,items[1].header)||!equal(items[0].timestamp,items[1].timestamp)||!equal(items[0].owner,items[1].owner))fail('RPC_DISAGREEMENT');
    if(!equal('0x'+items[0].owner.slice(-40),account))fail('NOT_CURRENT_OWNER');
    if(since){
      const first=BigInt(since.blockNumber);if(first>height||height-first>500n)fail('REAUTH_REQUIRED');
      const initial=await Promise.all(URLS.map(url=>rpc(url,'eth_getBlockByNumber',[since.blockNumber,false])));
      if(initial.some(x=>!equal(x?.hash,since.blockHash)))fail('CHECKPOINT_CHANGED');
      if(first<height){
        const filter={address:IIDP_BETA_PROFILE.collection,fromBlock:'0x'+(first+1n).toString(16),toBlock:block,topics:[TRANSFER,null,null,tokenWord]};
        const logs=await Promise.all(URLS.map(url=>rpc(url,'eth_getLogs',[filter])));
        if(logs.some(x=>!Array.isArray(x)))fail('RPC_INVALID_RESPONSE');
        // Any reported transfer ends the session; disagreement also fails closed.
        if(logs.some(x=>x.length))fail('OWNERSHIP_CHANGED');
      }
    }
    const rechecked=await Promise.all(URLS.map(url=>rpc(url,'eth_getBlockByNumber',[block,false])));
    if(rechecked.some(x=>!equal(x?.hash,items[0].header)))fail('CHECKPOINT_CHANGED');
    return {chainId:'421018',account,collection:IIDP_BETA_PROFILE.collection,tokenId,
      blockNumber:block,blockHash:items[0].header,trustLevel:'UNVERIFIED_RPC',finality:'FINALITY_UNKNOWN'};
  }
  return {check};
}

