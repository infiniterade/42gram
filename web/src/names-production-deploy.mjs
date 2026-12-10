// SPDX-License-Identifier: AGPL-3.0-or-later
// Production names placement page (loopback only, /place-names/): the owner
// places CawNamesV2 on 42 Chain with real CAW, in the same order as the
// delivery trial (/airdrop/): place the launcher, approve exactly
// the launch cost (1,000,000 CAW per launch name), launch (the names contract,
// with the launch names — elonmusk #1, donaldtrump #2 and the validator's
// 42gramsender #3 — for the owner). There is no delivery list: public minting
// opens at FIRST_MINT_ID as soon as the contract is placed. Each step is one
// transaction the owner confirms in their own wallet; the page never holds
// a key. What is "done" is always read back from the chain, so a lost
// answer or a reload cannot lead to sending a step twice by mistake.
import { BrowserProvider, Contract, ContractFactory, getAddress, keccak256, toUtf8Bytes } from 'ethers';
import launcherArtifacts from './names-production-artifacts-launcher.json';
import namesArtifacts from './names-production-artifacts-names.json';
const artifacts = { launcher: launcherArtifacts.launcher, names: namesArtifacts.names, mark: launcherArtifacts.mark };
import { attemptVerdict, codeHash, findCreated, findCreationBlock, sameCode } from './names-trial-core.mjs';
import { PRODUCTION_PLACEMENT } from './names-production-contracts.mjs';
import { selectInfiniteDrive } from './trial-wallet-network.mjs';
import {
  LAUNCH_COST, LAUNCH_NAMES, ONE, deadDeltaVerdict, doneSteps, expectedNamesRuntime, internalRecordFromParsed, launchSettings,
  namesReadbackVerdict, namesStoreKey, nextStep, parseNamesPlacementRecord, pickRestoredLauncher, sendOutcome,
  startDecision, stepList, LAUNCH_LABEL, FIRST_MINT_ID
} from './names-production-core.mjs';
import { feeOf, show42 } from './names-airdrop-trial-core.mjs';

const CHAIN = PRODUCTION_PLACEMENT.chainId;
const EXPLORER = PRODUCTION_PLACEMENT.chain.explorer;
const CHAIN_NAME = PRODUCTION_PLACEMENT.chain.name;
// The words for where it is recorded and what is paid with: the testnet and the rehearsal use testCAW.
const PRACTICE = Boolean(PRODUCTION_PLACEMENT.rehearsal || PRODUCTION_PLACEMENT.chain.testnet);
const TOKEN_WORD = PRACTICE ? 'testCAW（価値なし）' : '本番 CAW';
const WHERE = PRODUCTION_PLACEMENT.chain.testnet ? '42 Chain Testnet' : '42 Chain の本番チェーン';
const FEE = PRODUCTION_PLACEMENT.chain.currency.symbol;
const TOKEN = PRODUCTION_PLACEMENT.token;
const OWNER = PRODUCTION_PLACEMENT.launchOwner;
const DEAD = PRODUCTION_PLACEMENT.burnAddress;
const MARK_HASH = keccak256(toUtf8Bytes(artifacts.mark));
const tokenAbi = ['function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)',
  'function decimals() view returns (uint8)'];
const STEPS = stepList();
const whole = (wei) => (BigInt(wei) / ONE).toLocaleString('en-US');
const $ = (id) => document.getElementById(id);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const say = (text, kind = '') => {
  for (const id of ['status', 'top-status']) { $(id).textContent = text; $(id).dataset.kind = kind; }
};

let provider = null, signer = null, account = null, busy = false, view = null, startMode = null;

const storeKey = () => namesStoreKey(CHAIN, account);
function load() {
  try {
    const value = JSON.parse(localStorage.getItem(storeKey()) || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch { return {}; }
}
function save(record) { localStorage.setItem(storeKey(), JSON.stringify(record)); }

/** Whether this browser already knows a placement (or the owner said "new"). */
const hasStoredRecord = (record) => Boolean(record.launcher || record.names || record.attempt || record.sent ||
  record.restored || record.mode === 'new');
/** The start gate for a state: with nothing stored, new-vs-restore must be chosen before any send. */
const decisionOf = (state) => startDecision({ hasRecord: hasStoredRecord(state.record), mode: startMode });

async function assertNetwork() {
  const chain = await provider.send('eth_chainId', []);
  if (BigInt(chain) !== CHAIN) throw new Error('ウォレットのネットワークが ' + CHAIN_NAME + ' ではありません。「' + CHAIN_NAME + ' に切り替える」を押してください。');
  const genesis = await provider.send('eth_getBlockByNumber', ['0x0', false]);
  if (!same(genesis?.hash, PRODUCTION_PLACEMENT.genesis)) throw new Error('接続先のチェーンが ' + CHAIN_NAME + ' と一致しません。送信しません。');
  // The real CAW: its code and its decimals must be the ones recorded for production.
  if (keccak256(await provider.getCode(TOKEN)) !== PRODUCTION_PLACEMENT.tokenCodeHash) throw new Error(TOKEN_WORD + ' のコードが一致しません。送信しません。');
  if (await new Contract(TOKEN, tokenAbi, provider).decimals() !== 18n) throw new Error(TOKEN_WORD + ' の decimals が 18 ではありません。送信しません。');
}

/**
 * The launcher, when its code is exactly the compiled CawNamesV2Launcher
 * and it was placed by the owner. The deployer check matters on the paths
 * that adopt a launcher from outside (a pasted record): without it, someone
 * else's unused launcher could be adopted here and the approve would be
 * pointed at it (its launch would then refuse, but only after the wasted
 * approval and gas).
 */
async function verifyLauncher(address) {
  if (!sameCode(await provider.getCode(address), artifacts.launcher.runtime)) return null;
  // No catch: a read that fails must fail the whole read-back, not quietly
  // drop a good record as if the launcher were someone else's.
  const deployer = await new Contract(address, artifacts.launcher.abi, provider).deployer();
  return same(deployer, OWNER) ? getAddress(address) : null;
}

const uriName = (uri) => {
  try {
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(uri.slice(29)), (c) => c.charCodeAt(0))));
    return typeof json.name === 'string' ? json.name : null;
  } catch { return null; }
};

/**
 * A names contract read back from the chain: its code and every getter.
 * The plain getters throw when a read itself fails (an RPC problem). The
 * launch getters (nameOf / ownerOf / tokenURI / mintOpen) are guarded
 * instead: a contract that is not the production one may not have #1/#2
 * at all, and that absence is content the verdict should list, not an
 * exception. But a guarded read that FAILED is not content either — the
 * read is incomplete, and `read.complete` / `read.failedReads` say so.
 * Callers judging a candidate (the scan restore above all) rely on that
 * split: a failed or incomplete read is "unknown", a completed read with
 * wrong values is "checked, not the production one". Mistaking the first
 * for the second would let the scan fall back to another launcher while
 * the one that failed to read is the placement already paid for.
 */
async function readNames(address) {
  const code = await provider.getCode(address);
  const names = new Contract(address, artifacts.names.abi, provider);
  const failedReads = [];
  const guard = (label, call) => call.catch(() => { failedReads.push(label); return null; });
  const [caw, root, total, first, count, markText, contractName, open] = await Promise.all([
    names.caw(), names.airdropRoot(), names.airdropTotal(), names.firstMintId(), names.launchCount(), names.mark(), names.name(),
    guard('mintOpen()', names.mintOpen())
  ]);
  // Every launch name: nameOf, ownerOf and the name on its card (read as name1, owner1, uriName1, …).
  const perName = {};
  await Promise.all(LAUNCH_NAMES.map(async ({ tokenId }) => {
    const [name, owner, uri] = await Promise.all([guard('nameOf(' + tokenId + ')', names.nameOf(tokenId)),
      guard('ownerOf(' + tokenId + ')', names.ownerOf(tokenId)), guard('tokenURI(' + tokenId + ')', names.tokenURI(tokenId))]);
    perName['name' + tokenId] = name; perName['owner' + tokenId] = owner; perName['uriName' + tokenId] = uri && uriName(uri);
  }));
  const read = {
    codeOk: sameCode(code, expectedNamesRuntime(artifacts)), caw, airdropRoot: root, airdropTotal: total,
    firstMintId: first, launchCount: count, mark: markText, expectedMark: artifacts.mark, contractName,
    ...perName, mintOpen: open,
    complete: failedReads.length === 0, failedReads
  };
  return { address: getAddress(address), codeHash: codeHash(code), read };
}

/** The names contract the launcher placed, when its code and every read-back are exactly the production settings. */
async function verifyNames(address) {
  if (!address || /^0x0{40}$/.test(address)) return null;
  const found = await readNames(address);
  if (!found.read.complete) {
    // Not a settings mismatch: the read itself could not be completed, so
    // nothing about the contract's content has been established. Refuse
    // with that reason, never with the mismatch verdict below.
    throw new Error('名前コントラクトの読み取りが完了しませんでした（失敗した読み取り：' + found.read.failedReads.join('、') +
      '）。通信の問題の可能性があるため、内容が一致しないとは扱いません。送信しません。少し待ってから「状態を確認」を押してください。');
  }
  const verdict = namesReadbackVerdict(found.read);
  if (!verdict.ok) {
    throw new Error('補助コントラクトが置いた名前コントラクトの内容が、本番の設定と一致しません。送信しません。\n・' + verdict.problems.join('\n・'));
  }
  return found;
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
  let launcher = record.launcher?.address ? await verifyLauncher(record.launcher.address) : null;
  const attempt = record.attempt;
  if (!launcher && attempt?.step === 'launcher') {
    const found = await findCreated({ getCode: (a) => provider.getCode(a), from: account, fromNonce: attempt.nonce,
      toNonce: latestNonce, expected: artifacts.launcher.runtime });
    if (found) launcher = getAddress(found.address);
  }
  if (launcher && record.launcher?.address !== launcher) { record.launcher = { address: launcher, block: null, hash: null }; changed = true; }
  if (!launcher && record.launcher) { delete record.launcher; changed = true; }
  // 2. the names contract the launcher placed
  let names = null;
  if (launcher) {
    const placed = await new Contract(launcher, artifacts.launcher.abi, provider).names();
    names = await verifyNames(placed);
  }
  if (names) {
    const keep = record.names && same(record.names.address, names.address) ? record.names : {};
    const next = { address: names.address, codeHash: names.codeHash, block: keep.block ?? null, hash: keep.hash ?? null };
    if (JSON.stringify(record.names) !== JSON.stringify(next)) { record.names = next; changed = true; }
  } else if (record.names) { delete record.names; changed = true; }
  // A "restored" flag whose launcher (and everything else) turned out not
  // to be on this chain is no restore at all. Left behind on its own it
  // would satisfy the start gate and let the page place — and pay — again.
  if (record.restored && !record.launcher && !record.names && !record.attempt && !record.sent) {
    delete record.restored; changed = true;
  }
  // 3. real CAW: the owner's balance, the allowance to the launcher, the burn address
  const token = new Contract(TOKEN, tokenAbi, provider);
  const [balance, allowance, deadBalance] = await Promise.all([token.balanceOf(account),
    launcher ? token.allowance(account, launcher) : 0n, token.balanceOf(DEAD)]);
  const done = doneSteps({ launcher, launched: Boolean(names), allowance });
  const next = nextStep(STEPS, done);
  // 4. a step sent earlier whose result is not known yet
  let receipt = null, known = false;
  if (attempt?.hash && !done[attempt.step]) {
    receipt = await provider.getTransactionReceipt(attempt.hash);
    if (!receipt) known = Boolean(await provider.getTransaction(attempt.hash));
  }
  const verdict = attemptVerdict({ attempt, done: Boolean(attempt && done[attempt.step]), receipt: receipt && { status: receipt.status },
    known, latestNonce, pendingNonce, now: block.timestamp });
  if (attempt && verdict !== 'wait') {
    if (attempt.step === 'launch' && attempt.deadBefore != null && names) {
      // The launch went through: keep the burn address's balance from just before it.
      record.deadBeforeLaunch = attempt.deadBefore; changed = true;
    }
    delete record.attempt; changed = true;
  }
  // 5. gas and fees of the steps sent from this page, and the blocks things were placed in
  const receipts = {};
  for (const step of STEPS) {
    const hash = record.sent?.[step.id];
    if (!hash) continue;
    const r = await provider.getTransactionReceipt(hash);
    if (r && r.status === 1) receipts[step.id] = { hash, gasUsed: r.gasUsed, gasPrice: r.gasPrice, block: r.blockNumber };
  }
  // The receipts are the authority for where things were placed: a block
  // or hash carried in a record is adopted only when the receipt agrees
  // (an imported record with a shifted block is corrected here, never
  // trusted — the Indexer profile starts scanning at this block).
  if (receipts.launcher && record.launcher &&
      (record.launcher.block !== receipts.launcher.block || record.launcher.hash !== receipts.launcher.hash)) {
    record.launcher.block = receipts.launcher.block; record.launcher.hash = receipts.launcher.hash; changed = true;
  }
  if (receipts.launch && record.names &&
      (record.names.block !== receipts.launch.block || record.names.hash !== receipts.launch.hash)) {
    record.names.block = receipts.launch.block; record.names.hash = receipts.launch.hash; changed = true;
  }
  if (changed) save(record);
  const deadVerdict = names ? deadDeltaVerdict(record.deadBeforeLaunch != null ? BigInt(record.deadBeforeLaunch) : null, deadBalance) : null;
  return { record, launcher, names, done, next, verdict, balance, allowance, deadBalance, deadVerdict,
    isOwner: same(account, OWNER), latestNonce, pendingNonce, now: block.timestamp, blockNumber: block.number,
    blockGasLimit: block.gasLimit, receipts };
}

/** The transaction for a step. */
async function transactionFor(step, state) {
  if (step.id === 'launcher') return new ContractFactory(artifacts.launcher.abi, artifacts.launcher.bytecode).getDeployTransaction();
  if (step.id === 'approve') return { to: TOKEN, data: new Contract(TOKEN, tokenAbi).interface.encodeFunctionData('approve', [state.launcher, LAUNCH_COST]) };
  const launcher = new Contract(state.launcher, artifacts.launcher.abi);
  return { to: state.launcher, data: launcher.interface.encodeFunctionData('launch', [launchSettings(artifacts.mark)]) };
}

/** What the next step will do, in plain words. The settings are constants; they are shown in full. */
function explain(step, state) {
  const common = WHERE + ' に記録され、手数料（' + FEE + '）がかかります。記録は消せません。コントラクトは監査を受けていません。';
  if (step.id === 'launcher') return ['名前コントラクトを置くための補助コントラクト（CawNamesV2Launcher）を置きます。',
    '次の launch で1回だけ使われます。launch できるのは、このランチャーを置いたウォレット（あなた）だけです。何も持たず、管理者はいません。', common];
  if (step.id === 'approve') return ['補助コントラクト（' + state.launcher + '）に、CAW を ' + whole(LAUNCH_COST) + ' CAW ちょうどまで使ってよいと許可します。',
    'それ以上は許可しません。許可した分は、次の launch で ' + LAUNCH_LABEL + ' の代金として全額燃やされます。', common];
  return ['名前コントラクト（CawNamesV2）を置き、同じ取引で ' + LAUNCH_LABEL + ' をあなたのウォレットにミントします。',
    '#3 42gramsender は公式の送り役の名前です。あとで送り役のウォレットへ移します（手順書の「送り役の名前」）。',
    '代金の ' + whole(LAUNCH_COST) + ' CAW が 0x…dEaD に送られて燃やされます（戻りません）。',
    '設定は固定です：CAW は ' + TOKEN + '、配布リストなし、一般ミントは ID ' + FIRST_MINT_ID + ' から（配置直後に開きます）、カードのマークは caw-mark.png です。',
    '管理者はいません。置いたあとで、価格や設定は変えられません。', common];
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
    detail.textContent = step.id === 'launcher' ? state.launcher || '' : step.id === 'launch' ? state.names?.address || '' : '';
    li.append(title, mark, detail);
    return li;
  }));
  const waiting = state.verdict === 'wait';
  const decision = decisionOf(state);
  $('owner-warning').hidden = state.isOwner;
  $('start-box').hidden = decision.phase === 'ready';
  $('restore-panel').hidden = decision.phase !== 'restore';
  $('confirm-text').textContent = !state.isOwner ? 'つないだウォレットが、持ち主のウォレット（' + OWNER + '）ではありません。名前は送信した人のものになるため、このウォレットでは送信できません。' :
    decision.phase === 'choose' ? 'はじめ方を選んでください。すでに配置を始めたことがある場合は、必ず「既存の配置を復元する」を選んでください。「新規に始める」で進めると、別の名前コントラクトができて、' + whole(LAUNCH_COST) + ' CAW を二重に払うことになります。' :
    decision.phase === 'restore' ? '復元が終わるまで送信はできません。前に使った「記録」を貼るか、「チェーンから探す」を押してください。見つかった配置はチェーンで読み直してから引き継ぎます。' :
    !state.next ? 'すべて終わりました。下の「読み戻し」と「記録」を確認して、記録を保存してください。' :
    waiting ? '前の送信の結果を確認しています。まだ送信しないでください。少し待ってから「状態を確認」を押してください。' :
    state.next.id === 'launch' && state.balance < LAUNCH_COST ? 'CAW の残高が足りません（' + whole(LAUNCH_COST) + ' CAW が必要です）。このウォレットの残高：' + whole(state.balance) + ' CAW。' :
    explain(state.next, state).join('\n');
  $('ack').checked = false; $('ack').disabled = busy || !state.next || waiting || !state.isOwner || !decision.canSend;
  $('go').disabled = true;
  $('mine').textContent = whole(state.balance) + ' CAW';
  $('gas-limit').textContent = Number(state.blockGasLimit).toLocaleString('en-US');
  renderFees(state);
  renderReadback(state);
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
}

/** The read-back of the placed names contract: what the chain itself says. */
function renderReadback(state) {
  const box = $('readback-box');
  if (!state.names) { box.hidden = true; return; }
  box.hidden = false;
  const read = state.names.read;
  const delta = state.deadVerdict;
  $('readback').textContent = [
    '名前コントラクト：' + state.names.address,
    'コードハッシュ：' + state.names.codeHash,
    ...LAUNCH_NAMES.map(({ tokenId, name }) => 'ownerOf(' + tokenId + ') = ' + read['owner' + tokenId] + '（' + name + '）'),
    LAUNCH_NAMES.map(({ tokenId }) => 'nameOf(' + tokenId + ') = ' + read['name' + tokenId]).join('／'),
    '一般ミント：' + (read.mintOpen ? '開いています（ID ' + FIRST_MINT_ID + ' から）' : '開いていません'),
    '燃えた CAW：' + (delta.kind === 'exact' ? 'ちょうど ' + whole(LAUNCH_COST) + ' CAW 増えました（0x…dEaD の残高）' :
      delta.kind === 'unknown' ? 'この画面では launch 前の残高を記録していないため、増えた量は表示できません（0x…dEaD の現在残高：' + whole(state.deadBalance) + ' CAW）' :
      '0x…dEaD の残高は ' + whole(delta.delta) + ' CAW 増えました（' + whole(LAUNCH_COST) + ' CAW ではありません。開発者に知らせてください）')
  ].join('\n');
}

/** The elonmusk card, drawn from the placed names contract (read only). */
async function renderCard(state) {
  if (!state.names) { $('card').hidden = true; return; }
  const uri = await new Contract(state.names.address, artifacts.names.abi, provider).tokenURI(1);
  const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(uri.slice(29)), (c) => c.charCodeAt(0))));
  if (typeof json.image === 'string' && json.image.startsWith('data:image/svg+xml;base64,')) { $('card').src = json.image; $('card').hidden = false; }
}

/** What the developer needs: where things are and what each step cost. No secrets. */
function summary(state) {
  const steps = {};
  for (const [id, r] of Object.entries(state.receipts)) {
    steps[id] = { hash: r.hash, block: r.block, gasUsed: r.gasUsed.toString(), gasPrice: r.gasPrice.toString(), fee: feeOf(r).toString() };
  }
  return {
    account, chainId: Number(CHAIN),
    launcher: state.record.launcher || null,
    namesV2: state.record.names || null,
    productionContracts: {
      token: TOKEN, tokenCodeHash: PRODUCTION_PLACEMENT.tokenCodeHash,
      nft: state.names?.address || null, nftCodeHash: state.names?.codeHash || null
    },
    burn: state.names ? { address: DEAD, before: state.record.deadBeforeLaunch ?? null,
      after: state.deadBalance.toString(), delta: state.deadVerdict.delta?.toString() ?? null, verdict: state.deadVerdict.kind } : null,
    mintOpen: state.names ? state.names.read.mintOpen : null,
    blockGasLimit: state.blockGasLimit.toString(), steps
  };
}

async function refresh(message = null) {
  const state = await readState();
  render(state);
  if (message) say(message, 'ok');
  else if (!state.next) say(sendOutcome(state).text, 'ok');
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
    if (!decisionOf(state).canSend) throw new Error('はじめ方（新規／復元）が選ばれていません。送信しません。');
    if (!state.isOwner) throw new Error('持ち主のウォレットではありません。送信しません。');
    if ((await provider.getCode(account)) !== '0x') throw new Error('このウォレットの種類には対応していません。');
    if (step.id === 'launch' && state.balance < LAUNCH_COST) throw new Error('CAW の残高が足りません（' + whole(LAUNCH_COST) + ' CAW が必要です）。');
    const tx = await transactionFor(step, state);
    const gas = await signer.estimateGas({ ...tx, from: account });
    const gasLimit = gas * 12n / 10n;
    if (gasLimit > state.blockGasLimit) throw new Error('この取引は 1 ブロックの上限（' + Number(state.blockGasLimit).toLocaleString('en-US') + ' gas）を超えます。送信しません。');
    const record = load();
    record.attempt = { step: step.id, nonce: state.pendingNonce, at: state.now, block: state.blockNumber, hash: null,
      ...(step.id === 'launch' ? { deadBefore: state.deadBalance.toString() } : {}) };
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
      const placed = load(); placed.launcher = { address: getAddress(receipt.contractAddress), block: receipt.blockNumber, hash }; save(placed);
    }
    sentOk = true;
  } catch (error) {
    message = error.shortMessage || error.message;
  }
  const state = await readState().catch(() => null);
  busy = false; $('check').disabled = false;
  if (state || view) render(state || view);
  if (sentOk) {
    // A sent step is "complete" only when the read-back afterwards verifies
    // it; a failed read-back is reported as pending, never as completion.
    const outcome = sendOutcome(state);
    message = outcome.text;
    kind = outcome.kind === 'readback-pending' ? 'error' : 'ok';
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
  // Adds the chain to MetaMask with the fixed settings of chains.mjs when it is not there yet.
  await selectInfiniteDrive(window.ethereum, { add: true, chain: PRODUCTION_PLACEMENT.chain });
  say(CHAIN_NAME + ' に切り替えました。「ウォレットを接続」を押してください。', 'ok');
}));
$('connect').addEventListener('click', guarded(connect));
$('check').addEventListener('click', guarded(async () => {
  if (!account) throw new Error('先に「ウォレットを接続」を押してください。');
  say('チェーンの状態を確認しています…（何も送信しません）');
  await refresh();
}));
$('ack').addEventListener('change', () => {
  $('go').disabled = busy || !$('ack').checked || !view || !view.next || view.verdict === 'wait' || !view.isOwner ||
    !decisionOf(view).canSend;
});
$('start-new').addEventListener('click', guarded(async () => {
  if (!account) throw new Error('先に「ウォレットを接続」を押してください。');
  const record = load();
  record.mode = 'new';
  save(record);
  startMode = 'new';
  await refresh('新規に始めます。済んだ手順はないか、チェーンで確認した状態から進めます。');
}));
$('start-restore').addEventListener('click', guarded(async () => {
  if (!account) throw new Error('先に「ウォレットを接続」を押してください。');
  startMode = 'restore';
  if (view) render(view);
  say('復元します。前に使った「記録」を貼るか、「チェーンから探す」を押してください。');
}));
$('import-button').addEventListener('click', guarded(async () => {
  if (!account) throw new Error('先に「ウォレットを接続」を押してください。');
  const parsed = parseNamesPlacementRecord($('import-text').value);
  if (parsed.account && !same(parsed.account, account)) {
    throw new Error('その記録は、つないだウォレット（' + account + '）のものではありません。記録のウォレットでつないでください。');
  }
  // Verify first, in the open, and save only what the chain confirms. The
  // record is checked against this chain; its launcher must be the owner's
  // own placement (the compiled code, and deployer() is the owner — so a
  // record pointing at someone else's unused launcher is refused, and the
  // approve can never be aimed at it); the names it names must be the ones
  // that launcher actually placed, reading back exactly as production. A
  // record that fails any of this — or cannot be read at all — is refused
  // and nothing is stored, so a wrong paste cannot make the page pay twice.
  say('記録をチェーンで確認しています…（何も送信しません）');
  await assertNetwork();
  const launcherAddress = await verifyLauncher(parsed.launcher.address).catch(() => null);
  if (!launcherAddress) {
    throw new Error('その記録のランチャーは、このチェーンで持ち主が置いたものとして確認できませんでした。記録は取り込んでいません。');
  }
  const placed = await new Contract(launcherAddress, artifacts.launcher.abi, provider).names();
  const placedZero = !placed || /^0x0{40}$/.test(placed);
  if (parsed.names && (placedZero || !same(placed, parsed.names.address))) {
    throw new Error('その記録の名前コントラクトは、ランチャーが実際に置いたものと一致しません。記録は取り込んでいません。');
  }
  if (!placedZero) await verifyNames(placed);
  save(internalRecordFromParsed(parsed));
  startMode = null;
  await refresh('記録を取り込みました。チェーンで読み直した状態から再開します。済んだ手順は再実行しません。');
}));
const NAME_MINTED_TOPIC = keccak256(toUtf8Bytes('NameMinted(uint256,address,string,uint256)'));
const topicOfId = (id) => '0x' + BigInt(id).toString(16).padStart(64, '0');

/**
 * One launcher found by the scan, checked as far as the chain allows. A
 * read that fails partway is checkFailed ("unknown"), never "not placed"
 * or "not verified": the restore must stop rather than adopt another
 * candidate, because the one that failed to read may be the placement
 * that was already paid for. A completed read with wrong values is a
 * negative result, not a failure.
 */
async function checkScanCandidate(candidate) {
  const base = { address: candidate.address, nonce: candidate.nonce };
  let placed;
  try {
    placed = await new Contract(candidate.address, artifacts.launcher.abi, provider).names();
  } catch { return { ...base, launched: false, namesOk: false, checkFailed: true }; }
  if (!placed || /^0x0{40}$/.test(placed)) return { ...base, launched: false, namesOk: false };
  let found;
  try {
    found = await readNames(placed);
  } catch { return { ...base, launched: true, namesOk: false, checkFailed: true }; }
  // An incomplete read (one of the guarded getters failed) is "unknown",
  // exactly like a read that threw: this candidate may be the placement
  // that was already paid for, so the scan must stop rather than classify
  // it as "checked, not the production one" and fall back to a newer,
  // unused launcher.
  if (!found.read.complete) return { ...base, launched: true, namesOk: false, checkFailed: true };
  const ok = namesReadbackVerdict(found.read).ok;
  return { ...base, launched: true, namesOk: ok, names: ok ? found : null };
}

/**
 * The transaction that launched a names contract, pinned down from its
 * initial mints: #1 and #2 are minted exactly once each, inside the launch
 * itself, in the block the contract appeared. Returns { hash, block }, or
 * null when it cannot be pinned down — the caller then stops instead of
 * saving a half-complete record that would strand a paid placement at the
 * anchor step (which binds to the launch transaction).
 */
async function findLaunchTransaction(namesAddress) {
  const latest = await provider.getBlockNumber();
  const block = await findCreationBlock({ from: 0, to: latest,
    hasCodeAt: async (number) => (await provider.getCode(namesAddress, number)) !== '0x' });
  if (block === null) return null;
  const byId = await Promise.all(LAUNCH_NAMES.map(({ tokenId }) =>
    provider.getLogs({ address: namesAddress, topics: [NAME_MINTED_TOPIC, topicOfId(tokenId)], fromBlock: block, toBlock: block })));
  const hashes = byId.map((logs) => new Set(logs.map((l) => String(l.transactionHash).toLowerCase())));
  const common = [...hashes[0]].filter((h) => hashes.every((set) => set.has(h)));
  if (common.length !== 1) return null;
  const receipt = await provider.getTransactionReceipt(common[0]).catch(() => null);
  if (!receipt || receipt.status !== 1 || receipt.blockNumber !== block) return null;
  return { hash: common[0], block };
}

$('scan-button').addEventListener('click', guarded(async () => {
  if (!account) throw new Error('先に「ウォレットを接続」を押してください。');
  say('チェーンを探しています…（何も送信しません）');
  const latestNonce = await provider.getTransactionCount(account, 'latest');
  const candidates = [];
  for (let from = 0; from < latestNonce;) {
    // findCreated scans one window of nonces; step through all of them.
    const found = await findCreated({ getCode: (a) => provider.getCode(a), from: account, fromNonce: from,
      toNonce: latestNonce, expected: artifacts.launcher.runtime });
    if (found) { candidates.push(found); from = found.nonce + 1; }
    else from += 24;
  }
  const checked = [];
  for (const candidate of candidates) checked.push(await checkScanCandidate(candidate));
  const pick = pickRestoredLauncher(checked);
  if (pick.unknown) {
    throw new Error('チェーンの読み取りが途中で失敗したため、配置があるかどうか分かりませんでした（不明）。分からないまま別の候補や新規に進むと、' + whole(LAUNCH_COST) + ' CAW を二重に払うおそれがあるため、ここで止めます。少し待って、もう一度「チェーンから探す」を押してください。');
  }
  if (pick.ambiguous) throw new Error('確認済みの配置が複数見つかりました。どちらが本番か画面では決めません。開発者に知らせてください。');
  if (!pick.address) throw new Error('このウォレットが置いた補助コントラクトは、チェーンに見つかりませんでした。まだ配置していない場合は「新規に始める」を選んでください。');
  const record = load();
  record.launcher = { address: getAddress(pick.address), block: null, hash: null };
  record.restored = true;
  const adopted = checked.find((c) => same(c.address, pick.address));
  if (pick.verified && adopted?.names) {
    // Recover the launch itself, so the restored record is complete: the
    // anchor page binds to the launch transaction, and the Indexer profile
    // starts at its block. Nothing is saved until this succeeds.
    const launch = await findLaunchTransaction(adopted.names.address).catch(() => null);
    if (!launch) {
      throw new Error('名前コントラクトは見つかりましたが、その launch の取引をチェーンで特定できませんでした。記録は保存していません。少し待って、もう一度「チェーンから探す」を押してください。');
    }
    record.names = { address: adopted.names.address, codeHash: adopted.names.codeHash, block: launch.block, hash: launch.hash };
    record.sent = { ...(record.sent || {}), launch: launch.hash };
  }
  save(record);
  startMode = null;
  await refresh(pick.verified ? '配置が見つかりました。チェーンで読み直した状態から再開します。済んだ手順は再実行しません。' :
    '補助コントラクトが見つかりました。チェーンで読み直した状態から再開します。');
}));
$('go').addEventListener('click', go);
$('copy-record').addEventListener('click', guarded(async () => {
  await navigator.clipboard.writeText($('record').value);
  say('記録をコピーしました。', 'ok');
}));
window.ethereum?.on?.('accountsChanged', () => location.reload());
window.ethereum?.on?.('chainChanged', () => location.reload());

// The fixed settings, shown for the owner to eyeball before anything is sent.
$('settings').textContent = [
  'チェーン：' + CHAIN_NAME + '（chainId ' + CHAIN + '）',
  'CAW：' + TOKEN,
  'CAW のコードハッシュ：' + PRODUCTION_PLACEMENT.tokenCodeHash,
  'マーク：assets/caw-mark.png（データURI ' + artifacts.mark.length.toLocaleString('en-US') + ' 文字、指紋 ' + MARK_HASH + '）',
  '配布リスト：なし（airdropRoot = 0、airdropTotal = 0）',
  '一般ミントの開始 ID：' + FIRST_MINT_ID,
  'ローンチ名：' + LAUNCH_LABEL + '（各 1,000,000 CAW、合計 ' + whole(LAUNCH_COST) + ' CAW を燃やす）。#3 は公式の送り役の名前で、あとで送り役のウォレットへ移す',
  'ローンチ名の受け取り：' + OWNER + '（launch を送ったウォレットが受け取ります）',
  'ランチャーは、置いたウォレット以外は launch できません（コントラクトで固定）'
].join('\n');
