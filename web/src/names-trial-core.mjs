// SPDX-License-Identifier: AGPL-3.0-or-later
// Rules of the names trial page that do not need a wallet or a screen, so they
// can be tested on their own. The page (names-trial.mjs) only talks to the
// wallet and draws; what counts as "placed", "still waiting" or "safe to try
// again" is decided here, from what the chain says.
import { getCreateAddress, keccak256, zeroPadValue } from 'ethers';
import { T } from './i18n/index.mjs';

export const NAME = /^[a-z0-9]{1,32}$/;
export const SETTLE_SECONDS = 120;
export const SCAN_LIMIT = 24;

/** Whole CAW burned for a name of this length: the CawNames table. Display only; the contract decides. */
export function wholePriceOf(length) {
  if (!Number.isInteger(length) || length < 1 || length > 32) throw new Error(T('名前は1〜32文字です。'));
  return [0n, 1_000_000_000_000n, 240_000_000_000n, 60_000_000_000n, 6_000_000_000n, 200_000_000n, 20_000_000n, 10_000_000n][length] ?? 1_000_000n;
}

/**
 * The runtime code a contract must have once placed: the compiled runtime
 * with its immutable value (an address, for the contracts used here) written
 * into every immutable position.
 */
export function expectedRuntime(artifact, immutableAddress = null) {
  let hex = artifact.runtime.slice(2);
  if (artifact.immutables.length) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(immutableAddress || '')) throw new Error('Missing immutable value');
    const word = zeroPadValue(immutableAddress.toLowerCase(), 32).slice(2);
    for (const { start, length } of artifact.immutables) {
      if (length !== 32) throw new Error('Unexpected immutable length');
      hex = hex.slice(0, start * 2) + word + hex.slice((start + length) * 2);
    }
  }
  return '0x' + hex;
}
export const sameCode = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length > 2 && a.toLowerCase() === b.toLowerCase();
export const codeHash = (code) => keccak256(code);

/**
 * Looks for a contract this account created with one of the nonces
 * [fromNonce, toNonce) whose code is exactly `expected`. This finds a
 * placement whose answer never reached the page, without sending anything.
 */
export async function findCreated({ getCode, from, fromNonce, toNonce, expected, limit = SCAN_LIMIT }) {
  const end = Math.min(toNonce, fromNonce + limit);
  for (let nonce = fromNonce; nonce < end; nonce++) {
    const address = getCreateAddress({ from, nonce });
    if (sameCode(await getCode(address), expected)) return { address, nonce };
  }
  return null;
}

/**
 * The block in which a contract appeared, searched between two blocks by
 * asking for its code at earlier blocks. Used when the receipt never reached
 * the page. Returns null when the node cannot answer for earlier blocks.
 */
export async function findCreationBlock({ hasCodeAt, from, to, limit = 40 }) {
  try {
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from > to) return null;
    if (!(await hasCodeAt(to))) return null;
    let low = from, high = to;
    for (let step = 0; low < high && step < limit; step++) {
      const middle = Math.floor((low + high) / 2);
      if (await hasCodeAt(middle)) high = middle; else low = middle + 1;
    }
    return low === high ? low : null;
  } catch { return null; }
}

/**
 * What to do about a step that was sent (or may have been sent) earlier.
 *   'done'    the chain shows the step's result
 *   'failed'  the transaction is on chain but failed: safe to try again
 *   'wait'    it may still be on its way: do not send again yet
 *   'retry'   it is certain nothing is on its way: safe to try again
 */
export function attemptVerdict({ attempt, done, receipt = null, known = false, latestNonce, pendingNonce, now }) {
  if (done) return 'done';
  if (!attempt) return 'retry';
  if (receipt) return receipt.status === 0 ? 'failed' : 'wait';
  if (attempt.hash && known) return 'wait';
  if (pendingNonce > latestNonce) return 'wait';
  // Every nonce from the attempt's first possible one has been used, and the
  // step's result is not on chain: whatever used them was not this step, or it failed.
  if (latestNonce > attempt.nonce) return 'retry';
  return now - attempt.at < SETTLE_SECONDS ? 'wait' : 'retry';
}

/** The Indexer network profile for what was placed. */
export function networkProfile({ chainId, genesisBlockHash, record }) {
  const ready = record?.anchor?.address && record?.names?.address && Number.isSafeInteger(record.anchor.block) && Number.isSafeInteger(record.names.block);
  if (!ready) return null;
  return {
    chainId, genesisBlockHash,
    anchorAddress: record.anchor.address, anchorDeploymentBlock: record.anchor.block, anchorRuntimeCodeHash: record.anchor.codeHash,
    collections: [{ address: record.names.address, deploymentBlock: record.names.block, runtimeCodeHash: record.names.codeHash }],
    chunkSize: 400, maxBlockCount: 4000, confirmations: 0
  };
}
