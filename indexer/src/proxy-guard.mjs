// SPDX-License-Identifier: AGPL-3.0-or-later
import { VerificationError } from './core.mjs';

// These slots identify common EIP-1967 proxies only. Zero values do not prove
// that code is immutable or rule out other delegation and historical changes.
const SLOTS = [
  '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
  '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50'
];
export async function rejectKnownProxies(profile, rpc) {
  for (const collection of profile.collections) {
    for (const slot of SLOTS) {
      const value = await rpc('eth_getStorageAt', [collection.address, slot, 'latest']);
      if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/i.test(value)) {
        throw new VerificationError('SOURCE_UNAVAILABLE', 'Invalid EIP-1967 slot response');
      }
      if (!/^0x0{64}$/i.test(value)) {
        throw new VerificationError('UNSUPPORTED_COLLECTION_PROXY', 'EIP-1967 history is not verified');
      }
    }
  }
}
