// SPDX-License-Identifier: AGPL-3.0-or-later
// Read-only verification against two RPC endpoints; no signing or transactions.
import {getBytes,keccak256,formatEther} from 'ethers';
import {ANCHOR_TOPIC,verifyAnchorEvidence,decodeSignedEnvelope} from '../src/core.mjs';
const urls=process.argv.includes('--primary-only')?['https://evm-rpc.infinitedrive.xyz']:
  ['https://evm-rpc.infinitedrive.xyz','https://evm-rpc.infinitepanda.xyz'];
const txHash=process.argv[2],anchor='0x6ae18c4ed1672c52d3c3140a4288dbc752c0bf4d';
const nft='0x2B8878725CC7906FADb40D315A97B68C4AF95040',owner='0x2493c525577701eA4833dE6D08d7e86405B54200';
const genesis='0xcdf6d330ca32a6e9d7597c5cf220d77993793a6ea4bc0d8f723ec71f958741ea';
const anchorHash='0xa65a39727930f65f0baef63e93ab902fcbb63a016bac666dc4b0831965d7a050';
const nftHash='0x12258f4022cf46a3d46c28e87c23c501707688e70f6e0934f1c1c517f361fe12';
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
if(!/^0x[0-9a-f]{64}$/i.test(txHash||''))throw Error('INVALID_TRANSACTION_HASH');
let id=0;async function rpc(url,method,params=[]){
  const requestId=++id,response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:requestId,method,params}),signal:AbortSignal.timeout(20000)});
  const j=await response.json();if(!response.ok||j.id!==requestId||j.error||j.result==null)throw Error('RPC_UNAVAILABLE');return j.result;
}
async function observe(url){
  const [chain,g,tx,receipt]=await Promise.all([rpc(url,'eth_chainId'),rpc(url,'eth_getBlockByNumber',['0x0',false]),
    rpc(url,'eth_getTransactionByHash',[txHash]),rpc(url,'eth_getTransactionReceipt',[txHash])]);
  if(chain!=='0x66c9a'||!eq(g.hash,genesis)||!eq(tx.from,owner)||BigInt(tx.value)!==0n||receipt.status!=='0x1')throw Error('TRANSACTION_MISMATCH');
  const blockTag=receipt.blockNumber;
  const [block,anchorCode,nftCode]=await Promise.all([rpc(url,'eth_getBlockByNumber',[blockTag,false]),
    rpc(url,'eth_getCode',[anchor,blockTag]),rpc(url,'eth_getCode',[nft,blockTag])]);
  if(!eq(block.hash,receipt.blockHash)||!eq(keccak256(anchorCode),anchorHash)||!eq(keccak256(nftCode),nftHash))throw Error('CHECKPOINT_MISMATCH');
  const logs=receipt.logs.filter(l=>eq(l.address,anchor)&&eq(l.topics?.[0],ANCHOR_TOPIC));
  if(logs.length!==1)throw Error('ANCHOR_EVENT_MISMATCH');
  const evidence=verifyAnchorEvidence({log:logs[0],tx,receipt,anchorAddress:anchor});
  const decoded=decodeSignedEnvelope(getBytes(evidence.envelope),{chainId:421018,nftContract:nft,tokenId:2n,anchorAddress:anchor});
  if(!eq(evidence.caller,owner)||!eq(decoded.auth.owner,owner)||decoded.body.kind!=='post.create'||decoded.body.text!=='test4')throw Error('POST_MISMATCH');
  const after=await rpc(url,'eth_getBlockByNumber',[blockTag,false]);if(!eq(after.hash,receipt.blockHash))throw Error('CHECKPOINT_CHANGED');
  return {txHash:txHash.toLowerCase(),blockNumber:BigInt(blockTag).toString(),blockHash:receipt.blockHash.toLowerCase(),
    anchor,nft:nft.toLowerCase(),tokenId:'2',owner:owner.toLowerCase(),text:decoded.body.text,
    commitment:evidence.commitment.toLowerCase(),fee42:formatEther(BigInt(receipt.gasUsed)*BigInt(receipt.effectiveGasPrice))};
}
try{const observations=await Promise.all(urls.map(observe)),a=observations[0];
  if(observations.length===2&&JSON.stringify(a)!==JSON.stringify(observations[1]))throw Error('RPC_DISAGREEMENT');
  console.log(JSON.stringify({...a,result:observations.length===2?'MATCHED_OBSERVATION':'SINGLE_RPC_OBSERVATION',trustLevel:'UNVERIFIED_RPC',finality:'FINALITY_UNKNOWN',
    providerIndependenceProven:false,ownershipHistoryRequiresIndexerReplay:true},null,2));
}catch(e){console.error('POST_UNVERIFIED:',/^[A-Z][A-Z0-9_]+$/.test(e?.code||e?.message||'')?(e.code||e.message):'UNAVAILABLE');process.exitCode=1;}
