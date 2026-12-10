// SPDX-License-Identifier: AGPL-3.0-or-later
// テストネットの道具の画面（/testnet-token/、このパソコンだけ）：42 Chain Testnet に、
// だれでも 1 日 1 回もらえる testCAW（TestCAWFaucet）を置きます。置いたあとは、
// このウォレットで testCAW をもらい（名前の代金 3,000,000 に使う）、記録を次の手順に渡します。
// 送信は、確認のチェックを入れて MetaMask で承認したときだけです。docs/TESTNET.md。
import { BrowserProvider, Contract, formatUnits } from 'ethers';
import artifact from './testnet-token-artifact.json';
import { selectInfiniteDrive } from './trial-wallet-network.mjs';
import { CHAIN, TOKEN_ABI, chainVerdict, errorWords, nextCommand, parseTokenRecord, placedVerdict, tokenRecord, tokenStoreKey } from './testnet-token-core.mjs';

const $ = (id) => document.getElementById(id);
const say = (text, kind = '') => { $('status').textContent = text; $('status').dataset.kind = kind; };
const whole = (value) => Number(formatUnits(value, 18)).toLocaleString('en-US', { maximumFractionDigits: 4 });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** The wallet must have TEST42 for gas: says where to get it, before MetaMask is asked. */
async function needGas() {
  const balance = await provider.getBalance(account);
  $('gas').textContent = whole(balance) + ' TEST42';
  if (balance === 0n) throw new Error('このウォレットに手数料の TEST42 がありません。テストネットの配布所（' + CHAIN.faucet + '）でこの住所（' + account + '）にもらってから、もう一度押してください。');
}
let provider = null, account = null, record = null, busy = false;

function showRecord() {
  $('record').value = record ? JSON.stringify(record, null, 2) : '';
  $('next').textContent = record ? nextCommand(record) : '—';
  $('token').textContent = record ? record.token : '（まだ置いていません）';
  $('ack').disabled = busy || Boolean(record) || !account;
  $('go').disabled = true;
  $('claim').disabled = busy || !record || !account;
}

async function chainOk() {
  const [chainId, genesis] = await Promise.all([provider.send('eth_chainId', []), provider.send('eth_getBlockByNumber', ['0x0', false])]);
  const problem = chainVerdict({ chainId, genesis: genesis?.hash });
  if (problem) throw new Error(problem);
}

/** A placed token read back from the chain and checked against the build. */
async function verify(address, minter) {
  const token = new Contract(address, TOKEN_ABI, provider);
  const [code, actualMinter, name, symbol, decimals] = await Promise.all([
    provider.getCode(address), token.minter(), token.name(), token.symbol(), token.decimals()]);
  return { token, codeHash: placedVerdict({ code, minter: actualMinter, name, symbol, decimals, account: minter, token: artifact.token }) };
}

async function showBalance() {
  if (!record || !account) { $('mine').textContent = '—'; return; }
  const token = new Contract(record.token, TOKEN_ABI, provider);
  const [mine, next] = await Promise.all([token.balanceOf(account), token.nextClaimAt(account)]);
  $('mine').textContent = whole(mine) + ' testCAW';
  const wait = Number(next) - Math.floor(Date.now() / 1000);
  $('next-claim').textContent = wait > 0 ? 'あと約 ' + Math.ceil(wait / 3600) + ' 時間' : 'いまもらえます';
}

async function connect() {
  if (!window.ethereum) throw new Error('MetaMask が見つかりません。');
  await window.ethereum.request({ method: 'eth_requestAccounts' });
  provider = new BrowserProvider(window.ethereum);
  [account] = await provider.send('eth_accounts', []);
  $('account').textContent = account || '未接続';
  await chainOk();
  $('gas').textContent = whole(await provider.getBalance(account)) + ' TEST42';
  record = null;
  try { record = parseTokenRecord(localStorage.getItem(tokenStoreKey(account)) || ''); } catch { record = null; }
  if (record) {
    await verify(record.token, account);
    say('前に置いた testCAW を、チェーンで確かめました。下の記録を使ってください。', 'ok');
  } else say('つなぎました。まだ置いていません。確認のチェックを入れて「MetaMaskで確認する」を押してください。', 'ok');
  showRecord();
  await showBalance();
}

/** Waits for a transaction's receipt (up to 3 minutes). */
async function receiptOf(hash) {
  for (const end = Date.now() + 180000; Date.now() < end; await sleep(2000)) {
    const receipt = await provider.getTransactionReceipt(hash).catch(() => null);
    if (!receipt) continue;
    if (Number(receipt.status) !== 1) throw new Error('チェーン上で失敗しました（手数料はかかっています）。取引 ' + hash);
    return receipt;
  }
  throw new Error('結果をまだ確認できません（取引 ' + hash + '）。二重に送らないよう、少し待ってから「ウォレットを接続」を押し直してください。');
}

async function place() {
  if (record) throw new Error('もう置いてあります。');
  await chainOk();
  await needGas();
  const signer = await provider.getSigner(account);
  say('MetaMask で確認してください：testCAW（TestCAWFaucet）を 42 Chain Testnet に置きます。手数料は TEST42 です。');
  const hash = await signer.sendUncheckedTransaction({ data: artifact.token.bytecode });
  $('transaction').textContent = '取引：' + CHAIN.explorer + '/tx/' + hash;
  say('送信しました。チェーンへの記録を待っています…');
  const receipt = await receiptOf(hash);
  if (!receipt.contractAddress) throw new Error('置いた住所が読めません。取引 ' + hash);
  const { codeHash } = await verify(receipt.contractAddress, account);
  record = tokenRecord({ token: receipt.contractAddress, codeHash, block: receipt.blockNumber, transaction: hash, minter: account });
  try { localStorage.setItem(tokenStoreKey(account), JSON.stringify(record)); } catch { /* the record is on screen */ }
  say('置きました。コードがビルドと一致することを確かめました。続けて「testCAW をもらう」を押してください。', 'ok');
  showRecord();
  await showBalance();
}

async function claim() {
  await chainOk();
  await needGas();
  const { token } = await verify(record.token, record.minter);
  const next = Number(await token.nextClaimAt(account));
  if (next > Math.floor(Date.now() / 1000)) throw new Error('1 日 1 回です。もう少し待ってください。');
  const signer = await provider.getSigner(account);
  say('MetaMask で確認してください：testCAW を 10,000,000 もらいます。');
  const hash = await signer.sendUncheckedTransaction({ to: record.token, data: token.interface.encodeFunctionData('claim', []) });
  $('transaction').textContent = '取引：' + CHAIN.explorer + '/tx/' + hash;
  await receiptOf(hash);
  say('もらいました。', 'ok');
  await showBalance();
}

const guarded = (fn) => async () => {
  if (busy) return;
  busy = true;
  for (const id of ['go', 'claim', 'connect', 'switch-network']) $(id).disabled = true;
  try { await fn(); } catch (error) { say(errorWords(error), 'error'); }
  finally {
    busy = false;
    $('connect').disabled = false; $('switch-network').disabled = false;
    showRecord();
  }
};

$('chain').textContent = CHAIN.name + '（chainId ' + CHAIN.id + '）、RPC ' + CHAIN.rpc;
$('faucet').href = CHAIN.faucet;
$('switch-network').addEventListener('click', guarded(async () => {
  await selectInfiniteDrive(window.ethereum, { add: true, chain: CHAIN });
  say(CHAIN.name + ' に切り替えました。「ウォレットを接続」を押してください。', 'ok');
}));
$('connect').addEventListener('click', guarded(connect));
$('ack').addEventListener('change', () => { $('go').disabled = busy || !$('ack').checked || Boolean(record); });
$('go').addEventListener('click', guarded(place));
$('claim').addEventListener('click', guarded(claim));
$('copy-record').addEventListener('click', guarded(async () => {
  await navigator.clipboard.writeText($('record').value);
  say('記録をコピーしました。', 'ok');
}));
window.ethereum?.on?.('accountsChanged', () => location.reload());
window.ethereum?.on?.('chainChanged', () => location.reload());
showRecord();
