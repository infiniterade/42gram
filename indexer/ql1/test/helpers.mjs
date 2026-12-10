// SPDX-License-Identifier: AGPL-3.0-or-later
// Test helpers: a D1-shaped database on node:sqlite, and a QL1 node made from
// recorded chain data (test/fixtures), answering the same JSON-RPC calls.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

export function sqliteD1() {
  const sql = new DatabaseSync(':memory:');
  const statement = (text, args = []) => ({
    bind: (...a) => statement(text, a),
    async all() { return { results: sql.prepare(text).all(...args) }; },
    async first() { return sql.prepare(text).get(...args) ?? null; },
    async run() { const r = sql.prepare(text).run(...args); return { meta: { changes: Number(r.changes) } }; },
    runNow() { return { results: sql.prepare(text).all(...args) }; }
  });
  return {
    sql,
    prepare: (text) => statement(text),
    async batch(list) {
      sql.exec('BEGIN');
      try { const out = list.map((s) => s.runNow()); sql.exec('COMMIT'); return out; } catch (e) { sql.exec('ROLLBACK'); throw e; }
    }
  };
}

export function loadFixture(name) {
  const path = fileURLToPath(new URL('./fixtures/' + name, import.meta.url));
  const raw = readFileSync(path);
  return JSON.parse((name.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8'));
}

const num = (h) => parseInt(h, 16);
const hex = (n) => '0x' + n.toString(16);

/**
 * A QL1 node from recorded data { head, logs, txs, blocks, cards, code, creationTx }.
 * `prune` makes it behave like a pruned node: nothing before that block.
 */
export function fakeQl1({ head, logs, txs, blocks, cards, code, creationTx }, { prune = null, failOn = null } = {}) {
  let requests = 0;
  let headNow = head;
  const txByHash = new Map(txs.map((t) => [t.hash.toLowerCase(), t]));
  const visible = (block) => prune == null || block >= prune;
  function answer(method, params) {
    if (failOn && failOn(method, params)) throw Object.assign(new Error('node down'), { code: 'SOURCE_UNAVAILABLE' });
    switch (method) {
      case 'eth_chainId': return '0x2fe';
      case 'eth_blockNumber': return hex(headNow);
      case 'eth_getCode': return code;
      case 'eth_getTransactionByHash': {
        const h = String(params[0]).toLowerCase();
        if (h === creationTx) return prune == null ? { hash: h } : null;
        const t = txByHash.get(h);
        return t && visible(num(t.blockNumber)) ? t : null;
      }
      case 'eth_getLogs': {
        const f = params[0];
        const from = num(f.fromBlock), to = num(f.toBlock);
        if (to - from + 1 > 10000) throw Object.assign(new Error('maximum [from, to] blocks distance: 10000'), { code: 'SOURCE_UNAVAILABLE' });
        return logs.filter((l) => {
          const b = num(l.blockNumber);
          return b >= from && b <= to && visible(b) && l.address.toLowerCase() === f.address.toLowerCase() &&
            (!f.topics?.[0] || l.topics[0].toLowerCase() === f.topics[0].toLowerCase());
        });
      }
      case 'eth_getBlockByNumber': {
        const t = blocks[num(params[0])];
        return t == null ? null : { number: params[0], timestamp: hex(t) };
      }
      case 'eth_call': {
        const id = Number(BigInt('0x' + params[0].data.slice(10)));
        const card = cards[id];
        if (typeof card !== 'string') throw new Error('execution reverted');
        const bytes = Buffer.from(card, 'utf8');
        const len = bytes.length.toString(16).padStart(64, '0');
        const body = bytes.toString('hex').padEnd(Math.ceil(bytes.length / 32) * 64, '0');
        return '0x' + (32).toString(16).padStart(64, '0') + len + body;
      }
      default: throw new Error('unsupported ' + method);
    }
  }
  const wrap = (method, fn) => { try { return fn(); } catch (e) { const err = new Error(method + ': ' + e.message); err.code = 'SOURCE_UNAVAILABLE'; throw err; } };
  return {
    get requests() { return requests; },
    setHead(n) { headNow = n; },
    async call(method, params = []) { requests += 1; return wrap(method, () => answer(method, params)); },
    async batch(calls) {
      const out = [];
      for (let i = 0; i < calls.length; i += 50) {
        requests += 1;
        for (const c of calls.slice(i, i + 50)) out.push(wrap(c.method, () => answer(c.method, c.params)));
      }
      return out;
    }
  };
}
