// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import trial from '../src/names-airdrop-trial.json' with { type: 'json' };
import {
  LAUNCH_COST, batchDelivered, doneSteps, drops, feeOf, launchSettings, nextStep, productionEstimate, show42, stepList
} from '../src/names-airdrop-trial-core.mjs';

const steps = stepList(trial);
const none = { launcher: null, launched: false, balance: 0n, allowance: 0n, delivered: [false, false, false, false, false] };

test('the steps follow the launch order and end with five batches of 60', () => {
  assert.deepEqual(steps.map((s) => s.id), ['launcher', 'token', 'approve', 'launch', 'batch1', 'batch2', 'batch3', 'batch4', 'batch5']);
  assert.match(steps[4].title, /60 個を配る（#3〜#62）/);
  assert.match(steps[8].title, /#3927\）/);
});

test('what is done comes from the chain, in order', () => {
  assert.equal(nextStep(steps, doneSteps(none)).id, 'launcher');
  const placed = { ...none, launcher: '0x' + '11'.repeat(20) };
  assert.equal(nextStep(steps, doneSteps(placed)).id, 'token');
  assert.equal(nextStep(steps, doneSteps({ ...placed, balance: LAUNCH_COST })).id, 'approve');
  assert.equal(nextStep(steps, doneSteps({ ...placed, balance: LAUNCH_COST, allowance: LAUNCH_COST })).id, 'launch');
  // After the launch the testCAW is burned: the earlier steps stay done.
  const launched = { ...placed, launched: true };
  assert.equal(nextStep(steps, doneSteps(launched)).id, 'batch1');
  assert.equal(nextStep(steps, doneSteps({ ...launched, delivered: [true, false, false, false, false] })).id, 'batch2');
  assert.equal(nextStep(steps, doneSteps({ ...launched, delivered: [true, true, true, true, true] })), null);
});

test('the launch settings and drops are what CawNamesV2 takes', () => {
  const token = '0x' + '22'.repeat(20);
  const s = launchSettings(trial, token);
  assert.equal(s[0], token);
  assert.equal(s[1], trial.mark);
  assert.equal(s[2], trial.deploy.root);
  assert.equal(s[3], 300);
  assert.equal(s[4], 3928n);
  assert.deepEqual(s[5], [[1n, 'elonmusk'], [2n, 'donaldtrump']]);
  const d = drops(trial.batches[0]);
  assert.equal(d.length, 60);
  assert.equal(d[0][0], 3n);
  assert.ok(Array.isArray(d[0][3]) && d[0][3].length > 0);
});

test('a batch counts as delivered only when its first and last names are there', () => {
  const b = trial.batches[1];
  const idOf = new Map([[b[0].name, BigInt(b[0].tokenId)]]);
  assert.equal(batchDelivered(b, idOf), false);
  idOf.set(b.at(-1).name, BigInt(b.at(-1).tokenId));
  assert.equal(batchDelivered(b, idOf), true);
});

test('fees and the production estimate', () => {
  assert.equal(feeOf({ gasUsed: 10n, gasPrice: 3n }), 30n);
  assert.equal(show42(1_234_567_890_123_456_789n), '1.234568 42');
  assert.equal(show42(0n), '0 42');
  const r = { gasUsed: 10_000_000n, gasPrice: 100_000_000n, names: 100 };
  const e = productionEstimate([r, r, null], 3896, 100);
  assert.equal(e.perNameGas, 100_000n);
  assert.equal(e.totalGas, 389_600_000n);
  assert.equal(e.transactions, 39);
  assert.equal(e.fee, 389_600_000n * 100_000_000n);
  assert.equal(productionEstimate([null, null], 3896), null);
});
