// SPDX-License-Identifier: AGPL-3.0-or-later
// Post page of the names trial (loopback only): the owner of a CAW NAME TEST
// posts one text on Infinite Drive through the trial anchor. The checks before
// signing and sending, and the stop after a send with an unknown result, are
// in trial-writer.mjs (the IDGRAM screen for CAW NAME TEST uses the same).
import { accountRef, createBody, validateText } from './protocol.mjs';
import { selectInfiniteDrive } from './trial-wallet-network.mjs';
import { syncToHead } from './view-mode.mjs';
import { NAMES_TRIAL as C, NAMES_TRIAL_PENDING_KEY as PENDING } from './names-trial-contracts.mjs';
import { createTrialWriter, isRejection, pendingMessage } from './trial-writer.mjs';

const SYNC = '/api/names-trial/sync';
const SNAPSHOT = '/api/names-trial/snapshot';
const EXPLORER = 'https://scan.infinitedrive.xyz';
const $ = (id) => document.getElementById(id);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const assert = (x, message) => { if (!x) throw new Error(message); };
const writer = createTrialWriter({ ethereum: window.ethereum, contracts: C, kinds: ['post.create'], pendingKey: PENDING,
  readUrl: new URL('/api/names-trial/chain', location.href).href });
let prepared = null, busy = false;
const names = new Map(); // tokenId -> name

function say(text, kind = '') {
  for (const id of ['status', 'top-status']) { $(id).textContent = text; $(id).dataset.kind = kind; }
}
function currentText() { return $('text').value; }
function selectedToken() { const v = $('name-select').value; return /^\d{1,78}$/.test(v) ? BigInt(v) : null; }
function textProblem(text) {
  if (!text.trim()) return '本文を入れてください。';
  try { validateText(text); return null; } catch (error) { return error.message; }
}

/** Shows what will be posted, from what is on the page right now. */
function describe() {
  const token = selectedToken(), text = currentText(), problem = textProblem(text);
  const name = token !== null ? names.get(token.toString()) : null;
  $('count').textContent = [...text].length + ' / 420文字';
  if (!writer.account) $('confirm-text').textContent = 'ウォレットを接続すると、ここに投稿する内容が出ます。';
  else if (token === null) $('confirm-text').textContent = '投稿に使う名前がありません。';
  else if (problem) $('confirm-text').textContent = problem;
  else $('confirm-text').textContent = '投稿する名前：@' + name + '（CAW NAME TEST #' + token + '）\n本文：\n' + text +
    '\n\n42 Chain の本番チェーンに記録され、手数料がかかります。投稿はあとから消せません（削除の記録は付けられますが、履歴は残ります）。';
  $('prepare').disabled = busy || !writer.account || token === null || Boolean(problem) || Boolean(writer.pending());
}
function reset() {
  prepared = null; $('ack').checked = false; $('ack').disabled = true; $('send').disabled = true; describe();
}

/** Brings the Indexer on this PC to the chain head, then reads its snapshot. Read-only. */
async function synced() {
  const result = await syncToHead(SYNC, { steps: 12 });
  assert(result === 'ready', result === 'behind'
    ? 'Indexerがまだチェーンを読み込んでいます。少し待って、もう一度お試しください。'
    : 'Indexerの同期を確認できません。送信せず、時間をおいてください。');
  const read = await fetch(SNAPSHOT, { cache: 'no-store' });
  assert(read.ok, 'Indexerの結果を読み取れません。');
  const s = await read.json();
  assert(String(s.chainId) === String(C.chainId) && same(s.anchorAddress, C.anchor), '読み取り先が一致しません。');
  return s;
}

async function switchNetwork() {
  say('MetaMaskの返事を待っています… 小窓が出ないときは、ブラウザー右上のMetaMaskのマークを押してください。');
  try { await selectInfiniteDrive(window.ethereum); }
  catch (e) {
    if (e?.code === 4902 || e?.data?.originalError?.code === 4902) throw new Error('MetaMaskに42 Chainが登録されていません。MetaMaskのネットワーク設定を確認してください。');
    throw e;
  }
  say('42 Chainに切り替わりました。「ウォレットを接続」を押してください。', 'ok');
}

async function connect() {
  say('MetaMaskの返事を待っています… 小窓が出ないときは、ブラウザー右上のMetaMaskのマークを押してください。');
  const account = await writer.connect();
  $('account').textContent = account;
  say('Indexerでチェーンの記録を読んでいます…（何も送信しません）');
  const snapshot = await synced();
  const owners = new Map();
  for (const t of snapshot.transfers) owners.set(t.accountRef, t.to);
  const prefix = accountRef(Number(C.chainId), C.nft, 0n).slice(0, -1);
  const select = $('name-select');
  select.replaceChildren(); names.clear();
  for (const [ref, owner] of owners) {
    if (!same(owner, account) || !ref.startsWith(prefix)) continue;
    const token = BigInt(ref.split(':').at(-1));
    const name = await writer.nameOf(token);
    names.set(token.toString(), name);
    select.append(Object.assign(document.createElement('option'), { value: token.toString(), textContent: '@' + name + '（#' + token + '）' }));
  }
  reset();
  if (!select.options.length) { say('このウォレットは CAW NAME TEST を持っていません。', 'error'); return; }
  say(writer.pending()
    ? '前の送信の結果を確認するまで、新しい投稿は止めています。「前の送信結果を確認」を押してください。'
    : '接続しました。本文を入れて「内容を確認して署名」を押してください。', 'ok');
}

async function prepare() {
  reset();
  assert(!writer.pending(), '前の送信結果を確認するまで、新しい投稿は止めています。「前の送信結果を確認」を押してください。');
  const token = selectedToken(), text = currentText();
  assert(token !== null && !textProblem(text), textProblem(text) || '名前を選んでください。');
  say('チェーンと履歴を確かめています…（何も送信しません）');
  const verified = await writer.verify(await synced(), token);
  assert(selectedToken() === token && currentText() === text, '内容が変わりました。もう一度お試しください。');
  say('MetaMaskで署名を確認してください。署名の画面には、本文ではなく計算された値が出ます。署名だけでは送信されません。');
  const body = createBody('post.create', { text, createdAt: verified.block.timestamp });
  const signed = await writer.sign({ verified, body });
  assert(selectedToken() === token && currentText() === text, '内容が変わりました。もう一度お試しください。');
  prepared = { ...signed, text };
  $('ack').disabled = false;
  say('署名を確認しました。手数料の目安：最大 約 ' + formatFee(signed.maxFee) + '（単位は 42）。チェックを入れて「MetaMaskで送信内容を確認」を押してください。', 'ok');
}
export function formatFee(wei) {
  const text = (Number(wei) / 1e18).toFixed(6);
  return text.replace(/0+$/, '').replace(/\.$/, '');
}

function showTransaction(hash) {
  const link = document.createElement('a');
  link.href = EXPLORER + '/tx/' + hash; link.target = '_blank'; link.rel = 'noopener noreferrer';
  link.textContent = '送信した取引を確認：' + hash;
  $('transaction').replaceChildren(link);
}

async function send() {
  assert(prepared && $('ack').checked, '内容と手数料を確認してください。');
  const p = prepared;
  prepared = null;
  const done = await writer.send(p, {
    resync: synced,
    stillSame: () => selectedToken() === p.token && currentText() === p.text,
    onStatus: (text, hash) => { if (hash) showTransaction(hash); say(text); }
  });
  const post = done.snapshot.posts.find((x) => same(x.postId, done.commitment));
  assert(post && post.text === p.text, '記録は送信されましたが、Indexerでの確認は終わっていません。再送しないでください。');
  $('text').value = '';
  $('done').hidden = false;
  say('投稿を記録して、Indexerでも読み取れました。下の「42GRAMで見る」から確かめてください。最終確定は未確認です。', 'ok');
}

async function checkPending() {
  say('前の送信の結果を、チェーンとIndexerで確かめています…（何も送信しません）');
  const result = await writer.checkPending({ resync: synced });
  if (result.hash) showTransaction(result.hash);
  const message = pendingMessage(result);
  reset();
  if (message.recorded) { $('text').value = ''; describe(); $('done').hidden = false; }
  say(message.recorded ? '前の投稿はチェーンに記録され、Indexerでも確認できました。下の「42GRAMで見る」から確かめてください。最終確定は未確認です。' : message.text,
    message.ok ? 'ok' : '');
}

for (const [id, task] of [['switch-network', switchNetwork], ['connect', connect], ['prepare', prepare], ['send', send], ['check-pending', checkPending]]) {
  $(id).addEventListener('click', async () => {
    // One step at a time (a double click must not ask the wallet twice).
    // Checking a previous send only reads, so it is always allowed.
    const exclusive = id !== 'check-pending';
    if (exclusive && busy) return;
    if (exclusive) { busy = true; for (const b of ['prepare', 'send', 'ack']) $(b).disabled = true; }
    try { await task(); }
    catch (error) {
      if (id === 'send' || id === 'prepare') reset();
      if (isRejection(error)) say('MetaMaskで拒否されました。何も送信していません。', 'error');
      else say(id === 'send' && writer.pending()
        ? '取引の送信状態を確認できません。二重送信を防ぐため、再送しないでください。数分待ってから「前の送信結果を確認」を押してください。'
        : (error.shortMessage || error.message || '確認できません。'), 'error');
    } finally {
      if (exclusive) busy = false;
      describe();
      $('ack').disabled = !prepared; $('send').disabled = !prepared || !$('ack').checked;
    }
  });
}
$('ack').addEventListener('change', () => { $('send').disabled = busy || !prepared || !$('ack').checked; });
$('text').addEventListener('input', reset);
$('name-select').addEventListener('change', reset);
window.ethereum?.on?.('accountsChanged', () => location.reload());
window.ethereum?.on?.('chainChanged', () => location.reload());
reset();
if (writer.pending()) say('前の送信の結果を確認するまで、新しい投稿は止めています。「前の送信結果を確認」を押してください。再送しないでください。');
