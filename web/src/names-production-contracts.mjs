// SPDX-License-Identifier: AGPL-3.0-or-later
// Constants of the production placement (deployment) pages: placing
// CawNamesV2 and CAWDBPAnchorV4Bound on 42 Chain (421018) with real CAW.
// Not the same file as production-contracts.mjs: that one belongs to the
// 42GRAM screens and is filled in from these pages' records after placement.
import { NAMES_TRIAL } from './names-trial-contracts.mjs';
import { CHAINS } from './chains.mjs';

export const PRODUCTION_PLACEMENT = Object.freeze({
  chainId: NAMES_TRIAL.chainId,
  genesis: NAMES_TRIAL.genesis,
  // The chain's fixed settings (chains.mjs): the wallet switch and the explorer links.
  chain: CHAINS.mainnet,
  // Real CAW on 42 Chain: the Hyperlane xERC20 (docs/CAW_NAMES.md). The code
  // hash was read from the chain on 2026-11-19; the pages check it (and
  // decimals() == 18) again before anything is sent.
  token: '0xce8aEE7148DaA8943453239C42B7b93f984A49F0',
  tokenCodeHash: '0x76457f9cb60e15cf0b2170bdf62c7bb9719913171f8d552a25c08b23f22b6d82',
  // The owner's wallet: the only account the names page sends from, because
  // CawNamesV2Launcher makes the caller the launch owner.
  launchOwner: '0x2493c525577701eA4833dE6D08d7e86405B54200',
  // Where mint prices are burned to (CawNamesV2.BURN_ADDRESS).
  burnAddress: '0x000000000000000000000000000000000000dEaD',
  anchorVersion: 4,
  // RC3 (BOUND_VERSION 3, posting keys; a revoked key never comes back; docs/DELEGATION.md): the anchor the pages place now.
  anchorFormat: 'bound-v3'
});
