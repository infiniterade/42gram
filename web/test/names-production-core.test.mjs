// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getAddress } from 'ethers';
import { NAMES_TRIAL } from '../src/names-trial-contracts.mjs';
import { PRODUCTION_PLACEMENT } from '../src/names-production-contracts.mjs';
import { expectedRuntime, wholePriceOf } from '../src/names-trial-core.mjs';
import {
  FIRST_MINT_ID, LAUNCH_COST, LAUNCH_NAMES, ONE, ZERO_ROOT, anchorReadbackVerdict, anchorStoreKey, creationTxVerdict,
  deadDeltaVerdict, doneSteps, expectedAnchorRuntime, expectedNamesRuntime, expectedRuntimeValues,
  internalRecordFromParsed, launchMintEventsVerdict, launchSettings, launchSettingsMatch, namesForAnchorVerdict,
  namesImmutableValues, namesReadbackVerdict, namesStoreKey, nextStep, parseNamesPlacementRecord, pickRestoredLauncher,
  productionProfile, sendOutcome, startDecision, stepList
} from '../src/names-production-core.mjs';

const artifacts = {
  ...JSON.parse(readFileSync(new URL('../src/names-production-artifacts-launcher.json', import.meta.url), 'utf8')),
  ...JSON.parse(readFileSync(new URL('../src/names-production-artifacts-names.json', import.meta.url), 'utf8')),
  ...JSON.parse(readFileSync(new URL('../src/names-production-artifacts-anchor.json', import.meta.url), 'utf8'))
};
const ME = PRODUCTION_PLACEMENT.launchOwner;
const TOKEN = PRODUCTION_PLACEMENT.token;
const MARK = artifacts.mark;

test('the placement constants are the decided production values', () => {
  assert.equal(PRODUCTION_PLACEMENT.chainId, 421018n);
  assert.equal(PRODUCTION_PLACEMENT.genesis, NAMES_TRIAL.genesis);
  assert.equal(getAddress(TOKEN), TOKEN);
  assert.match(PRODUCTION_PLACEMENT.tokenCodeHash, /^0x[0-9a-f]{64}$/);
  assert.equal(getAddress(ME), ME);
  assert.equal(PRODUCTION_PLACEMENT.burnAddress, '0x000000000000000000000000000000000000dEaD');
  assert.notEqual(TOKEN.toLowerCase(), NAMES_TRIAL.token.toLowerCase(), 'never testCAW');
  assert.ok(Object.isFrozen(PRODUCTION_PLACEMENT));
});

test('the artifacts are the production contracts, with named immutables', () => {
  assert.equal(artifacts.launcher.contract, 'CawNamesV2Launcher');
  assert.equal(artifacts.names.contract, 'CawNamesV2');
  assert.equal(artifacts.anchorBound.contract, 'CAWDBPAnchorV4Bound');
  assert.deepEqual(artifacts.launcher.immutables, []);
  assert.deepEqual([...new Set(artifacts.names.immutables.map((i) => i.name))].sort(),
    ['airdropRoot', 'airdropTotal', 'caw', 'firstMintId', 'launchCount']);
  assert.ok(artifacts.names.immutables.every((i) => i.length === 32));
  assert.deepEqual([...new Set(artifacts.anchorBound.immutables.map((i) => i.name))], ['token']);
  // The launcher's launch() takes exactly CawNamesV2.Settings.
  const launch = artifacts.launcher.abi.find((x) => x.name === 'launch');
  assert.equal(launch.inputs[0].type, 'tuple');
  assert.deepEqual(launch.inputs[0].components.map((c) => c.name),
    ['caw', 'mark', 'airdropRoot', 'airdropTotal', 'firstMintId', 'launchNames', 'launchOwner']);
  assert.ok(MARK.startsWith('data:image/png;base64,'));
  assert.ok(MARK.length <= 16_384);
});

test('the launch settings are exactly the decided ones, and the cost is the price table', () => {
  const s = launchSettings(MARK);
  assert.equal(s[0], TOKEN);
  assert.equal(s[1], MARK);
  assert.equal(s[2], ZERO_ROOT);
  assert.equal(s[3], 0n);
  assert.equal(s[4], 4n);
  assert.deepEqual(s[5], [[1n, 'elonmusk'], [2n, 'donaldtrump'], [3n, '42gramsender']]);
  assert.equal(s[6], ME);
  assert.equal(FIRST_MINT_ID, 4n);
  // elonmusk (8), donaldtrump (11) and 42gramsender (12) at the CawNames table: 1,000,000 each.
  const table = LAUNCH_NAMES.reduce((a, x) => a + wholePriceOf(x.name.length), 0n);
  assert.equal(table * ONE, LAUNCH_COST);
  assert.equal(LAUNCH_COST, 3_000_000n * ONE);
  // The validator's name is reserved at launch but moves to the validator wallet afterwards.
  assert.deepEqual(LAUNCH_NAMES.map((x) => x.staysWithOwner), [true, true, false]);
});

test('expected runtime: named immutable values written into their positions', () => {
  const names = expectedNamesRuntime(artifacts);
  assert.equal(names.length, artifacts.names.runtime.length);
  assert.notEqual(names, artifacts.names.runtime);
  const word = (v) => typeof v === 'bigint' ? v.toString(16).padStart(64, '0')
    : v.length === 42 ? '0'.repeat(24) + v.slice(2).toLowerCase() : v.slice(2).toLowerCase();
  for (const { start, name } of artifacts.names.immutables) {
    assert.equal(names.slice(2 + start * 2, 2 + (start + 32) * 2), word(namesImmutableValues()[name]), name + ' at ' + start);
  }
  // Outside the immutable spans the code is the compiled runtime, untouched.
  const spans = artifacts.names.immutables.map((i) => i.start).sort((a, b) => a - b);
  assert.equal(names.slice(2, 2 + spans[0] * 2), artifacts.names.runtime.slice(2, 2 + spans[0] * 2));
  // A different CAW would give a different expected code.
  assert.notEqual(expectedNamesRuntime(artifacts, '0x' + '11'.repeat(20)), names);
  // The anchor through the named helper equals the trial helper's single-address fill.
  assert.equal(expectedAnchorRuntime(artifacts), expectedRuntime(artifacts.anchorBound, TOKEN));
  // The launcher has no immutables: its expected code is the artifact runtime itself.
  assert.equal(expectedRuntimeValues(artifacts.launcher, {}), artifacts.launcher.runtime);
  assert.throws(() => expectedRuntimeValues(artifacts.names, { caw: TOKEN }), /Missing immutable value/);
  assert.throws(() => expectedRuntimeValues(artifacts.names, { ...namesImmutableValues(), extra: 0n }), /Unexpected immutable value/);
  assert.throws(() => expectedRuntimeValues(artifacts.anchorBound, { token: '0x1234' }), /Unsupported immutable value/);
  assert.throws(() => expectedRuntimeValues(artifacts.anchorBound, { token: -1n }), /out of range/);
});

test('the steps run launcher, approve, launch, and done comes from the chain', () => {
  const steps = stepList();
  assert.deepEqual(steps.map((s) => s.id), ['launcher', 'approve', 'launch']);
  const none = { launcher: null, launched: false, allowance: 0n };
  assert.equal(nextStep(steps, doneSteps(none)).id, 'launcher');
  const placed = { ...none, launcher: '0x' + '22'.repeat(20) };
  assert.equal(nextStep(steps, doneSteps(placed)).id, 'approve');
  assert.equal(nextStep(steps, doneSteps({ ...placed, allowance: LAUNCH_COST - 1n })).id, 'approve');
  assert.equal(nextStep(steps, doneSteps({ ...placed, allowance: LAUNCH_COST })).id, 'launch');
  // After the launch the CAW is burned and the allowance spent: earlier steps stay done.
  assert.equal(nextStep(steps, doneSteps({ ...placed, launched: true, allowance: 0n })), null);
});

const goodRead = () => ({
  codeOk: true, caw: TOKEN, airdropRoot: ZERO_ROOT, airdropTotal: 0n, firstMintId: 4n, launchCount: 3n,
  mark: MARK, expectedMark: MARK, contractName: 'CAW NAME',
  name1: 'elonmusk', owner1: ME, uriName1: 'elonmusk', name2: 'donaldtrump', owner2: ME, uriName2: 'donaldtrump',
  name3: '42gramsender', owner3: ME, uriName3: '42gramsender',
  mintOpen: true
});

test('the names read-back verdict accepts only the exact production placement', () => {
  assert.deepEqual(namesReadbackVerdict(goodRead()), { ok: true, problems: [] });
  for (const [key, value] of [['codeOk', false], ['caw', '0x' + '11'.repeat(20)], ['airdropRoot', '0x' + '1'.repeat(64)],
    ['airdropTotal', 1n], ['firstMintId', 3n], ['launchCount', 2n], ['mark', 'data:image/png;base64,AAAA'],
    ['contractName', 'CAW NAME TEST V2'], ['name1', 'elon'], ['owner2', '0x' + '11'.repeat(20)], ['uriName2', 'trump'],
    ['name3', '42gram'], ['uriName3', 'sender'], ['mintOpen', false]]) {
    const verdict = namesReadbackVerdict({ ...goodRead(), [key]: value });
    assert.equal(verdict.ok, false, key);
    assert.equal(verdict.problems.length, 1, key + ': ' + verdict.problems);
  }
  // #3 (the validator's name) may already have moved to the validator wallet.
  assert.equal(namesReadbackVerdict({ ...goodRead(), owner3: '0x' + '22'.repeat(20) }).ok, true);
});

test('the anchor verdicts: the anchor itself, and the names contract it is pointed at', () => {
  assert.deepEqual(anchorReadbackVerdict({ codeOk: true, token: TOKEN, allowed: true }), { ok: true, problems: [] });
  assert.equal(anchorReadbackVerdict({ codeOk: false, token: TOKEN, allowed: true }).ok, false);
  assert.equal(anchorReadbackVerdict({ codeOk: true, token: '0x' + '11'.repeat(20), allowed: true }).ok, false);
  assert.equal(anchorReadbackVerdict({ codeOk: true, token: TOKEN, allowed: false }).ok, false);
  const names = { recordBound: true, launcherCodeOk: true, deployerOk: true, launcherNamesOk: true,
    launchReceiptOk: true, launchCreatesOk: true, codeOk: true, recordedCodeHash: null,
    codeHash: '0x' + 'ab'.repeat(32), caw: TOKEN, airdropRoot: ZERO_ROOT, firstMintId: 4n, airdropTotal: 0n,
    launchCount: 3n, mark: MARK, expectedMark: MARK, contractName: 'CAW NAME',
    name1: 'elonmusk', owner1: ME, name2: 'donaldtrump', owner2: ME, name3: '42gramsender', owner3: ME, mintOpen: true };
  assert.deepEqual(namesForAnchorVerdict(names), { ok: true, problems: [] });
  assert.equal(namesForAnchorVerdict({ ...names, owner3: '0x' + '22'.repeat(20) }).ok, true, '#3 moved to the validator wallet');
  assert.equal(namesForAnchorVerdict({ ...names, owner1: '0x' + '22'.repeat(20) }).ok, false);
  assert.equal(namesForAnchorVerdict({ ...names, name3: 'someoneelse' }).ok, false);
  assert.equal(namesForAnchorVerdict({ ...names, recordedCodeHash: names.codeHash }).ok, true);
  assert.equal(namesForAnchorVerdict({ ...names, recordedCodeHash: '0x' + 'cd'.repeat(32) }).ok, false);
  assert.equal(namesForAnchorVerdict({ ...names, codeOk: false }).ok, false);
  assert.equal(namesForAnchorVerdict({ ...names, firstMintId: 3928n }).ok, false);
  assert.equal(namesForAnchorVerdict({ ...names, airdropTotal: 300n }).ok, false);
  // The pairing is the point: an address alone, or a look-alike placement
  // bound to nothing, never passes — identical settings give identical code.
  assert.equal(namesForAnchorVerdict({ ...names, recordBound: false }).ok, false);
  for (const key of ['launcherCodeOk', 'deployerOk', 'launcherNamesOk', 'launchReceiptOk', 'launchCreatesOk']) {
    assert.equal(namesForAnchorVerdict({ ...names, [key]: false }).ok, false, key);
  }
  assert.equal(namesForAnchorVerdict({ ...names, name1: 'satoshi' }).ok, false);
  assert.equal(namesForAnchorVerdict({ ...names, owner2: '0x' + '11'.repeat(20) }).ok, false);
  assert.equal(namesForAnchorVerdict({ ...names, mark: 'data:image/png;base64,AAAA' }).ok, false);
  assert.equal(namesForAnchorVerdict({ ...names, mintOpen: false }).ok, false);
});

test('the burn delta across the launch is exactly 3,000,000 CAW, or the page says so', () => {
  assert.equal(LAUNCH_COST, 3_000_000n * ONE);
  const before = 5_000_000n * ONE;
  assert.deepEqual(deadDeltaVerdict(null, before), { kind: 'unknown', delta: null });
  assert.deepEqual(deadDeltaVerdict(before, before + LAUNCH_COST), { kind: 'exact', delta: LAUNCH_COST });
  assert.equal(deadDeltaVerdict(before, before).kind, 'other');
  assert.equal(deadDeltaVerdict(before, before + LAUNCH_COST + 1n).kind, 'other');
});

test('the production profile appears only when both contracts are placed with known blocks', () => {
  const names = { address: '0x' + 'aa'.repeat(20), block: 4500000, codeHash: '0x' + '01'.repeat(32) };
  const anchor = { address: '0x' + 'bb'.repeat(20), block: 4500010, codeHash: '0x' + '02'.repeat(32) };
  assert.equal(productionProfile({ names: null, anchor }), null);
  assert.equal(productionProfile({ names, anchor: { ...anchor, block: null } }), null);
  assert.deepEqual(productionProfile({ names, anchor }), {
    chainId: 421018, anchorVersion: 4, anchorFormat: 'bound-v3', genesisBlockHash: PRODUCTION_PLACEMENT.genesis,
    anchorAddress: getAddress(anchor.address), anchorDeploymentBlock: 4500010, anchorRuntimeCodeHash: anchor.codeHash,
    collections: [{ address: getAddress(names.address), deploymentBlock: 4500000, runtimeCodeHash: names.codeHash }],
    chunkSize: 400, maxBlockCount: 4000, confirmations: 0, tokenAddress: TOKEN
  });
});

test('the two pages share the names record through one key', () => {
  assert.equal(namesStoreKey(421018n, ME), 'names-production:v1:421018:' + ME.toLowerCase());
  assert.notEqual(anchorStoreKey(421018n, ME), namesStoreKey(421018n, ME));
});

const LAUNCHER = '0x' + '22'.repeat(20);
const NAMES = '0x' + '33'.repeat(20);
const HASH = (c) => '0x' + c.repeat(64);
const summaryRecord = () => JSON.stringify({
  account: ME, chainId: 421018,
  launcher: { address: LAUNCHER, block: 100, hash: HASH('a') },
  namesV2: { address: NAMES, codeHash: HASH('b'), block: 101, hash: HASH('c') },
  burn: { address: PRODUCTION_PLACEMENT.burnAddress, before: '0', after: '2000000000000000000000000', delta: '2000000000000000000000000', verdict: 'exact' },
  mintOpen: true,
  steps: { launcher: { hash: HASH('a') }, approve: { hash: HASH('d') }, launch: { hash: HASH('c') } }
});

test('a placement record parses from the summary the names page shows, and from its stored record', () => {
  const parsed = parseNamesPlacementRecord(summaryRecord());
  assert.equal(parsed.account, ME);
  assert.deepEqual(parsed.launcher, { address: getAddress(LAUNCHER), block: 100, hash: HASH('a') });
  assert.deepEqual(parsed.names, { address: getAddress(NAMES), codeHash: HASH('b'), block: 101, hash: HASH('c') });
  assert.equal(parsed.launchHash, HASH('c'));
  assert.equal(parsed.deadBeforeLaunch, '0');
  const internal = internalRecordFromParsed(parsed);
  assert.equal(internal.launcher.address, getAddress(LAUNCHER));
  assert.equal(internal.names.address, getAddress(NAMES));
  assert.equal(internal.sent.launch, HASH('c'));
  assert.equal(internal.restored, true);
  // The stored-record shape parses to the same binding.
  const stored = JSON.stringify({ launcher: { address: LAUNCHER, block: null, hash: null },
    names: { address: NAMES, codeHash: HASH('b'), block: 101, hash: HASH('c') }, sent: { launch: HASH('c') } });
  const again = parseNamesPlacementRecord(stored);
  assert.equal(again.launcher.address, getAddress(LAUNCHER));
  assert.equal(again.launchHash, HASH('c'));
  // A record taken before the launch has no names yet, and still parses.
  const early = parseNamesPlacementRecord(JSON.stringify({ launcher: { address: LAUNCHER, block: 100, hash: HASH('a') } }));
  assert.equal(early.names, null);
  assert.equal(early.launchHash, null);
});

test('a placement record refuses anything that is not one', () => {
  assert.throws(() => parseNamesPlacementRecord('not json'), /JSON/);
  assert.throws(() => parseNamesPlacementRecord('{}'), /ランチャー/);
  assert.throws(() => parseNamesPlacementRecord(JSON.stringify({ launcher: { address: '0x1234' } })), /ランチャー/);
  assert.throws(() => parseNamesPlacementRecord(JSON.stringify({ launcher: { address: LAUNCHER }, namesV2: { address: 'x' } })), /名前/);
  assert.throws(() => parseNamesPlacementRecord('[1,2]'), /形が違います/);
});

test('the start gate: nothing stored means choose first, restore blocks sending', () => {
  assert.deepEqual(startDecision({ hasRecord: false, mode: null }), { phase: 'choose', canSend: false });
  assert.deepEqual(startDecision({ hasRecord: false, mode: 'restore' }), { phase: 'restore', canSend: false });
  assert.deepEqual(startDecision({ hasRecord: false, mode: 'new' }), { phase: 'ready', canSend: true });
  assert.deepEqual(startDecision({ hasRecord: true, mode: null }), { phase: 'ready', canSend: true });
  assert.deepEqual(startDecision({ hasRecord: true, mode: 'restore' }), { phase: 'ready', canSend: true });
});

test('a chain scan restore adopts the one verified launch, refuses two, else resumes from the latest', () => {
  const at = (nonce, launched, namesOk) => ({ address: '0x' + String(nonce).padStart(40, '0'), nonce, launched, namesOk });
  assert.deepEqual(pickRestoredLauncher([]), { address: null, ambiguous: false, verified: false });
  assert.equal(pickRestoredLauncher([at(3, true, true)]).address, at(3, true, true).address);
  assert.equal(pickRestoredLauncher([at(3, true, true), at(9, true, true)]).ambiguous, true);
  // An unverified newer launcher does not shadow the verified one.
  assert.equal(pickRestoredLauncher([at(3, true, true), at(9, false, false)]).address, at(3, true, true).address);
  // Nothing launched yet: resume from the most recent launcher.
  const resumed = pickRestoredLauncher([at(3, false, false), at(9, false, false)]);
  assert.equal(resumed.address, at(9, false, false).address);
  assert.equal(resumed.verified, false);
});

test('a decoded launch call matches only the exact production settings', () => {
  const good = launchSettings(MARK);
  assert.equal(launchSettingsMatch(good, MARK), true);
  // The named-field shape (an ethers Result reads the same way).
  const named = { caw: TOKEN, mark: MARK, airdropRoot: ZERO_ROOT, airdropTotal: 0n, firstMintId: 4n,
    launchNames: [{ tokenId: 1n, name: 'elonmusk' }, { tokenId: 2n, name: 'donaldtrump' }, { tokenId: 3n, name: '42gramsender' }], launchOwner: ME };
  assert.equal(launchSettingsMatch(named, MARK), true);
  const wrong = (patch) => { const s = [...good]; for (const [i, v] of Object.entries(patch)) s[i] = v; return s; };
  assert.equal(launchSettingsMatch(wrong({ 0: '0x' + '11'.repeat(20) }), MARK), false, 'another token');
  assert.equal(launchSettingsMatch(wrong({ 1: 'data:image/png;base64,AAAA' }), MARK), false, 'another mark');
  assert.equal(launchSettingsMatch(wrong({ 2: '0x' + '1'.repeat(64) }), MARK), false, 'a delivery root');
  assert.equal(launchSettingsMatch(wrong({ 3: 5n }), MARK), false, 'a delivery total');
  assert.equal(launchSettingsMatch(wrong({ 4: 3n }), MARK), false, 'another first mint ID');
  assert.equal(launchSettingsMatch(wrong({ 5: [[1n, 'elonmusk']] }), MARK), false, 'a missing launch name');
  assert.equal(launchSettingsMatch(wrong({ 5: [[1n, 'elonmusk'], [2n, 'donaldtrump']] }), MARK), false, 'the validator name missing');
  assert.equal(launchSettingsMatch(wrong({ 5: [[1n, 'elonmusk'], [2n, 'trumpdonald'], [3n, '42gramsender']] }), MARK), false, 'a wrong name');
  assert.equal(launchSettingsMatch(wrong({ 5: [[2n, 'donaldtrump'], [1n, 'elonmusk'], [3n, '42gramsender']] }), MARK), false, 'swapped names');
  assert.equal(launchSettingsMatch(wrong({ 6: '0x' + '11'.repeat(20) }), MARK), false, 'another launch owner');
  assert.equal(launchSettingsMatch(null, MARK), false);
  assert.equal(launchSettingsMatch('launch', MARK), false);
});

test('the launch transaction must contain exactly the three initial mints, to the owner', () => {
  const mint = (tokenId, tokenName, owner = ME) => ({ event: 'NameMinted', tokenId: BigInt(tokenId), owner, tokenName });
  assert.equal(launchMintEventsVerdict([mint(1, 'elonmusk'), mint(2, 'donaldtrump'), mint(3, '42gramsender')]), true);
  assert.equal(launchMintEventsVerdict([mint(3, '42gramsender'), mint(2, 'donaldtrump'), mint(1, 'elonmusk')]), true, 'order in the log does not matter');
  assert.equal(launchMintEventsVerdict([mint(1, 'elonmusk')]), false, 'one mint missing');
  assert.equal(launchMintEventsVerdict([mint(1, 'elonmusk'), mint(2, 'donaldtrump'), mint(3, '42gramsender'), mint(4, 'satoshi')]), false, 'an extra mint');
  assert.equal(launchMintEventsVerdict([mint(1, 'elonmusk'), mint(2, 'donaldtrump'), mint(3, 'satoshi')]), false, 'the validator name wrong');
  assert.equal(launchMintEventsVerdict([mint(1, 'elonmusk'), mint(2, 'donaldtrump', '0x' + '11'.repeat(20))]), false, 'minted to someone else');
  assert.equal(launchMintEventsVerdict([mint(1, 'elon'), mint(2, 'donaldtrump')]), false, 'a wrong name');
  assert.equal(launchMintEventsVerdict([{ event: 'Transfer', tokenId: 1n, owner: ME, tokenName: 'elonmusk' }]), false, 'not mints');
  assert.equal(launchMintEventsVerdict([]), false);
  assert.equal(launchMintEventsVerdict(null), false);
});

test('a creation transaction is judged by sender, success, produced address and exact data', () => {
  const created = '0x' + '44'.repeat(20);
  const tx = { from: ME, to: null, data: '0x60806040' };
  const receipt = { status: 1, contractAddress: created };
  assert.equal(creationTxVerdict({ tx, receipt, from: ME, address: created, data: '0x60806040' }), true);
  assert.equal(creationTxVerdict({ tx, receipt, from: ME, address: created }), true, 'data unchecked when not given');
  assert.equal(creationTxVerdict({ tx: { ...tx, from: '0x' + '11'.repeat(20) }, receipt, from: ME, address: created }), false, 'another creator');
  assert.equal(creationTxVerdict({ tx: { ...tx, to: TOKEN }, receipt, from: ME, address: created }), false, 'not a creation');
  assert.equal(creationTxVerdict({ tx, receipt: { ...receipt, status: 0 }, from: ME, address: created }), false, 'failed');
  assert.equal(creationTxVerdict({ tx, receipt: { ...receipt, contractAddress: '0x' + '55'.repeat(20) }, from: ME, address: created }), false, 'produced another contract');
  assert.equal(creationTxVerdict({ tx, receipt, from: ME, address: created, data: '0x60806041' }), false, 'different creation data (e.g. another collection)');
  assert.equal(creationTxVerdict({ tx: null, receipt, from: ME, address: created }), false, 'no transaction');
  assert.equal(creationTxVerdict({ tx, receipt: null, from: ME, address: created }), false, 'no receipt');
  // Raw RPC shapes: status as a hex quantity, input under `input`.
  assert.equal(creationTxVerdict({ tx: { from: ME, to: null, input: '0x60806040' },
    receipt: { status: '0x1', contractAddress: created }, from: ME, address: created, data: '0x60806040' }), true);
});

test('the anchor pairing also binds the launcher creation, the launch payload, its mints and its block', () => {
  const names = { recordBound: true, launcherCodeOk: true, deployerOk: true, launcherNamesOk: true,
    launchReceiptOk: true, launchCreatesOk: true, codeOk: true, recordedCodeHash: null,
    codeHash: '0x' + 'ab'.repeat(32), caw: TOKEN, airdropRoot: ZERO_ROOT, firstMintId: 4n, airdropTotal: 0n,
    launchCount: 3n, mark: MARK, expectedMark: MARK, contractName: 'CAW NAME',
    name1: 'elonmusk', owner1: ME, name2: 'donaldtrump', owner2: ME, name3: '42gramsender', owner3: ME, mintOpen: true,
    launcherCreationOk: true, launchCallOk: true, launchMintsOk: true, launchBlock: 4500100, recordedBlock: 4500100 };
  assert.deepEqual(namesForAnchorVerdict(names), { ok: true, problems: [] });
  for (const key of ['launcherCreationOk', 'launchCallOk', 'launchMintsOk']) {
    assert.equal(namesForAnchorVerdict({ ...names, [key]: false }).ok, false, key);
  }
  // A recorded starting block that differs from the launch receipt's block
  // is refused: the Indexer would start after the initial mints.
  assert.equal(namesForAnchorVerdict({ ...names, recordedBlock: 4500101 }).ok, false, 'block one too late');
  assert.equal(namesForAnchorVerdict({ ...names, recordedBlock: null }).ok, true, 'no recorded block: the receipt block is adopted');
});

test('the anchor read-back also requires the creation check when the page ran it', () => {
  assert.equal(anchorReadbackVerdict({ codeOk: true, token: TOKEN, allowed: true, creationOk: true }).ok, true);
  assert.equal(anchorReadbackVerdict({ codeOk: true, token: TOKEN, allowed: true, creationOk: false }).ok, false,
    'an anchor created with a wider acceptance list is not the production one');
});

test('a scan candidate that could not be checked makes the restore unknown, never a fallback', () => {
  const at = (nonce, extra = {}) => ({ address: '0x' + String(nonce).padStart(40, '0'), nonce, launched: false, namesOk: false, ...extra });
  const unknown = pickRestoredLauncher([at(3, { launched: true, namesOk: true }), at(9, { checkFailed: true })]);
  assert.equal(unknown.address, null);
  assert.equal(unknown.unknown, true, 'even with a verified candidate, an unread one stops the restore');
  const failedOnly = pickRestoredLauncher([at(3, { checkFailed: true }), at(9)]);
  assert.equal(failedOnly.unknown, true, 'the unread candidate is not skipped for the newest one');
  assert.equal(failedOnly.address, null);
});

test('after a send, completion requires the read-back: a failed read-back is pending, never complete', () => {
  assert.equal(sendOutcome(null).kind, 'readback-pending');
  assert.match(sendOutcome(null).text, /読み戻しに失敗/);
  assert.match(sendOutcome(null).text, /再送せず/);
  const mid = sendOutcome({ next: { title: '名前コントラクトを置く' } });
  assert.equal(mid.kind, 'next');
  assert.match(mid.text, /次の手順/);
  assert.equal(sendOutcome({ next: null }).kind, 'complete');
});
