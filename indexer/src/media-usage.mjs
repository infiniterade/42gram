// SPDX-License-Identifier: AGPL-3.0-or-later
// Shared by the PC Indexer (node.mjs) and the Indexer Worker: no Node-only imports.
/**
 * How many live and deleted posts currently carry a photo (by its CID bytes).
 * The IDGRAM profile service asks this before removing a photo of a deleted
 * post from storage: it only does so when no live post still shows it.
 */
export function mediaUsage(snapshot, cidBytes) {
  const want = String(cidBytes).toLowerCase();
  let livePosts = 0, deletedPosts = 0;
  for (const post of snapshot.posts || []) {
    if (!(post.media || []).some((entry) => String(entry.cidBytes).toLowerCase() === want)) continue;
    if (post.deleted) deletedPosts += 1; else livePosts += 1;
  }
  return { cidBytes: want, livePosts, deletedPosts };
}
export const MEDIA_USAGE_PATH = /^\/v1\/media\/(0x[0-9a-fA-F]{72})$/;
