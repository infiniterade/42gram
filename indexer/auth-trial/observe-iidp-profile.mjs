// SPDX-License-Identifier: AGPL-3.0-or-later
// Read-only observations from two RPC endpoints; this does not establish
// provider independence, finality, contract-source safety or user ownership.
import { keccak256, getAddress } from 'ethers';
const urls=['https://evm-rpc.infinitedrive.xyz','https://evm-rpc.infinitepanda.xyz'];
const nft='0x7D2593daE4c8dB8c0924cCD6212cE0A01d02b39C';
const slot='0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
async function rpc(url,method,params=[]){const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('RPC_UNAVAILABLE');const j=await r.json();if(j.error||j.result==null)throw Error('RPC_UNAVAILABLE');return j.result;}
const heads=await Promise.all(urls.map(url=>rpc(url,'eth_blockNumber'))),height=heads.map(BigInt).reduce((a,b)=>a<b?a:b),tag='0x'+height.toString(16);
const results=await Promise.all(urls.map(async url=>{
  const [chain,genesis,header,proxyCode,implSlot]=await Promise.all([rpc(url,'eth_chainId'),rpc(url,'eth_getBlockByNumber',['0x0',false]),rpc(url,'eth_getBlockByNumber',[tag,false]),rpc(url,'eth_getCode',[nft,tag]),rpc(url,'eth_getStorageAt',[nft,slot,tag])]);
  if(!/^0x0{24}[0-9a-f]{40}$/i.test(implSlot))throw Error('INVALID_IMPL_SLOT');
  const implementation=getAddress('0x'+implSlot.slice(-40).toLowerCase());
  const code=await rpc(url,'eth_getCode',[implementation,tag]);
  return {chain,genesis:genesis.hash,checkpoint:header.hash,proxyHash:keccak256(proxyCode),implementation,implementationHash:keccak256(code)};
}));
const [a,b]=results;if(Object.keys(a).some(k=>String(a[k]).toLowerCase()!==String(b[k]).toLowerCase())||BigInt(a.chain)!==421018n)throw Error('RPC_DISAGREEMENT');
console.log(JSON.stringify({result:'OBSERVED_PROFILE_NOT_VERIFIED',height:Number(height),...a,sourceCount:2,providerIndependenceVerified:false,sourceAudited:false},null,2));

