// SPDX-License-Identifier: AGPL-3.0-or-later
// The part of a validator's minimum tip that grows with the event's size.
//
// Sending an event costs the validator more gas the larger its envelope is
// (calldata, and the contract hashes the envelope twice), so a flat tip
// would not cover large events. The body (the DAG-CBOR of what the person
// wrote) is what varies; the rest of the envelope is about the same size
// every time. A validator charges `perKbCaw` for every started 1,024 bytes
// of body beyond `freeBytes`; the base minimum tip covers the rest.
// The page and the validator both use this, so they always agree.

export const TIP_KB = 1024;

/** Extra whole CAW for a body of `bodyBytes` bytes (0 when perKbCaw is 0). */
export function sizeTipCaw(bodyBytes, perKbCaw, freeBytes) {
  const per = BigInt(perKbCaw);
  const over = Number(bodyBytes) - Number(freeBytes);
  if (per <= 0n || !(over > 0)) return 0n;
  return per * BigInt(Math.ceil(over / TIP_KB));
}
