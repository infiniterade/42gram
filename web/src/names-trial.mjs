// SPDX-License-Identifier: AGPL-3.0-or-later
// Names trial page (loopback only): the owner places a practice token, a trial
// CAW NAME collection and a trial anchor on Infinite Drive and mints one name,
// confirming every transaction in their own wallet. The page never holds a
// key. What is "done" is always read back from the chain, so a lost answer or
// a reload cannot lead to sending the same step twice by mistake.
import { BrowserProvider, Contract, ContractFactory, Interface, formatUnits, getAddress } from 'ethers';
import artifacts from './names-trial-artifacts.json';
import {
  NAME, attemptVerdict, codeHash, expectedRuntime, findCreated, findCreationBlock, networkProfile, sameCode, wholePriceOf
} from './names-trial-core.mjs';

const CHAIN = 421018n;
const CHAIN_HEX = '0x66c9a';
const GENESIS = '0xcdf6d330ca32a6e9d7597c5cf220d77993793a6ea4bc0d8f723ec71f958741ea';
const EXPLORER = 'https://scan.infinitedrive.xyz';
const STEPS = ['token', 'names', 'anchor', 'fund', 'approve', 'mint'];
const TITLES = {
  token: '① testCAW（価値のない練習用トークン）を置く',
  names: '② 試験用 CAW NAME（名前のNFT）を置く',
  anchor: '③ 試験用の投稿コントラクトを置く',
  fund: '④ 自分に testCAW を作る',
  approve: '⑤ 名前の代金として testCAW を使う許可を出す',
  mint: '⑥ 名前をミントする（testCAW を燃やす）'
};
const $ = (id) => document.getElementById(id);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
// The same message is shown next to the top buttons and in the steps area, so
// it is visible wherever the button that was pressed is.
const say = (text, kind = '') => {
  for (const id of ['status', 'top-status']) { $(id).textContent = text; $(id).dataset.kind = kind; }
};
const whole = (value) => BigInt(formatUnits(value, 18).split('.')[0]).toLocaleString('ja-JP');

let provider = null, signer = null, account = null, busy = false, view = null;

const storeKey = () => 'names-trial:v1:' + CHAIN + ':' + account.toLowerCase();
function load() {
  try {
    const value = JSON.parse(localStorage.getItem(storeKey()) || '{}');
    return value && typeof value === 'object' ? { attempts: {}, ...value } : { attempts: {} };
  } catch { return { attempts: {} }; }
}
function save(record) { localStorage.setItem(storeKey(), JSON.stringify(record)); }

async function assertNetwork() {
  const chain = await provider.send('eth_chainId', []);
  if (BigInt(chain) !== CHAIN) throw new Error('ウォレットのネットワークが 42 Chain ではありません。「42 Chainに切り替える」を押してください。');
  const genesis = await provider.send('eth_getBlockByNumber', ['0x0', false]);
  if (!same(genesis?.hash, GENESIS)) throw new Error('接続先のチェーンが 42 Chain と一致しません。送信しません。');
}

const wantedName = () => $('name-input').value.trim();
const contractAt = (key, address, runner = provider) => new Contract(address, artifacts[key].abi, runner);
const immutableOf = (key, record) => (key === 'token' ? account : key === 'names' ? record.token?.address : null);
function constructorArgs(key, record) {
  if (key === 'names') return [record.token.address, ''];
  if (key === 'anchor') return [[record.names.address]];
  return [];
}

/** A placed contract is accepted only when its code is exactly the compiled one and its settings are the expected ones. */
async function verifyPlaced(key, address, record) {
  const expected = expectedRuntime(artifacts[key], immutableOf(key, record));
  const code = await provider.getCode(address);
  if (!sameCode(code, expected)) return null;
  const c = contractAt(key, address);
  if (key === 'token' && !(same(await c.minter(), account) && await c.symbol() === 'tCAW' && await c.decimals() === 18n)) return null;
  if (key === 'names' && !(same(await c.caw(), record.token.address) && await c.name() === 'CAW NAME TEST' && await c.mark() === '')) return null;
  if (key === 'anchor' && !(await c.allowedCollection(record.names.address))) return null;
  return { address: getAddress(address), codeHash: codeHash(code) };
}

/** Everything the page shows, read from the chain. Sends nothing. */
async function readState() {
  await assertNetwork();
  const record = load();
  const [latestNonce, pendingNonce, block] = await Promise.all([
    provider.getTransactionCount(account, 'latest'), provider.getTransactionCount(account, 'pending'), provider.getBlock('latest')
  ]);
  const done = {}, verdicts = {};
  let changed = false;
  for (const key of ['token', 'names', 'anchor']) {
    const before = key === 'token' || (key === 'names' ? done.token : done.names);
    let placed = null;
    if (before && record[key]?.address) placed = await verifyPlaced(key, record[key].address, record);
    const attempt = record.attempts[key];
    if (before && !placed && attempt) {
      // The answer may have been lost: look for the contract at the addresses this account could have created.
      const found = await findCreated({ getCode: (a) => provider.getCode(a), from: account, fromNonce: attempt.nonce,
        toNonce: latestNonce, expected: expectedRuntime(artifacts[key], immutableOf(key, record)) });
      if (found) placed = await verifyPlaced(key, found.address, record);
    }
    if (placed) {
      const knownBlock = record[key]?.address && same(record[key].address, placed.address) ? record[key].block ?? null : null;
      const next = { ...placed, block: knownBlock, hash: record[key]?.hash ?? attempt?.hash ?? null };
      if (JSON.stringify(record[key]) !== JSON.stringify(next)) { record[key] = next; changed = true; }
    } else if (record[key]) { delete record[key]; changed = true; }
    done[key] = Boolean(placed);
  }
  const name = wantedName();
  const info = { name, valid: NAME.test(name), price: null, balance: null, allowance: null, tokenId: null, owner: null, mine: false, taken: false };
  if (done.token) info.balance = await contractAt('token', record.token.address).balanceOf(account);
  if (done.names && info.valid) {
    const names = contractAt('names', record.names.address);
    info.price = await names.priceOf(name.length);
    info.allowance = await contractAt('token', record.token.address).allowance(account, record.names.address);
    const id = await names.idOf(name);
    if (id !== 0n) {
      info.tokenId = id; info.owner = await names.ownerOf(id); info.mine = same(info.owner, account); info.taken = !info.mine;
      if (info.mine) info.card = await names.tokenURI(id);
    }
  }
  done.mint = Boolean(done.anchor && info.mine);
  done.fund = done.mint || Boolean(done.anchor && info.price !== null && info.balance >= info.price);
  done.approve = done.mint || Boolean(done.fund && info.allowance >= info.price);
  for (const key of STEPS) {
    const attempt = record.attempts[key];
    let receipt = null, known = false;
    if (attempt?.hash && !done[key]) {
      receipt = await provider.getTransactionReceipt(attempt.hash);
      if (!receipt) known = Boolean(await provider.getTransaction(attempt.hash));
    }
    verdicts[key] = attemptVerdict({ attempt, done: done[key], receipt: receipt && { status: receipt.status }, known, latestNonce, pendingNonce, now: block.timestamp });
    if (attempt && verdicts[key] !== 'wait') {
      // Keep the block of a placement for the Indexer profile, then forget the finished attempt.
      if (done[key] && record[key] && record[key].block === null) {
        const r = attempt.hash ? receipt || await provider.getTransactionReceipt(attempt.hash) : null;
        if (r && same(r.contractAddress, record[key].address)) record[key].block = r.blockNumber;
        else if (Number.isSafeInteger(attempt.block)) {
          // The receipt never arrived: find the block by asking for the code at earlier blocks.
          const address = record[key].address;
          record[key].block = await findCreationBlock({ from: attempt.block, to: block.number,
            hasCodeAt: async (number) => (await provider.getCode(address, number)) !== '0x' });
        }
      }
      delete record.attempts[key]; changed = true;
    }
  }
  if (done.mint) { record.name = { name, tokenId: info.tokenId.toString() }; changed = true; }
  if (changed) save(record);
  const next = STEPS.find((key) => !done[key]) ?? null;
  return { record, done, verdicts, info, next, latestNonce, pendingNonce, now: block.timestamp, blockNumber: block.number };
}

function explain(key, state) {
  const { info, record } = state;
  const lines = [TITLES[key]];
  if (key === 'token') lines.push('新しいコントラクトを置きます。名前は「testCAW (no value)」、記号は「tCAW」。作れるのは、このウォレットだけです。');
  if (key === 'names') lines.push('新しいコントラクトを置きます。名前は「CAW NAME TEST」。代金のトークン：' + record.token.address + '（①で置いた testCAW）。カードのマークは「＠」。');
  if (key === 'anchor') lines.push('新しいコントラクトを置きます。受け付けるNFT：' + record.names.address + '（②で置いた CAW NAME TEST）だけ。');
  if (key === 'fund') lines.push('送信先：' + record.token.address + '（testCAW）。作る量：' + whole(info.price - info.balance) + ' tCAW（「' + info.name + '」の代金に足りない分）。');
  if (key === 'approve') lines.push('送信先：' + record.token.address + '（testCAW）。' + record.names.address + '（CAW NAME TEST）が ' + whole(info.price) + ' tCAW を使うことを許可します。');
  if (key === 'mint') lines.push('送信先：' + record.names.address + '（CAW NAME TEST）。名前「' + info.name + '」をミントし、' + whole(info.price) + ' tCAW を燃やします。名前はあとから変えられません。');
  lines.push('42 Chain の本番チェーンに記録され、手数料がかかります。置いたものや名前は消せません。');
  return lines.join('\n');
}

function render(state) {
  view = state;
  const { done, verdicts, info, next, record } = state;
  for (const key of STEPS) {
    const row = $('step-' + key);
    row.dataset.state = done[key] ? 'done' : verdicts[key] === 'wait' ? 'wait' : key === next ? 'next' : 'todo';
    row.querySelector('.mark').textContent = done[key] ? '✓ 済み' : verdicts[key] === 'wait' ? '確認中…' : key === next ? '← 次' : '';
    const address = record[key]?.address;
    row.querySelector('.detail').textContent = address ? address : '';
  }
  const note = !info.name ? 'ミントしたい名前を入れてください（半角の a〜z と 0〜9、1〜32文字）。' :
    !info.valid ? '名前に使えるのは、半角の a〜z と 0〜9 だけです（1〜32文字）。' :
    info.taken ? 'この名前は、ほかのウォレットがすでに持っています。別の名前にしてください。' :
    '「' + info.name + '」（' + info.name.length + '文字）の代金：' + wholePriceOf(info.name.length).toLocaleString('ja-JP') + ' tCAW';
  $('name-note').textContent = note;
  $('name-input').disabled = busy || done.mint || ['fund', 'approve', 'mint'].some((key) => verdicts[key] === 'wait');
  const waiting = next && verdicts[next] === 'wait';
  const blocked = !next || waiting || (STEPS.indexOf(next) >= 3 && (!info.valid || info.taken));
  $('confirm-text').textContent = !next ? 'すべての手順が終わりました。' :
    waiting ? '前の送信の結果を確認しています。まだ送信しないでください。少し待ってから「状態を確認」を押してください。' :
    blocked ? '先に、上で名前を決めてください。' : explain(next, state);
  $('ack').checked = false; $('ack').disabled = busy || blocked;
  $('go').disabled = true;
  $('go').textContent = next && !blocked ? 'MetaMaskで「' + TITLES[next].slice(0, 1) + '」を確認する' : 'MetaMaskで確認する';
  if (info.card) {
    try {
      const json = JSON.parse(atob(info.card.split(',')[1]));
      if (/^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(json.image)) { $('card').src = json.image; $('card').hidden = false; }
    } catch { /* no card */ }
  }
  const profile = networkProfile({ chainId: Number(CHAIN), genesisBlockHash: GENESIS, record });
  const summary = { account, testCAW: record.token ?? null, cawNameTest: record.names ?? null, anchor: record.anchor ?? null, name: record.name ?? null, indexerProfile: profile };
  $('record').value = done.token ? JSON.stringify(summary, null, 2) : '';
  $('record-box').hidden = !done.token;
}

async function refresh(message = null) {
  const state = await readState();
  render(state);
  if (message) say(message, 'ok');
  else if (!state.next) say('すべて完了しました。下の「記録」をコピーして保存してください。', 'ok');
  else if (state.verdicts[state.next] === 'wait') say('前の送信の結果を確認しています。');
  else say('次の手順：' + TITLES[state.next]);
  return state;
}

function showTransaction(hash) {
  const link = document.createElement('a');
  link.href = EXPLORER + '/tx/' + hash; link.target = '_blank'; link.rel = 'noreferrer';
  link.textContent = '送信した取引を確認：' + hash;
  $('transaction').replaceChildren(link);
}

async function request(key, state) {
  const { record, info } = state;
  if (key === 'token' || key === 'names' || key === 'anchor') {
    return new ContractFactory(artifacts[key].abi, artifacts[key].bytecode).getDeployTransaction(...constructorArgs(key, record));
  }
  const token = new Interface(artifacts.token.abi), names = new Interface(artifacts.names.abi);
  if (key === 'fund') return { to: record.token.address, data: token.encodeFunctionData('mint', [account, info.price - info.balance]) };
  if (key === 'approve') return { to: record.token.address, data: token.encodeFunctionData('approve', [record.names.address, info.price]) };
  return { to: record.names.address, data: names.encodeFunctionData('mint', [info.name]) };
}

async function go() {
  if (busy || !view?.next || !$('ack').checked) return;
  busy = true; $('go').disabled = true; $('ack').disabled = true; $('check').disabled = true; $('name-input').disabled = true;
  const key = view.next;
  let message = null, kind = 'error', sentOk = false;
  try {
    // Read everything again right before sending; stop if anything moved.
    const state = await readState();
    if (state.next !== key || state.verdicts[key] === 'wait' || state.info.name !== view.info.name) {
      throw new Error('状態が変わりました。内容を確認して、もう一度お試しください。');
    }
    if ((await provider.getCode(account)) !== '0x') throw new Error('このウォレットの種類には対応していません。');
    const tx = await request(key, state);
    const gas = await signer.estimateGas({ ...tx, from: account });
    const record = load();
    record.attempts[key] = { nonce: state.pendingNonce, at: state.now, block: state.blockNumber, hash: null };
    save(record);
    say('MetaMaskで内容を確認してください。高リスクの警告が出たら、拒否してください。');
    let hash;
    try { hash = await signer.sendUncheckedTransaction({ ...tx, gasLimit: gas * 12n / 10n }); }
    catch (error) {
      if (error?.code === 4001 || error?.code === 'ACTION_REJECTED' || error?.info?.error?.code === 4001) {
        const cleared = load(); delete cleared.attempts[key]; save(cleared);
        throw new Error('MetaMaskで拒否されました。送信していません。');
      }
      throw new Error('送信の結果を確認できませんでした。もう一度送信せず、少し待ってから「状態を確認」を押してください。');
    }
    const sent = load();
    if (sent.attempts[key]) { sent.attempts[key].hash = hash; save(sent); }
    showTransaction(hash);
    say('取引を送信しました。再送せず、チェーンへの記録を待っています…');
    const receipt = await provider.waitForTransaction(hash, 1, 180000).catch(() => null);
    if (!receipt) throw new Error('まだ記録を確認できません。もう一度送信せず、少し待ってから「状態を確認」を押してください。');
    if (receipt.status !== 1) throw new Error('取引は記録されましたが、失敗しました。内容を確認して、もう一度お試しください。');
    if (receipt.contractAddress) {
      const placed = load();
      placed[key] = { address: getAddress(receipt.contractAddress), block: receipt.blockNumber, hash, codeHash: null };
      save(placed);
    }
    sentOk = true;
  } catch (error) {
    message = error.shortMessage || error.message;
  }
  // Show where things stand now, read from the chain. The confirmation box is
  // cleared: every send needs a fresh tick. The result message comes last.
  const state = await readState().catch(() => null);
  busy = false; $('check').disabled = false;
  if (state || view) render(state || view);
  if (sentOk && state?.done[key]) {
    message = TITLES[key] + ' が完了しました。' + (state.next ? '次の手順に進めます。' : 'すべて完了です。下の「記録」をコピーして保存してください。');
    kind = 'ok';
  } else if (sentOk) {
    message = '記録は確認できましたが、内容の照合ができませんでした。もう一度送信せず、「状態を確認」を押してください。';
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
  const saved = load();
  if (saved.name?.name && !$('name-input').value) $('name-input').value = saved.name.name;
  if (saved.draftName && !$('name-input').value) $('name-input').value = saved.draftName;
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
let typing = null;
$('name-input').addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(guarded(async () => {
    if (!account) return;
    const record = load(); record.draftName = wantedName(); save(record);
    await refresh();
  }), 400);
});
$('ack').addEventListener('change', () => {
  $('go').disabled = busy || !$('ack').checked || !view?.next || view.verdicts[view.next] === 'wait';
});
$('go').addEventListener('click', go);
$('copy-record').addEventListener('click', guarded(async () => {
  await navigator.clipboard.writeText($('record').value);
  say('記録をコピーしました。', 'ok');
}));
window.ethereum?.on?.('accountsChanged', () => location.reload());
window.ethereum?.on?.('chainChanged', () => location.reload());
