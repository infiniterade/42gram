// SPDX-License-Identifier: AGPL-3.0-or-later
// Constants of the rehearsal (通し稽古) placement pages. The rehearsal pages are
// the production placement pages (names-production-deploy.mjs and
// names-production-anchor-deploy.mjs, unchanged) built with this module in
// place of names-production-contracts.mjs (scripts/build-place-rehearsal.mjs):
// the same steps, checks and restore, on the same chain, with testCAW instead
// of CAW and the owner's separate rehearsal wallet instead of the production one.
import { getAddress } from 'ethers';
import { NAMES_TRIAL } from './names-trial-contracts.mjs';
import { PRODUCTION_PLACEMENT } from './names-production-contracts.mjs';

/**
 * Why a separate wallet: the production names page can restore a placement by
 * scanning the chain for launchers its wallet placed (「チェーンから探す」). A
 * rehearsal launcher placed by the production wallet would be found there too,
 * so the rehearsal is placed from another wallet of the owner's.
 */
export function rehearsalOwner(value) {
  let owner;
  try { owner = getAddress(String(value || '').trim()); } catch { throw new Error('REHEARSAL_OWNER_INVALID'); }
  if (/^0x0{40}$/.test(owner)) throw new Error('REHEARSAL_OWNER_INVALID');
  if (owner === getAddress(PRODUCTION_PLACEMENT.launchOwner)) throw new Error('REHEARSAL_OWNER_IS_PRODUCTION');
  return owner;
}

/** The PRODUCTION_PLACEMENT of the rehearsal pages: same keys, testCAW and the rehearsal wallet. */
export function rehearsalPlacement(owner) {
  return Object.freeze({
    ...PRODUCTION_PLACEMENT,
    // testCAW (tCAW, no value, 18 decimals like CAW): the trials' token on 42 Chain.
    token: NAMES_TRIAL.token,
    tokenCodeHash: NAMES_TRIAL.tokenCodeHash,
    launchOwner: rehearsalOwner(owner),
    rehearsal: true
  });
}
