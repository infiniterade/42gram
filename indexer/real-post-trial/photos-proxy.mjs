// SPDX-License-Identifier: AGPL-3.0-or-later
// Photos for the IDGRAM screen of the names trial (/idgram-test/), through
// this PC's server to the photo server the owner placed on Cloudflare (the
// profiles Worker with an R2 bucket; profiles/scripts/deploy-trial.mjs writes
// its address to names-trial-photos.json). The page asks its own origin
// (/profiles-api/...), so its content policy stays 'self'.
//
// Only these paths are passed on: storing a photo, reading one, asking to
// remove photos of deleted posts, the health check, and the shared profiles
// (display name and icon: reading, saving a signed one, the owned-NFT list,
// and NFT images, which the Worker relays). Nothing else of the Worker is
// reachable from here.
export const MEDIA_LIMIT_BYTES = 10485760;
const CID = /^\/v1\/media\/[a-z0-9]{8,120}$/;
const IMAGE = /^image\/(png|jpeg|webp)$/;
const NFT_IMAGE = /^\/v1\/nft-image\/0x[0-9a-f]{40}\/\d{1,78}$/;
const NFT_IMAGE_TYPE = /^image\/(png|jpeg|webp|gif)$/;
// GET /v1/profiles?accounts=<up to 25 cawdbp:eip155:… references, comma-separated>
const PROFILES_READ = /^\/v1\/profiles\?accounts=[A-Za-z0-9:%,]{1,4000}$/;
const NFT_LIST = /^\/v1\/nfts\?owner=0x[0-9a-fA-F]{40}$/;

/** Which request this is, or null when it is not passed on. */
export function photoRoute(method, path) {
  if (method === 'POST' && path === '/v1/media') return 'upload';
  if (method === 'POST' && path === '/v1/media/release') return 'release';
  if ((method === 'GET' || method === 'HEAD') && CID.test(path)) return 'read';
  if (method === 'GET' && path === '/health') return 'health';
  if (method === 'GET' && PROFILES_READ.test(path)) return 'profiles';
  if (method === 'PUT' && path === '/v1/profiles') return 'profile-save';
  if (method === 'GET' && NFT_LIST.test(path)) return 'nfts';
  if ((method === 'GET' || method === 'HEAD') && NFT_IMAGE.test(path)) return 'nft-image';
  return null;
}

/** The photo server's address from names-trial-photos.json, or null when it is not usable. */
export function photoServer(text, { test = false } = {}) {
  let url;
  try { url = new URL(test ? text : JSON.parse(text).workerUrl); } catch { return null; }
  const local = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if (!(url.protocol === 'https:' || (test && local)) || url.pathname !== '/' || url.search || url.hash || url.username) return null;
  return url.origin;
}

const answer = (status, error) => ({ status, headers: { 'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, body: Buffer.from(JSON.stringify({ error })) });

/**
 * Passes one photo request on and returns { status, headers, body } for the
 * page. `pageOrigin` is sent as the Origin the Worker checks.
 */
export async function forwardPhoto({ method, path, body = null, contentType = null, server, pageOrigin, fetcher = fetch }) {
  const route = photoRoute(method, path);
  if (!route) return answer(404, 'NOT_FOUND');
  if (!server) return answer(503, 'MEDIA_UNAVAILABLE');
  const headers = {};
  const sends = method === 'POST' || method === 'PUT';
  if (sends) {
    headers.origin = pageOrigin;
    headers['content-type'] = route === 'upload' ? 'application/octet-stream' : 'application/json';
    if (route !== 'upload' && !/^application\/json(;|$)/i.test(contentType || '')) return answer(415, 'JSON_REQUIRED');
  }
  let response;
  try {
    response = await fetcher(server + path, { method, headers, body: sends ? body : undefined,
      redirect: 'manual', signal: AbortSignal.timeout(30000) });
  } catch { return answer(502, 'STORAGE_UNAVAILABLE'); }
  // Photos kept on IPFS would be sent elsewhere; the page only shows its own origin.
  if (response.status >= 300 && response.status < 400) return answer(502, 'STORAGE_UNAVAILABLE');
  const type = response.headers.get('content-type') || '';
  const image = (route === 'read' || route === 'nft-image') && response.ok;
  const allowed = route === 'nft-image' ? NFT_IMAGE_TYPE : IMAGE;
  if (image ? !allowed.test(type) : !/^application\/json(;|$)/i.test(type)) return answer(502, 'STORAGE_UNAVAILABLE');
  const data = method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(await response.arrayBuffer());
  if (data.length > MEDIA_LIMIT_BYTES) return answer(502, 'STORAGE_UNAVAILABLE');
  return {
    status: response.status,
    headers: image
      ? { 'content-type': type, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'" }
      : { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    body: data
  };
}

/** Reads a request body of at most `limit` bytes. */
export async function readBody(req, limit) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) throw new Error('TOO_LARGE');
  let size = 0; const parts = [];
  for await (const part of req) { size += part.length; if (size > limit) throw new Error('TOO_LARGE'); parts.push(part); }
  return Buffer.concat(parts);
}
