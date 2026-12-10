// SPDX-License-Identifier: AGPL-3.0-or-later
import { NAMES_TRIAL } from './names-trial-contracts.mjs';
import { CHAINS } from './chains.mjs';

// The production contracts of CAW Social on Infinite Drive: the CAW NAME
// collection (CawNamesV2: names of 1-255 characters as on caw.is, the QL1
// names delivered first) and its Anchor V4, paid for with real CAW.
//
// The owner has not placed them yet. Until then every field the owner places
// is null: contractsPlaced() (names-mint.mjs) is false and the mint screen says
// the contracts are not placed yet, without reading or sending anything.
// After placing them, write here the addresses and the keccak256 of the code
// each one has on chain (read it again from the chain, never copy it from a
// message), and check them against the explorer.
export const PRODUCTION = Object.freeze({
  chainId: NAMES_TRIAL.chainId, genesis: NAMES_TRIAL.genesis,
  // CawNamesV2 (production): 1-255 characters, minting opens after the delivery.
  namesVersion: 2,
  // Real CAW: what minting burns (sent to 0x…dEaD) and what Anchor V4 is paid with.
  practiceToken: false,
  // CAW on Infinite Drive: the Hyperlane xERC20 "A Hunters Dream" (docs/CAW_NAMES.md).
  // Check the address and decimals() once more right before placing the names contract.
  token: '0xce8aEE7148DaA8943453239C42B7b93f984A49F0',
  tokenCodeHash: null,
  nft: null,
  nftCodeHash: null,
  anchor: null,
  anchorCodeHash: null,
  // CAWDBPAnchorV4Bound RC3 (bound-v3, posting keys; a revoked key never comes back; docs/DELEGATION.md): the anchor the placement pages place.
  anchorVersion: 4,
  anchorFormat: 'bound-v3'
});

// The rehearsal (通し稽古) of production on 42 Chain: the same contracts' code
// (CawNamesV2 and CAWDBPAnchorV4Bound), the same screen and the same Workers'
// code, paid with testCAW (no value) instead of CAW. The owner places them with
// the rehearsal placement pages from the rehearsal wallet 0x6E84…475D:
// Placed again on 2026-12-02 with the production pages (docs/REHEARSAL.md F):
// CawNamesV2 at block 4711014 (3,000,000 testCAW burned for #1 elonmusk,
// #2 donaldtrump and #3 42gramsender) and AnchorV4Bound RC2 at block 4712094
// (bound-v3, posting keys), from the pages' records. (Before: names 0xa678…176D,
// anchors bound-v1 0x6C8E…0F93 and bound-v2 0xFE4a…780b, 2026-11-21/23.)
export const REHEARSAL = Object.freeze({
  chainId: NAMES_TRIAL.chainId, genesis: NAMES_TRIAL.genesis,
  namesVersion: 2,
  practiceToken: true,
  // testCAW on 42 Chain (the trials' token; only its placer can make more).
  token: NAMES_TRIAL.token,
  tokenCodeHash: NAMES_TRIAL.tokenCodeHash,
  nft: '0xC55e547EC4cd114B43e8DdF4576a66EE39476F1A',
  nftCodeHash: '0x89be10b3f8bb9c2be0812cfc9d9f4d1c76adeb2871b9cc044a2fce63afe16290',
  anchor: '0xA605586dd4e4b7F0D0E19B8f5A6627D9bb63C587',
  anchorCodeHash: '0x1e239857234b66756f254d021d1eac13d5e5e437d5325c78ca08c3e490356680',
  anchorVersion: 4,
  anchorFormat: 'bound-v3'
});

// The public test on the 42 Chain Testnet (docs/TESTNET.md): the same contracts'
// code, screen and Workers' code as production, so that anyone can try 42GRAM,
// 42Channel and 42gAvatarMaker for free. Paid with testCAW that anyone can claim
// once a day (TestCAWFaucet), gas in TEST42 from the testnet's faucet. Null
// until the owner places them with the testnet placement pages; then written
// here from the pages' records (addresses, and code hashes read from the chain).
export const TESTNET = Object.freeze({
  chainId: CHAINS.testnet.id, genesis: CHAINS.testnet.genesis,
  namesVersion: 2,
  practiceToken: true,
  // TestCAWFaucet: testCAW (no value) with claim() once a day (src/trial/TestCAWFaucet.sol).
  // Placed 2026-12-04 by the owner's 0x2493…4200 on /testnet-token/ (block 4,943,427, transaction
  // 0x8a0fe46f…5c5d); the page checked its code against the build before writing the record.
  faucetToken: true,
  token: '0x8A1c1fBbdfb6284542E941D58768D62089DcD2Ff',
  tokenCodeHash: '0x3add7641b4062de4ca84f2af8df21446fadf626f54918c9074a8175838712264',
  // CawNamesV2 placed 2026-12-05 from /place-testnet-names/ (launcher 0x17c51D5A…6B2F, block
  // 4,958,604; 3,000,000 testCAW burned exactly; #1 elonmusk, #2 donaldtrump, #3 42gramsender).
  nft: '0x685D8CfAE1c6205F117569941c144454b6733eeB',
  nftCodeHash: '0xeb92e8b642bdc0b2e9d13c4e1460d8b4fbda4e57cf167afe086023136ae8ad5c',
  // AnchorV4Bound RC3 placed 2026-12-07 from /place-testnet-anchor/ (block 4,993,755, transaction
  // 0xda5c0d8e…0ff6). Replaces RC2 0xDe1d89bD…EAc9 (2026-12-05, block 4,958,630), whose posts,
  // deposits and posting keys do not carry over.
  anchor: '0xc486Cb8AAd8122e9062bDAFcaDDb85e5A0f86B8A',
  anchorCodeHash: '0x74685c72e95904527f9180d13e4c0869145d8354af262e075219289807457e72',
  anchorVersion: 4,
  anchorFormat: 'bound-v3'
});

// A send whose result is not known yet (posts, and the mint screen): separate
// from the trials' keys, so a trial waiting never stops production or the reverse.
export const PRODUCTION_PENDING_KEY = 'cawsocial.production.pending.v1';
export const PRODUCTION_MINT_PENDING_KEY = 'cawsocial.production.mint-pending.v1';
export const REHEARSAL_PENDING_KEY = 'cawsocial.rehearsal.pending.v1';
export const REHEARSAL_MINT_PENDING_KEY = 'cawsocial.rehearsal.mint-pending.v1';
export const TESTNET_PENDING_KEY = 'cawsocial.testnet.pending.v1';
export const TESTNET_MINT_PENDING_KEY = 'cawsocial.testnet.mint-pending.v1';
