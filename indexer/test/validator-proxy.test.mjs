// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardValidator, validatorRoute, validatorServer } from '../real-post-trial/validator-proxy.mjs';

const C = '0x' + 'ab'.repeat(32);
const SERVER = 'https://idgram-validator.example.workers.dev';
function fake(status, type, body = '{}') {
  const calls = [];
  return { calls, fetcher: async (url, init) => { calls.push({ url, ...init }); return new Response(status === 302 ? null : body, { status, headers: { 'content-type': type } }); } };
}

test('only hand over, status and health are passed on', () => {
  assert.equal(validatorRoute('POST', '/v1/events'), 'hand');
  assert.equal(validatorRoute('GET', '/v1/events/' + C), 'status');
  assert.equal(validatorRoute('GET', '/v1/health'), 'health');
  assert.equal(validatorRoute('POST', '/v1/events/' + C + '/withdraw'), 'withdraw');
  assert.equal(validatorRoute('GET', '/v1/events/' + C + '/withdraw'), null);
  for (const [method, path] of [['GET', '/v1/events'], ['POST', '/v1/flush'], ['GET', '/v1/events/0x12'], ['DELETE', '/v1/events/' + C],
    ['GET', '/v1/events/' + C + '/x'], ['GET', '/../v1/health']]) assert.equal(validatorRoute(method, path), null, method + ' ' + path);
});

test('the validator address: https, or this PC', () => {
  assert.equal(validatorServer(JSON.stringify({ url: SERVER })), SERVER);
  assert.equal(validatorServer(JSON.stringify({ url: 'http://127.0.0.1:8790' })), 'http://127.0.0.1:8790');
  assert.equal(validatorServer('http://127.0.0.1:8790', { test: true }), 'http://127.0.0.1:8790');
  for (const bad of ['http://example.com', 'https://a.example/path', 'https://user@a.example', 'ftp://a.example', 'nope']) {
    assert.equal(validatorServer(JSON.stringify({ url: bad })), null, bad);
  }
});

test('forwarding: JSON in, JSON out, nothing else', async () => {
  const ok = fake(202, 'application/json', '{"status":"queued"}');
  const out = await forwardValidator({ method: 'POST', path: '/v1/events', body: Buffer.from('{"envelope":"0x00"}'), server: SERVER, fetcher: ok.fetcher });
  assert.deepEqual(out, { status: 202, body: '{"status":"queued"}' });
  assert.equal(ok.calls[0].url, SERVER + '/v1/events');
  assert.equal(ok.calls[0].headers['content-type'], 'application/json');
  assert.equal(ok.calls[0].headers.origin, undefined);
  const refused = await forwardValidator({ method: 'GET', path: '/v1/events/' + C, server: SERVER, fetcher: fake(400, 'application/json', '{"error":"NOT_OWNER"}').fetcher });
  assert.deepEqual(refused, { status: 400, body: '{"error":"NOT_OWNER"}' });
  for (const f of [fake(302, 'application/json'), fake(200, 'text/html', '<p>'), fake(200, 'application/json', '{bad')]) {
    assert.equal((await forwardValidator({ method: 'GET', path: '/v1/health', server: SERVER, fetcher: f.fetcher })).status, 502);
  }
  const down = await forwardValidator({ method: 'GET', path: '/v1/health', server: SERVER, fetcher: async () => { throw new Error('down'); } });
  assert.deepEqual(down, { status: 502, body: '{"error":"VALIDATOR_UNREACHABLE"}' });
  assert.equal((await forwardValidator({ method: 'GET', path: '/v1/health', server: null })).status, 503);
  assert.equal((await forwardValidator({ method: 'POST', path: '/v1/flush', server: SERVER })).status, 404);
});
