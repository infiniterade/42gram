// SPDX-License-Identifier: AGPL-3.0-or-later
import { makeApiHandler } from './node.mjs';
import { readDatabaseSnapshot } from './database.mjs';

function reply(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(value));
}

// Loopback-only development API. The SQL materialized view and its snapshot
// are read in one transaction so a concurrent sync cannot mix generations.
export function makeDatabaseApiHandler(db, { now = Date.now, maxAgeMs = 120000 } = {}) {
  if (typeof now !== 'function' || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1000 || maxAgeMs > 3600000) {
    throw new Error('INVALID_FRESHNESS_CONFIG');
  }
  return (req, res) => {
    if (req.method !== 'GET') return reply(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    if (typeof req.url !== 'string' || req.url.length > 2048) return reply(res, 400, { error: 'INVALID_URL' });
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return reply(res, 400, { error: 'INVALID_URL' }); }
    const match = /^\/v1\/accounts\/(\d{1,20})\/(0x[0-9a-f]{40})\/(\d{1,78})\/posts$/i.exec(url.pathname);
    let snapshot, output;
    try {
      db.exec('BEGIN');
      try {
        snapshot = readDatabaseSnapshot(db);
        const current = now();
        if (!Number.isSafeInteger(current) || !Number.isSafeInteger(snapshot.publishedAtMs) ||
            snapshot.publishedAtMs > current || current - snapshot.publishedAtMs > maxAgeMs) {
          const error = new Error('Snapshot is stale or has an invalid timestamp');
          error.code = 'DATABASE_STALE';
          throw error;
        }
        if (url.pathname === '/health') {
          output = { status: 200, body: { status: 'READY', publishedAtMs: snapshot.publishedAtMs,
            asOfBlockNumber: snapshot.asOfBlockNumber, finality: snapshot.finality } };
        }
        if (match) {
          const chain = BigInt(match[1]), token = BigInt(match[3]);
          if (chain.toString() !== snapshot.chainId || token >= (1n << 256n)) {
            output = { status: 404, body: { error: 'ACCOUNT_NOT_FOUND' } };
          } else {
            const account = 'cawdbp:eip155:' + chain + ':' + match[2].toLowerCase() + ':' + token;
            const limit = Number(url.searchParams.get('limit') || 100);
            let offset = 0;
            if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
              output = { status: 400, body: { error: 'INVALID_LIMIT' } };
            } else if (url.searchParams.has('cursor')) {
              const raw = url.searchParams.get('cursor');
              let cursor;
              try {
                if (raw.length > 1024) throw Error();
                cursor = JSON.parse(Buffer.from(raw, 'base64url').toString());
                if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) throw Error();
              }
              catch { output = { status: 400, body: { error: 'INVALID_CURSOR' } }; }
              if (!output && (cursor.v !== 1 || cursor.account !== account || cursor.asOfBlockHash !== snapshot.asOfBlockHash)) {
                output = { status: 409, body: { error: 'CURSOR_REORGED' } };
              } else if (!output && (!Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > 10_000_000)) {
                output = { status: 400, body: { error: 'INVALID_CURSOR' } };
              } else if (!output) offset = cursor.offset;
            }
            if (!output) {
              const rows = db.prepare('SELECT data FROM posts WHERE account_ref=? AND deleted=0 ORDER BY post_id LIMIT ? OFFSET ?').all(account, limit + 1, offset);
              const next = rows.length > limit ? Buffer.from(JSON.stringify({ v: 1, account,
                asOfBlockHash: snapshot.asOfBlockHash, offset: offset + limit })).toString('base64url') : null;
              output = { status: 200, body: { accountRef: account, asOfBlockNumber: snapshot.asOfBlockNumber,
                asOfBlockHash: snapshot.asOfBlockHash, trustLevel: snapshot.trustLevel, finality: snapshot.finality,
                records: rows.slice(0, limit).map(row => JSON.parse(row.data)), nextCursor: next } };
            }
          }
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    } catch (error) {
      if (error.code === 'DATABASE_NOT_READY') return reply(res, 503, { error: 'DATABASE_NOT_READY' });
      if (error.code === 'DATABASE_STALE') return reply(res, 503, { error: 'DATABASE_STALE' });
      return reply(res, 500, { error: 'INTERNAL_ERROR' });
    }
    if (output) return reply(res, output.status, output.body);
    return makeApiHandler(snapshot)(req, res);
  };
}
