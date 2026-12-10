// SPDX-License-Identifier: AGPL-3.0-or-later
// V3 placement page (loopback only, /v3/): the owner places CAWDBPAnchorV3
// (validator mode) on Infinite Drive for CAW NAME TEST, confirming the one
// transaction in their own wallet. The page never holds a key. What is "done"
// is always read back from the chain, so a lost answer or a reload cannot
// lead to placing it twice by mistake.
import { BrowserProvider, Contract, ContractFactory, getAddress, keccak256 } from 'ethers';
import artifacts from './names-trial-artifacts.json';
import namesProfile from '../../indexer/real-post-trial/names-trial-profile.json';
import { attemptVerdict, codeHash, expectedRuntime, findCreated, findCreationBlock, sameCode } from './names-trial-core.mjs';
import { NAMES_TRIAL } from './names-trial-contracts.mjs';

const CHAIN = 421018n;
const CHAIN_HEX = '0x66c9a';
const EXPLORER = 'https://scan.infinitedrive.xyz';
const NFT = NAMES_TRIAL.nft;
const $ = (id) => document.getElementById(id);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const say = (text, kind = '') => {
  for (const id of ['status', 'top-status']) { $(id).textContent = text; $(id).dataset.kind = kind; }
};

let provider = null, signer = null, account = null, busy = false, view = null;

const storeKey = () => 'names-v3:v1:' + CHAIN + ':' + account.toLowerCase();
function load() {
  try {
    const value = JSON.parse(localStorage.getItem(storeKey()) || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch { return {}; }
}
function save(record) { localStorage.setItem(storeKey(), JSON.stringify(record)); }

async function assertNetwork() {
  const chain = await provider.send('eth_chainId', []);
  if (BigInt(chain) !== CHAIN) throw new Error('ウォレットのネットワークが 42 Chain ではありません。「42 Chainに切り替える」を押してください。');
  const genesis = await provider.send('eth_getBlockByNumber', ['0x0', false]);
  if (!same(genesis?.hash, NAMES_TRIAL.genesis)) throw new Error('接続先のチェーンが 42 Chain と一致しません。送信しません。');
  // V3 is placed for CAW NAME TEST only: its code must be the one already in use.
  if (keccak256(await provider.getCode(NFT)) !== NAMES_TRIAL.nftCodeHash) throw new Error('CAW NAME TEST のコードが一致しません。送信しません。');
}

const expected = () => expectedRuntime(artifacts.anchorV3);

/** Accepted only when the code is exactly the compiled V3 and it accepts CAW NAME TEST. */
async function verifyPlaced(address) {
  const code = await provider.getCode(address);
  if (!sameCode(code, expected())) return null;
  if (!(await new Contract(address, artifacts.anchorV3.abi, provider).allowedCollection(NFT))) return null;
  return { address: getAddress(address), codeHash: codeHash(code) };
}

/** Everything the page shows, read from the chain. Sends nothing. */
async function readState() {
  await assertNetwork();
  const record = load();
  const [latestNonce, pendingNonce, block] = await Promise.all([
    provider.getTransactionCount(account, 'latest'), provider.getTransactionCount(account, 'pending'), provider.getBlock('latest')
  ]);
  let changed = false, placed = null;
  if (record.anchor?.address) placed = await verifyPlaced(record.anchor.address);
  const attempt = record.attempt;
  if (!placed && attempt) {
    // The answer may have been lost: look at the addresses this account could have created.
    const found = await findCreated({ getCode: (a) => provider.getCode(a), from: account, fromNonce: attempt.nonce,
      toNonce: latestNonce, expected: expected() });
    if (found) placed = await verifyPlaced(found.address);
  }
  if (placed) {
    const keep = record.anchor && same(record.anchor.address, placed.address) ? record.anchor : {};
    const next = { ...placed, block: keep.block ?? null, hash: keep.hash ?? attempt?.hash ?? null };
    if (JSON.stringify(record.anchor) !== JSON.stringify(next)) { record.anchor = next; changed = true; }
  } else if (record.anchor) { delete record.anchor; changed = true; }
  let receipt = null, known = false;
  if (attempt?.hash && !placed) {
    receipt = await provider.getTransactionReceipt(attempt.hash);
    if (!receipt) known = Boolean(await provider.getTransaction(attempt.hash));
  }
  const verdict = attemptVerdict({ attempt, done: Boolean(placed), receipt: receipt && { status: receipt.status }, known,
    latestNonce, pendingNonce, now: block.timestamp });
  if (attempt && verdict !== 'wait') {
    // Keep the block it was placed in (the Indexer starts reading there), then forget the attempt.
    if (placed && record.anchor.block === null) {
      const r = attempt.hash ? await provider.getTransactionReceipt(attempt.hash) : null;
      if (r && same(r.contractAddress, record.anchor.address)) record.anchor.block = r.blockNumber;
      else if (Number.isSafeInteger(attempt.block)) {
        const address = record.anchor.address;
        record.anchor.block = await findCreationBlock({ from: attempt.block, to: block.number,
          hasCodeAt: async (number) => (await provider.getCode(address, number)) !== '0x' });
      }
    }
    delete record.attempt; changed = true;
  }
  if (changed) save(record);
  return { record, done: Boolean(placed), verdict, latestNonce, pendingNonce, now: block.timestamp, blockNumber: block.number };
}

/** What Claude needs to set up the Indexer and the validator. No secrets. */
function summary(record) {
  const a = record.anchor;
  return {
    account, anchorV3: a,
    indexerProfile: a && Number.isSafeInteger(a.block) ? {
      chainId: Number(CHAIN), anchorVersion: 3, genesisBlockHash: NAMES_TRIAL.genesis,
      anchorAddress: a.address, anchorDeploymentBlock: a.block, anchorRuntimeCodeHash: a.codeHash,
      collections: namesProfile.collections, chunkSize: 400, maxBlockCount: 4000, confirmations: 0,
      tokenAddress: namesProfile.tokenAddress
    } : null
  };
}

function render(state) {
  view = state;
  const { done, verdict, record } = state;
  const row = $('step-anchor');
  row.dataset.state = done ? 'done' : verdict === 'wait' ? 'wait' : 'next';
  row.querySelector('.mark').textContent = done ? '✓ 済み' : verdict === 'wait' ? '確認中…' : '← 次';
  row.querySelector('.detail').textContent = record.anchor?.address || '';
  const waiting = !done && verdict === 'wait';
  $('confirm-text').textContent = done ? '置き終わりました。下の「記録」をコピーして、Claude に渡してください。' :
    waiting ? '前の送信の結果を確認しています。まだ送信しないでください。少し待ってから「状態を確認」を押してください。' :
    ['バリデーター方式の投稿コントラクト（CAWDBPAnchorV3）を置きます。',
      '受け付ける名前 NFT：' + NFT + '（CAW NAME TEST）だけ。',
      'だれでもまとめて送れますが、通るのは名前の持ち主が署名した記録だけです。',
      '42 Chain の本番チェーンに記録され、手数料がかかります。置いたものは消せません。'].join('\n');
  $('ack').checked = false; $('ack').disabled = busy || done || waiting;
  $('go').disabled = true;
  $('record').value = done ? JSON.stringify(summary(record), null, 2) : '';
  $('record-box').hidden = !done;
}

async function refresh(message = null) {
  const state = await readState();
  render(state);
  if (message) say(message, 'ok');
  else if (state.done) say('完了しています。下の「記録」をコピーして、Claude に渡してください。', 'ok');
  else if (state.verdict === 'wait') say('前の送信の結果を確認しています。');
  else say('次の手順：V3 の投稿コントラクトを置く');
  return state;
}

function showTransaction(hash) {
  const link = document.createElement('a');
  link.href = EXPLORER + '/tx/' + hash; link.target = '_blank'; link.rel = 'noreferrer';
  link.textContent = '送信した取引を確認：' + hash;
  $('transaction').replaceChildren(link);
}

async function go() {
  if (busy || !view || view.done || !$('ack').checked) return;
  busy = true; $('go').disabled = true; $('ack').disabled = true; $('check').disabled = true;
  let message = null, kind = 'error', sentOk = false;
  try {
    // Read everything again right before sending; stop if anything moved.
    const state = await readState();
    if (state.done || state.verdict === 'wait') throw new Error('状態が変わりました。内容を確認して、もう一度お試しください。');
    if ((await provider.getCode(account)) !== '0x') throw new Error('このウォレットの種類には対応していません。');
    const tx = await new ContractFactory(artifacts.anchorV3.abi, artifacts.anchorV3.bytecode).getDeployTransaction([NFT]);
    const gas = await signer.estimateGas({ ...tx, from: account });
    const record = load();
    record.attempt = { nonce: state.pendingNonce, at: state.now, block: state.blockNumber, hash: null };
    save(record);
    say('MetaMaskで内容を確認してください。高リスクの警告が出たら、拒否してください。');
    let hash;
    try { hash = await signer.sendUncheckedTransaction({ ...tx, gasLimit: gas * 12n / 10n }); }
    catch (error) {
      if (error?.code === 4001 || error?.code === 'ACTION_REJECTED' || error?.info?.error?.code === 4001) {
        const cleared = load(); delete cleared.attempt; save(cleared);
        throw new Error('MetaMaskで拒否されました。送信していません。');
      }
      throw new Error('送信の結果を確認できませんでした。もう一度送信せず、少し待ってから「状態を確認」を押してください。');
    }
    const sent = load();
    if (sent.attempt) { sent.attempt.hash = hash; save(sent); }
    showTransaction(hash);
    say('取引を送信しました。再送せず、チェーンへの記録を待っています…');
    const receipt = await provider.waitForTransaction(hash, 1, 180000).catch(() => null);
    if (!receipt) throw new Error('まだ記録を確認できません。もう一度送信せず、少し待ってから「状態を確認」を押してください。');
    if (receipt.status !== 1) throw new Error('取引は記録されましたが、失敗しました。内容を確認して、もう一度お試しください。');
    if (receipt.contractAddress) {
      const placed = load();
      placed.anchor = { address: getAddress(receipt.contractAddress), block: receipt.blockNumber, hash, codeHash: null };
      save(placed);
    }
    sentOk = true;
  } catch (error) {
    message = error.shortMessage || error.message;
  }
  const state = await readState().catch(() => null);
  busy = false; $('check').disabled = false;
  if (state || view) render(state || view);
  if (sentOk && state?.done) { message = '置き終わりました。下の「記録」をコピーして、Claude に渡してください。'; kind = 'ok'; }
  else if (sentOk) message = '記録は確認できましたが、内容の照合ができませんでした。もう一度送信せず、「状態を確認」を押してください。';
  say(message, kind);
}

async function connect() {
  if (!window.ethereum) throw new Error('ウォレット（MetaMask）が見つかりません。');
  say('MetaMaskの返事を待っています… 小窓が出ないときは、ブラウザー右上のMetaMaskのマークを押してください。');
  provider = new BrowserProvider(window.ethereum);
  const accounts = await provider.send('eth_requestAccounts', []);
  signer = await provider.getSigner(accounts[0]);
  account = getAddress(accounts[0]);
  $('account').textContent = account;
  await refresh();
}
const guarded = (task) => async () => {
  if (busy) return;
  try { await task(); } catch (error) { say(error.shortMessage || error.message, 'error'); }
};
$('switch-network').addEventListener('click', guarded(async () => {
  if (!window.ethereum) throw new Error('ウォレット（MetaMask）が見つかりません。');
  say('MetaMaskの返事を待っています… 小窓が出ないときは、ブラウザー右上のMetaMaskのマークを押してください。');
  await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN_HEX }] });
  say('42 Chain に切り替えました。「ウォレットを接続」を押してください。', 'ok');
}));
$('connect').addEventListener('click', guarded(connect));
$('check').addEventListener('click', guarded(async () => {
  if (!account) throw new Error('先に「ウォレットを接続」を押してください。');
  say('チェーンの状態を確認しています…（何も送信しません）');
  await refresh();
}));
$('ack').addEventListener('change', () => {
  $('go').disabled = busy || !$('ack').checked || !view || view.done || view.verdict === 'wait';
});
$('go').addEventListener('click', go);
$('copy-record').addEventListener('click', guarded(async () => {
  await navigator.clipboard.writeText($('record').value);
  say('記録をコピーしました。', 'ok');
}));
window.ethereum?.on?.('accountsChanged', () => location.reload());
window.ethereum?.on?.('chainChanged', () => location.reload());
