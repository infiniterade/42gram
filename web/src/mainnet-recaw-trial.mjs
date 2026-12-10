// SPDX-License-Identifier: AGPL-3.0-or-later
// Isolated, explicit mainnet experiment. The normal Anvil client stays locked to 31337.
import { BrowserProvider, Contract, getAddress, keccak256, formatEther } from 'ethers';
import { accountRef, createBody, deriveWriteContext } from './protocol.mjs';
import { signTrialEvent } from './mainnet-trial-signature.mjs';
import { selectInfiniteDrive } from './trial-wallet-network.mjs';
import { gapVerdict, pendingVerdict } from './trial-guards.mjs';

const CHAIN = 421018n;
const NFT = '0x2B8878725CC7906FADb40D315A97B68C4AF95040';
const ANCHOR = '0x6ae18c4ed1672c52d3c3140a4288dbc752c0bf4d';
const NFT_HASH = '0x12258f4022cf46a3d46c28e87c23c501707688e70f6e0934f1c1c517f361fe12';
const ANCHOR_HASH = '0xa65a39727930f65f0baef63e93ab902fcbb63a016bac666dc4b0831965d7a050';
const nftAbi = ['function ownerOf(uint256) view returns(address)'];
const anchorAbi = ['function nextCommitIndex(address,uint256) view returns(uint64)', 'function publishEvent(address,uint256,uint64,bytes32,bytes)'];
const $ = id => document.getElementById(id);
const same = (a,b) => String(a).toLowerCase() === String(b).toLowerCase();
const assert = (x, message) => { if (!x) throw Error(message); };
const PENDING = 'cawdbp.mainnet-recaw-trial.pending.v1';
const sleep = ms => new Promise(done => setTimeout(done, ms));
let wallet, signer, account, prepared, submitting = false;
function message(text) { $('action-status').textContent = text; }
function reset() { prepared = null; $('send').disabled = true; $('ack').checked = false; }

async function synced() {
  const r = await fetch('/api/sync', { method:'POST', headers:{'content-type':'application/json'}, body:'{}', cache:'no-store' });
  assert(r.ok, 'Indexerの同期を確認できません。送信せず、時間をおいてください。');
  const read = await fetch('/api/snapshot', {cache:'no-store'});
  assert(read.ok, 'Indexerの結果を読み取れません。');
  const s = await read.json();
  assert(String(s.chainId) === String(CHAIN) && same(s.anchorAddress, ANCHOR), '読み取り先が一致しません。');
  return s;
}
async function chainState(snapshot, token, target, kind) {
  assert(wallet && signer && account, 'ウォレットを接続してください。');
  const rawChain = await window.ethereum.request({method:'eth_chainId'});
  assert(BigInt(rawChain) === CHAIN, 'MetaMaskを42 Chainに切り替えてください。');
  const accounts = await window.ethereum.request({method:'eth_accounts'});
  assert(accounts.length && same(accounts[0], account), 'ウォレットが変わりました。再接続してください。');
  const [nftCode, anchorCode] = await Promise.all([wallet.getCode(NFT), wallet.getCode(ANCHOR)]);
  assert(same(keccak256(nftCode), NFT_HASH) && same(keccak256(anchorCode), ANCHOR_HASH), 'コントラクトを確認できません。');
  // The chain adds a block every few seconds, so the Indexer snapshot is rarely
  // the very latest block. A short lag is accepted only when neither the NFT nor
  // the Anchor emitted anything after the snapshot (trial-guards.mjs): then the
  // snapshot is also the state at the head, and everything below holds for it.
  const asOf = Number(snapshot.asOfBlockNumber);
  const readHead = async () => Number(BigInt(await wallet.send('eth_blockNumber', [])));
  let head = await readHead();
  for (let i = 0; head < asOf && i < 3; i++) { await sleep(2000); head = await readHead(); }
  const gap = await gapVerdict({ send:(method,params) => wallet.send(method,params), asOf, head, addresses:[NFT,ANCHOR] });
  assert(gap !== 'wallet-behind', 'MetaMaskの接続先がまだ最新ブロックを受け取っていません。少し待って、もう一度お試しください。');
  assert(gap !== 'too-far', 'Indexerが最新ブロックに追いついていません。もう一度お試しください。');
  assert(gap === 'ok', '読み取りのあとにチェーンで新しい記録がありました。もう一度お試しください。');
  const block = await wallet.getBlock(asOf);
  assert(block && same(block.hash, snapshot.asOfBlockHash), '接続先のブロックが一致しません。');
  const latest = head === asOf ? block : await wallet.getBlock(head);
  assert(latest && Number.isSafeInteger(latest.timestamp), '最新ブロックを確認できません。');
  const nft = new Contract(NFT, nftAbi, wallet), anchor = new Contract(ANCHOR, anchorAbi, wallet);
  assert(same(await nft.ownerOf(token), account), 'このCAWIDは現在のウォレットの所有物ではありません。');
  const ctx = deriveWriteContext({ snapshot, chainId: Number(CHAIN), nftContract:NFT, tokenId:token,
    owner:account, chainHead:asOf });
  const post = snapshot.posts.find(p => same(p.postId,target));
  assert(post && !post.deleted, '対象の投稿を確認できません。');
  const active = snapshot.recaws.some(r => same(r.postId,target) && same(r.accountRef,ctx.accountRef));
  assert(kind === (active ? 'post.unrecaw' : 'post.recaw'), 'ReCAW状態が変わりました。もう一度確認してください。');
  const index = await anchor.nextCommitIndex(NFT,token);
  assert(index === BigInt(snapshot.anchors.filter(a => same(a.accountRef,ctx.accountRef)).length), '履歴が一致しません。');
  return {ctx,block,index,post,now:latest.timestamp};
}
function selected() {
  const token = BigInt($('trial-token').value || '0'), target = $('post').value;
  assert(token > 0n && /^0x[0-9a-f]{64}$/i.test(target), 'CAWIDと対象投稿を選んでください。');
  return {token,target};
}
async function connect() {
  reset(); assert(window.ethereum, 'MetaMaskが見つかりません。');
  wallet = new BrowserProvider(window.ethereum); await wallet.send('eth_requestAccounts', []);
  assert(BigInt(await window.ethereum.request({method:'eth_chainId'})) === CHAIN, 'MetaMaskで42 Chainに切り替えて、もう一度「ウォレットを接続」を押してください。');
  signer = await wallet.getSigner(); account = getAddress(await signer.getAddress());
  const r = await fetch('/api/snapshot',{cache:'no-store'}), snapshot = await r.json();
  assert(r.ok && Array.isArray(snapshot.transfers), 'Indexerを確認できません。');
  const owners = new Map(); for (const t of snapshot.transfers) owners.set(t.accountRef,t.to);
  const select = $('trial-token'); select.replaceChildren();
  for (const [ref,owner] of owners) if (same(owner,account) && ref.startsWith(accountRef(Number(CHAIN),NFT,0n).slice(0,-1))) {
    const opt = document.createElement('option'); opt.value = ref.split(':').at(-1); opt.textContent = 'CAWID #' + opt.value; select.append(opt);
  }
  assert(select.options.length, 'このウォレットのCAWIDを確認できません。');
  $('prepare').disabled = false;
  message('ウォレット接続済み：' + account + '。CAWIDと投稿を選んでください。');
}
async function switchNetwork() {
  reset();
  try {
    await selectInfiniteDrive(window.ethereum);
    message('42 Chainに切り替わりました。「ウォレットを接続」を押してください。');
  } catch (e) {
    if (e?.code === 4902 || e?.data?.originalError?.code === 4902) {
      throw new Error('MetaMaskに42 Chainが登録されていません。MetaMaskのネットワーク設定を確認してください。');
    }
    throw e;
  }
}
async function prepare() {
  reset(); assert(!localStorage.getItem(PENDING), '前の送信結果を確認するまで、新しい送信は停止しています。「前の送信結果を確認」を押してください。');
  const {token,target} = selected();
  message('チェーンと履歴を再確認しています…');
  const snapshot = await synced();
  const ref = accountRef(Number(CHAIN),NFT,token);
  const active = snapshot.recaws.some(r => same(r.postId,target) && same(r.accountRef,ref));
  const kind = active ? 'post.unrecaw' : 'post.recaw';
  const verified = await chainState(snapshot,token,target,kind);
  assert(selected().token === token && same(selected().target,target), '選択が変わりました。もう一度確認してください。');
  const label = active ? 'ReCAWを取り消す' : 'ReCAWする';
  assert(window.confirm(label + '対象：\n' + (verified.post.text || '本文なし') + '\n\nCAWID #' + token + '\n署名画面には本文ではなく要約値が表示されます。署名だけでは送信されません。'), '操作を取り消しました。');
  message('MetaMaskで対象内容への署名を確認してください…');
  const body = createBody(kind,{target,createdAt:verified.block.timestamp});
  const signed = await signTrialEvent({signer,owner:account,ctx:verified.ctx,block:verified.block,token,body,
    nonce:crypto.getRandomValues(new Uint8Array(32))});
  const anchor = new Contract(ANCHOR,anchorAbi,signer);
  const args = [NFT,token,verified.index,signed.commitment,signed.bytes];
  const [gas,fee] = await Promise.all([anchor.publishEvent.estimateGas(...args),wallet.getFeeData()]);
  assert(selected().token === token && same(selected().target,target), '選択が変わりました。もう一度確認してください。');
  const unit = fee.maxFeePerGas ?? fee.gasPrice;
  assert(unit != null, 'ネットワーク手数料を見積もれません。');
  prepared = {token,target,kind,ctx:verified.ctx,index:verified.index,signed,args};
  $('send').disabled = false;
  message(label + 'の署名を確認しました。手数料の目安：最大約 ' + formatEther(gas*unit) + ' 42。最終額はMetaMaskで確認してください。');
}
async function send() {
  assert(prepared && $('ack').checked && !submitting, '内容と手数料を確認してください。');
  assert(!localStorage.getItem(PENDING), '前の送信結果を確認してください。');
  const p = prepared; submitting = true; $('send').disabled = true;
  try {
    message('送信直前にチェーンと所有履歴を再確認しています…');
    const snapshot = await synced();
    const v = await chainState(snapshot,p.token,p.target,p.kind);
    assert(v.index === p.index && v.ctx.sequence === p.ctx.sequence && v.ctx.revision === p.ctx.revision &&
      same(v.ctx.previousEventDigest,p.ctx.previousEventDigest), '署名後に履歴が変わりました。もう一度準備してください。');
    // The event must be included before it expires; leave a minute for that.
    assert(BigInt(v.now) + 60n < p.signed.fields.expiresAt, '署名の期限が近いか、切れています。もう一度「選択内容を確認して署名」からやり直してください。');
    assert(selected().token === p.token && same(selected().target,p.target), '選択が変わりました。');
    // Build and estimate first: a transaction that cannot succeed stops here, before anything is locked.
    const request = await new Contract(ANCHOR,anchorAbi,signer).publishEvent.populateTransaction(...p.args);
    assert(same(request.to,ANCHOR) && !request.value, '送信内容を確認できません。');
    request.gasLimit = (await signer.estimateGas(request)) * 12n / 10n;
    message('MetaMaskで取引先と手数料を確認してください。');
    // Persist before asking the wallet: a lost RPC response may still mean it sent.
    const lock = {account,token:String(p.token),commitment:p.signed.commitment,target:p.target,kind:p.kind,
      index:String(p.index),sentAt:Date.now()};
    localStorage.setItem(PENDING,JSON.stringify(lock));
    // Keep the transaction ID the moment the wallet returns it, before waiting for anything else.
    const hash = await signer.sendUncheckedTransaction(request);
    lock.hash = hash; localStorage.setItem(PENDING,JSON.stringify(lock));
    prepared = null;
    showTransaction(hash); message('取引を送信しました。再送せず、チェーンへの記録を待っています。');
    const sent = await wallet.getTransaction(hash).catch(() => null);
    if (sent) { lock.nonce = sent.nonce; localStorage.setItem(PENDING,JSON.stringify(lock)); }
    const receipt = await wallet.waitForTransaction(hash,1,180000);
    if (receipt && receipt.status === 0) {
      // Mined and reverted: certain, nothing was recorded, so nothing stays locked.
      localStorage.removeItem(PENDING);
      throw new Error('取引はチェーン上で失敗し、記録されていません（手数料はかかっています）。');
    }
    assert(receipt && receipt.status === 1, '取引の結果を確認できません。');
    const after = await synced();
    const indexed = after.anchors.find(x => same(x.eventCommitment,p.signed.commitment));
    const active = after.recaws.some(x => same(x.accountRef,p.ctx.accountRef) && same(x.postId,p.target));
    assert(indexed?.admission === 'VALID_PENDING_FINALITY' && active === (p.kind === 'post.recaw'), '記録は送信されましたが、Indexerでの確認は完了していません。再送しないでください。');
    localStorage.removeItem(PENDING);
    message('記録と読み取りを確認しました。上の「読み取りを更新」で両欄を確認できます。最終確定は未確認です。');
  } catch(e) {
    prepared = null;
    if (e?.code === 4001 || e?.code === 'ACTION_REJECTED') localStorage.removeItem(PENDING);
    throw e;
  } finally { submitting = false; }
}
function showTransaction(hash) {
  $('transaction').replaceChildren();
  const a = document.createElement('a'); a.href = 'https://scan.infinitedrive.xyz/tx/' + hash;
  a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = '送信した取引を確認：' + hash;
  $('transaction').append(a);
}
// After a send whose result the page could not confirm: look at the chain and the
// Indexer, and lift the stop only when the outcome is certain (trial-guards.mjs).
async function checkPending() {
  const raw = localStorage.getItem(PENDING);
  if (!raw) { message('結果を確認していない送信はありません。'); return; }
  let pending; try { pending = JSON.parse(raw); } catch { pending = null; }
  assert(pending && /^0x[0-9a-f]{64}$/i.test(pending.commitment || '') && /^0x[0-9a-f]{40}$/i.test(pending.account || ''),
    '前の送信の記録を読み取れません。');
  assert(window.ethereum, 'MetaMaskが見つかりません。');
  assert(BigInt(await window.ethereum.request({method:'eth_chainId'})) === CHAIN, 'MetaMaskを42 Chainに切り替えてから、もう一度押してください。');
  message('前の送信の結果を、チェーンとIndexerで確認しています…');
  if (pending.hash) showTransaction(pending.hash);
  const reader = new BrowserProvider(window.ethereum);
  const receipt = pending.hash ? await reader.getTransactionReceipt(pending.hash) : null;
  const known = Boolean(receipt) || (pending.hash ? Boolean(await reader.getTransaction(pending.hash)) : false);
  const [latestNonce,pendingNonce,chainIndex] = await Promise.all([
    reader.getTransactionCount(pending.account,'latest'), reader.getTransactionCount(pending.account,'pending'),
    new Contract(ANCHOR,anchorAbi,reader).nextCommitIndex(NFT,BigInt(pending.token))]);
  // The Indexer is read last, so it has seen at least what the chain reads above saw.
  const snapshot = await synced();
  const indexed = snapshot.anchors.find(x => same(x.eventCommitment,pending.commitment));
  const verdict = pendingVerdict({pending,indexed,receipt,known,latestNonce,pendingNonce,chainIndex,now:Date.now()});
  if (verdict === 'wait') {
    message(receipt ? '取引はチェーンに記録されましたが、Indexerがまだ読み取っていません。少し待って、もう一度「前の送信結果を確認」を押してください。再送しないでください。'
      : '前の送信の結果はまだ確定していません。数分待って、もう一度「前の送信結果を確認」を押してください。再送しないでください。');
    return;
  }
  localStorage.removeItem(PENDING); reset();
  message(verdict === 'recorded' ? (indexed.admission === 'VALID_PENDING_FINALITY'
      ? '前の送信はチェーンに記録され、Indexerでも確認できました。上の「読み取りを更新」で両欄を確認できます。最終確定は未確認です。'
      : '前の送信はチェーンに記録されましたが、Indexerは有効な記録として扱っていません（' + indexed.admission + '）。停止は解除しました。')
    : verdict === 'failed' ? '前の取引はチェーン上で失敗しており、記録されていません（手数料はかかっています）。停止を解除しました。'
    : verdict === 'replaced' ? '前の取引は別の取引に置き換えられ、記録されていません。停止を解除しました。'
    : '前の送信はチェーンに届いていませんでした。停止を解除しました。');
}
$('check-pending').addEventListener('click',async()=>{
  try { await checkPending(); } catch(e) { message((e.shortMessage || e.message || '確認できません。') + '\n結果を確認できるまで、再送しないでください。'); }
});
for (const [id,fn] of [['switch-network',switchNetwork],['connect',connect],['prepare',prepare],['send',send]]) $(id).addEventListener('click',async()=>{
  try { await fn(); } catch(e) { reset(); message(localStorage.getItem(PENDING)
    ? '取引の送信状態を確認できません。二重送信を防ぐため、再送しないでください。数分待ってから「前の送信結果を確認」を押してください。'
    : (e.shortMessage || e.message || '確認できません。')); }
});
if (localStorage.getItem(PENDING)) message('前の取引の結果を確認するまで、新しい送信を停止しています。「前の送信結果を確認」を押してください。再送しないでください。');
for (const id of ['post','trial-token']) $(id).addEventListener('change',reset);
window.ethereum?.on?.('accountsChanged',()=>{wallet=signer=account=null;reset();$('prepare').disabled=true;message('ウォレットが変わりました。');});
window.ethereum?.on?.('chainChanged',()=>{wallet=signer=account=null;reset();$('prepare').disabled=true;message('ネットワークが変わりました。');});
