// SPDX-License-Identifier: AGPL-3.0-or-later
// 通し稽古の道具の画面（/rehearsal-token/、このパソコンだけ）：testCAW を作って渡します。
// 送信は、確認のチェックを入れて「MetaMaskで確認する」を押し、MetaMask で承認したときだけです。
import { BrowserProvider, Contract, formatUnits, keccak256 } from 'ethers';
import { CHAIN_ID, TOKEN, TOKEN_ABI, amountOf, mintRequest, readyVerdict, recipientOf } from './rehearsal-token-core.mjs';

const $ = (id) => document.getElementById(id);
const say = (text, kind = '') => { $('status').textContent = text; $('status').dataset.kind = kind; };
const whole = (value) => Number(formatUnits(value, 18)).toLocaleString('en-US', { maximumFractionDigits: 4 });
let provider = null, account = null, token = null, busy = false;

async function check() {
  if (!window.ethereum) throw new Error('MetaMask が見つかりません。');
  provider = new BrowserProvider(window.ethereum);
  [account] = await provider.send('eth_accounts', []);
  $('account').textContent = account || '未接続';
  if (!account) return false;
  const network = await provider.getNetwork();
  token = new Contract(TOKEN, TOKEN_ABI, provider);
  const [code, decimals, minter, mine] = await Promise.all([
    provider.getCode(TOKEN), token.decimals(), token.minter(), token.balanceOf(account)]);
  $('mine').textContent = whole(mine) + ' testCAW';
  const problem = readyVerdict({ chainId: network.chainId, codeHash: keccak256(code), decimals, minter, account });
  if (problem) { say(problem, 'error'); return false; }
  return true;
}

async function showTarget() {
  $('target-balance').textContent = '—';
  try {
    const to = recipientOf($('to').value);
    if (token) $('target-balance').textContent = whole(await token.balanceOf(to)) + ' testCAW';
  } catch { /* shown when sending */ }
}

const guarded = (fn) => async () => {
  if (busy) return;
  busy = true; $('go').disabled = true;
  try { await fn(); } catch (error) { say(error.shortMessage || error.reason || error.message || '失敗しました。', 'error'); }
  finally { busy = false; $('go').disabled = !$('ack').checked; }
};

$('connect').addEventListener('click', guarded(async () => {
  if (!window.ethereum) throw new Error('MetaMask が見つかりません。');
  await window.ethereum.request({ method: 'eth_requestAccounts' });
  if (await check()) say('つなぎました。渡す先と数を入れてください。', 'ok');
  await showTarget();
}));
$('switch-network').addEventListener('click', guarded(async () => {
  await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + CHAIN_ID.toString(16) }] });
}));
$('to').addEventListener('change', showTarget);
$('ack').addEventListener('change', () => { $('go').disabled = busy || !$('ack').checked; });
$('go').addEventListener('click', guarded(async () => {
  const to = recipientOf($('to').value);
  const amount = amountOf($('amount').value);
  say('チェーンを確かめています…（まだ何も送信しません）');
  if (!await check()) return;
  const before = await token.balanceOf(to);
  say('MetaMask で確認してください：' + to + ' に ' + whole(amount) + ' testCAW を作って渡します。');
  const signer = await provider.getSigner(account);
  const sent = await signer.sendTransaction(mintRequest(account, to, amount));
  $('transaction').textContent = '取引：' + sent.hash;
  say('送信しました。記録されるのを待っています…（もう一度押さないでください）');
  const receipt = await sent.wait();
  if (!receipt || receipt.status !== 1) throw new Error('取引が失敗しました。残高を確かめてから、もう一度試してください。');
  const after = await token.balanceOf(to);
  $('target-balance').textContent = whole(after) + ' testCAW';
  $('ack').checked = false;
  say('渡しました（' + whole(before) + ' → ' + whole(after) + ' testCAW）。', 'ok');
}));
window.ethereum?.on?.('accountsChanged', () => location.reload());
window.ethereum?.on?.('chainChanged', () => location.reload());
$('token').textContent = TOKEN;
check().catch(() => {});
