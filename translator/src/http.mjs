// SPDX-License-Identifier: AGPL-3.0-or-later
// HTTP for the translation server, on the web's Request / Response (the same code under
// Node's http, or any runtime that speaks them; docs/TRANSLATION.md).
//
//   GET  /v1/health      { ok, engine, languages, limits }
//   POST /v1/translate   { target, texts: [..] } → { target, engine, results: [{ text, source, same? }] }
import { TranslateError } from './service.mjs';

/** CORS for pages on the listed sites ('*' for any). */
export function corsHeaders(request, allowedOrigins) {
  const origin = request.headers.get('origin');
  if (!origin || !(allowedOrigins.includes('*') || allowedOrigins.includes(origin))) return {};
  return {
    'access-control-allow-origin': allowedOrigins.includes('*') ? '*' : origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'origin'
  };
}

export async function handle(request, service, { allowedOrigins = [], client = 'anonymous' } = {}) {
  const url = new URL(request.url);
  const cors = corsHeaders(request, allowedOrigins);
  const reply = (status, data, extra = {}) => new Response(JSON.stringify(data), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors, ...extra }
  });
  // A page on a site that is not listed: refused, so other sites cannot spend this server
  // through their visitors' browsers. Programs that send no Origin go by the limits only.
  if (request.headers.get('origin') && !cors['access-control-allow-origin']) return reply(403, { error: 'ORIGIN_NOT_ALLOWED' });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (url.pathname === '/v1/health' && request.method === 'GET') return reply(200, service.health());
  if (url.pathname !== '/v1/translate') return reply(404, { error: 'NOT_FOUND' });
  if (request.method !== 'POST') return reply(405, { error: 'METHOD_NOT_ALLOWED' }, { allow: 'POST, OPTIONS' });
  if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) return reply(415, { error: 'JSON_ONLY' });
  let body;
  try { body = await request.json(); } catch { return reply(400, { error: 'BAD_JSON' }); }
  try {
    return reply(200, await service.translate(body, client));
  } catch (error) {
    if (error instanceof TranslateError) {
      return reply(error.status, { error: error.code }, error.retryAfter ? { 'retry-after': String(error.retryAfter) } : {});
    }
    return reply(500, { error: 'INTERNAL' });
  }
}
