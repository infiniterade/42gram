// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SOFT_CAP_PER_NAME_CAW, SOFT_CAP_TOTAL_CAW, SOFT_CAP_PER_NAME_WEI, SOFT_CAP_TOTAL_WEI, depositCapCheck, softCapWarningText
} from '../src/deposit-guard.mjs';

const E = 10n ** 18n;

test('the caps are the decided figures (Plan A, raised on 2026-12-06: 100,000,000 a name, 10,000,000,000 in all)', () => {
  assert.equal(SOFT_CAP_PER_NAME_CAW, 100000000n);
  assert.equal(SOFT_CAP_TOTAL_CAW, 10000000000n);
  assert.equal(SOFT_CAP_PER_NAME_WEI, 100000000n * E);
  assert.equal(SOFT_CAP_TOTAL_WEI, 10000000000n * E);
});

test('within both caps: no extra confirmation', () => {
  const check = depositCapCheck({ amount: 500n * E, nameBalance: 1000n * E, totalDeposits: 2000n * E });
  assert.equal(check.needsConfirm, false);
  assert.equal(check.nameAfter, 1500n * E);
  assert.equal(check.totalAfter, 2500n * E);
});

test('exactly at a cap is within it; one wei over is over (no rounding)', () => {
  const atName = depositCapCheck({ amount: E, nameBalance: 99999999n * E, totalDeposits: 99999999n * E });
  assert.equal(atName.overPerName, false);
  assert.equal(atName.needsConfirm, false);
  const overName = depositCapCheck({ amount: E, nameBalance: 99999999n * E + 1n, totalDeposits: 99999999n * E + 1n });
  assert.equal(overName.overPerName, true);
  assert.equal(overName.overTotal, false);
  assert.equal(overName.needsConfirm, true);
  // 99,999,999.4 + 1 CAW: over, even though both round to whole numbers within it.
  assert.equal(depositCapCheck({ amount: E, nameBalance: 99999999n * E + 4n * E / 10n, totalDeposits: 0n }).overPerName, true);
  const overTotal = depositCapCheck({ amount: 1n, nameBalance: 0n, totalDeposits: 10000000000n * E });
  assert.equal(overTotal.overPerName, false);
  assert.equal(overTotal.overTotal, true);
  assert.equal(overTotal.needsConfirm, true);
});

test('a value that could not be read is an error, never a zero', () => {
  for (const bad of [{}, { amount: E, nameBalance: E }, { amount: '1', nameBalance: 0n, totalDeposits: 0n },
    { amount: E, nameBalance: null, totalDeposits: 0n }, { amount: -1n, nameBalance: 0n, totalDeposits: 0n }]) {
    assert.throws(() => depositCapCheck(bad), /SOFT_CAP_INPUT/);
  }
});

test('the warning names the cap, the result, the whole box, and the honest limit of a soft cap', () => {
  const check = depositCapCheck({ amount: 200000000n * E, nameBalance: 0n, totalDeposits: 0n });
  const text = softCapWarningText(check, { who: '@alice@ID', tokenWord: 'CAW' });
  assert.match(text, /ソフト上限/);
  assert.match(text, /100,000,000 CAW/);
  assert.match(text, /200,000,000 CAW/);
  assert.match(text, /コントラクト自体に上限はなく/);
  assert.match(text, /直接 Deposit する操作はこの目安では止まりません/);
  const both = softCapWarningText(
    depositCapCheck({ amount: E / 2n, nameBalance: 100000000n * E, totalDeposits: 10000000000n * E }), {});
  assert.match(both, /1つの CAW NAME の目安/);
  assert.match(both, /Deposit 全体（全員の CAW NAME の合計）の目安 10,000,000,000 CAW に対し、合計 10,000,000,000\.5 CAW/);
  assert.match(both, /100,000,000\.5 CAW/);
});
