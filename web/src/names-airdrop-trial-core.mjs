// SPDX-License-Identifier: AGPL-3.0-or-later
// Rules of the delivery trial page (/airdrop/) that need no wallet or screen,
// so they can be tested on their own. What is "done" always comes from the
// chain; this file only decides the order of the steps, what each sends, and
// how gas and fees are shown.
import { formatUnits } from 'ethers';

export const ONE = 10n ** 18n;
/** The launch names' price in testCAW: elonmusk (8) and donaldtrump (11) cost 1,000,000 each. */
export const LAUNCH_COST = 2_000_000n * ONE;
/** Names delivered on the real launch (QL1, 2026-11-15: 3,927 minus 29 held by contracts and the 2 launch names). */
export const PRODUCTION_NAMES = 3896;
const ZERO = '0x0000000000000000000000000000000000000000';

/** The steps, in order. */
export function stepList(trial) {
  return [
    { id: 'launcher', title: '配る試験の補助コントラクトを置く' },
    { id: 'token', title: 'testCAW を用意する（2,000,000 tCAW）' },
    { id: 'approve', title: '補助コントラクトに testCAW の使用を許可する' },
    { id: 'launch', title: '試験用の名前コントラクトを置き、elonmusk（#1）と donaldtrump（#2）をミントする' },
    ...trial.batches.map((batch, i) => ({
      id: 'batch' + (i + 1), batch: i,
      title: (i + 1) + '回目：QL1 の名前 ' + batch.length + ' 個を配る（#' + batch[0].tokenId + '〜#' + batch.at(-1).tokenId + '）'
    }))
  ];
}

/**
 * Which steps are done, from what the chain says.
 * launcher: the launcher's code is exactly the compiled one. launched: its names
 * contract exists and has the trial's settings. delivered[i]: batch i is on chain.
 */
export function doneSteps({ launcher, launched, balance, allowance, delivered }) {
  const done = {
    launcher: Boolean(launcher),
    token: launched || balance >= LAUNCH_COST,
    approve: launched || allowance >= LAUNCH_COST,
    launch: launched
  };
  delivered.forEach((value, i) => { done['batch' + (i + 1)] = Boolean(value); });
  return done;
}

/** The first step not done, or null when everything is done. */
export const nextStep = (steps, done) => steps.find((step) => !done[step.id]) ?? null;

/** CawNamesV2.Settings for launch(): the launcher sets launchOwner to the caller. */
export function launchSettings(trial, token) {
  return [token, trial.mark, trial.deploy.root, trial.deploy.total, BigInt(trial.deploy.firstMintId),
    trial.deploy.launchNames.map((x) => [BigInt(x.tokenId), x.name]), ZERO];
}

/** One batch as CawNamesV2.Drop values. */
export const drops = (batch) => batch.map((d) => [BigInt(d.tokenId), d.owner, d.name, d.proof]);

/** A batch is on chain when its first and last names are there with their IDs (a batch is all or nothing). */
export const batchDelivered = (batch, idOf) => [batch[0], batch.at(-1)].every((d) => idOf.get(d.name) === BigInt(d.tokenId));

/** The fee of a receipt in wei of 42 (gas used × the price actually paid). */
export function feeOf(receipt) {
  const price = receipt.gasPrice ?? receipt.effectiveGasPrice;
  return BigInt(receipt.gasUsed) * BigInt(price);
}

/** 42 for display, rounded to 6 decimals. */
export function show42(wei) {
  const micro = (BigInt(wei) + 500_000_000_000n) / 1_000_000_000_000n; // 1e-6 of 42
  return formatUnits(micro, 6).replace(/\.?0+$/, '') + ' 42';
}

/**
 * The fee to deliver every production name, from the trial's batches: the gas
 * per delivered name times the names, at the average price paid in the trial.
 */
export function productionEstimate(batchReceipts, names, perBatch = 60) {
  const sent = batchReceipts.filter(Boolean);
  if (!sent.length) return null;
  const gas = sent.reduce((a, r) => a + BigInt(r.gasUsed), 0n);
  const fee = sent.reduce((a, r) => a + feeOf(r), 0n);
  const count = BigInt(sent.reduce((a, r) => a + r.names, 0));
  const perName = gas / count;
  const totalGas = perName * BigInt(names);
  return {
    perNameGas: perName,
    totalGas,
    fee: (fee * BigInt(names)) / count,
    transactions: Math.ceil(names / perBatch),
    largestBatchGas: sent.reduce((a, r) => (BigInt(r.gasUsed) > a ? BigInt(r.gasUsed) : a), 0n)
  };
}
