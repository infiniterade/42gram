// SPDX-License-Identifier: AGPL-3.0-or-later
import { TypedDataEncoder, getAddress, keccak256, verifyTypedData } from 'ethers';
export const BOUND_FORMAT = 'bound-v1';
// CAWDBPAnchorV4Bound with posting keys (BOUND_VERSION 3, docs/DELEGATION.md): the same signed
// fields and envelope as 'bound-v1' (BOUND_VERSION 2); an event may also be signed (and sealed)
// by a posting key the name's holder set.
export const DELEGATION_FORMAT = 'bound-v3';
export const BOUND_FORMATS = Object.freeze([BOUND_FORMAT, DELEGATION_FORMAT]);
export function isBoundFormat(version, format) {
  if (format == null) return false;
  if (version !== 4 || !BOUND_FORMATS.includes(format)) throw new Error('UNSUPPORTED_ANCHOR_FORMAT');
  return true;
}
/** The anchor accepts posting keys (bound-v3). */
export const hasDelegation = (version, format) => isBoundFormat(version, format) && format === DELEGATION_FORMAT;
// CAWDBPAnchorV4Bound v2 (BOUND_VERSION 2): a signed event is valid only in
// [issuedAt, expiresAt], and that window may span at most MAX_EVENT_TTL.
export const MAX_EVENT_TTL_SECONDS = 604800; // 7 days, as in the contract
/** The signed validity window for an event issued at `issuedAt` (unix seconds):
 *  `ttlSeconds` is the caller's existing TTL choice, clamped to the 7-day cap. */
export function boundValidityWindow(issuedAt, ttlSeconds = 900) {
  const issued = BigInt(issuedAt);
  let ttl = BigInt(ttlSeconds);
  if (ttl < 0n) ttl = 0n;
  if (ttl > BigInt(MAX_EVENT_TTL_SECONDS)) ttl = BigInt(MAX_EVENT_TTL_SECONDS);
  return { issuedAt: issued, expiresAt: issued + ttl };
}
export const ENVELOPE_SEAL_TYPES = { EnvelopeSeal: [
  {name:'eventDigest',type:'bytes32'}, {name:'envelopeHash',type:'bytes32'}
] };
export function envelopeSealData(auth, envelope, anchorAddress, eventTypes) {
  const domain={name:'CAWDBProtocol',version:'3',chainId:BigInt(auth.chainId),verifyingContract:getAddress(anchorAddress)};
  return {domain,types:ENVELOPE_SEAL_TYPES,value:{
    eventDigest:TypedDataEncoder.hash(domain,eventTypes,auth),envelopeHash:keccak256(envelope)
  }};
}
/** The seal is `signer`'s (the name's holder by default; a posting key in bound-v3, as the event's own signer). */
export function verifyEnvelopeSeal(auth,envelope,seal,anchorAddress,eventTypes,signer=auth.owner) {
  try {
    if(typeof seal!=='string'||!/^0x[0-9a-fA-F]{130}$/.test(seal)) return false;
    const {domain,types,value}=envelopeSealData(auth,envelope,anchorAddress,eventTypes);
    return verifyTypedData(domain,types,value,seal).toLowerCase()===getAddress(signer).toLowerCase();
  } catch { return false; }
}
