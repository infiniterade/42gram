// SPDX-License-Identifier: AGPL-3.0-or-later
// A stand-in for Cloudflare D1 over node:sqlite, with only what src/d1-store.mjs uses
// (prepare/bind/first/all/run and batch). For tests that run the Worker's fetch() in Node,
// without Miniflare (worker/test/worker.test.mjs runs the real thing).
import { DatabaseSync } from 'node:sqlite';

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    // D1's first(column) gives that column of the first row.
    first: async (column) => { const row = db.prepare(sql).get(...values) ?? null; return column ? (row ? row[column] ?? null : null) : row; },
    all: async () => ({ results: db.prepare(sql).all(...values) }),
    run: async () => { const r = db.prepare(sql).run(...values); return { meta: { changes: Number(r.changes) } }; },
    raw: () => ({ sql, values })
  });
  return {
    prepare: (sql) => statement(sql),
    async batch(list) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of list) {
          const { sql, values } = s.raw();
          out.push(/^\s*SELECT/i.test(sql) ? { results: db.prepare(sql).all(...values) } : (db.prepare(sql).run(...values), { results: [] }));
        }
        db.exec('COMMIT');
        return out;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
  };
}
