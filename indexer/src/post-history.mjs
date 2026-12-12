// SPDX-License-Identifier: AGPL-3.0-or-later
// A post's record as the chain keeps it (CAWGRAM's archive, 2026-12-12): every version of its
// words, the first (post.create) and each edit (post.update), and when it was deleted
// (post.delete). The snapshot keeps only a post's latest words (and `deleted`); the versions
// are read back from the signed envelopes of its accepted events (envelopeHex), which the
// Indexer checked when it took them (core.mjs replay), so here they are only decoded.
//
//   postHistory(index, postId) -> { postId, accountRef, deleted, deletion, versions } or null
//     index: page-views.mjs indexSnapshot() of the whole snapshot (with envelopeHex)
//     versions: [{ kind: 'post.create' | 'post.update', text, media (count), anchoredAt, txHash, position }],
//               oldest first; text null when it cannot be read back
//     deletion: { anchoredAt, txHash, position } of the post.delete, or null
import { decode } from '@ipld/dag-cbor';
import { getBytes, hexlify } from 'ethers';

export const POST_ID = /^0x[0-9a-f]{64}$/;
export const MAX_VERSIONS = 100;
const VALID = 'VALID_PENDING_FINALITY';
const byPosition = (a, b) => {
  const x = a.position || [0, 0, 0], y = b.position || [0, 0, 0];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};
/** The body of an anchor's signed envelope, or null. */
function bodyOf(anchor) {
  if (typeof anchor?.envelopeHex !== 'string') return null;
  try {
    const envelope = decode(getBytes(anchor.envelopeHex));
    return envelope?.body && typeof envelope.body === 'object' ? envelope.body : null;
  } catch { return null; }
}
const hexOf = (value) => (value instanceof Uint8Array ? hexlify(value).toLowerCase() : typeof value === 'string' ? value.toLowerCase() : null);
const when = (anchor) => ({
  anchoredAt: anchor?.anchoredAt ?? null,
  txHash: /^0x[0-9a-fA-F]{64}$/.test(anchor?.txHash || '') ? anchor.txHash : null,
  position: Array.isArray(anchor?.position) ? anchor.position : null
});
const mediaCount = (media) => (Array.isArray(media) ? media.length : 0);

export function postHistory(index, postId) {
  const id = String(postId || '').toLowerCase();
  if (!POST_ID.test(id)) return null;
  const post = index?.posts?.get(id);
  if (!post) return null;
  const create = index.byCommitment?.get(id);
  const first = create && create.admission === VALID ? bodyOf(create) : null;
  // Without its envelope, the first words are known only when the post was never edited.
  const firstText = typeof first?.text === 'string' ? first.text : (post.editedAt ? null : String(post.text ?? ''));
  const versions = [{
    kind: 'post.create', text: firstText, media: first ? mediaCount(first.media) : mediaCount(post.media),
    ...when(create), anchoredAt: create?.anchoredAt ?? post.anchoredAt ?? null
  }];
  let deletion = null;
  for (const anchor of [...(index.anchorsOf?.get(post.accountRef) || [])].sort(byPosition)) {
    if (anchor?.admission !== VALID || (anchor.kind !== 'post.update' && anchor.kind !== 'post.delete')) continue;
    const body = bodyOf(anchor);
    if (!body || hexOf(body.target) !== id) continue;
    if (anchor.kind === 'post.delete') { deletion = when(anchor); continue; }
    if (versions.length < MAX_VERSIONS) {
      versions.push({ kind: 'post.update', text: typeof body.text === 'string' ? body.text : null, media: mediaCount(body.media), ...when(anchor) });
    }
  }
  return { postId: id, accountRef: post.accountRef, deleted: Boolean(post.deleted), deletion, versions };
}
