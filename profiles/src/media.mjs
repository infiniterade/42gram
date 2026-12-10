// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * IDGRAM post images (SNS layer). The chain only stores each image's CID,
 * type and size; the bytes live in a Cloudflare R2 bucket bound as MEDIA
 * (production and development), or on IPFS through Pinata when no bucket is
 * bound and PINATA_JWT is set. Photos already stored keep their place.
 *
 * POST /v1/media          raw image bytes → { cid, mime, sizeBytes }
 * GET  /v1/media/<cid>    the image (only images uploaded here; HEAD too)
 * POST /v1/media/release  { cids } → removes each photo from storage when the
 *                         Indexer shows it only in deleted posts
 *
 * The Worker checks the real type from the first bytes (PNG / JPEG / WebP),
 * the size (≤ 10 MB), a per-IP hourly limit and the total of all stored
 * photos (MEDIA_MAX_TOTAL_MB, 8000 by default) before storing anything.
 */
import { CID } from 'multiformats/cid';
import { MEDIA_LIMIT_BYTES, mediaCid, sniffImageType } from '../../web/src/media.mjs';

const PINATA_UPLOAD = 'https://uploads.pinata.cloud/v3/files';
const PINATA_API = 'https://api.pinata.cloud/v3';
const DEFAULT_UPLOADS_PER_HOUR = 30;
const DEFAULT_RELEASES_PER_HOUR = 60;
// All stored photos together stay below this (MB), so the R2 free tier (10 GB)
// is never passed by accident or by someone sending many photos.
const DEFAULT_MAX_TOTAL_MB = 8000;
const MAX_RELEASE_CIDS = 4;

class MediaError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const fail = (status, code) => { throw new MediaError(status, code); };
export { MediaError };

/** A CIDv1 with a sha2-256 multihash, raw or dag-pb — what the protocol accepts. */
export function checkMediaCid(text) {
  let cid;
  try { cid = CID.parse(text); } catch { return null; }
  if (cid.version !== 1 || ![0x55, 0x70].includes(cid.code) || cid.multihash.code !== 0x12 ||
      cid.multihash.digest.length !== 32) return null;
  return cid.toString();
}

/** Where new photos go: the R2 bucket when one is bound, else Pinata, else nowhere (uploads off). */
export function mediaMode(env) {
  // MEDIA_UPLOADS = "off": nobody uploads here (the public testnet, docs/TESTNET.md), whatever is bound.
  if (env.MEDIA_UPLOADS === 'off') return null;
  if (env.MEDIA) return 'bucket';
  if (env.PINATA_JWT) return 'pinata';
  return null;
}

async function readLimited(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MEDIA_LIMIT_BYTES) fail(413, 'IMAGE_TOO_LARGE');
  if (!request.body) fail(400, 'IMAGE_REQUIRED');
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MEDIA_LIMIT_BYTES) { await reader.cancel(); fail(413, 'IMAGE_TOO_LARGE'); }
    chunks.push(value);
  }
  if (!size) fail(400, 'IMAGE_REQUIRED');
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

export async function clientKey(request) {
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('idgram-media:' + ip));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** Per-client hourly limit (uploads, releases, NFT lists); returns statements that record this request. */
export async function limitRequests(env, client, kind, limit, now, code) {
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM media_requests WHERE client=? AND kind=? AND at>?')
    .bind(client, kind, now - 3600).first();
  if ((recent?.n || 0) >= limit) fail(429, code);
  return [
    env.DB.prepare('INSERT INTO media_requests (client, kind, at) VALUES (?,?,?)').bind(client, kind, now),
    env.DB.prepare('DELETE FROM media_requests WHERE at<?').bind(now - 86400)
  ];
}

async function storeInPinata(env, bytes, mime, name) {
  const form = new FormData();
  form.append('network', 'public');
  form.append('name', name);
  form.append('file', new Blob([bytes], { type: mime }), name);
  // PINATA_UPLOAD_URL exists only so tests can point at a local stand-in.
  const target = env.PINATA_UPLOAD_URL || PINATA_UPLOAD;
  let response;
  try {
    response = await fetch(target, {
      method: 'POST', headers: { authorization: 'Bearer ' + env.PINATA_JWT }, body: form,
      signal: AbortSignal.timeout(30000)
    });
  } catch { fail(502, 'STORAGE_UNAVAILABLE'); }
  let result;
  try { result = await response.json(); } catch { fail(502, 'STORAGE_UNAVAILABLE'); }
  if (!response.ok) fail(502, 'STORAGE_REJECTED');
  const cid = checkMediaCid(result?.data?.cid);
  if (!cid) fail(502, 'STORAGE_BAD_CID');
  // The file ID is what Pinata needs to delete it later.
  const id = result?.data?.id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(id)) fail(502, 'STORAGE_BAD_CID');
  return { cid, storageId: id };
}

export async function uploadMedia(request, env) {
  const mode = mediaMode(env);
  if (!mode) fail(503, 'MEDIA_UNAVAILABLE');
  const now = Math.floor(Date.now() / 1000);
  const client = await clientKey(request);
  const record = await limitRequests(env, client, 'upload',
    Number(env.MEDIA_UPLOADS_PER_HOUR || DEFAULT_UPLOADS_PER_HOUR), now, 'TOO_MANY_UPLOADS');

  const bytes = await readLimited(request);
  const mime = sniffImageType(bytes);
  if (!mime) fail(415, 'UNSUPPORTED_IMAGE');
  const contentHash = await mediaCid(bytes);
  // The same image again: reuse the stored copy (not while a release is checking it: it may be removed).
  const known = await env.DB.prepare('SELECT cid, mime, size, releasing_at FROM media WHERE content_hash=?').bind(contentHash).first();
  if (known && known.releasing_at != null && known.releasing_at >= now - RELEASE_HOLD_SECONDS) fail(409, 'MEDIA_BUSY');
  if (known) return { cid: known.cid, mime: known.mime, sizeBytes: known.size };
  const limit = Number(env.MEDIA_MAX_TOTAL_MB || DEFAULT_MAX_TOTAL_MB) * 1048576;
  const used = await env.DB.prepare('SELECT COALESCE(SUM(size), 0) AS total FROM media').first();
  if (!(Number(used?.total || 0) + bytes.length <= limit)) fail(507, 'STORAGE_FULL');

  let stored;
  if (mode === 'pinata') stored = await storeInPinata(env, bytes, mime, contentHash);
  else {
    await env.MEDIA.put(contentHash, bytes, { httpMetadata: { contentType: mime } });
    stored = { cid: contentHash, storageId: contentHash };
  }
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO media (cid, content_hash, mime, size, storage, storage_id, stored_at) VALUES (?,?,?,?,?,?,?)')
      .bind(stored.cid, contentHash, mime, bytes.length, mode, stored.storageId, now),
    ...record
  ]);
  return { cid: stored.cid, mime, sizeBytes: bytes.length };
}

/** Serve an uploaded image: from the bucket, or by redirecting to the IPFS gateway. */
export async function serveMedia(cidText, env, gateway, { head = false } = {}) {
  const cid = checkMediaCid(cidText);
  if (!cid) fail(404, 'NOT_FOUND');
  const record = await env.DB.prepare('SELECT cid, content_hash, mime, storage FROM media WHERE cid=?').bind(cid).first();
  if (!record) fail(404, 'NOT_FOUND');
  const headers = {
    'content-type': record.mime, 'x-content-type-options': 'nosniff',
    'cache-control': 'public, max-age=31536000, immutable',
    'content-security-policy': "default-src 'none'", 'cross-origin-resource-policy': 'cross-origin'
  };
  if (record.storage === 'pinata') {
    return new Response(null, { status: 302, headers: { location: gateway + cid, 'cache-control': 'public, max-age=86400' } });
  }
  if (head) {
    const meta = env.MEDIA ? await env.MEDIA.head(record.content_hash) : null;
    if (!meta) fail(404, 'NOT_FOUND');
    return new Response(null, { status: 200, headers });
  }
  const object = env.MEDIA ? await env.MEDIA.get(record.content_hash) : null;
  if (!object) fail(404, 'NOT_FOUND');
  return new Response(object.body, { status: 200, headers });
}

function indexerBase(env) {
  let url;
  try { url = new URL(env.INDEXER_URL); } catch { return null; }
  // Plain http only for a local development Indexer.
  const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (!(url.protocol === 'https:' || local)) return null;
  return url.href.replace(/\/+$/, '');
}
const toHex = (bytes) => '0x' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** How many live / deleted posts carry this CID, from the Indexer; null when unknown. */
async function usageOf(base, cid) {
  const cidBytes = toHex(CID.parse(cid).bytes);
  try {
    const response = await fetch(base + '/v1/media/' + cidBytes, {
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return null;
    const body = await response.json();
    if (String(body.cidBytes).toLowerCase() !== cidBytes || !Number.isSafeInteger(body.livePosts) ||
        !Number.isSafeInteger(body.deletedPosts) || body.livePosts < 0 || body.deletedPosts < 0) return null;
    return body;
  } catch { return null; }
}

async function removeStored(env, record) {
  if (record.storage === 'pinata') {
    if (!env.PINATA_JWT) return false;
    const base = (env.PINATA_API_URL || PINATA_API).replace(/\/+$/, '');
    try {
      const response = await fetch(base + '/files/public/' + encodeURIComponent(record.storage_id), {
        method: 'DELETE', headers: { authorization: 'Bearer ' + env.PINATA_JWT },
        signal: AbortSignal.timeout(15000)
      });
      // Already gone at Pinata counts as removed.
      return response.ok || response.status === 404;
    } catch { return false; }
  }
  if (!env.MEDIA) return false;
  await env.MEDIA.delete(record.storage_id);
  return true;
}

/**
 * Remove photos of deleted posts. Anyone may ask; a photo is removed only when
 * it was stored here, no profile uses it as its icon, and the Indexer shows it
 * in at least one deleted post and in no live post. Each CID gets a status:
 *   released    removed from storage (no longer served here)
 *   in_use      a live post or a profile icon still shows it, so it stays
 *   not_posted  no post carries it (yet), so it stays
 *   not_stored  not a photo stored here
 *   unknown     the Indexer or the storage did not answer; nothing removed
 */
/** How long a release's mark on a photo holds (a release that stopped half way leaves it behind). */
export const RELEASE_HOLD_SECONDS = 600;
/** True while no release holds the photo; a profile may take it as its icon (SQL for worker.mjs). */
export const MEDIA_FREE_SQL = 'EXISTS (SELECT 1 FROM media WHERE cid=? AND (releasing_at IS NULL OR releasing_at < ?))';

export async function releaseMedia(request, env) {
  const base = indexerBase(env);
  if (!base || !mediaMode(env)) fail(503, 'RELEASE_UNAVAILABLE');
  if (!/^application\/json(;|$)/i.test(request.headers.get('content-type') || '')) fail(415, 'JSON_REQUIRED');
  const text = await request.text();
  if (text.length > 2048) fail(413, 'BODY_TOO_LARGE');
  let cids;
  try { ({ cids } = JSON.parse(text)); } catch { fail(400, 'INVALID_JSON'); }
  if (!Array.isArray(cids) || !cids.length || cids.length > MAX_RELEASE_CIDS ||
      !cids.every((cid) => typeof cid === 'string' && cid.length <= 120)) fail(400, 'INVALID_CIDS');
  const now = Math.floor(Date.now() / 1000);
  const record = await limitRequests(env, await clientKey(request), 'release',
    Number(env.MEDIA_RELEASES_PER_HOUR || DEFAULT_RELEASES_PER_HOUR), now, 'TOO_MANY_RELEASES');
  await env.DB.batch(record);
  const results = [];
  for (const raw of new Set(cids)) {
    const cid = checkMediaCid(raw);
    const stored = cid && await env.DB.prepare('SELECT cid, storage, storage_id FROM media WHERE cid=?').bind(cid).first();
    if (!stored) { results.push({ cid: raw, status: 'not_stored' }); continue; }
    // Mark the photo in one statement, only if no profile uses it as its icon or
    // header: from here until the end of this check, a profile cannot take it
    // (worker.mjs adds the same condition to its write), and another release leaves it alone.
    const marked = await env.DB.prepare(
      'UPDATE media SET releasing_at=? WHERE cid=? AND (releasing_at IS NULL OR releasing_at < ?) ' +
      'AND NOT EXISTS (SELECT 1 FROM profiles WHERE avatar_cid=? OR header_cid=?)').bind(now, cid, now - RELEASE_HOLD_SECONDS, cid, cid).run();
    if (!marked.meta?.changes) {
      const icon = await env.DB.prepare('SELECT 1 AS used FROM profiles WHERE avatar_cid=? OR header_cid=? LIMIT 1').bind(cid, cid).first();
      results.push({ cid, status: icon ? 'in_use' : 'unknown' });
      continue;
    }
    let status;
    const usage = await usageOf(base, cid);
    if (!usage) status = 'unknown';
    else if (usage.livePosts > 0) status = 'in_use';
    else if (usage.deletedPosts === 0) status = 'not_posted';
    else if (!await removeStored(env, stored)) status = 'unknown';
    else status = 'released';
    if (status === 'released') await env.DB.prepare('DELETE FROM media WHERE cid=?').bind(cid).run();
    else await env.DB.prepare('UPDATE media SET releasing_at=NULL WHERE cid=? AND releasing_at=?').bind(cid, now).run();
    results.push({ cid, status });
  }
  return { results };
}
