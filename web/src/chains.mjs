// SPDX-License-Identifier: AGPL-3.0-or-later
// The chains a 42GRAM site can run on: 42 Chain (mainnet, real CAW) and the
// 42 Chain Testnet (TEST42 for gas, testCAW with no value; docs/TESTNET.md).
// The values are fixed here, never taken from a page or a link. The genesis
// hashes were read from each chain's RPC (eth_getBlockByNumber 0x0); the
// testnet's on 2026-12-04 by the owner's PC.
import { NAMES_TRIAL } from './names-trial-contracts.mjs';

export const CHAINS = Object.freeze({
  mainnet: Object.freeze({
    key: 'mainnet', id: 421018n, name: '42 Chain',
    rpc: 'https://evm-rpc.infinitedrive.xyz',
    explorer: 'https://scan.infinitedrive.xyz',
    currency: Object.freeze({ name: '42', symbol: '42', decimals: 18 }),
    genesis: NAMES_TRIAL.genesis,
    testnet: false
  }),
  testnet: Object.freeze({
    key: 'testnet', id: 421018001n, name: '42 Chain Testnet',
    rpc: 'https://evm-rpc-testnet.infinitedrive.xyz',
    explorer: 'https://testnet-scan.infinitedrive.xyz',
    currency: Object.freeze({ name: 'TEST42', symbol: 'TEST42', decimals: 18 }),
    genesis: '0x07b7115eb5ae861e5b5d2a82a9c71cb942468efe9ab85662b55b13836247ffcf',
    // Where testers get TEST42 for gas (listed on chainlist by the chain's people).
    faucet: 'https://testnet-faucet.xenia88.xyz',
    testnet: true
  })
});

/** The chain with this id (number, bigint or string), or null. */
export function chainById(id) {
  let value;
  try { value = BigInt(id); } catch { return null; }
  return Object.values(CHAINS).find((chain) => chain.id === value) || null;
}

/** What wallet_addEthereumChain is given for a chain (fresh arrays and objects every time). */
export const walletChainParams = (chain) => ({
  chainId: '0x' + chain.id.toString(16),
  chainName: chain.name,
  rpcUrls: [chain.rpc],
  nativeCurrency: { ...chain.currency },
  blockExplorerUrls: [chain.explorer]
});
