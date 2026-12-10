// SPDX-License-Identifier: AGPL-3.0-or-later
// Exercise the bundled browser flow using ONLY an isolated, local Anvil fork.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { JsonRpcProvider, Wallet, Contract } from 'ethers';
import { createRpc } from '../src/node.mjs';
import { openIndexDatabase, readDatabaseSnapshot } from '../src/database.mjs';
import { syncDatabase } from '../src/persistent-sync.mjs';
import { TRIAL_NFT } from '../../web/src/mainnet-trial-signature.mjs';
const endpoint = 'http://127.0.0.1:18545';
const p = new JsonRpcProvider(endpoint,421018,{staticNetwork:true,cacheTimeout:-1});
assert.match(await p.send('web3_clientVersion',[]),/^anvil\//i);
assert.equal(BigInt(await p.send('eth_chainId',[])),421018n);
const wallet = Wallet.fromPhrase('test test test test test test test test test test test junk').connect(p);
assert.equal((await new Contract(TRIAL_NFT,['function ownerOf(uint256) view returns(address)'],p).ownerOf(2)).toLowerCase(),wallet.address.toLowerCase());
const profile=JSON.parse(await readFile(new URL('./mainnet-readonly-data/profile.json',import.meta.url),'utf8'));
const db=openIndexDatabase(fileURLToPath(new URL('./fork-only-data/observation.sqlite',import.meta.url)),profile);
const rpc=createRpc(endpoint);
class Element {
  constructor(id='') { this.id=id; this.value=''; this.checked=false; this.disabled=false; this.options=[]; this.events={}; this.children=[]; this.textContent=''; }
  addEventListener(name,fn) { this.events[name]=fn; }
  replaceChildren() { this.options=[];this.children=[];this.value=''; }
  append(item) { this.children.push(item); if ('value' in item && item.value) {this.options.push(item); if (!this.value) this.value=item.value;} }
  async click() { assert(this.events.click,'missing click handler '+this.id); return this.events.click({target:this}); }
}
const ids=['switch-network','connect','prepare','send','check-pending','post','trial-token','ack','action-status','transaction'];
const els=Object.fromEntries(ids.map(id=>[id,new Element(id)]));
let data=readDatabaseSnapshot(db);
els.post.value=data.posts.find(x=>x.text==='Hello, world').postId;
const store=new Map();
const ethereum={
  on(){},
  async request({method,params=[]}) {
    if(method==='eth_requestAccounts'||method==='eth_accounts') return [wallet.address];
    if(method==='eth_signTypedData_v4') {
      const data=JSON.parse(params[1]); delete data.types.EIP712Domain;
      return wallet.signTypedData(data.domain,data.types,data.message);
    }
    return p.send(method,params);
  }
};
const fakeFetch=async (url,options={})=>{
  assert(['POST','GET',undefined].includes(options.method));
  if(url==='/api/sync') {
    const result=await syncDatabase(db,profile,rpc);
    return new Response(JSON.stringify(result),{status:result.status==='READY'?200:503,headers:{'content-type':'application/json'}});
  }
  if(url==='/api/snapshot') return new Response(JSON.stringify(readDatabaseSnapshot(db)),{status:200,headers:{'content-type':'application/json'}});
  throw Error('Unexpected fetch '+url);
};
try {
  const code=await readFile(new URL('./action.js',import.meta.url),'utf8');
  const ctx={window:{ethereum,confirm:()=>true},document:{getElementById:id=>els[id],createElement:()=>new Element()},
    crypto:webcrypto,localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    fetch:fakeFetch,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Buffer,URL,Response,console,setTimeout,clearTimeout};
  vm.runInNewContext(code,ctx,{timeout:5000});
  await els.connect.click();
  assert.equal(els['trial-token'].value,'2');
  for(const [expected,action] of [[0,'取り消す'],[1,'ReCAW'],[0,'取り消す']]) {
    await els.prepare.click();
    assert.equal(els.send.disabled,false,'prepare failed: '+els['action-status'].textContent);
    assert.match(els['action-status'].textContent,new RegExp(action));
    els.ack.checked=true;
    await els.send.click();
    assert.match(els['action-status'].textContent,/記録と読み取りを確認しました/);
    data=readDatabaseSnapshot(db);
    assert.equal(data.recaws.filter(x=>x.postId.toLowerCase()===els.post.value.toLowerCase()).length,expected);
    assert.equal(store.size,0,'pending lock must clear after successful verification');
    console.log(JSON.stringify({action,recaws:expected,result:'PASS_MOCK_WALLET_LOCAL_FORK_ONLY'}));
  }
} finally {db.close();p.destroy();}
