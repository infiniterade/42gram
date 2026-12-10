// SPDX-License-Identifier: AGPL-3.0-or-later
// HTTP API of the validator (fetch API: works in Node 22 and Cloudflare Workers).
//   POST /v1/events            { "envelope": "0x…" }  → 202 queued (200 if already known)
//   GET  /v1/events/<commitment>                        → its status (held: why waiting ones are not sent)
//   POST /v1/events/<commitment>/withdraw               → out of line, for 「自分で送る」 (only while queued)
//   GET  /v1/health                                     → wallet address, waiting count, today's spend
import { ValidatorError } from './validator.mjs';
import { isBoundFormat } from '../../shared/bound-envelope.mjs';

const MAX_BODY = 20000; // an 8 KiB envelope as hex, plus JSON

export function corsHeaders(request, allowedOrigins) {
  const origin = request.headers.get('origin');
  if (!origin || !(allowedOrigins.includes('*') || allowedOrigins.includes(origin))) return {};
  return {
    'access-control-allow-origin': allowedOrigins.includes('*') ? '*' : origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '600',
    vary: 'origin'
  };
}

export async function handle(request, validator, { allowedOrigins = [] } = {}) {
  const cors = corsHeaders(request, allowedOrigins);
  const json = (status, body) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors }
  });
  const url = new URL(request.url);
  try {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (url.pathname === '/v1/health' && request.method === 'GET') return json(200, await validator.health());
    if (url.pathname === '/v1/events' && request.method === 'POST') {
      if (request.headers.get('origin') && !Object.keys(cors).length) return json(403, { error: 'ORIGIN_NOT_ALLOWED' });
      if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) return json(415, { error: 'BAD_REQUEST' });
      // Said too large up front: not read at all (audit 2026-12-09).
      if (Number(request.headers.get('content-length') || 0) > MAX_BODY) return json(413, { error: 'ENVELOPE_TOO_LARGE' });
      const text = await request.text();
      if (text.length > MAX_BODY) return json(413, { error: 'ENVELOPE_TOO_LARGE' });
      let body;
      try { body = JSON.parse(text); } catch { return json(400, { error: 'BAD_REQUEST' }); }
      const { created, event } = await validator.accept(body);
      return json(created ? 202 : 200, event);
    }
    const match = url.pathname.match(/^\/v1\/events\/(0x[0-9a-fA-F]{64})$/);
    if (match && request.method === 'GET') return json(200, await validator.status(match[1].toLowerCase()));
    // 「自分で送る」: take a waiting event out of line before its owner sends it.
    const out = url.pathname.match(/^\/v1\/events\/(0x[0-9a-fA-F]{64})\/withdraw$/);
    if (out && request.method === 'POST') {
      if (request.headers.get('origin') && !Object.keys(cors).length) return json(403, { error: 'ORIGIN_NOT_ALLOWED' });
      return json(200, await validator.withdraw(out[1].toLowerCase()));
    }
    return json(404, { error: 'NOT_FOUND' });
  } catch (error) {
    if (error instanceof ValidatorError) return json(error.status, { error: error.code, ...error.extra });
    console.error('validator error', error?.shortMessage || error?.message);
    return json(502, { error: 'UPSTREAM_ERROR' });
  }
}

/** Settings shared by the Worker and the PC server (strings from env / wrangler.toml). */
export function readConfig(env, parseEther) {
  const list = (value) => String(value || '').split(',').map((x) => x.trim()).filter(Boolean);
  const number = (value, fallback) => (value === undefined || value === '' ? fallback : Number(value));
  const config = {
    chainId: number(env.CHAIN_ID),
    anchorAddress: env.ANCHOR_ADDRESS,
    collections: list(env.COLLECTIONS),
    dailyLimitWei: /^\d+(\.\d{1,18})?$/.test(String(env.DAILY_LIMIT_42 ?? '')) ? parseEther(String(env.DAILY_LIMIT_42)) : null,
    maxBatch: number(env.MAX_BATCH, 50),
    accountDailyLimit: number(env.ACCOUNT_DAILY_LIMIT, 300),
    maxOpenPerAccount: number(env.MAX_WAITING_PER_NAME, 5),
    anchorVersion: number(env.ANCHOR_VERSION, 3),
    ...(env.ANCHOR_FORMAT ? { anchorFormat: String(env.ANCHOR_FORMAT) } : {})
  };
  if (!Number.isSafeInteger(config.chainId) || config.chainId <= 0) throw new Error('CHAIN_ID is required');
  isBoundFormat(config.anchorVersion, config.anchorFormat);
  if (!/^0x[0-9a-fA-F]{40}$/.test(config.anchorAddress || '')) throw new Error('ANCHOR_ADDRESS is required');
  if (!config.collections.length) throw new Error('COLLECTIONS is required');
  if (config.dailyLimitWei === null) throw new Error('DAILY_LIMIT_42 is required (the most 42 to spend on gas per UTC day, e.g. "1")');
  if (!Number.isSafeInteger(config.maxBatch) || !(config.maxBatch >= 1 && config.maxBatch <= 50)) {
    throw new Error('MAX_BATCH must be an integer 1..50 (the Bound anchor rejects larger batches on-chain)');
  }
  if (config.anchorVersion !== 3 && config.anchorVersion !== 4) throw new Error('ANCHOR_VERSION must be 3 or 4');
  if (config.anchorVersion === 4) {
    // Anchor V4: tips go to a name the validator wallet holds, and each event
    // must tip at least MIN_TIP_42 worth of CAW at the rate CAW_PER_42.
    if (!/^\d+$/.test(String(env.VALIDATOR_TOKEN_ID ?? ''))) throw new Error('VALIDATOR_TOKEN_ID is required for ANCHOR_VERSION 4 (the validator\'s own name)');
    const contract = env.VALIDATOR_COLLECTION || config.collections[0];
    if (!/^0x[0-9a-fA-F]{40}$/.test(contract || '')) throw new Error('VALIDATOR_COLLECTION must be an address');
    config.validatorName = { contract, tokenId: BigInt(env.VALIDATOR_TOKEN_ID) };
    if (!/^\d+(\.\d{1,18})?$/.test(String(env.MIN_TIP_42 ?? ''))) throw new Error('MIN_TIP_42 is required for ANCHOR_VERSION 4 (42 per event, e.g. "0.0005")');
    if (!/^[1-9]\d*$/.test(String(env.CAW_PER_42 ?? ''))) throw new Error('CAW_PER_42 is required for ANCHOR_VERSION 4 (how many CAW one 42 is worth, e.g. "21000000")');
    config.minTipWei = parseEther(String(env.MIN_TIP_42));
    config.cawPer42 = BigInt(env.CAW_PER_42);
    // Optional: more tip for larger events (per started KB of body beyond TIP_FREE_BODY_BYTES).
    const perKb = String(env.TIP_PER_KB_42 ?? '0');
    if (!/^\d+(\.\d{1,18})?$/.test(perKb)) throw new Error('TIP_PER_KB_42 must be a number of 42, e.g. "0.0001"');
    config.tipPerKbWei = parseEther(perKb);
    if (env.TIP_FREE_BODY_BYTES !== undefined) {
      if (!/^\d+$/.test(String(env.TIP_FREE_BODY_BYTES))) throw new Error('TIP_FREE_BODY_BYTES must be a whole number of bytes');
      config.tipFreeBodyBytes = Number(env.TIP_FREE_BODY_BYTES);
    }
  }
  return { config, allowedOrigins: list(env.ALLOWED_ORIGINS), rpcUrl: env.RPC_URL };
}
