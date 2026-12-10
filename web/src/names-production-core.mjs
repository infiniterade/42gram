// SPDX-License-Identifier: AGPL-3.0-or-later
// Rules of the production placement pages that need no wallet or screen, so
// they can be tested on their own. The pages (names-production-deploy.mjs,
// names-production-anchor-deploy.mjs) only talk to the wallet and draw; what
// is sent, what counts as "placed", and what the read-back must show is
// decided here, from the settings the owner fixed for the launch
// (files/deployment-guide-2026-11-19.md in the goal folder).
import { getAddress, zeroPadValue } from 'ethers';
import { PRODUCTION_PLACEMENT } from './names-production-contracts.mjs';

export const ONE = 10n ** 18n;
/**
 * The launch names at the manifesto price (8 or more characters: 1,000,000 CAW each).
 * elonmusk and donaldtrump stay with the owner. 42gramsender is the official
 * validator's name: reserved at launch so nobody else can take it (2026-11-24),
 * then moved to the validator's own wallet, so its holder is checked only at
 * launch (the launch's NameMinted event), not on later read-backs.
 */
export const LAUNCH_NAMES = Object.freeze([
  Object.freeze({ tokenId: 1, name: 'elonmusk', staysWithOwner: true }),
  Object.freeze({ tokenId: 2, name: 'donaldtrump', staysWithOwner: true }),
  Object.freeze({ tokenId: 3, name: '42gramsender', staysWithOwner: false })
]);
export const LAUNCH_COST = BigInt(LAUNCH_NAMES.length) * 1_000_000n * ONE;
/** No delivery list: public minting starts right after the launch names, open from placement. */
export const FIRST_MINT_ID = BigInt(LAUNCH_NAMES.length + 1);
/** "#1 elonmusk、#2 donaldtrump、#3 42gramsender", for the pages' words. */
export const LAUNCH_LABEL = LAUNCH_NAMES.map((x) => '#' + x.tokenId + ' ' + x.name).join('、');
export const ZERO_ROOT = '0x' + '0'.repeat(64);
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** localStorage keys of the two pages (the anchor page reads the names page's record). */
export const namesStoreKey = (chainId, account) => 'names-production:v1:' + chainId + ':' + account.toLowerCase();
export const anchorStoreKey = (chainId, account) => 'names-production-anchor:v1:' + chainId + ':' + account.toLowerCase();

/** CawNamesV2.Settings for launch(), exactly as decided. The launcher overrides launchOwner with the caller. */
export function launchSettings(mark) {
  return [PRODUCTION_PLACEMENT.token, mark, ZERO_ROOT, 0n, FIRST_MINT_ID,
    LAUNCH_NAMES.map((x) => [BigInt(x.tokenId), x.name]), PRODUCTION_PLACEMENT.launchOwner];
}

/**
 * True when a decoded launch() settings tuple is exactly the production
 * launch settings. The tuple may be read by field name or by position, so
 * an ethers Result and a plain object both work. A transaction "to the
 * launcher" is not a launch unless its payload decodes to these settings:
 * the fixed token, mark and owner, no delivery list, first mint ID 3, and
 * the two launch names.
 */
export function launchSettingsMatch(settings, mark) {
  if (!settings || typeof settings !== 'object') return false;
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const big = (value) => { try { return BigInt(value); } catch { return null; } };
  const at = (key, index) => settings[key] ?? settings[index];
  const names = at('launchNames', 5);
  if (!Array.isArray(names) || names.length !== LAUNCH_NAMES.length) return false;
  return same(at('caw', 0) ?? ZERO_ADDRESS, PRODUCTION_PLACEMENT.token) &&
    at('mark', 1) === mark &&
    same(at('airdropRoot', 2) ?? '', ZERO_ROOT) &&
    big(at('airdropTotal', 3)) === 0n &&
    big(at('firstMintId', 4)) === FIRST_MINT_ID &&
    LAUNCH_NAMES.every(({ tokenId, name }, i) => {
      const entry = names[i];
      if (!entry || typeof entry !== 'object') return false;
      const eAt = (key, index) => entry[key] ?? entry[index];
      return big(eAt('tokenId', 0)) === BigInt(tokenId) && eAt('name', 1) === name;
    }) &&
    same(at('launchOwner', 6) ?? ZERO_ADDRESS, PRODUCTION_PLACEMENT.launchOwner);
}

/**
 * Judges the NameMinted events decoded from one transaction's logs of the
 * names contract, normalized as { event, tokenId, owner, tokenName }: the
 * launch must have minted exactly the two launch names, both to the owner.
 * Any other mint in the same transaction (or a missing one) fails.
 */
export function launchMintEventsVerdict(events) {
  const mints = (events || []).filter((e) => e && e.event === 'NameMinted');
  if (mints.length !== LAUNCH_NAMES.length) return false;
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  return LAUNCH_NAMES.every(({ tokenId, name }) => mints.some((e) => {
    let id = null;
    try { id = BigInt(e.tokenId); } catch { /* not a number: no match */ }
    return id === BigInt(tokenId) && e.tokenName === name &&
      same(e.owner ?? ZERO_ADDRESS, PRODUCTION_PLACEMENT.launchOwner);
  }));
}

/**
 * Judges a contract-creation transaction against the creation it is claimed
 * to be: the transaction succeeded, was sent by the expected creator as a
 * creation (no `to`), produced exactly the expected address, and — when
 * `data` is given — carried exactly that creation data (bytecode plus the
 * encoded constructor arguments). This is what tells two deployments with
 * identical runtime code apart: a Bound anchor that also allows another
 * collection has the same code but different creation data.
 */
export function creationTxVerdict({ tx, receipt, from, address, data = null }) {
  if (!tx || !receipt) return false;
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  if (receipt.status !== 1 && receipt.status !== '0x1') return false;
  if (!same(tx.from ?? '', from)) return false;
  if (tx.to !== null && tx.to !== undefined && !same(tx.to, ZERO_ADDRESS)) return false;
  if (!receipt.contractAddress || !same(receipt.contractAddress, address)) return false;
  if (data !== null) {
    const input = tx.data ?? tx.input;
    if (typeof input !== 'string' || !same(input, data)) return false;
  }
  return true;
}

/** The values CawNamesV2's immutables must hold after a production placement. */
export function namesImmutableValues(token = PRODUCTION_PLACEMENT.token) {
  return { caw: token, airdropRoot: ZERO_ROOT, airdropTotal: 0n, firstMintId: FIRST_MINT_ID, launchCount: BigInt(LAUNCH_NAMES.length) };
}

/** One immutable value as the 32-byte word written into the runtime code. */
function wordOf(value) {
  if (typeof value === 'bigint') {
    if (value < 0n || value >= 2n ** 256n) throw new Error('Immutable value out of range');
    return value.toString(16).padStart(64, '0');
  }
  if (typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value)) return zeroPadValue(value.toLowerCase(), 32).slice(2);
  if (typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value)) return value.slice(2).toLowerCase();
  throw new Error('Unsupported immutable value: ' + value);
}

/**
 * The runtime code a contract must have once placed: the compiled runtime
 * with each named immutable's value written into its positions. Every
 * immutable in the artifact must be given a value, and no others.
 */
export function expectedRuntimeValues(artifact, values) {
  const wanted = new Set(artifact.immutables.map((i) => i.name));
  for (const name of Object.keys(values)) if (!wanted.has(name)) throw new Error('Unexpected immutable value: ' + name);
  let hex = artifact.runtime.slice(2);
  for (const { start, length, name } of artifact.immutables) {
    if (length !== 32) throw new Error('Unexpected immutable length');
    if (!(name in values)) throw new Error('Missing immutable value: ' + name);
    hex = hex.slice(0, start * 2) + wordOf(values[name]) + hex.slice((start + length) * 2);
  }
  return '0x' + hex;
}

/** The exact code the production CawNamesV2 must have. */
export const expectedNamesRuntime = (artifacts, token = PRODUCTION_PLACEMENT.token) =>
  expectedRuntimeValues(artifacts.names, namesImmutableValues(token));

/** The exact code the production CAWDBPAnchorV4Bound must have. */
export const expectedAnchorRuntime = (artifacts, token = PRODUCTION_PLACEMENT.token) =>
  expectedRuntimeValues(artifacts.anchorBound, { token });

/** The names page's steps, in order. Real CAW is already held, so there is no "prepare token" step. */
export function stepList() {
  return [
    { id: 'launcher', title: '補助コントラクト（CawNamesV2Launcher）を置く' },
    { id: 'approve', title: '補助コントラクトに CAW の使用を許可する（' + (LAUNCH_COST / ONE).toLocaleString('en-US') + ' CAW ちょうど）' },
    { id: 'launch', title: '名前コントラクト（CawNamesV2）を置き、' + LAUNCH_LABEL + ' をミントする' }
  ];
}

/** Which steps are done, from what the chain says. */
export function doneSteps({ launcher, launched, allowance }) {
  return {
    launcher: Boolean(launcher),
    approve: launched || allowance >= LAUNCH_COST,
    launch: launched
  };
}

/** The first step not done, or null when everything is done. */
export const nextStep = (steps, done) => steps.find((step) => !done[step.id]) ?? null;

/**
 * Judges the values read back from a placed names contract. `read` carries
 * the contract's own answers; every one must be exactly the production
 * settings, or the placement does not count as done.
 */
export function namesReadbackVerdict(read) {
  const problems = [];
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  if (!read.codeOk) problems.push('コードが、コンパイル済みの CawNamesV2（本番の設定入り）と一致しません');
  if (!same(read.caw ?? ZERO_ADDRESS, PRODUCTION_PLACEMENT.token)) problems.push('caw() が本番 CAW ではありません');
  if (!same(read.airdropRoot ?? '', ZERO_ROOT)) problems.push('airdropRoot() が 0 ではありません（配布リストなしのはずです）');
  if (read.airdropTotal !== 0n) problems.push('airdropTotal() が 0 ではありません');
  if (read.firstMintId !== FIRST_MINT_ID) problems.push('firstMintId() が ' + FIRST_MINT_ID + ' ではありません');
  if (read.launchCount !== BigInt(LAUNCH_NAMES.length)) problems.push('launchCount() が ' + LAUNCH_NAMES.length + ' ではありません');
  if (read.mark !== read.expectedMark) problems.push('mark() が assets/caw-mark.png のデータURIと一致しません');
  if (read.contractName !== 'CAW NAME') problems.push('name() が "CAW NAME" ではありません');
  for (const { tokenId, name, staysWithOwner } of LAUNCH_NAMES) {
    if (read['name' + tokenId] !== name) problems.push('nameOf(' + tokenId + ') が "' + name + '" ではありません');
    if (staysWithOwner && !same(read['owner' + tokenId] ?? ZERO_ADDRESS, PRODUCTION_PLACEMENT.launchOwner)) {
      problems.push('ownerOf(' + tokenId + ') が持ち主のウォレットではありません');
    }
    if (read['uriName' + tokenId] !== name) problems.push('tokenURI(' + tokenId + ') の名前が "' + name + '" ではありません');
  }
  if (read.mintOpen !== true) problems.push('mintOpen() が true ではありません（一般ミントが開いていません）');
  return { ok: problems.length === 0, problems };
}

/** Judges the values read back from a placed AnchorV4Bound. */
export function anchorReadbackVerdict({ codeOk, token, allowed, creationOk }) {
  const problems = [];
  if (!codeOk) problems.push('コードが、コンパイル済みの CAWDBPAnchorV4Bound（本番 CAW 入り）と一致しません');
  if (String(token).toLowerCase() !== PRODUCTION_PLACEMENT.token.toLowerCase()) problems.push('token() が本番 CAW ではありません');
  if (allowed !== true) problems.push('allowedCollection(名前コントラクト) が true ではありません');
  // The collections an anchor allows live in storage, so identical code can
  // hide a wider acceptance list; only the creation transaction (checked by
  // the page, as creationOk) proves it was made with exactly the one
  // production collection.
  if (creationOk !== undefined && creationOk !== true) {
    problems.push('作成取引が、持ち主のウォレットからの本番の作成（名前コントラクトだけを受け付ける形）として確認できません');
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Judges a names contract address typed or carried over on the anchor page.
 * The address alone is never enough: it must be bound to the names page's
 * placement record, and the chain must agree with that record — the launcher
 * in the record must hold exactly the compiled code, its deployer must be
 * the owner, its names() must be this address, the recorded launch
 * transaction must have succeeded, gone to that launcher, and created this
 * contract (a launcher's first CREATE, nonce 1), and the names contract
 * itself must read back exactly like the production placement. Where the
 * page checked them, the launcher's own creation transaction, the launch
 * call's decoded settings, the two initial mints inside the launch, and
 * the recorded starting block (against the launch receipt's block) are
 * part of the same binding. A different placement with identical settings
 * has identical runtime code, so only this binding tells the genuine one
 * apart.
 */
export function namesForAnchorVerdict(read) {
  const problems = [];
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  if (!read.recordBound) {
    problems.push('名前配置ページの記録と結び付いていません。記録をインポートするか、名前配置ページと同じパソコンで開いてください（住所だけでは受け付けません）');
    return { ok: false, problems };
  }
  if (!read.launcherCodeOk) problems.push('記録の補助コントラクト（ランチャー）のコードが、コンパイル済みの CawNamesV2Launcher と一致しません');
  if (read.launcherCreationOk !== undefined && !read.launcherCreationOk) {
    problems.push('記録のランチャーが、持ち主のウォレットから置かれたものとして、作成取引で確認できません');
  }
  if (!read.deployerOk) problems.push('ランチャーを置いたウォレットが、持ち主のウォレットではありません');
  if (!read.launcherNamesOk) problems.push('ランチャーの names() が、この名前コントラクトを指していません');
  if (!read.launchReceiptOk) problems.push('記録にある launch の取引が、成功したものとしてチェーンで確認できません');
  if (read.launchCallOk !== undefined && !read.launchCallOk) {
    problems.push('記録にある launch の取引の内容が、本番の固定設定（launch の呼び出しそのもの）ではありません');
  }
  if (read.launchMintsOk !== undefined && !read.launchMintsOk) {
    problems.push('記録にある launch の取引に、' + LAUNCH_LABEL + ' の初回ミントが含まれていません');
  }
  if (read.launchBlock !== undefined && read.launchBlock !== null &&
      read.recordedBlock !== undefined && read.recordedBlock !== null && read.recordedBlock !== read.launchBlock) {
    problems.push('記録にある名前コントラクトの開始ブロックが、launch の取引のブロック（' + read.launchBlock + '）と一致しません');
  }
  if (!read.launchCreatesOk) problems.push('この名前コントラクトは、記録のランチャーが launch で作ったものではありません');
  if (!read.codeOk) problems.push('コードが、コンパイル済みの CawNamesV2（本番の設定入り）と一致しません');
  if (read.recordedCodeHash && !same(read.recordedCodeHash, read.codeHash ?? '')) {
    problems.push('名前配置ページの記録にあるコードハッシュと一致しません');
  }
  if (!same(read.caw ?? ZERO_ADDRESS, PRODUCTION_PLACEMENT.token)) problems.push('caw() が本番 CAW ではありません');
  if (read.airdropRoot !== undefined && read.airdropRoot !== null && !same(read.airdropRoot, ZERO_ROOT)) {
    problems.push('airdropRoot() が 0 ではありません（配布リストなしのはずです）');
  }
  if (read.firstMintId !== FIRST_MINT_ID) problems.push('firstMintId() が ' + FIRST_MINT_ID + ' ではありません');
  if (read.airdropTotal !== 0n) problems.push('airdropTotal() が 0 ではありません');
  if (read.launchCount !== BigInt(LAUNCH_NAMES.length)) problems.push('launchCount() が ' + LAUNCH_NAMES.length + ' ではありません');
  if (read.mark !== undefined && read.mark !== read.expectedMark) problems.push('mark() が assets/caw-mark.png のデータURIと一致しません');
  if (read.contractName !== undefined && read.contractName !== 'CAW NAME') problems.push('name() が "CAW NAME" ではありません');
  for (const { tokenId, name, staysWithOwner } of LAUNCH_NAMES) {
    if (read['name' + tokenId] !== undefined && read['name' + tokenId] !== name) {
      problems.push('nameOf(' + tokenId + ') が "' + name + '" ではありません');
    }
    if (staysWithOwner && read['owner' + tokenId] !== undefined && !same(read['owner' + tokenId] ?? ZERO_ADDRESS, PRODUCTION_PLACEMENT.launchOwner)) {
      problems.push('ownerOf(' + tokenId + ') が持ち主のウォレットではありません');
    }
  }
  if (read.mintOpen !== undefined && read.mintOpen !== true) problems.push('mintOpen() が true ではありません（一般ミントが開いていません）');
  return { ok: problems.length === 0, problems };
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const asAddress = (value) => (typeof value === 'string' && ADDRESS_RE.test(value) ? getAddress(value) : null);
const asHash = (value) => (typeof value === 'string' && HASH_RE.test(value) ? value.toLowerCase() : null);
const asBlock = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);

/**
 * Parses a names placement record pasted or imported on either page. Two
 * shapes are accepted: the 「記録」 the names page shows (account / launcher /
 * namesV2 / steps / burn) and the page's own stored record (launcher / names
 * / sent). The result is normalized; anything else is refused, so a wrong
 * paste cannot bind the pages to a contract that was never placed.
 */
export function parseNamesPlacementRecord(text) {
  let value;
  try { value = JSON.parse(text); } catch { throw new Error('記録が JSON として読めません。名前配置ページの「記録」をそのまま貼ってください。'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('記録の形が違います。');
  const problems = [];
  const launcherRaw = value.launcher && typeof value.launcher === 'object' ? value.launcher : null;
  const namesRaw = (value.namesV2 && typeof value.namesV2 === 'object' ? value.namesV2 : null) ??
    (value.names && typeof value.names === 'object' ? value.names : null);
  const steps = value.steps && typeof value.steps === 'object' ? value.steps : {};
  const sent = value.sent && typeof value.sent === 'object' ? value.sent : {};
  const launcherAddress = asAddress(launcherRaw?.address);
  if (!launcherRaw || !launcherAddress) problems.push('ランチャーの住所が記録にありません');
  let names = null;
  if (namesRaw) {
    const address = asAddress(namesRaw.address);
    if (!address) problems.push('名前コントラクトの住所が記録の中で読めません');
    else names = { address, codeHash: asHash(namesRaw.codeHash), block: asBlock(namesRaw.block), hash: asHash(namesRaw.hash) };
  }
  if (problems.length) throw new Error('記録の形が違います：\n・' + problems.join('\n・'));
  const stepHash = (id) => asHash(steps[id]?.hash) ?? asHash(sent[id]);
  return {
    account: asAddress(value.account),
    launcher: { address: launcherAddress, block: asBlock(launcherRaw.block), hash: asHash(launcherRaw.hash) ?? stepHash('launcher') },
    names,
    launchHash: stepHash('launch') ?? names?.hash ?? null,
    sent: Object.fromEntries(['launcher', 'approve', 'launch'].map((id) => [id, stepHash(id)]).filter(([, h]) => h)),
    deadBeforeLaunch: typeof value.deadBeforeLaunch === 'string' && /^[0-9]+$/.test(value.deadBeforeLaunch)
      ? value.deadBeforeLaunch
      : (typeof value.burn?.before === 'string' && /^[0-9]+$/.test(value.burn.before) ? value.burn.before : null)
  };
}

/** The names page's stored record, rebuilt from a parsed placement record. */
export function internalRecordFromParsed(parsed) {
  const record = { launcher: parsed.launcher };
  if (parsed.names) record.names = parsed.names;
  if (Object.keys(parsed.sent).length) record.sent = parsed.sent;
  if (parsed.deadBeforeLaunch != null) record.deadBeforeLaunch = parsed.deadBeforeLaunch;
  record.restored = true;
  return record;
}

/**
 * How the names page may start. With nothing stored, the owner must say
 * "new" or "restore" before anything can be sent: mistaking an existing
 * placement for a new one would pay the launch's 3,000,000 CAW a second time.
 */
export function startDecision({ hasRecord, mode }) {
  if (hasRecord || mode === 'new') return { phase: 'ready', canSend: true };
  if (mode === 'restore') return { phase: 'restore', canSend: false };
  return { phase: 'choose', canSend: false };
}

/**
 * Which launcher a chain scan restore should adopt, from the launchers the
 * owner deployed (code already matched). A candidate whose check could not
 * be completed (checkFailed: a read failed partway) makes the whole scan
 * "unknown": the scan must stop rather than fall back to another candidate,
 * because the failed one may be the placement that was already paid for —
 * an RPC failure is not the same as "not placed". Otherwise, a launched
 * one whose names verify wins; two of those is ambiguous and refused.
 * Otherwise the most recent candidate is the one to resume from, launched
 * or not.
 */
export function pickRestoredLauncher(candidates) {
  if (candidates.some((c) => c.checkFailed)) return { address: null, ambiguous: false, verified: false, unknown: true };
  const verified = candidates.filter((c) => c.launched && c.namesOk);
  if (verified.length > 1) return { address: null, ambiguous: true, verified: false };
  if (verified.length === 1) return { address: verified[0].address, ambiguous: false, verified: true };
  if (!candidates.length) return { address: null, ambiguous: false, verified: false };
  const latest = [...candidates].sort((a, b) => b.nonce - a.nonce)[0];
  return { address: latest.address, ambiguous: false, verified: false };
}

/**
 * What the names page may say after a step's transaction went through.
 * "Complete" requires a state read back from the chain afterwards; when
 * that read-back fails the step is only "sent, not yet confirmed" — never
 * complete — and the owner is told to re-check, not to send again.
 */
export function sendOutcome(state) {
  if (!state) {
    return { kind: 'readback-pending',
      text: '取引は記録されましたが、読み戻しに失敗したため、完了したかどうかはまだ分かりません。再送せず、少し待ってから「状態を確認」を押してください。' };
  }
  if (state.next) return { kind: 'next', text: '記録されました。次の手順：' + state.next.title };
  return { kind: 'complete', text: 'すべて終わりました。下の「記録」をコピーして、保存してください。' };
}

/**
 * What the burn address gained across the launch. `before` is the dEaD
 * balance the page read just before sending launch() (null when unknown,
 * e.g. the launch was placed from another PC).
 */
export function deadDeltaVerdict(before, after) {
  if (before === null || before === undefined) return { kind: 'unknown', delta: null };
  const delta = after - before;
  return delta === LAUNCH_COST ? { kind: 'exact', delta } : { kind: 'other', delta };
}

/** The Indexer network profile for the production placement, once both contracts are placed with known blocks. */
export function productionProfile({ names, anchor }) {
  const ready = names?.address && anchor?.address && Number.isSafeInteger(names.block) && Number.isSafeInteger(anchor.block) &&
    names.codeHash && anchor.codeHash;
  if (!ready) return null;
  return {
    chainId: Number(PRODUCTION_PLACEMENT.chainId),
    anchorVersion: PRODUCTION_PLACEMENT.anchorVersion,
    anchorFormat: PRODUCTION_PLACEMENT.anchorFormat,
    genesisBlockHash: PRODUCTION_PLACEMENT.genesis,
    anchorAddress: getAddress(anchor.address),
    anchorDeploymentBlock: anchor.block,
    anchorRuntimeCodeHash: anchor.codeHash,
    collections: [{ address: getAddress(names.address), deploymentBlock: names.block, runtimeCodeHash: names.codeHash }],
    chunkSize: 400, maxBlockCount: 4000, confirmations: 0,
    tokenAddress: PRODUCTION_PLACEMENT.token
  };
}
