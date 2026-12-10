// SPDX-License-Identifier: AGPL-3.0-or-later
// What the owner placed on Infinite Drive on 2026-11-12 with the names trial
// page (indexer/real-post-trial/README.md). Same values as
// indexer/real-post-trial/names-trial-profile.json; a test keeps them equal.
export const NAMES_TRIAL = Object.freeze({
  chainId: 421018n,
  genesis: '0xcdf6d330ca32a6e9d7597c5cf220d77993793a6ea4bc0d8f723ec71f958741ea',
  // CAW NAME TEST (TrialCawNames): the account NFTs.
  nft: '0x2c18e5b70723C345E02aB5937F8CF75d54DAe556',
  nftCodeHash: '0xd8ab1bdc0852c99d5af361bf07fce9e93496ec74419b1e5fd6baed14aa7361c9',
  // The trial anchor that accepts only CAW NAME TEST.
  anchor: '0x24e81e8c67B67F7f9821523e015b9d78115826AB',
  anchorCodeHash: '0xef6c8ffc8010e25728d9130736695453a146219e0cce9876c721aabea7fdc59f',
  // testCAW (tCAW, no value): what CAW NAME TEST burns. Only the wallet that
  // placed it (its `minter`, written into its code) can make more.
  token: '0xe2A80F2354dC9761552209D7Df40A23c804Daa7B',
  tokenCodeHash: '0x0fa06c839e5252436a74d578d68c40d93914bb4e0fca95457a1c375ac43bba61',
  // CawNames rules (1-32 characters, open from the start), paid for with testCAW.
  namesVersion: 1, practiceToken: true
});

// A send whose result is not known yet, from the post page or the IDGRAM screen
// (same origin, so both see it): no new event is sent from either until the
// chain shows what happened to it.
export const NAMES_TRIAL_PENDING_KEY = 'cawdbp.names-post-trial.pending.v1';
// The same for the mint screen of the IDGRAM screen (testCAW, use permission,
// mint). Either one waiting stops new sends from both.
export const NAMES_TRIAL_MINT_PENDING_KEY = 'cawdbp.names-trial.mint-pending.v1';

// Anchor V3 (validator mode, docs/VALIDATOR.md): the owner only signs; a
// validator sends events in batches and pays the gas. Same chain and names as
// above, its own anchor: CAWDBPAnchorV3, placed by the owner's wallet
// 0x2493…4200 on 2026-11-13 (block 4396355, transaction 0xda69…9071) through /v3/.
export const NAMES_V3 = Object.freeze({
  chainId: NAMES_TRIAL.chainId, genesis: NAMES_TRIAL.genesis,
  nft: NAMES_TRIAL.nft, nftCodeHash: NAMES_TRIAL.nftCodeHash,
  token: NAMES_TRIAL.token, tokenCodeHash: NAMES_TRIAL.tokenCodeHash,
  namesVersion: NAMES_TRIAL.namesVersion, practiceToken: NAMES_TRIAL.practiceToken,
  anchor: '0x3950C76219CB0AaBD92aCf382Ee2936a4E7f2763',
  anchorCodeHash: '0xbfb9a3badc11f17803fb7c882286ab561438b08fdb7c62b7fe2a97290bc3ea7a',
  anchorVersion: 3
});
// An event handed to the validator (or sent by the owner with 「自分で送る」)
// whose result is not known yet. Separate from the V2 trial's key.
export const NAMES_V3_PENDING_KEY = 'cawdbp.names-v3.pending.v1';

// Anchor V4 (CAW payments, testCAW trial; design: 「IDGRAM 操作の CAW とチップ 設計書」):
// V3 plus caw.is action costs paid from testCAW deposited in each name and a
// tip to the validator. CAWDBPAnchorV4, placed by the owner's wallet
// 0x2493…4200 on 2026-11-14 (block 4415954, transaction 0x354c…9880) through
// /v4/. anchorCodeHash: the Foundry runtime with this testCAW written into its
// immutable (a test keeps it equal to the build and to names-v4-profile.json).
export const NAMES_V4 = Object.freeze({
  chainId: NAMES_TRIAL.chainId, genesis: NAMES_TRIAL.genesis,
  nft: NAMES_TRIAL.nft, nftCodeHash: NAMES_TRIAL.nftCodeHash,
  token: NAMES_TRIAL.token, tokenCodeHash: NAMES_TRIAL.tokenCodeHash,
  namesVersion: NAMES_TRIAL.namesVersion, practiceToken: NAMES_TRIAL.practiceToken,
  anchor: '0xFE28e298aCa69dd245D264C8ed285cdf2aAD2609',
  anchorCodeHash: '0x2d0acdfd8add8d866c83a61397edf646b695cb7e00d6fb88f162e7828e406d00',
  anchorVersion: 4
});
export const NAMES_V4_PENDING_KEY = 'cawdbp.names-v4.pending.v1';
