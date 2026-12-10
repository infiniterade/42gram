// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The launch-phase deposit soft cap of this site (decision 2026-11-19,
 * Plan A): before a deposit is sent, the screen warns and asks once more
 * when the deposit would take one name over 100,000,000 CAW, or the whole CAW
 * Deposit (every name of every person together: the Anchor's totalCaw()) over
 * 10,000,000,000 CAW. (Raised on 2026-12-06, the owner: at 100,000 CAW a name,
 * with the sender's tip of 25,200 CAW, a Deposit lasted about 3 records. The
 * whole keeps the same ratio, 100 names' worth.)
 *
 * The numbers mirror SOFT_CAP_CAW_PER_NAME / SOFT_CAP_CAW_TOTAL in
 * validator/validator.production.example.json. They are a guideline of
 * this site only: the Anchor contract has no cap, deposits do not pass
 * through this screen's check when sent directly to the contract, and
 * nothing here can stop them. The warning text says exactly that.
 *
 * Everything is compared in wei, so a name holding 99,999.4 CAW is not
 * taken for 99,999 (audit 15). Inputs must be bigints: a value that could
 * not be read is an error, never a zero.
 */
import { ONE, cawText } from './caw-amount.mjs';
import { T } from './i18n/index.mjs';

export const SOFT_CAP_PER_NAME_CAW = 100000000n;
export const SOFT_CAP_TOTAL_CAW = 10000000000n;
export const SOFT_CAP_PER_NAME_WEI = SOFT_CAP_PER_NAME_CAW * ONE;
export const SOFT_CAP_TOTAL_WEI = SOFT_CAP_TOTAL_CAW * ONE;

const wei = (value, what) => {
  if (typeof value !== 'bigint' || value < 0n) throw new Error('SOFT_CAP_INPUT: ' + what);
  return value;
};

/**
 * The check, in wei. `amount` is the deposit about to be made,
 * `nameBalance` what that name already holds, `totalDeposits` what the
 * whole Deposit holds (the Anchor's totalCaw(), this name included).
 * Exactly at a cap is still within it; one wei over is over.
 */
export function depositCapCheck({ amount, nameBalance, totalDeposits } = {}) {
  const deposit = wei(amount, 'amount');
  const nameAfter = wei(nameBalance, 'nameBalance') + deposit;
  const totalAfter = wei(totalDeposits, 'totalDeposits') + deposit;
  return {
    amount: deposit,
    nameAfter,
    totalAfter,
    overPerName: nameAfter > SOFT_CAP_PER_NAME_WEI,
    overTotal: totalAfter > SOFT_CAP_TOTAL_WEI,
    get needsConfirm() { return this.overPerName || this.overTotal; }
  };
}

const commas = (value) => value.toLocaleString('en-US');

/** The extra question asked before a deposit over the soft cap. */
export function softCapWarningText(check, { who = '', tokenWord = 'CAW' } = {}) {
  const lines = [
    T('この預入は、公開初期の安全のための目安（ソフト上限）を超えます。'),
    ''
  ];
  if (check.overPerName) {
    const after = { commas: commas(SOFT_CAP_PER_NAME_CAW), cawText: cawText(check.nameAfter), tokenWord, who };
    lines.push(who ? T('・1つの CAW NAME の目安 {commas} CAW に対し、{who} は {cawText} {tokenWord} になります。', after)
      : T('・1つの CAW NAME の目安 {commas} CAW に対し、この CAW NAME は {cawText} {tokenWord} になります。', after));
  }
  if (check.overTotal) {
    lines.push(T('・Deposit 全体（全員の CAW NAME の合計）の目安 {commas} CAW に対し、合計 {cawText} {tokenWord} になります。', { commas: commas(SOFT_CAP_TOTAL_CAW), cawText: cawText(check.totalAfter), tokenWord }));
  }
  lines.push('',
    T('この目安は、このサイト（42GRAM）が公開初期に置いている案内です。Deposit のコントラクト自体に上限はなく、コントラクトへ直接 Deposit する操作はこの目安では止まりません。'),
    '',
    T('それでも、このまま Deposit しますか？'));
  return lines.join('\n');
}
