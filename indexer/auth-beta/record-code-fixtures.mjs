// SPDX-License-Identifier: AGPL-3.0-or-later
// Saves publicly observable contract bytecode for deterministic tests. The
// bytecode's presence does not verify source code or authorize deployment.
import { mkdir, writeFile } from 'node:fs/promises';
import { keccak256 } from 'ethers';
import { IIDP_BETA_PROFILE as p } from './iidp-owner.mjs';
const url='https://evm-rpc.infinitedrive.xyz',block='0x402a4a';
for(const [name,address,expected] of [['proxy',p.collection,p.proxyHash],['implementation',p.implementation,p.implementationHash]]){
  const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_getCode',params:[address,block]}),signal:AbortSignal.timeout(10000)});
  const value=(await response.json()).result;
  if(!response.ok || typeof value!=='string' || keccak256(value)!==expected)throw Error('CODE_HASH_MISMATCH');
  await mkdir(new URL('./fixtures/',import.meta.url),{recursive:true});
  await writeFile(new URL(`./fixtures/${name}.hex`,import.meta.url),value+'\n');
}
console.log('Public bytecode fixtures recorded; no source-code or ownership claims.');

