// SPDX-License-Identifier: AGPL-3.0-or-later
// A made-up snapshot shaped like QL1 on 2026-11-15 (3,927 names: 2 of 3
// characters, 20 of 4, 146 of 5, 270 of 6, 337 of 7, the rest longer, one of
// 51 digits; #1 elonmusk and #2 donaldtrump), for rehearsing the delivery
// without reading QL1.
import { getAddress, keccak256, toUtf8Bytes } from 'ethers';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

function* randomBytes(seed) {
  let state = keccak256(toUtf8Bytes(seed));
  for (;;) {
    state = keccak256(state);
    for (let i = 2; i < 66; i += 2) yield parseInt(state.slice(i, i + 2), 16);
  }
}

/**
 * @param total number of names (at least 800)
 * @param contractOwned how many names are held by contracts (left out of the list)
 */
export function syntheticSnapshot({ total = 3927, contractOwned = 3, seed = 'cawnames-v2' } = {}) {
  const bytes = randomBytes(seed);
  const pick = (n) => {
    let s = '';
    for (let i = 0; i < n; i++) s += ALPHABET[bytes.next().value % ALPHABET.length];
    return s;
  };
  const lengths = [];
  for (const [length, count] of [[3, 2], [4, 20], [5, 146], [6, 270], [7, 337]]) {
    for (let i = 0; i < count; i++) lengths.push(length);
  }
  lengths.push(51);
  while (lengths.length < total) lengths.push(8 + (bytes.next().value % 13));
  const used = new Set();
  const entries = [];
  for (let i = 0; i < total; i++) {
    let name = lengths[i] === 51 ? '123456789012345678901234567890123456789012345678901' : pick(lengths[i]);
    while (used.has(name)) name = pick(lengths[i]);
    used.add(name);
    // Three names per holder (made up; the real holders are read at the snapshot).
    const holder = Math.floor(i / 3);
    const owner = getAddress('0x' + keccak256(toUtf8Bytes(seed + ':holder:' + holder)).slice(26));
    entries.push({ tokenId: i + 1, name, owner, ownerIsContract: false });
  }
  // QL1 #1 and #2 are elonmusk and donaldtrump (left out by exclude.json). Their
  // short made-up names move to two long-name slots, so the length counts stay.
  for (const [i, name] of [[0, 'elonmusk'], [1, 'donaldtrump']]) {
    const slot = total - 1 - i;
    used.delete(entries[slot].name);
    entries[slot].name = entries[i].name;
    entries[i].name = name;
    used.add(name);
  }
  // Spread the contract-held names through the list, keeping each its own owner.
  for (let k = 0; k < contractOwned; k++) {
    const e = entries[Math.floor(((k + 1) * total) / (contractOwned + 1))];
    e.owner = getAddress('0x' + keccak256(toUtf8Bytes(seed + ':contract:' + k)).slice(26));
    e.ownerIsContract = true;
  }
  return { chainId: 766, contract: '0x864f08Af11F6DC2c0De42562e4664d4f033D393f', block: 0, entries };
}
