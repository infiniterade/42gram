// SPDX-License-Identifier: AGPL-3.0-or-later
// The pages' copy of the snapshot (idgram-state, 2026-12-05). Every page load of 42GRAM and
// 42Channel reads the whole snapshot, so each record's size counts. The pages never read a
// record's signed envelope itself (envelopeHex, about 1.6 KB of a record's 2.5 KB), its two
// CIDs or its block hash: they are left out here. The whole evidence, these fields included,
// stays at /snapshot for anyone who checks the records.
export const PAGE_DROPPED_FIELDS = Object.freeze(['envelopeHex', 'bodyCID', 'envelopeCID', 'blockHash']);

/** The snapshot as the pages get it: the same, with the anchors' unread fields left out. */
export function pageSnapshot(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.anchors)) return snapshot;
  const anchors = snapshot.anchors.map((anchor) => {
    if (!anchor || typeof anchor !== 'object') return anchor;
    const out = { ...anchor };
    for (const field of PAGE_DROPPED_FIELDS) delete out[field];
    return out;
  });
  return { ...snapshot, anchors };
}
