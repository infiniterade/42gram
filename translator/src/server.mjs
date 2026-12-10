// SPDX-License-Identifier: AGPL-3.0-or-later
// The translation server on any computer (docs/TRANSLATION.md, README.md):
//
//   node src/server.mjs translator.json
//
// translator.json: see translator.example.json. Plain Node.js (22.13 or later), no packages;
// the cache is node:sqlite. No Cloudflare features, so it can move to any host.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { engineFrom } from './engines.mjs';
import { memoryCache, sqliteCache } from './cache.mjs';
import { createService } from './service.mjs';
import { handle } from './http.mjs';

const MAX_BODY = 16 * 1024;

/**
 * Which client a request is from: its IP; behind a proxy you trust, the last X-Forwarded-For.
 * A proxy (nginx's $proxy_add_x_forwarded_for, Caddy, …) adds the address it saw after what the
 * browser sent, so only the last one is the proxy's; the first is whatever the browser wrote
 * (audit 2026-12-02: a made-up first entry dodged the per-reader limits).
 */
export function clientOf(req, { trustProxy = false } = {}) {
  if (trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map((part) => part.trim()).filter(Boolean).at(-1);
    if (forwarded) return forwarded;
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function startServer({ settings = {}, engine, now, log = console.log } = {}) {
  const port = settings.port ?? 8795;
  const host = settings.host ?? '127.0.0.1';
  const db = settings.cache && settings.cache !== 'memory' ? new DatabaseSync(settings.cache) : null;
  const service = createService({
    engine: engine || engineFrom(settings.engine), cache: db ? sqliteCache(db) : memoryCache(),
    languages: settings.languages, limits: settings.limits, now, log
  });
  const allowedOrigins = Array.isArray(settings.allowedOrigins) ? settings.allowedOrigins : [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) { res.writeHead(413, { 'content-type': 'application/json' }).end('{"error":"BODY_TOO_LARGE"}'); return; }
      chunks.push(chunk);
    }
    const request = new Request('http://' + (req.headers.host || host) + req.url, {
      method: req.method,
      headers: Object.fromEntries(['content-type', 'origin'].filter((k) => req.headers[k]).map((k) => [k, String(req.headers[k])])),
      body: ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? undefined : Buffer.concat(chunks)
    });
    try {
      const response = await handle(request, service, { allowedOrigins, client: clientOf(req, settings) });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      log('error ' + (error.message || error));
      res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"INTERNAL"}');
    }
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve({
    service, server, url: 'http://' + host + ':' + server.address().port,
    async close() { await new Promise((r) => server.close(r)); db?.close(); }
  })));
}

// Started directly (also on Windows, where the path is C:\…): run the server.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) { console.error('usage: node src/server.mjs translator.json'); process.exit(2); }
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  // An engine's key may come from the environment instead of the file.
  if (settings.engine && !settings.engine.apiKey && process.env.TRANSLATOR_ENGINE_KEY) settings.engine.apiKey = process.env.TRANSLATOR_ENGINE_KEY;
  const running = await startServer({ settings });
  console.log('translator ' + running.service.health().engine + ' on ' + running.url);
}
