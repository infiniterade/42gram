// SPDX-License-Identifier: AGPL-3.0-or-later
// The CAW NAMEs of the accounts, kept in D1 (2026-12-12 audit). A CAW NAME's name is written when it
// is minted and never changes, so each token's tokenURI is read once: by the Cron run after a sync
// (a few hundred a run, so the whole list fills in a few minutes after a deploy, however many names
// there are), and, for the few minted since, when a page asks. Reads go out in JSON-RPC batches.
// Before this, the Worker read the names again in every instance, at most the first 200 accounts:
// with the names given out at launch (3,927 from QL1), most names would never have shown.
//
//   token_names(account_ref, name, read_at): name NULL when the tokenURI answered but held no usable
//   name (read again after a day); a read that failed (the node was down) is not kept at all.
//   token_names_sweep(at, left_count): the Cron run's last look at every account (one row).
//
// Reading the table costs D1 rows (2026-12-13 audit): the whole table is read once per Worker
// instance and by the Cron run's look, which runs every minute only while names are left to read and
// every 10 minutes after; a page's request reads only the rows of the few accounts it does not know.
import { TOKEN_NAMES_SWEEP_TABLE, TOKEN_NAMES_TABLE } from './d1-store.mjs';
import { decodeTokenUri, nameFromTokenUri, tokenIdOf, tokenUriCall } from '../real-post-trial/token-names.mjs';

export const RETRY_UNUSABLE_MS = 24 * 60 * 60 * 1000;

/** The accountRefs of this chain and collection in a snapshot's transfers, once each, in order. */
export function accountsOf(transfers, { chainId, collection }) {
  const seen = new Set();
  for (const transfer of transfers || []) {
    const ref = transfer?.accountRef;
    if (typeof ref === 'string' && !seen.has(ref) && tokenIdOf(ref, chainId, collection) !== null) seen.add(ref);
  }
  return [...seen];
}

/** The table on a D1 binding: load() -> Map ref -> { name, readAt }; save([[ref, name|null]], at). */
export function tokenNameStore(db) {
  return {
    /** Makes the tables when they are not there yet (a page asking before the first Cron run after a deploy). */
    async ensure() { await db.batch([db.prepare(TOKEN_NAMES_TABLE), db.prepare(TOKEN_NAMES_SWEEP_TABLE)]); },
    async load() {
      const { results } = await db.prepare('SELECT account_ref, name, read_at FROM token_names').all();
      return new Map(results.map((row) => [row.account_ref, { name: row.name ?? null, readAt: Number(row.read_at) }]));
    },
    /** Only these accounts' rows (100 a query). */
    async loadSome(refs) {
      const out = new Map();
      for (let i = 0; i < refs.length; i += 100) {
        const part = refs.slice(i, i + 100);
        const { results } = await db.prepare('SELECT account_ref, name, read_at FROM token_names WHERE account_ref IN (' +
          part.map(() => '?').join(',') + ')').bind(...part).all();
        for (const row of results) out.set(row.account_ref, { name: row.name ?? null, readAt: Number(row.read_at) });
      }
      return out;
    },
    /** The Cron run's last look: { at, left } or null. */
    async sweep() {
      const row = await db.prepare('SELECT at, left_count FROM token_names_sweep WHERE id = 1').first();
      return row ? { at: Number(row.at), left: Number(row.left_count) } : null;
    },
    async saveSweep(at, left) {
      await db.prepare('INSERT OR REPLACE INTO token_names_sweep (id, at, left_count) VALUES (1, ?, ?)').bind(at, left).run();
    },
    async save(entries, at) {
      if (!entries.length) return;
      const statements = [];
      for (let i = 0; i < entries.length; i += 33) { // 3 values a row, at most 100 bound values a statement
        const part = entries.slice(i, i + 33);
        statements.push(db.prepare('INSERT OR REPLACE INTO token_names (account_ref, name, read_at) VALUES ' +
          part.map(() => '(?,?,?)').join(',')).bind(...part.flatMap(([ref, name]) => [ref, name, at])));
      }
      await db.batch(statements);
    }
  };
}

/** The refs whose name is not known yet: never read, or read without a usable name more than a day ago. */
export function namesToRead(known, refs, now) {
  return refs.filter((ref) => {
    const kept = known.get(ref);
    return !kept || (kept.name === null && now - kept.readAt > RETRY_UNUSABLE_MS);
  });
}

/**
 * Reads the names of at most `max` of `refs` that are not known yet (namesToRead), keeps them in the
 * store and in `known`, and returns the entries read ([[ref, name|null]]). `batch` is createRpcBatch's.
 */
export async function readNames({ store, known, refs, batch, chainId, collection, max = 100, now = Date.now() }) {
  const todo = namesToRead(known, refs, now).slice(0, max);
  if (!todo.length) return [];
  const answers = await batch(todo.map((ref) => tokenUriCall(collection, tokenIdOf(ref, chainId, collection))));
  const entries = [];
  answers.forEach((answer, k) => {
    const uri = answer && 'result' in answer ? decodeTokenUri(answer.result) : null;
    if (uri !== null) entries.push([todo[k], nameFromTokenUri(uri)]);
  });
  await store.save(entries, now);
  for (const [ref, name] of entries) known.set(ref, { name, readAt: now });
  return entries;
}

/** { accountRef: name } for these refs. A name kept for more than one account is shown for none of them. */
export function shownNames(known, refs) {
  const names = {}, count = new Map();
  for (const ref of refs) {
    const name = known.get(ref)?.name;
    if (name) { names[ref] = name; count.set(name, (count.get(name) || 0) + 1); }
  }
  for (const ref of Object.keys(names)) if (count.get(names[ref]) > 1) delete names[ref];
  return names;
}
