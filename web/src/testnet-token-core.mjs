// SPDX-License-Identifier: AGPL-3.0-or-later
// The testnet's testCAW (TestCAWFaucet, src/trial/TestCAWFaucet.sol) on the 42 Chain
// Testnet: what the placement page (/testnet-token/, this PC only) checks and
// writes down. The page itself is testnet-token.mjs; this file has no wallet code,
// so the tests can load it. docs/TESTNET.md has the steps.
import { getAddress, keccak256, zeroPadValue } from 'ethers';
import { CHAINS } from './chains.mjs';

export const CHAIN = CHAINS.testnet;
export const TOKEN_ABI = [
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function minter() view returns (address)',
  'function balanceOf(address) view returns (uint256)',
  'function claim()',
  'function nextClaimAt(address) view returns (uint256)',
  'function CLAIM_AMOUNT() view returns (uint256)'
];
/** Where the page keeps what it placed (this browser, per chain and wallet). */
export const tokenStoreKey = (account) => 'testnet-token:v1:' + CHAIN.id + ':' + getAddress(account).toLowerCase();

/**
 * The runtime code a TestCAWFaucet placed by `minter` must have: the build's
 * runtime with the minter (its only immutable) written in.
 */
export function expectedRuntime(minter, token) {
  if (!token?.runtime || !Array.isArray(token.immutables)) throw new Error('ARTIFACT_INVALID');
  let hex = token.runtime.slice(2).toLowerCase();
  const word = zeroPadValue(getAddress(minter), 32).slice(2).toLowerCase();
  if (!token.immutables.length) throw new Error('ARTIFACT_INVALID');
  for (const { start, length, name } of token.immutables) {
    if (name !== 'minter' || length !== 32) throw new Error('ARTIFACT_INVALID');
    hex = hex.slice(0, start * 2) + word + hex.slice((start + length) * 2);
  }
  return '0x' + hex;
}

/** Why the page must not send (null: it may). Everything read from the chain the wallet uses. */
export function chainVerdict({ chainId, genesis }) {
  if (BigInt(chainId) !== CHAIN.id) return '42 Chain Testnet（chainId ' + CHAIN.id + '）に切り替えてください。';
  if (String(genesis || '').toLowerCase() !== CHAIN.genesis) return '接続先のチェーンが 42 Chain Testnet と一致しません。送信しません。';
  return null;
}

/** Checks a placed token against the build: its code, words and minter. Returns its code hash. */
export function placedVerdict({ code, minter, name, symbol, decimals, account, token }) {
  if (String(code).toLowerCase() !== expectedRuntime(account, token)) throw new Error('置いたコードがビルドと一致しません。');
  if (getAddress(minter) !== getAddress(account)) throw new Error('minter がこのウォレットではありません。');
  if (name !== 'testCAW (no value)' || symbol !== 'tCAW' || Number(decimals) !== 18) throw new Error('名前・記号・桁数が一致しません。');
  return keccak256(code);
}

/** The record the owner keeps and gives to the next step (npm run build:place-testnet). */
export function tokenRecord({ token, codeHash, block, transaction, minter }) {
  return {
    kind: 'testnet-token', chainId: Number(CHAIN.id), genesisBlockHash: CHAIN.genesis,
    token: getAddress(token), tokenCodeHash: codeHash, deploymentBlock: Number(block), transaction,
    minter: getAddress(minter), contract: 'TestCAWFaucet'
  };
}

/** The command for the next step, with this record's values. */
export const nextCommand = (record) =>
  'npm run build:place-testnet -- ' + record.minter + ' ' + record.token + ' ' + record.tokenCodeHash;

/** A kept record read back (null when it is not one this page wrote). */
export function parseTokenRecord(text) {
  try {
    const record = JSON.parse(text);
    if (record?.kind !== 'testnet-token' || record.chainId !== Number(CHAIN.id)) return null;
    getAddress(record.token); getAddress(record.minter);
    if (!/^0x[0-9a-f]{64}$/.test(record.tokenCodeHash) || !Number.isSafeInteger(record.deploymentBlock)) return null;
    return record;
  } catch { return null; }
}

// What went wrong, in the wallet's or the chain's own words when ethers could not read them
// (ethers says only "could not coalesce error" then; the wallet's message is inside).
export const errorWords = (error) => {
  const inner = error?.info?.error?.message || error?.error?.message || error?.data?.message || '';
  const outer = error?.shortMessage || error?.reason || error?.message || '';
  if (inner && (!outer || /could not coalesce/i.test(outer))) return inner;
  return outer || inner || '失敗しました。';
};
