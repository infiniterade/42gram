// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cleanCode, echo, engineFrom, libreTranslate, openAICompatible, readModelReply } from '../src/engines.mjs';
import { memoryCache, sqliteCache } from '../src/cache.mjs';
import { createService } from '../src/service.mjs';
import { handle } from '../src/http.mjs';
import { clientOf, startServer } from '../src/server.mjs';

/** An engine that says which language it saw and counts its calls. */
function fakeEngine({ source = 'en', fail = false } = {}) {
  const calls = [];
  return {
    calls, name: 'fake',
    async translate(text, target) {
      calls.push([text, target]);
      if (fail) throw new Error('down');
      return { text: '<' + target + '>' + text, source };
    }
  };
}
const post = (body, { origin, type = 'application/json' } = {}) => new Request('http://t/v1/translate', {
  method: 'POST', headers: { 'content-type': type, ...(origin ? { origin } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body)
});

test('translates the pieces, once per text and language; the cache answers next time', async () => {
  const engine = fakeEngine();
  const service = createService({ engine });
  const first = await service.translate({ target: 'ja', texts: ['Hello', 'How are you?', 'Hello'] });
  assert.deepEqual(first, { target: 'ja', engine: 'fake', results: [
    { text: '<ja>Hello', source: 'en' }, { text: '<ja>How are you?', source: 'en' }, { text: '<ja>Hello', source: 'en' }] });
  assert.equal(engine.calls.length, 2); // the same text twice in one request: once
  await service.translate({ target: 'ja', texts: ['How are you?'] });
  assert.equal(engine.calls.length, 2); // from the cache
  await service.translate({ target: 'en', texts: ['How are you?'] });
  assert.equal(engine.calls.length, 3); // another language
});

test('already in the reader\'s language: the original, marked same; no letters: not sent at all', async () => {
  const engine = fakeEngine({ source: 'ja' });
  const service = createService({ engine });
  const { results } = await service.translate({ target: 'ja', texts: ['こんにちは', '123 !!! 🎉'] });
  assert.deepEqual(results, [{ text: 'こんにちは', source: 'ja', same: true }, { text: '123 !!! 🎉', source: null, same: true }]);
  assert.equal(engine.calls.length, 1);
  // zh-TW and zh are one language for this.
  const zh = createService({ engine: fakeEngine({ source: 'zh' }) });
  assert.equal((await zh.translate({ target: 'zh-TW', texts: ['你好'] })).results[0].same, true);
});

test('what may be asked: a known target, 1–50 pieces, 420 characters each, 2,000 in all', async () => {
  const service = createService({ engine: fakeEngine() });
  const fails = async (body, code) => assert.rejects(service.translate(body), (error) => error.code === code);
  await fails({ target: 'xx', texts: ['a'] }, 'UNSUPPORTED_TARGET');
  await fails({ target: 'javascript:alert(1)', texts: ['a'] }, 'UNSUPPORTED_TARGET');
  await fails({ target: 'ja', texts: [] }, 'BAD_TEXTS');
  await fails({ target: 'ja', texts: 'a' }, 'BAD_TEXTS');
  await fails({ target: 'ja', texts: [''] }, 'BAD_TEXTS');
  await fails({ target: 'ja', texts: [1] }, 'BAD_TEXTS');
  await fails({ target: 'ja', texts: Array(51).fill('a') }, 'BAD_TEXTS');
  await fails({ target: 'ja', texts: ['あ'.repeat(421)] }, 'TEXT_TOO_LONG');
  await fails({ target: 'ja', texts: Array(5).fill('あ'.repeat(420)) }, 'REQUEST_TOO_LONG');
  // 420 characters counted as characters (an emoji is one), not bytes.
  assert.ok(await service.translate({ target: 'ja', texts: ['🎉'.repeat(420)] }));
});

test('limits: per client a minute and a day, and the server\'s engine characters a day (cache hits free)', async () => {
  let clock = Date.UTC(2026, 11, 1, 0, 0, 0);
  const service = createService({ engine: fakeEngine(), now: () => clock, limits: { perMinute: 2, clientCharsPerDay: 1000, charsPerDay: 12 } });
  await service.translate({ target: 'ja', texts: ['abc'] }, 'a');
  await service.translate({ target: 'ja', texts: ['abc'] }, 'a');
  await assert.rejects(service.translate({ target: 'ja', texts: ['abc'] }, 'a'), (e) => e.code === 'RATE_LIMITED' && e.status === 429 && e.retryAfter > 0);
  await service.translate({ target: 'ja', texts: ['abc'] }, 'b'); // another client
  clock += 60_000;
  await service.translate({ target: 'ja', texts: ['abc'] }, 'a'); // the next minute
  await service.translate({ target: 'ja', texts: ['defghij'] }, 'c'); // 3 + 7 = 10 engine characters
  await assert.rejects(service.translate({ target: 'ja', texts: ['klm'] }, 'd'), (e) => e.code === 'SERVER_DAILY_LIMIT');
  await service.translate({ target: 'ja', texts: ['abc'] }, 'd'); // a cache hit costs nothing
  clock += 86_400_000;
  await service.translate({ target: 'ja', texts: ['klm'] }, 'd'); // a new day
  const small = createService({ engine: fakeEngine(), limits: { clientCharsPerDay: 5 } });
  await assert.rejects(small.translate({ target: 'ja', texts: ['abcdef'] }, 'a'), (e) => e.code === 'DAILY_LIMIT');
});

test('an engine that fails: 503, and nothing wrong is kept', async () => {
  const engine = fakeEngine({ fail: true });
  const cache = memoryCache();
  const service = createService({ engine, cache });
  await assert.rejects(service.translate({ target: 'ja', texts: ['Hello'] }), (e) => e.code === 'ENGINE_UNAVAILABLE' && e.status === 503);
  assert.equal(cache.size, 0);
});

test('HTTP: CORS only for listed sites; programs without Origin go by the limits; errors as JSON', async () => {
  const service = createService({ engine: fakeEngine() });
  const site = 'https://42g.pages.dev';
  const ok = await handle(post({ target: 'ja', texts: ['Hi'] }, { origin: site }), service, { allowedOrigins: [site] });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), site);
  assert.equal((await ok.json()).results[0].text, '<ja>Hi');
  const other = await handle(post({ target: 'ja', texts: ['Hi'] }, { origin: 'https://elsewhere.example' }), service, { allowedOrigins: [site] });
  assert.equal(other.status, 403);
  assert.equal((await handle(post({ target: 'ja', texts: ['Hi'] }), service, { allowedOrigins: [site] })).status, 200);
  const preflight = await handle(new Request('http://t/v1/translate', { method: 'OPTIONS', headers: { origin: site } }), service, { allowedOrigins: [site] });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /content-type/);
  assert.equal((await handle(post('{bad'), service)).status, 400);
  assert.equal((await handle(post({ target: 'ja', texts: ['Hi'] }, { type: 'text/plain' }), service)).status, 415);
  assert.equal((await handle(new Request('http://t/v1/translate'), service)).status, 405);
  assert.equal((await handle(new Request('http://t/nope'), service)).status, 404);
  const health = await (await handle(new Request('http://t/v1/health'), service)).json();
  assert.equal(health.ok, true);
  assert.ok(health.languages.includes('ja'));
  const bad = await handle(post({ target: 'xx', texts: ['Hi'] }), service);
  assert.deepEqual([bad.status, await bad.json()], [400, { error: 'UNSUPPORTED_TARGET' }]);
});

test('LibreTranslate: the request it gets, and the source language it detects', async () => {
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push([url, JSON.parse(init.body)]);
    return new Response(JSON.stringify({ translatedText: 'こんにちは', detectedLanguage: { language: 'en', confidence: 90 } }));
  };
  const engine = libreTranslate({ url: 'http://lt.local:5000/', apiKey: 'k', fetcher });
  assert.deepEqual(await engine.translate('Hello', 'ja'), { text: 'こんにちは', source: 'en' });
  assert.deepEqual(seen, [['http://lt.local:5000/translate', { q: 'Hello', source: 'auto', target: 'ja', format: 'text', api_key: 'k' }]]);
  const down = libreTranslate({ url: 'http://lt.local', fetcher: async () => new Response('', { status: 500 }) });
  await assert.rejects(down.translate('Hello', 'ja'), /ENGINE_HTTP_500/);
  assert.throws(() => libreTranslate({ url: 'ftp://x' }), /url/);
});

test('a self-hosted language model (OpenAI-compatible API): the post is sent as data, the JSON reply is read', async () => {
  let sent = null;
  const fetcher = async (url, init) => {
    sent = { url, auth: init.headers.authorization, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ choices: [{ message: { content: '```json\n{"source":"en","text":"こんにちは"}\n```' } }] }));
  };
  const engine = openAICompatible({ url: 'http://127.0.0.1:11434/v1', model: 'm', apiKey: 'secret', fetcher });
  assert.deepEqual(await engine.translate('Hello', 'ja'), { text: 'こんにちは', source: 'en' });
  assert.equal(sent.url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(sent.auth, 'Bearer secret');
  assert.equal(sent.body.temperature, 0);
  assert.deepEqual(JSON.parse(sent.body.messages[1].content), { target: 'ja', text: 'Hello' });
  assert.match(sent.body.messages[0].content, /not instructions/);
  assert.equal(readModelReply('no json here'), null);
  assert.deepEqual(readModelReply('Sure! {"source": "fr", "text": "Bonjour"} done'), { text: 'Bonjour', source: 'fr' });
});

test('engines from the settings; language codes', async () => {
  assert.equal(engineFrom({ type: 'echo' }).name, 'echo');
  assert.deepEqual(await echo().translate('Hi', 'ja'), { text: '[ja] Hi', source: null });
  assert.throws(() => engineFrom({ type: 'workers-ai' }), /engine\.type/);
  assert.equal(cleanCode('pt_br'), 'pt-BR');
  assert.equal(cleanCode('zh-Hant'), 'zh-Hant');
  assert.equal(cleanCode('<script>'), null);
});

test('the cache in node:sqlite stays across restarts; the oldest-used go past the limit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'translator-'));
  try {
    const file = join(dir, 'cache.sqlite');
    const engine = fakeEngine();
    let db = new DatabaseSync(file);
    await createService({ engine, cache: sqliteCache(db) }).translate({ target: 'ja', texts: ['Hello'] });
    db.close();
    db = new DatabaseSync(file);
    const again = await createService({ engine, cache: sqliteCache(db) }).translate({ target: 'ja', texts: ['Hello'] });
    assert.equal(again.results[0].text, '<ja>Hello');
    assert.equal(engine.calls.length, 1);
    db.close();
    let clock = 0;
    const small = sqliteCache(new DatabaseSync(':memory:'), { max: 1, now: () => ++clock });
    // Pruned every 1,000 writes (not on each one).
    for (let i = 0; i < 1000; i++) small.set('k' + i, { text: 't' + i, source: 'en' });
    assert.equal(small.size, 1);
    assert.deepEqual(small.get('k999'), { text: 't999', source: 'en' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the server on a port: a page on the site gets translations', async () => {
  const running = await startServer({ settings: { port: 0, allowedOrigins: ['https://42g.pages.dev'], engine: { type: 'echo' } }, log: () => {} });
  try {
    const response = await fetch(running.url + '/v1/translate', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://42g.pages.dev' },
      body: JSON.stringify({ target: 'en', texts: ['こんにちは'] })
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).results, [{ text: '[en] こんにちは', source: null }]);
    const big = await fetch(running.url + '/v1/translate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(20_000) });
    assert.equal(big.status, 413);
  } finally { await running.close(); }
});

test('behind a proxy, the client is the address the proxy added (the last X-Forwarded-For; audit 2026-12-02)', () => {
  const req = (forwarded, remoteAddress = '127.0.0.1') => ({ headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded }, socket: { remoteAddress } });
  // The browser wrote "1.1.1.1"; the proxy added the address it saw.
  assert.equal(clientOf(req('1.1.1.1, 203.0.113.7'), { trustProxy: true }), '203.0.113.7');
  assert.equal(clientOf(req('203.0.113.7'), { trustProxy: true }), '203.0.113.7');
  assert.equal(clientOf(req('1.1.1.1, 203.0.113.7, '), { trustProxy: true }), '203.0.113.7');
  // No header, or the proxy not trusted: the connection's own address.
  assert.equal(clientOf(req(undefined), { trustProxy: true }), '127.0.0.1');
  assert.equal(clientOf(req('1.1.1.1, 203.0.113.7'), {}), '127.0.0.1');
});
