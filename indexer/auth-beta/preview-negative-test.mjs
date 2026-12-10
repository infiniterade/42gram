// SPDX-License-Identifier: AGPL-3.0-or-later
// Uses a freshly generated throwaway signer, never the user's wallet.
import {Wallet} from 'ethers';
const origin='http://127.0.0.1:8788',wallet=Wallet.createRandom();
async function post(path,data,originHeader=origin){
  const response=await fetch(origin+path,{method:'POST',headers:{origin:originHeader,'content-type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(30000)});
  return {status:response.status,body:await response.json()};
}
const denied=await post('/auth/issue',{account:wallet.address,tokenId:'8'},'https://not-the-origin.example');
if(denied.status!==403)throw Error('CROSS_ORIGIN_NOT_REJECTED');
const challenge=await post('/auth/issue',{account:wallet.address,tokenId:'8'});
if(challenge.status!==200)throw Error('CHALLENGE_FAILED');
const signature=await wallet.signMessage(challenge.body.message);
const attempt=await post('/auth/login',{nonce:challenge.body.nonce,signature});
if(attempt.status!==400||attempt.body.error!=='NOT_CURRENT_OWNER')throw Error('NON_OWNER_NOT_REJECTED: '+attempt.body.error);
const replay=await post('/auth/login',{nonce:challenge.body.nonce,signature});
if(replay.status!==400||replay.body.error!=='INVALID_CHALLENGE')throw Error('REPLAY_NOT_REJECTED');
console.log(JSON.stringify({chain:'Infinite Drive',token:'8',realChainRead:true,nonOwnerRejected:true,challengeReuseRejected:true,crossOriginRejected:true,realUserWalletUsed:false}));

