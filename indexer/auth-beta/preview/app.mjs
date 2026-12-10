// SPDX-License-Identifier: AGPL-3.0-or-later
const $=id=>document.getElementById(id);
let account=null,challenge=null,sessionToken=null,busy=false;
const messages={NOT_CURRENT_OWNER:'このウォレットは現在のIIDP #8の所有者として確認できませんでした。',
  RPC_UNAVAILABLE:'接続先から応答がありません。時間をおいてお試しください。',RPC_DISAGREEMENT:'接続先の情報が一致しません。確認を中止しました。',
  RPC_OUT_OF_SYNC:'接続先の同期が揃っていません。確認を中止しました。',STALE_CHAIN:'接続先のブロックが古いため、確認を中止しました。',
  IIDP_CODE_CHANGED:'IIDP契約のコードが変化しているため、確認を中止しました。',IIDP_IMPLEMENTATION_CHANGED:'IIDP契約の実装が変化しているため、確認を中止しました。',
  CONTRACT_WALLET_UNSUPPORTED:'この確認画面はスマートコントラクトウォレットにはまだ対応していません。',INVALID_SIGNATURE:'署名を確認できませんでした。',
  EXPIRED_CHALLENGE:'確認文の期限が切れました。もう一度ウォレットを接続してください。',INVALID_CHALLENGE:'確認文は使用済みか無効です。もう一度お試しください。'};
function status(text){$('status').textContent=text;}
function reset(text){account=null;challenge=null;sessionToken=null;$('sign').disabled=true;$('review').hidden=true;status(text);}
function setBusy(value){busy=value;$('connect').disabled=value;$('sign').disabled=value||!challenge;}
async function api(path,data){
  const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  const body=await r.json();if(!r.ok)throw Error(messages[body.error]||'確認できませんでした。接続状況を確認してください。');return body;
}
function wallet(){if(!window.ethereum?.request)throw Error('ウォレットが見つかりません。MetaMaskなどを使えるブラウザーで開いてください。');return window.ethereum;}
async function ensureChain(provider){if(String(await provider.request({method:'eth_chainId'})).toLowerCase()!=='0x66c9a')throw Error('ウォレットをInfinite Drive（チェーンID 421018）に切り替えてください。');}
async function connect(){
  const provider=wallet();await ensureChain(provider);
  const accounts=await provider.request({method:'eth_requestAccounts'});if(!Array.isArray(accounts)||!/^0x[0-9a-f]{40}$/i.test(accounts[0]||''))throw Error('ウォレットのアドレスを確認できませんでした。');
  await ensureChain(provider);account=accounts[0];challenge=await api('/auth/issue',{account,tokenId:'8'});
  $('message').textContent=challenge.message;$('review').hidden=false;status('確認文を読んでから、署名ボタンを押してください。署名は送金ではありません。');
}
async function sign(){
  if(!challenge||!account)throw Error('もう一度ウォレットを接続してください。');
  const provider=wallet();await ensureChain(provider);
  const connected=await provider.request({method:'eth_accounts'});if(!Array.isArray(connected)||String(connected[0]).toLowerCase()!==account.toLowerCase())throw Error('ウォレットが切り替わりました。もう一度接続してください。');
  const bytes=new TextEncoder().encode(challenge.message),encoded='0x'+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  const nonce=challenge.nonce,signature=await provider.request({method:'personal_sign',params:[encoded,account]});
  await ensureChain(provider);const latest=await provider.request({method:'eth_accounts'});
  if(!Array.isArray(latest)||String(latest[0]).toLowerCase()!==account.toLowerCase())throw Error('ウォレットが切り替わりました。もう一度接続してください。');
  challenge=null;const result=await api('/auth/login',{nonce,signature});sessionToken=result.sessionToken;
  const confirmed=await api('/auth/authorize',{sessionToken});
  $('review').hidden=true;status(`IIDP #${confirmed.tokenId}の所有者として確認できました。これはこのパソコン上だけのログインテストです。`);
}
$('connect').addEventListener('click',async()=>{if(busy)return;reset('確認しています…');setBusy(true);try{await connect();}catch(e){reset(e.message||'接続できませんでした。');}finally{setBusy(false);}});
$('sign').addEventListener('click',async()=>{if(busy)return;setBusy(true);try{await sign();}catch(e){reset(e.message||'確認できませんでした。');}finally{setBusy(false);}});
window.ethereum?.on?.('accountsChanged',()=>reset('ウォレットが切り替わりました。もう一度接続してください。'));
window.ethereum?.on?.('chainChanged',()=>reset('ネットワークが切り替わりました。もう一度接続してください。'));

