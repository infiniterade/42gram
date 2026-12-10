// SPDX-License-Identifier: AGPL-3.0-or-later
// Production Anchor placement page (loopback only, /place-anchor/): the
// owner places CAWDBPAnchorV4Bound (RC3, bound-v3: posting keys; a revoked key never comes back) on 42 Chain for the production
// CAW NAME collection placed with /place-names/, confirming the one
// transaction in their own wallet. The page never holds a key. What is
// "done" is always read back from the chain, so a lost answer or a reload
// cannot lead to placing it twice by mistake.
import { BrowserProvider, Contract, ContractFactory, Interface, getAddress, getCreateAddress, keccak256 } from 'ethers';
import namesArtifacts from './names-production-artifacts-names.json';
import anchorArtifacts from './names-production-artifacts-anchor.json';
import launcherArtifacts from './names-production-artifacts-launcher.json';
const artifacts = { names: namesArtifacts.names, anchorBound: anchorArtifacts.anchorBound,
  launcher: launcherArtifacts.launcher, mark: launcherArtifacts.mark };
import { attemptVerdict, codeHash, findCreated, findCreationBlock, sameCode } from './names-trial-core.mjs';
import { PRODUCTION_PLACEMENT } from './names-production-contracts.mjs';
import { selectInfiniteDrive } from './trial-wallet-network.mjs';
import {
  LAUNCH_NAMES, anchorReadbackVerdict, anchorStoreKey, creationTxVerdict, expectedAnchorRuntime, expectedNamesRuntime,
  launchMintEventsVerdict, launchSettingsMatch, namesForAnchorVerdict, namesStoreKey, parseNamesPlacementRecord,
  productionProfile
} from './names-production-core.mjs';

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
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const tokenAbi = ['function decimals() view returns (uint8)'];
const $ = (id) => document.getElementById(id);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const say = (text, kind = '') => {
  for (const id of ['status', 'top-status']) { $(id).textContent = text; $(id).dataset.kind = kind; }
};

let provider = null, signer = null, account = null, busy = false, view = null;

const storeKey = () => anchorStoreKey(CHAIN, account);
function load() {
  try {
    const value = JSON.parse(localStorage.getItem(storeKey()) || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch { return {}; }
}
function save(record) { localStorage.setItem(storeKey(), JSON.stringify(record)); }
/**
 * The names placement record this page is bound to: one imported here, or
 * the names page's own stored record on this PC. Parsed and normalized;
 * null when there is none (an address typed alone is never enough).
 */
function resolveNamesRecord() {
  const own = load();
  for (const text of [own.importedNamesRecordText, (() => {
    try { return localStorage.getItem(namesStoreKey(CHAIN, account)); } catch { return null; }
  })()]) {
    if (!text) continue;
    try { return parseNamesPlacementRecord(text); } catch { /* not a record: ignore */ }
  }
  return null;
}

async function assertNetwork() {
  const chain = await provider.send('eth_chainId', []);
  if (BigInt(chain) !== CHAIN) throw new Error('ウォレットのネットワークが ' + CHAIN_NAME + ' ではありません。「' + CHAIN_NAME + ' に切り替える」を押してください。');
  const genesis = await provider.send('eth_getBlockByNumber', ['0x0', false]);
  if (!same(genesis?.hash, PRODUCTION_PLACEMENT.genesis)) throw new Error('接続先のチェーンが ' + CHAIN_NAME + ' と一致しません。送信しません。');
  if (keccak256(await provider.getCode(TOKEN)) !== PRODUCTION_PLACEMENT.tokenCodeHash) throw new Error(TOKEN_WORD + ' のコードが一致しません。送信しません。');
  if (await new Contract(TOKEN, tokenAbi, provider).decimals() !== 18n) throw new Error(TOKEN_WORD + ' の decimals が 18 ではありません。送信しません。');
}

/** The names address typed on the page, or null when it is not an address. */
function typedNamesAddress() {
  const text = $('names-address').value.trim();
  return /^0x[0-9a-fA-F]{40}$/.test(text) ? getAddress(text) : null;
}

const launcherIface = new Interface(artifacts.launcher.abi);
const namesIface = new Interface(artifacts.names.abi);

/**
 * A creation transaction (the launcher's, or the anchor's), fetched by its
 * recorded hash when there is one, else found in the block where the
 * contract's code first appears: the creation in that block sent by the
 * owner whose receipt produced this address. Returns { tx, receipt }, or
 * null when it cannot be found — the caller's verdict then fails, on both
 * the fresh path and the recovery path alike.
 */
async function fetchCreation(address, { hash = null, blockHint = null } = {}) {
  if (hash) {
    const [tx, receipt] = await Promise.all([
      provider.getTransaction(hash).catch(() => null), provider.getTransactionReceipt(hash).catch(() => null)
    ]);
    if (tx && receipt) return { tx, receipt };
  }
  let blockNo = Number.isSafeInteger(blockHint) ? blockHint : null;
  if (blockNo === null) {
    const latest = await provider.getBlockNumber();
    blockNo = await findCreationBlock({ from: 0, to: latest,
      hasCodeAt: async (number) => (await provider.getCode(address, number)) !== '0x' });
  }
  if (blockNo === null) return null;
  const blk = await provider.getBlock(blockNo, true).catch(() => null);
  if (!blk) return null;
  for (const entry of blk.transactions) {
    // A block lists its transactions as hashes unless they were fetched;
    // resolve each hash before judging it.
    const t = typeof entry === 'string' ? await provider.getTransaction(entry).catch(() => null) : entry;
    if (!t || t.to !== null || !same(t.from, OWNER)) continue;
    const receipt = await provider.getTransactionReceipt(t.hash).catch(() => null);
    if (receipt && receipt.contractAddress && same(receipt.contractAddress, address)) return { tx: t, receipt };
  }
  return null;
}

/**
 * A names contract counts for the anchor only when it is bound to the names
 * page's placement record and the chain agrees with that record: the
 * record's launcher holds exactly the compiled code, was created by the
 * owner in a creation transaction carrying the compiled creation code, and
 * its names() is this contract; the recorded launch transaction succeeded,
 * went to that launcher, decodes to the production launch() call, contains
 * the two initial mints, and created this contract; the names' starting
 * block is the launch receipt's own block; and the contract itself reads
 * back exactly like the production placement. A look-alike placement with
 * identical settings has identical code, so the record binding — never the
 * typed address alone — is what decides.
 */
async function verifyNames(address) {
  const record = resolveNamesRecord();
  const bound = record?.names && same(record.names.address, address) ? record : null;
  const code = await provider.getCode(address);
  const names = new Contract(address, artifacts.names.abi, provider);
  const [caw, root, total, first, count, markText, contractName, open] = await Promise.all([
    names.caw().catch(() => null), names.airdropRoot().catch(() => null), names.airdropTotal().catch(() => null),
    names.firstMintId().catch(() => null), names.launchCount().catch(() => null), names.mark().catch(() => null),
    names.name().catch(() => null), names.mintOpen().catch(() => null)
  ]);
  // Every launch name's nameOf and ownerOf (as name1, owner1, …).
  const perName = {};
  await Promise.all(LAUNCH_NAMES.map(async ({ tokenId }) => {
    perName['name' + tokenId] = await names.nameOf(tokenId).catch(() => null);
    perName['owner' + tokenId] = await names.ownerOf(tokenId).catch(() => null);
  }));
  let pairing = { recordBound: false };
  let launchBlock = null;
  if (bound) {
    const launcher = new Contract(bound.launcher.address, artifacts.launcher.abi, provider);
    const [launcherCode, deployer, placedNames] = await Promise.all([
      provider.getCode(bound.launcher.address), launcher.deployer().catch(() => null), launcher.names().catch(() => null)
    ]);
    // The launcher's own creation must be the owner's, carrying exactly the
    // compiled creation code — the record's launcher is a claim until the
    // transaction that produced it checks out.
    const launcherCreation = await fetchCreation(bound.launcher.address, {
      hash: bound.launcher.hash ?? bound.sent?.launcher ?? null, blockHint: bound.launcher.block });
    const launcherCreationOk = creationTxVerdict({ tx: launcherCreation?.tx ?? null, receipt: launcherCreation?.receipt ?? null,
      from: OWNER, address: bound.launcher.address, data: artifacts.launcher.bytecode });
    let launchReceiptOk = false, launchCreatesOk = false, launchCallOk = false, launchMintsOk = false;
    if (bound.launchHash) {
      const [receipt, tx] = await Promise.all([
        provider.getTransactionReceipt(bound.launchHash).catch(() => null),
        provider.getTransaction(bound.launchHash).catch(() => null)
      ]);
      launchReceiptOk = Boolean(receipt && receipt.status === 1 && tx && tx.to && same(tx.to, bound.launcher.address));
      launchCreatesOk = launchReceiptOk && same(getCreateAddress({ from: bound.launcher.address, nonce: 1 }), address);
      if (launchReceiptOk) {
        // The block the Indexer starts from is the launch receipt's own —
        // never a number the record merely claims (the verdict compares).
        launchBlock = receipt.blockNumber;
        // The payload itself must decode to the production launch() call:
        // any other successful transaction to the same launcher (a getter
        // run as a transaction, a failed-shape call) is not a launch.
        let decoded = null;
        try { decoded = launcherIface.parseTransaction({ data: tx.data ?? tx.input, value: tx.value }); } catch { decoded = null; }
        launchCallOk = Boolean(decoded && decoded.name === 'launch' && launchSettingsMatch(decoded.args[0], artifacts.mark));
        // And the transaction must contain the two initial mints, to the owner.
        const mints = [];
        for (const log of receipt.logs ?? []) {
          if (!same(log.address, address)) continue;
          try {
            const parsed = namesIface.parseLog({ topics: log.topics, data: log.data });
            if (parsed && parsed.name === 'NameMinted') {
              mints.push({ event: 'NameMinted', tokenId: parsed.args.tokenId, owner: parsed.args.owner, tokenName: parsed.args.name });
            }
          } catch { /* a log of another event: not a mint */ }
        }
        launchMintsOk = launchMintEventsVerdict(mints);
      }
    }
    pairing = { recordBound: true, launcherCodeOk: sameCode(launcherCode, artifacts.launcher.runtime),
      launcherCreationOk,
      deployerOk: Boolean(deployer) && same(deployer, OWNER),
      launcherNamesOk: Boolean(placedNames) && same(placedNames, address), launchReceiptOk, launchCreatesOk,
      launchCallOk, launchMintsOk, launchBlock, recordedBlock: bound.names.block ?? null };
  }
  const verdict = namesForAnchorVerdict({ ...pairing,
    codeOk: sameCode(code, expectedNamesRuntime(artifacts)),
    recordedCodeHash: bound?.names.codeHash ?? null, codeHash: codeHash(code),
    caw: caw ?? ZERO_ADDRESS, airdropRoot: root, firstMintId: first, airdropTotal: total, launchCount: count,
    mark: markText, expectedMark: artifacts.mark, contractName, ...perName, mintOpen: open });
  return { address: getAddress(address), codeHash: codeHash(code), block: launchBlock ?? bound?.names.block ?? null, verdict };
}

/**
 * The anchor, read back: its code and token, and its creation. The
 * collections an anchor allows live in storage, so two anchors with
 * different acceptance lists have identical runtime code; only the
 * creation transaction proves this one was made by the owner as exactly
 * the production deployment (the production CAW, and the one names
 * collection it is being checked against). `hint` carries any recorded
 * creation hash/block (this page's record, or an in-flight attempt); the
 * same check runs on the fresh path and on recovery.
 */
async function verifyAnchor(address, namesAddress, hint = {}) {
  const code = await provider.getCode(address);
  if (!sameCode(code, expectedAnchorRuntime(artifacts))) return null;
  const anchor = new Contract(address, artifacts.anchorBound.abi, provider);
  if (!same(await anchor.token(), TOKEN)) return null;
  let creationOk = false;
  if (namesAddress) {
    const expectedData = (await new ContractFactory(artifacts.anchorBound.abi, artifacts.anchorBound.bytecode)
      .getDeployTransaction(TOKEN, [namesAddress])).data;
    const creation = await fetchCreation(address, hint);
    creationOk = creationTxVerdict({ tx: creation?.tx ?? null, receipt: creation?.receipt ?? null,
      from: OWNER, address, data: expectedData });
  }
  return { address: getAddress(address), codeHash: codeHash(code), anchor, creationOk };
}

/** Everything the page shows, read from the chain. Sends nothing. */
async function readState() {
  await assertNetwork();
  const record = load();
  const [latestNonce, pendingNonce, block] = await Promise.all([
    provider.getTransactionCount(account, 'latest'), provider.getTransactionCount(account, 'pending'), provider.getBlock('latest')
  ]);
  // 1. the names contract this anchor will accept
  const typed = typedNamesAddress();
  const names = typed ? await verifyNames(typed) : null;
  if (names && names.verdict.ok && names.block === null) {
    names.block = await findCreationBlock({ from: 0, to: block.number,
      hasCodeAt: async (number) => (await provider.getCode(names.address, number)) !== '0x' });
  }
  // 2. the anchor (or one placed whose answer never reached the page)
  let changed = false, placed = null;
  const attempt = record.attempt;
  const anchorHint = { hash: record.anchor?.hash ?? attempt?.hash ?? null,
    blockHint: record.anchor?.block ?? attempt?.block ?? null };
  if (record.anchor?.address) placed = await verifyAnchor(record.anchor.address, names?.address ?? null, anchorHint);
  if (!placed && attempt) {
    const found = await findCreated({ getCode: (a) => provider.getCode(a), from: account, fromNonce: attempt.nonce,
      toNonce: latestNonce, expected: expectedAnchorRuntime(artifacts) });
    if (found) placed = await verifyAnchor(found.address, names?.address ?? null, anchorHint);
  }
  let allowed = null;
  if (placed && names?.verdict.ok) allowed = await placed.anchor.allowedCollection(names.address);
  const anchorVerdict = placed ? anchorReadbackVerdict({ codeOk: true, token: TOKEN, allowed: allowed ?? false,
    creationOk: placed.creationOk }) : null;
  const done = Boolean(placed && names?.verdict.ok && anchorVerdict?.ok);
  if (placed) {
    const keep = record.anchor && same(record.anchor.address, placed.address) ? record.anchor : {};
    const next = { address: placed.address, codeHash: placed.codeHash, block: keep.block ?? null, hash: keep.hash ?? attempt?.hash ?? null };
    if (JSON.stringify(record.anchor) !== JSON.stringify(next)) { record.anchor = next; changed = true; }
  } else if (record.anchor) { delete record.anchor; changed = true; }
  let receipt = null, known = false;
  if (attempt?.hash && !done) {
    receipt = await provider.getTransactionReceipt(attempt.hash);
    if (!receipt) known = Boolean(await provider.getTransaction(attempt.hash));
  }
  const verdict = attemptVerdict({ attempt, done, receipt: receipt && { status: receipt.status }, known,
    latestNonce, pendingNonce, now: block.timestamp });
  if (attempt && verdict !== 'wait') {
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
  return { record, names, placed, allowed, anchorVerdict, done, verdict, isOwner: same(account, OWNER),
    latestNonce, pendingNonce, now: block.timestamp, blockNumber: block.number };
}

/** What the developer needs to fill the production settings. No secrets. Only a fully verified pair is ever output. */
function summary(state) {
  if (!state.done) return null;
  const a = state.record.anchor;
  const n = state.names?.verdict.ok ? state.names : null;
  return {
    account,
    namesV2: n ? { address: n.address, codeHash: n.codeHash, block: n.block } : null,
    anchorV4Bound: a || null,
    productionContracts: {
      token: TOKEN, tokenCodeHash: PRODUCTION_PLACEMENT.tokenCodeHash,
      nft: n?.address || null, nftCodeHash: n?.codeHash || null,
      anchor: a?.address || null, anchorCodeHash: a?.codeHash || null
    },
    indexerProfile: productionProfile({ names: n, anchor: a })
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
  const namesOk = state.names?.verdict.ok;
  $('owner-warning').hidden = state.isOwner;
  $('names-status').textContent = !state.names ? '名前コントラクトの住所を入力してください（名前配置ページの「記録」にある住所です）。住所だけでは受け付けず、記録との結び付きとチェーンの読み直しで確かめます。' :
    namesOk ? '名前コントラクトを確認しました：' + state.names.address + '（コードハッシュ ' + state.names.codeHash + '）' :
    'その住所は本番の名前コントラクトとして確認できません：\n・' + state.names.verdict.problems.join('\n・');
  $('names-status').dataset.kind = state.names ? (namesOk ? 'ok' : 'error') : '';
  $('confirm-text').textContent = done ? '置き終わりました。下の「記録」をコピーして、保存してください。' :
    !state.isOwner ? 'つないだウォレットが、持ち主のウォレット（' + OWNER + '）ではありません。配置の記録を予定と揃えるため、このウォレットでは送信できません。持ち主のウォレットでつないでください。' :
    waiting ? '前の送信の結果を確認しています。まだ送信しないでください。少し待ってから「状態を確認」を押してください。' :
    !namesOk ? '先に、名前コントラクトの住所を確認してください。Anchor は、その名前コントラクトだけを受け付ける形で置かれます。' :
    state.placed && !state.allowed ? 'このウォレットが置いた Anchor は見つかりましたが、この名前コントラクトを受け付けていません。内容を確認して、開発者に知らせてください。' :
    state.placed ? 'このウォレットが置いた Anchor は見つかりましたが、正規の組合せとして確認できないため、「記録」は出しません。内容を確認して、開発者に知らせてください。' :
    ['CAW の支払いつきの投稿コントラクト（CAWDBPAnchorV4Bound、RC3：投稿用の鍵つき）を置きます。',
      '受け付ける名前 NFT：' + state.names.address + '（CAW NAME）だけ。',
      '預けるトークン：' + TOKEN + '（' + (PRACTICE ? 'testCAW、価値なし' : '本物の CAW') + '）。',
      '投稿・いいね・ReCAW・フォローのたびに、caw.is と同じ枚数の CAW が名前の残高から引かれます。',
      '管理者はいません。置いたあとで、枚数や決まりは変えられません。コントラクトは監査を受けていません。',
      WHERE + ' に記録され、手数料（' + FEE + '）がかかります。置いたものは消せません。'].join('\n');
  $('ack').checked = false; $('ack').disabled = busy || done || waiting || !namesOk || !state.isOwner;
  $('go').disabled = true;
  // The record is output only for a pair verified end to end (state.done).
  $('record').value = done ? JSON.stringify(summary(state), null, 2) : '';
  $('record-box').hidden = !done;
}

async function refresh(message = null) {
  const state = await readState();
  render(state);
  if (message) say(message, 'ok');
  else if (state.done) say('完了しています。下の「記録」をコピーして、保存してください。', 'ok');
  else if (state.verdict === 'wait') say('前の送信の結果を確認しています。');
  else say('次の手順：Anchor（RC3）を置く');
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
    if (!state.names?.verdict.ok) throw new Error('名前コントラクトが確認できていません。送信しません。');
    if (state.placed) throw new Error('このウォレットが置いた Anchor は既にあります。内容を確認して、開発者に知らせてください。');
    if (!state.isOwner) throw new Error('持ち主のウォレットではありません。送信しません。');
    // The active account must still be the owner's at the moment of sending.
    const active = await provider.send('eth_accounts', []);
    if (!active.length || !same(active[0], account) || !same(active[0], OWNER)) {
      throw new Error('ウォレットのアカウントが切り替わっています。送信しません。');
    }
    if ((await provider.getCode(account)) !== '0x') throw new Error('このウォレットの種類には対応していません。');
    const tx = await new ContractFactory(artifacts.anchorBound.abi, artifacts.anchorBound.bytecode).getDeployTransaction(TOKEN, [state.names.address]);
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
  if (sentOk && state?.done) { message = '置き終わりました。下の「記録」をコピーして、保存してください。'; kind = 'ok'; }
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
  // Carry over the names address the names page recorded on this PC.
  const namesRecord = resolveNamesRecord();
  if (namesRecord?.names?.address && !$('names-address').value.trim()) $('names-address').value = namesRecord.names.address;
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
$('names-address').addEventListener('change', guarded(async () => { if (account) await refresh(); }));
$('import-names-record').addEventListener('click', guarded(async () => {
  if (!account) throw new Error('先に「ウォレットを接続」を押してください。');
  const text = $('names-record').value;
  const parsed = parseNamesPlacementRecord(text);
  if (!parsed.names) throw new Error('その記録には名前コントラクトがまだ入っていません。名前の配置が終わったあとの「記録」を貼ってください。');
  const record = load();
  record.importedNamesRecordText = text;
  save(record);
  $('names-address').value = parsed.names.address;
  await refresh('記録を取り込みました。記録とチェーンの読み直しが一致した名前だけを受け付けます。');
}));
$('ack').addEventListener('change', () => {
  $('go').disabled = busy || !$('ack').checked || !view || view.done || view.verdict === 'wait' || !view.names?.verdict.ok ||
    !view.isOwner;
});
$('go').addEventListener('click', go);
$('copy-record').addEventListener('click', guarded(async () => {
  await navigator.clipboard.writeText($('record').value);
  say('記録をコピーしました。', 'ok');
}));
window.ethereum?.on?.('accountsChanged', () => location.reload());
window.ethereum?.on?.('chainChanged', () => location.reload());
