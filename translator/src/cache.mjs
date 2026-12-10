// SPDX-License-Identifier: AGPL-3.0-or-later
// Translations are kept once per (engine, target language, text): posts do not change, so
// the same comment is translated into a language once for every reader. In a node:sqlite
// database (a file keeps them across restarts), or in memory.
import { createHash } from 'node:crypto';

export const cacheKey = (engine, target, text) =>
  createHash('sha256').update(engine + '\n' + target + '\n' + text).digest('hex');

/** In memory, the oldest-used dropped past `max`. */
export function memoryCache({ max = 50_000 } = {}) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return null;
      const value = map.get(key);
      map.delete(key); map.set(key, value); // newest use last
      return value;
    },
    set(key, value) {
      map.delete(key); map.set(key, value);
      while (map.size > max) map.delete(map.keys().next().value);
    },
    get size() { return map.size; }
  };
}

/** In node:sqlite (`db` is a DatabaseSync). Past `max` rows, the oldest-used go. */
export function sqliteCache(db, { max = 500_000, now = () => Date.now() } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS translations (
    key TEXT PRIMARY KEY, text TEXT NOT NULL, source TEXT, same INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL)`);
  db.exec('CREATE INDEX IF NOT EXISTS translations_used ON translations (used)');
  const read = db.prepare('SELECT text, source, same FROM translations WHERE key = ?');
  const touch = db.prepare('UPDATE translations SET used = ? WHERE key = ?');
  const write = db.prepare('INSERT OR REPLACE INTO translations (key, text, source, same, used) VALUES (?, ?, ?, ?, ?)');
  const count = db.prepare('SELECT COUNT(*) AS n FROM translations');
  const prune = db.prepare('DELETE FROM translations WHERE key IN (SELECT key FROM translations ORDER BY used ASC LIMIT ?)');
  let writes = 0;
  return {
    get(key) {
      const row = read.get(key);
      if (!row) return null;
      touch.run(now(), key);
      return { text: row.text, source: row.source ?? null, ...(row.same ? { same: true } : {}) };
    },
    set(key, value) {
      write.run(key, value.text, value.source ?? null, value.same ? 1 : 0, now());
      if (++writes % 1000 === 0) {
        const { n } = count.get();
        if (n > max) prune.run(n - max);
      }
    },
    get size() { return count.get().n; }
  };
}
