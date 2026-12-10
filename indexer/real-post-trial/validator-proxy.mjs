// SPDX-License-Identifier: AGPL-3.0-or-later
// Anchor V3: the IDGRAM screen (/idgram-v3/) hands signed events to the
// validator through this PC's server, so the page's content policy stays
// 'self'. The validator's address is in names-v3-validator.json
// ({"url": "https://…"}; a validator on this PC may be http://127.0.0.1:<port>).
//
// Only four requests are passed on: hand over a signed event, ask about one,
// take one out of line for 「自分で送る」, and the health check. Nothing here
// signs or holds a key.
const COMMITMENT = /^\/v1\/events\/0x[0-9a-fA-F]{64}$/;
const WITHDRAW = /^\/v1\/events\/0x[0-9a-fA-F]{64}\/withdraw$/;
const MAX_ANSWER = 65536;

/** Which validator request this is, or null when it is not passed on. */
export function validatorRoute(method, path) {
  if (method === 'POST' && path === '/v1/events') return 'hand';
  if (method === 'GET' && COMMITMENT.test(path)) return 'status';
  if (method === 'POST' && WITHDRAW.test(path)) return 'withdraw';
  if (method === 'GET' && path === '/v1/health') return 'health';
  return null;
}

/** The validator's origin from names-v3-validator.json, or null when it is not usable. */
export function validatorServer(text, { test = false } = {}) {
  let url;
  try { url = new URL(test ? text : JSON.parse(text).url); } catch { return null; }
  const local = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if (!(url.protocol === 'https:' || local) || url.pathname !== '/' || url.search || url.hash || url.username || url.password) return null;
  return url.origin;
}

const answer = (status, error) => ({ status, body: JSON.stringify({ error }) });

/** Passes one request on; returns { status, body } (JSON text) for the page. */
export async function forwardValidator({ method, path, body = null, server, fetcher = fetch }) {
  if (!validatorRoute(method, path)) return answer(404, 'NOT_FOUND');
  if (!server) return answer(503, 'NO_VALIDATOR');
  let response;
  try {
    response = await fetcher(server + path, {
      method, body: method === 'POST' ? body : undefined, redirect: 'manual', signal: AbortSignal.timeout(30000),
      headers: method === 'POST' ? { 'content-type': 'application/json' } : {}
    });
  } catch { return answer(502, 'VALIDATOR_UNREACHABLE'); }
  if (response.status >= 300 && response.status < 400) return answer(502, 'VALIDATOR_UNREACHABLE');
  if (!/^application\/json(;|$)/i.test(response.headers.get('content-type') || '')) return answer(502, 'VALIDATOR_UNREACHABLE');
  const text = await response.text();
  if (text.length > MAX_ANSWER) return answer(502, 'VALIDATOR_UNREACHABLE');
  try { JSON.parse(text); } catch { return answer(502, 'VALIDATOR_UNREACHABLE'); }
  return { status: response.status, body: text };
}
