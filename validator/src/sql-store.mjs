// SPDX-License-Identifier: AGPL-3.0-or-later
// Validator storage on SQLite: node:sqlite on a PC, D1 on Cloudflare.
// Both go through the same small adapter: run() returns the number of changed rows.

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS events (
    commitment TEXT PRIMARY KEY,
    account TEXT NOT NULL,
    envelope TEXT NOT NULL,
    item TEXT,
    sequence INTEGER NOT NULL,
    previous TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    received_block INTEGER NOT NULL,
    status TEXT NOT NULL,
    reason TEXT,
    batch_id TEXT,
    tx_hash TEXT,
    commit_index TEXT,
    attempts INTEGER NOT NULL DEFAULT 0
  )`,
  'CREATE INDEX IF NOT EXISTS events_status ON events (status, received_at)',
  'CREATE INDEX IF NOT EXISTS events_account ON events (account, received_at)',
  'CREATE INDEX IF NOT EXISTS events_batch ON events (batch_id)',
  // Two waiting events of one name can never share a place in its chain.
  "CREATE UNIQUE INDEX IF NOT EXISTS events_open_sequence ON events (account, sequence) WHERE status IN ('queued', 'sending')",
  `CREATE TABLE IF NOT EXISTS batches (
    id TEXT PRIMARY KEY,
    nonce INTEGER NOT NULL,
    sent_at INTEGER NOT NULL,
    state TEXT NOT NULL,
    items TEXT NOT NULL,
    tx_hash TEXT,
    cost_wei TEXT,
    block_number INTEGER
  )`,
  'CREATE INDEX IF NOT EXISTS batches_state ON batches (state)',
  'CREATE TABLE IF NOT EXISTS spend (day TEXT PRIMARY KEY, wei TEXT NOT NULL)',
  // One immutable receipt charge per batch. The legacy spend table remains part
  // of the total so an existing installation keeps its previous accounting.
  `CREATE TABLE IF NOT EXISTS batch_spend (
    batch_id TEXT PRIMARY KEY,
    day TEXT NOT NULL,
    wei TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS batch_spend_day ON batch_spend (day)',
  'CREATE TABLE IF NOT EXISTS locks (name TEXT PRIMARY KEY, holder TEXT NOT NULL, until INTEGER NOT NULL)',
  // Small facts kept between runs, such as how the last sending round ended.
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)'
];

const EVENT_FIELDS = new Set(['status', 'reason', 'batch_id', 'tx_hash', 'commit_index', 'attempts']);
const MAX_IN = 90; // SQLite / D1 bound-parameter limits
const BATCH_FIELDS = new Set(['state', 'tx_hash', 'cost_wei', 'block_number']);

function setClause(fields, allowed) {
  const keys = Object.keys(fields);
  if (!keys.length || keys.some((key) => !allowed.has(key))) throw new Error('Unknown field');
  return { sql: keys.map((key) => key + ' = ?').join(', '), values: keys.map((key) => fields[key] ?? null) };
}

/**
 * db: { run(sql, ...params) → changes, all(sql, ...params) → rows,
 *       batch([[sql, ...params], …]) → runs them together (one round trip on D1) }
 */
export function sqlStore(db) {
  let ready = null;
  const one = async (sql, ...params) => (await db.all(sql, ...params))[0] || null;
  const updateSql = (commitment, fields) => {
    const { sql, values } = setClause(fields, EVENT_FIELDS);
    return ['UPDATE events SET ' + sql + ' WHERE commitment = ?', ...values, commitment];
  };
  return {
    init() {
      ready ||= (async () => { for (const sql of SCHEMA) await db.run(sql); })();
      return ready;
    },
    event: (commitment) => one('SELECT * FROM events WHERE commitment = ?', commitment),
    openForAccount: (account) => db.all(
      "SELECT * FROM events WHERE account = ? AND status IN ('queued', 'sending') ORDER BY sequence", account),
    async countForAccountSince(account, since) {
      return (await one('SELECT count(*) AS n FROM events WHERE account = ? AND received_at >= ?', account, since)).n;
    },
    async countOpen() {
      return (await one("SELECT count(*) AS n FROM events WHERE status IN ('queued', 'sending')")).n;
    },
    async insertEvent(row) {
      try {
        return await db.run(`INSERT INTO events (commitment, account, envelope, item, sequence, previous, expires_at,
          received_at, received_block, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued')`,
        row.commitment, row.account, row.envelope, row.item ?? null, row.sequence, row.previous, row.expires_at,
        row.received_at, row.received_block) === 1;
      } catch (error) {
        if (/UNIQUE|constraint/i.test(String(error.message))) return false;
        throw error;
      }
    },
    async events(commitments) {
      const rows = [];
      for (let i = 0; i < commitments.length; i += MAX_IN) {
        const part = commitments.slice(i, i + MAX_IN);
        rows.push(...await db.all('SELECT * FROM events WHERE commitment IN (' + part.map(() => '?').join(',') + ')', ...part));
      }
      return rows;
    },
    async updateEvent(commitment, fields) {
      await db.run(...updateSql(commitment, fields));
    },
    /** updates: [[commitment, fields], …] */
    async updateEvents(updates) {
      if (updates.length) await db.batch(updates.map(([commitment, fields]) => updateSql(commitment, fields)));
    },
    queued: (limit) => db.all("SELECT * FROM events WHERE status = 'queued' ORDER BY received_at, account, sequence LIMIT ?", limit),
    /** The batch's events in the order they were sent. */
    async batchEvents(batch) {
      const order = JSON.parse(batch.items);
      const rows = new Map((await this.events(order)).map((row) => [row.commitment, row]));
      return order.map((commitment) => rows.get(commitment));
    },
    openBatch: () => one("SELECT * FROM batches WHERE state = 'sending' ORDER BY sent_at LIMIT 1"),
    async createBatch(batch, commitments) {
      await db.batch([
        ['INSERT INTO batches (id, nonce, sent_at, state, items) VALUES (?, ?, ?, ?, ?)',
          batch.id, batch.nonce, batch.sent_at, batch.state, JSON.stringify(commitments)],
        ...commitments.map((commitment) => [
          "UPDATE events SET status = 'sending', batch_id = ? WHERE commitment = ?", batch.id, commitment])
      ]);
    },
    async updateBatch(id, fields) {
      const { sql, values } = setClause(fields, BATCH_FIELDS);
      await db.run('UPDATE batches SET ' + sql + ' WHERE id = ?', ...values, id);
    },
    // A receipt with malformed outcomes still consumed gas. Preserve this cost
    // exactly once while leaving its batch open for investigation and retry.
    async recordBatchSpend(id, day, cost) {
      await db.run("INSERT OR IGNORE INTO batch_spend (batch_id, day, wei) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM batches WHERE id = ? AND state = 'sending')",
        id, day, String(cost), id);
    },
    // D1 batch() and nodeSqlite.batch() are transactional. All outcome updates,
    // the charge and the final state commit together, or none do. Guard every
    // statement so a retry (including concurrent retries) cannot settle twice.
    async settleBatch(id, day, cost, updates, fields) {
      const { sql, values } = setClause(fields, BATCH_FIELDS);
      const pending = "EXISTS (SELECT 1 FROM batches WHERE id = ? AND state = 'sending')";
      await db.batch([
        ...updates.map(([commitment, eventFields]) => {
          const update = updateSql(commitment, eventFields);
          return [update[0] + ' AND batch_id = ? AND ' + pending, ...update.slice(1), id, id];
        }),
        ['INSERT OR IGNORE INTO batch_spend (batch_id, day, wei) SELECT ?, ?, ? WHERE ' + pending,
          id, day, String(cost), id],
        ['UPDATE batches SET ' + sql + " WHERE id = ? AND state = 'sending'", ...values, id]
      ]);
    },
    async spent(day) {
      const row = await one('SELECT wei FROM spend WHERE day = ?', day);
      const charges = await db.all('SELECT wei FROM batch_spend WHERE day = ?', day);
      return charges.reduce((total, charge) => total + BigInt(charge.wei), row ? BigInt(row.wei) : 0n);
    },
    async getMeta(key) {
      const row = await one('SELECT value FROM meta WHERE key = ?', key);
      return row ? JSON.parse(row.value) : null;
    },
    async setMeta(key, value) {
      await db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        key, JSON.stringify(value));
    },
    async lock(name, holder, at, until) {
      await db.run(`INSERT INTO locks (name, holder, until) VALUES (?, ?, ?)
        ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, until = excluded.until WHERE locks.until < ?`,
      name, holder, until, at);
      return (await one('SELECT holder FROM locks WHERE name = ?', name))?.holder === holder;
    },
    async unlock(name, holder) {
      await db.run('DELETE FROM locks WHERE name = ? AND holder = ?', name, holder);
    }
  };
}

/** node:sqlite (PC). */
export function nodeSqlite(database) {
  return {
    async run(sql, ...params) { return Number(database.prepare(sql).run(...params).changes); },
    async all(sql, ...params) { return database.prepare(sql).all(...params).map((row) => ({ ...row })); },
    async batch(statements) {
      database.exec('BEGIN');
      try {
        for (const [sql, ...params] of statements) database.prepare(sql).run(...params);
        database.exec('COMMIT');
      } catch (error) { database.exec('ROLLBACK'); throw error; }
    }
  };
}

/** Cloudflare D1. */
export function d1(binding) {
  return {
    async run(sql, ...params) { return (await binding.prepare(sql).bind(...params).run()).meta?.changes ?? 0; },
    async all(sql, ...params) { return (await binding.prepare(sql).bind(...params).all()).results || []; },
    async batch(statements) { await binding.batch(statements.map(([sql, ...params]) => binding.prepare(sql).bind(...params))); }
  };
}
