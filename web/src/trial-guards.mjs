// SPDX-License-Identifier: AGPL-3.0-or-later
// Checks for the isolated mainnet ReCAW experiment that do not need a wallet,
// so they can be tested on their own.
//
// 1. The chain makes a block every few seconds, so the Indexer snapshot is
//    almost never the very latest block when the page looks. A short lag is
//    accepted only when nothing the Indexer reads (the NFT collection and the
//    Anchor) emitted a log after the snapshot: then the snapshot describes the
//    latest block too.
// 2. After a send whose result is unknown, new sends stay stopped. These rules
//    decide when the stop can be lifted without risking a second record.

/** Blocks the snapshot may be behind the chain head (about one minute). */
export const MAX_LAG = 12;
/** A send with no known result is not judged "never sent" before this (seconds). */
export const SETTLE_SECONDS = 120;

const hex = (n) => '0x' + BigInt(n).toString(16);

/**
 * 'ok' when the snapshot is at the head, or behind by at most MAX_LAG blocks
 * with no log from `addresses` in between. Otherwise why not:
 * 'wallet-behind' | 'too-far' | 'activity'.
 * `send(method, params)` is a read-only JSON-RPC call.
 */
export async function gapVerdict({ send, asOf, head, addresses, maxLag = MAX_LAG }) {
  if (!Number.isSafeInteger(asOf) || !Number.isSafeInteger(head) || asOf < 0) throw new Error('INVALID_BLOCK_NUMBERS');
  if (head < asOf) return 'wallet-behind';
  if (head - asOf > maxLag) return 'too-far';
  if (head === asOf) return 'ok';
  for (const address of addresses) {
    const logs = await send('eth_getLogs', [{ address, fromBlock: hex(asOf + 1), toBlock: hex(head) }]);
    if (!Array.isArray(logs)) throw new Error('INVALID_LOGS_RESPONSE');
    if (logs.length) return 'activity';
  }
  return 'ok';
}

/**
 * What became of a send whose result the page never confirmed.
 *   recorded  the Indexer has the event: settled
 *   failed    the transaction was mined and reverted: nothing recorded
 *   replaced  another transaction used its nonce: it can never be mined
 *   not-sent  nothing was sent (no transaction waiting, history unchanged)
 *   wait      still unknown: keep new sends stopped
 * pending: { hash?, nonce?, index?, sentAt? } as stored before the wallet was asked.
 */
export function pendingVerdict({ pending, indexed, receipt, known, latestNonce, pendingNonce, chainIndex, now }) {
  if (indexed) return 'recorded';
  if (receipt) return Number(receipt.status) === 0 ? 'failed' : 'wait';
  if (pending.hash && known) return 'wait';
  // A recorded event always moves the account's commit index on. If it moved,
  // something landed: wait for the Indexer to show it rather than guess.
  const historyUnchanged = pending.index != null && chainIndex != null &&
    BigInt(chainIndex) === BigInt(pending.index);
  if (!historyUnchanged) return 'wait';
  const sentNonce = pending.nonce == null ? null : Number(pending.nonce);
  if (pending.hash && sentNonce != null && Number(latestNonce) > sentNonce) return 'replaced';
  // Entries written before sentAt existed are treated as old.
  const age = pending.sentAt == null ? Infinity : (Number(now) - Number(pending.sentAt)) / 1000;
  if (age < SETTLE_SECONDS) return 'wait';
  return Number(pendingNonce) === Number(latestNonce) ? 'not-sent' : 'wait';
}
