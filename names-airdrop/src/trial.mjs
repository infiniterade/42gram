// SPDX-License-Identifier: AGPL-3.0-or-later
// The delivery trial's names and made-up owners (see scripts/make-trial-list.mjs).
import { getAddress, keccak256, toUtf8Bytes } from 'ethers';

/**
 * Names per delivery transaction. Infinite Drive's block gas limit is 10,000,000
 * (seen 2026-11-15); 100 names took about 10.8M gas, 60 take about 6.5M.
 */
export const BATCH = 60;

/** #1 and #2 (launch names), #3-#300, #1983 (51 digits) and #3927 (the highest QL1 ID). */
export const TRIAL_IDS = [1, 2, ...Array.from({ length: 298 }, (_, i) => i + 3), 1983, 3927];

/** An address nobody holds a key for, the same every time for a token ID. */
export function trialOwner(tokenId) {
  return getAddress('0x' + keccak256(toUtf8Bytes('cawnames-v2-trial-owner:' + tokenId)).slice(26));
}
