// SPDX-License-Identifier: AGPL-3.0-or-later
// Read-only preflight. Observing the public owner is not wallet authentication.
import { createIIDPOwnerVerifier, IIDP_BETA_PROFILE } from './iidp-owner.mjs';
const response=await fetch('https://evm-rpc.infinitedrive.xyz',{method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_call',params:[{to:IIDP_BETA_PROFILE.collection,data:'0x6352211e'+'8'.padStart(64,'0')},'latest']}),signal:AbortSignal.timeout(10000)});
const data=await response.json();if(!response.ok||!/^0x0{24}[0-9a-f]{40}$/i.test(data.result||''))throw Error('OWNER_UNAVAILABLE');
const observed=await createIIDPOwnerVerifier().check({account:'0x'+data.result.slice(-40).toLowerCase(),tokenId:'8'});
console.log(JSON.stringify({result:'READ_ONLY_OBSERVATION',tokenId:observed.tokenId,chainId:observed.chainId,blockNumber:observed.blockNumber,
  providerResponsesAgree:true,walletControlProven:false,providersIndependentlyVerified:false,finality:observed.finality}));

