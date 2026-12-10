// SPDX-License-Identifier: AGPL-3.0-or-later
// Constants of the testnet placement pages (docs/TESTNET.md). Like the
// rehearsal pages, they are the production placement pages
// (names-production-deploy.mjs and names-production-anchor-deploy.mjs,
// unchanged) built with this module in place of names-production-contracts.mjs
// (scripts/build-place-testnet.mjs): the same steps, checks and restore, on the
// 42 Chain Testnet, with the testnet's testCAW (TestCAWFaucet, placed first on
// /testnet-token/) and the owner's testnet wallet.
import { getAddress } from 'ethers';
import { CHAINS } from './chains.mjs';
import { PRODUCTION_PLACEMENT } from './names-production-contracts.mjs';

const testnetAddressOf = (value, code) => {
  let out;
  try { out = getAddress(String(value || '').trim()); } catch { throw new Error(code); }
  if (/^0x0{40}$/.test(out) || /^0x0{36}dead$/i.test(out)) throw new Error(code);
  return out;
};

/** The testnet pages' values, checked: the wallet that places, and the testCAW placed on /testnet-token/. */
export function testnetValues({ owner, token, tokenCodeHash }) {
  const hash = String(tokenCodeHash || '').trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(hash)) throw new Error('TESTNET_TOKEN_HASH_INVALID');
  return { owner: testnetAddressOf(owner, 'TESTNET_OWNER_INVALID'), token: testnetAddressOf(token, 'TESTNET_TOKEN_INVALID'), tokenCodeHash: hash };
}

/** The PRODUCTION_PLACEMENT of the testnet pages: same keys, the testnet chain, its testCAW and wallet. */
export function testnetPlacement(values) {
  const { owner, token, tokenCodeHash } = testnetValues(values);
  return Object.freeze({
    ...PRODUCTION_PLACEMENT,
    chainId: CHAINS.testnet.id,
    genesis: CHAINS.testnet.genesis,
    chain: CHAINS.testnet,
    token,
    tokenCodeHash,
    launchOwner: owner,
    testnet: true
  });
}
