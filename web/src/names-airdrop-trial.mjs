// SPDX-License-Identifier: AGPL-3.0-or-later
// Delivery trial page (loopback only, /airdrop/): the owner tries the launch of
// the CAW NAME contract on Infinite Drive with a trial collection (CAW NAME TEST
// V2, paid in testCAW): place the launcher, prepare testCAW, allow its use,
// launch (the trial names contract, with elonmusk #1 and donaldtrump #2 for
// the owner), then deliver 300 real QL1 names in batches of 60 to made-up
// addresses that nobody holds. Each step is one transaction the owner confirms
// in their own wallet; the page never holds a key. What is "done" is always
// read back from the chain, so a lost answer or a reload cannot lead to
// sending a step twice by mistake. The gas and fee of every step are shown,
// with what delivering all production names would cost at the same prices.
import { BrowserProvider, Contract, ContractFactory, getAddress, keccak256, toUtf8Bytes } from 'ethers';
import artifacts from './names-trial-artifacts.json';
import trial from './names-airdrop-trial.json';
import { attemptVerdict, findCreated, sameCode } from './names-trial-core.mjs';
import { NAMES_TRIAL } from './names-trial-contracts.mjs';
import {
  LAUNCH_COST, ONE, PRODUCTION_NAMES, batchDelivered, doneSteps, drops, feeOf, launchSettings, nextStep,
  productionEstimate, show42, stepList
} from './names-airdrop-trial-core.mjs';

const CHAIN = NAMES_TRIAL.chainId;
const CHAIN_HEX = '0x' + CHAIN.toString(16);
const EXPLORER = 'https://scan.infinitedrive.xyz';
const TOKEN = NAMES_TRIAL.token;
const tokenAbi = ['function minter() view returns (address)', 'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)',
  'function mint(address to, uint256 amount)'];
const STEPS = stepList(trial);
const MARK_HASH = keccak256(toUtf8Bytes(trial.mark));
const whole = (wei) => (BigInt(wei) / ONE).toLocaleString('en-US');
const $ = (id) => document.getElementById(id);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const say = (text, kind = '') => {
  for (const id of ['status', 'top-status']) { $(id).textContent = text; $(id).dataset.kind = kind; }
};

let provider = null, signer = null, account = null, busy = false, view = null;

const storeKey = () => 'names-airdrop-trial:v1:' + CHAIN + ':' + account.toLowerCase();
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
  if (keccak256(await provider.getCode(TOKEN)) !== NAMES_TRIAL.tokenCodeHash) throw new Error('testCAW のコードが一致しません。送信しません。');
}

/** The launcher, when its code is exactly the compiled TrialCawNamesV2Launcher. */
async function verifyLauncher(address) {
  return sameCode(await provider.getCode(address), artifacts.launcherV2.runtime) ? getAddress(address) : null;
}

/** The names contract the launcher placed, when it has exactly the trial's settings. */
async function verifyNames(address) {
  if (!address || /^0x0{40}$/.test(address)) return null;
  const names = new Contract(address, artifacts.namesV2.abi, provider);
  const [caw, root, total, first, count, markText, name, one, two] = await Promise.all([
    names.caw(), names.airdropRoot(), names.airdropTotal(), names.firstMintId(), names.launchCount(), names.mark(), names.name(),
    names.nameOf(1).catch(() => null), names.nameOf(2).catch(() => null)
  ]);
  const ok = same(caw, TOKEN) && root === trial.deploy.root && total === BigInt(trial.deploy.total) &&
    first === BigInt(trial.deploy.firstMintId) && count === 2n && keccak256(toUtf8Bytes(markText)) === MARK_HASH &&
    name === 'CAW NAME TEST V2' && one === 'elonmusk' && two === 'donaldtrump';
  return ok ? getAddress(address) : null;
}

/** Everything the page shows, read from the chain. Sends nothing. */
async function readState() {
  await assertNetwork();
  const record = load();
  const [latestNonce, pendingNonce, block] = await Promise.all([
    provider.getTransactionCount(account, 'latest'), provider.getTransactionCount(account, 'pending'), provider.getBlock('latest')
  ]);
  let changed = false;
  // 1. the launcher (or one placed whose answer never reached the page)
  let launcher = record.launcher ? await verifyLauncher(record.launcher) : null;
  const attempt = record.attempt;
  if (!launcher && attempt?.step === 'launcher') {
    const found = await findCreated({ getCode: (a) => provider.getCode(a), from: account, fromNonce: attempt.nonce,
      toNonce: latestNonce, expected: artifacts.launcherV2.runtime });
    if (found) launcher = getAddress(found.address);
  }
  if (launcher && record.launcher !== launcher) { record.launcher = launcher; changed = true; }
  // 2. the names contract and the deliveries
  let names = null;
  const delivered = trial.batches.map(() => false);
  if (launcher) {
    const placed = await new Contract(launcher, artifacts.launcherV2.abi, provider).names();
    names = await verifyNames(placed);
    if (!names && !/^0x0{40}$/.test(placed)) throw new Error('補助コントラクトが置いた名前コントラクトの内容が、この試験のものと一致しません。送信しません。');
  }
  if (names) {
    const contract = new Contract(names, artifacts.namesV2.abi, provider);
    const ends = trial.batches.flatMap((b) => [b[0], b.at(-1)]);
    const ids = await Promise.all(ends.map((d) => contract.idOf(d.name)));
    const idOf = new Map(ends.map((d, i) => [d.name, ids[i]]));
    trial.batches.forEach((b, i) => { delivered[i] = batchDelivered(b, idOf); });
  }
  // 3. testCAW
  const token = new Contract(TOKEN, tokenAbi, provider);
  const [minter, balance, allowance] = await Promise.all([token.minter(), token.balanceOf(account),
    launcher ? token.allowance(account, launcher) : 0n]);
  const done = doneSteps({ launcher, launched: Boolean(names), balance, allowance, delivered });
  const next = nextStep(STEPS, done);
  // 4. a step sent earlier whose result is not known yet
  let receipt = null, known = false;
  if (attempt?.hash && !done[attempt.step]) {
    receipt = await provider.getTransactionReceipt(attempt.hash);
    if (!receipt) known = Boolean(await provider.getTransaction(attempt.hash));
  }
  const verdict = attemptVerdict({ attempt, done: Boolean(attempt && done[attempt.step]), receipt: receipt && { status: receipt.status },
    known, latestNonce, pendingNonce, now: block.timestamp });
  if (attempt && verdict !== 'wait') { delete record.attempt; changed = true; }
  if (changed) save(record);
  // 5. gas and fees of the steps sent from this page
  const receipts = {};
  for (const step of STEPS) {
    const hash = record.sent?.[step.id];
    if (!hash) continue;
    const r = await provider.getTransactionReceipt(hash);
    if (r && r.status === 1) receipts[step.id] = { hash, gasUsed: r.gasUsed, gasPrice: r.gasPrice, block: r.blockNumber,
      names: step.batch === undefined ? 0 : trial.batches[step.batch].length };
  }
  return { record, launcher, names, done, next, verdict, balance, allowance, isMinter: same(minter, account),
    latestNonce, pendingNonce, now: block.timestamp, blockNumber: block.number, blockGasLimit: block.gasLimit, receipts };
}

/** The transaction for a step. */
async function transactionFor(step, state) {
  if (step.id === 'launcher') return new ContractFactory(artifacts.launcherV2.abi, artifacts.launcherV2.bytecode).getDeployTransaction();
  if (step.id === 'token') {
    if (!state.isMinter) throw new Error('testCAW を作れるのは、testCAW を置いたウォレットだけです。そのウォレットでつないでください。');
    const shortfall = LAUNCH_COST - state.balance;
    return { to: TOKEN, data: new Contract(TOKEN, tokenAbi).interface.encodeFunctionData('mint', [account, shortfall]) };
  }
  if (step.id === 'approve') return { to: TOKEN, data: new Contract(TOKEN, tokenAbi).interface.encodeFunctionData('approve', [state.launcher, LAUNCH_COST]) };
  if (step.id === 'launch') {
    const launcher = new Contract(state.launcher, artifacts.launcherV2.abi);
    return { to: state.launcher, data: launcher.interface.encodeFunctionData('launch', [launchSettings(trial, TOKEN)]) };
  }
  const names = new Contract(state.names, artifacts.namesV2.abi);
  return { to: state.names, data: names.interface.encodeFunctionData('airdrop', [drops(trial.batches[step.batch])]) };
}

/** What the next step will do, in plain words. */
function explain(step, state) {
  const common = '42 Chain の本番チェーンに記録され、手数料（42）がかかります。記録は消せません。';
  if (step.id === 'launcher') return ['配る試験のための補助コントラクト（TrialCawNamesV2Launcher）を置きます。',
    'あとで、試験用の名前コントラクトを置いて、2つの名前をミントするのに使います。1回だけ使えて、何も持ちません。', common];
  if (step.id === 'token') return ['testCAW を ' + whole(LAUNCH_COST - state.balance) + ' tCAW 作って、あなたのウォレットに入れます。',
    'elonmusk と donaldtrump の代金（1個 1,000,000 tCAW）です。testCAW は価値のない試験用です。', common];
  if (step.id === 'approve') return ['補助コントラクト（' + state.launcher + '）に、testCAW を 2,000,000 tCAW まで使ってよいと許可します。', common];
  if (step.id === 'launch') return ['試験用の名前コントラクト（CAW NAME TEST V2）を置き、同じ取引で elonmusk（#1）と donaldtrump（#2）をあなたにミントします。',
    '2,000,000 tCAW が燃やされます。カードには丸い CAW ロゴが入ります。',
    '配る名簿は QL1 の本物の名前 300 個で、届け先は誰も持っていない仮のアドレスです（本物の QL1 の持ち主には届きません）。',
    '管理者はいません。置いたあとで、決まりは変えられません。', common];
  const batch = trial.batches[step.batch];
  return ['QL1 の名前 ' + batch.length + ' 個（#' + batch[0].tokenId + '〜#' + batch.at(-1).tokenId + '）を、試験用の名前コントラクトで配ります。',
    '届け先は、誰も持っていない仮のアドレスです。本物の QL1 の持ち主には届きません。', common];
}

function render(state) {
  view = state;
  const list = $('steps');
  list.replaceChildren(...STEPS.map((step) => {
    const li = document.createElement('li');
    const isNext = state.next?.id === step.id;
    li.dataset.state = state.done[step.id] ? 'done' : isNext && state.verdict === 'wait' ? 'wait' : isNext ? 'next' : '';
    const title = document.createElement('span'); title.textContent = step.title;
    const mark = document.createElement('span'); mark.className = 'mark';
    mark.textContent = state.done[step.id] ? '✓ 済み' : isNext ? (state.verdict === 'wait' ? '確認中…' : '← 次') : '';
    const detail = document.createElement('span'); detail.className = 'detail';
    detail.textContent = step.id === 'launcher' ? state.launcher || '' : step.id === 'launch' ? state.names || '' : '';
    li.append(title, mark, detail);
    return li;
  }));
  const waiting = state.verdict === 'wait';
  $('confirm-text').textContent = !state.next ? 'すべて終わりました。下の「手数料」と「記録」を確認して、記録を Claude に渡してください。' :
    waiting ? '前の送信の結果を確認しています。まだ送信しないでください。少し待ってから「状態を確認」を押してください。' :
    explain(state.next, state).join('\n');
  $('ack').checked = false; $('ack').disabled = busy || !state.next || waiting;
  $('go').disabled = true;
  $('mine').textContent = whole(state.balance) + ' tCAW';
  $('gas-limit').textContent = Number(state.blockGasLimit).toLocaleString('en-US');
  renderFees(state);
  renderCard(state).catch(() => {});
  $('record').value = JSON.stringify(summary(state), null, 2);
  $('record-box').hidden = !state.launcher;
}

function renderFees(state) {
  const rows = STEPS.filter((s) => state.receipts[s.id]).map((s) => {
    const r = state.receipts[s.id];
    const tr = document.createElement('tr');
    for (const text of [s.title, Number(r.gasUsed).toLocaleString('en-US'), show42(feeOf(r))]) {
      const td = document.createElement('td'); td.textContent = text; tr.append(td);
    }
    return tr;
  });
  $('fees').replaceChildren(...rows);
  const total = Object.values(state.receipts).reduce((a, r) => a + feeOf(r), 0n);
  $('fee-total').textContent = rows.length ? show42(total) : '—';
  const perBatch = trial.batches[0].length;
  const estimate = productionEstimate(trial.batches.map((_, i) => state.receipts['batch' + (i + 1)]), PRODUCTION_NAMES, perBatch);
  $('estimate').textContent = estimate ? [
    '本番で ' + PRODUCTION_NAMES.toLocaleString('en-US') + ' 個を配る場合の見込み（この試験と同じ手数料の値段のとき）：',
    '・取引の数：' + estimate.transactions + ' 回（' + perBatch + ' 個ずつ）',
    '・1 個あたり：約 ' + Number(estimate.perNameGas).toLocaleString('en-US') + ' gas',
    '・合計：約 ' + Number(estimate.totalGas).toLocaleString('en-US') + ' gas、約 ' + show42(estimate.fee),
    '・いちばん大きい束：' + Number(estimate.largestBatchGas).toLocaleString('en-US') + ' gas（1ブロックの上限は ' + Number(state.blockGasLimit).toLocaleString('en-US') + ' gas）'
  ].join('\n') : '配る束を送ると、本番の見込みがここに出ます。';
}

/** The elonmusk card, drawn from the trial names contract (read only). */
async function renderCard(state) {
  if (!state.names) { $('card').hidden = true; return; }
  const uri = await new Contract(state.names, artifacts.namesV2.abi, provider).tokenURI(1);
  const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(uri.slice(29)), (c) => c.charCodeAt(0))));
  if (typeof json.image === 'string' && json.image.startsWith('data:image/svg+xml;base64,')) { $('card').src = json.image; $('card').hidden = false; }
}

/** What Claude needs: where things are and what each step cost. No secrets. */
function summary(state) {
  const steps = {};
  for (const [id, r] of Object.entries(state.receipts)) {
    steps[id] = { hash: r.hash, block: r.block, gasUsed: r.gasUsed.toString(), gasPrice: r.gasPrice.toString(), fee: feeOf(r).toString() };
  }
  return { account, chainId: Number(CHAIN), launcher: state.launcher, namesV2: state.names, listRoot: trial.deploy.root,
    blockGasLimit: state.blockGasLimit.toString(), steps };
}

async function refresh(message = null) {
  const state = await readState();
  render(state);
  if (message) say(message, 'ok');
  else if (!state.next) say('すべて終わりました。下の「記録」をコピーして、Claude に渡してください。', 'ok');
  else if (state.verdict === 'wait') say('前の送信の結果を確認しています。');
  else say('次の手順：' + state.next.title);
  return state;
}

function showTransaction(hash) {
  const link = document.createElement('a');
  link.href = EXPLORER + '/tx/' + hash; link.target = '_blank'; link.rel = 'noreferrer';
  link.textContent = '送信した取引を確認：' + hash;
  $('transaction').replaceChildren(link);
}

async function go() {
  if (busy || !view || !view.next || !$('ack').checked) return;
  busy = true; $('go').disabled = true; $('ack').disabled = true; $('check').disabled = true;
  let message = null, kind = 'error', sentOk = false;
  try {
    // Read everything again right before sending; stop if anything moved.
    const state = await readState();
    const step = state.next;
    if (!step || step.id !== view.next.id || state.verdict === 'wait') throw new Error('状態が変わりました。内容を確認して、もう一度お試しください。');
    if ((await provider.getCode(account)) !== '0x') throw new Error('このウォレットの種類には対応していません。');
    const tx = await transactionFor(step, state);
    const gas = await signer.estimateGas({ ...tx, from: account });
    const gasLimit = gas * 12n / 10n;
    if (gasLimit > state.blockGasLimit) throw new Error('この取引は 1 ブロックの上限（' + Number(state.blockGasLimit).toLocaleString('en-US') + ' gas）を超えます。送信しません。');
    const record = load();
    record.attempt = { step: step.id, nonce: state.pendingNonce, at: state.now, block: state.blockNumber, hash: null };
    save(record);
    say('MetaMaskで内容を確認してください。高リスクの警告が出たら、拒否してください。');
    let hash;
    try { hash = await signer.sendUncheckedTransaction({ ...tx, gasLimit }); }
    catch (error) {
      if (error?.code === 4001 || error?.code === 'ACTION_REJECTED' || error?.info?.error?.code === 4001) {
        const cleared = load(); delete cleared.attempt; save(cleared);
        throw new Error('MetaMaskで拒否されました。送信していません。');
      }
      throw new Error('送信の結果を確認できませんでした。もう一度送信せず、少し待ってから「状態を確認」を押してください。');
    }
    const sent = load();
    if (sent.attempt) sent.attempt.hash = hash;
    sent.sent = { ...(sent.sent || {}), [step.id]: hash };
    save(sent);
    showTransaction(hash);
    say('取引を送信しました。再送せず、チェーンへの記録を待っています…');
    const receipt = await provider.waitForTransaction(hash, 1, 180000).catch(() => null);
    if (!receipt) throw new Error('まだ記録を確認できません。もう一度送信せず、少し待ってから「状態を確認」を押してください。');
    if (receipt.status !== 1) throw new Error('取引は記録されましたが、失敗しました。内容を確認して、もう一度お試しください。');
    if (step.id === 'launcher' && receipt.contractAddress) {
      const placed = load(); placed.launcher = getAddress(receipt.contractAddress); save(placed);
    }
    sentOk = true;
  } catch (error) {
    message = error.shortMessage || error.message;
  }
  const state = await readState().catch(() => null);
  busy = false; $('check').disabled = false;
  if (state || view) render(state || view);
  if (sentOk) {
    message = state?.next ? '記録されました。次の手順：' + state.next.title : 'すべて終わりました。下の「記録」をコピーして、Claude に渡してください。';
    kind = 'ok';
  }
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
  $('go').disabled = busy || !$('ack').checked || !view || !view.next || view.verdict === 'wait';
});
$('go').addEventListener('click', go);
$('copy-record').addEventListener('click', guarded(async () => {
  await navigator.clipboard.writeText($('record').value);
  say('記録をコピーしました。', 'ok');
}));
window.ethereum?.on?.('accountsChanged', () => location.reload());
window.ethereum?.on?.('chainChanged', () => location.reload());
