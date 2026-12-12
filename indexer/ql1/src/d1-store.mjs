// SPDX-License-Identifier: AGPL-3.0-or-later
// The QL1 reader's store on Cloudflare D1 (tests use node:sqlite through the
// same small API). Actions are kept as rows, one per accepted action; `seq`
// (block, transaction, action) orders them and names a post.
//
// A cawId does not name a post on its own: the first app gave every post the
// same cawId (keccak256 of nothing) and every like a new random one. So a like
// or a recaw is tied to a post the way the contract counts it, by the post's
// author (receiverId) and cawId: the newest such post before it. Likes from the
// first app point at no post and are not counted on any post (as on the chain).
// A reply marker names its parent's cawId: the newest post with it before the reply.
//
// D1 limits shape the writes: at most 100 bound values per statement and 1,000
// statements per invocation, so rows are inserted several per statement.
import { QL1, searchText } from './decode.mjs';

export const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS ql1_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS ql1_actions (seq INTEGER PRIMARY KEY, tx TEXT NOT NULL, block INTEGER NOT NULL,
    time INTEGER NOT NULL, type INTEGER NOT NULL, sender_id INTEGER NOT NULL, receiver_id INTEGER NOT NULL,
    caw_id TEXT NOT NULL, text TEXT, parent TEXT, ref_kind TEXT, norm TEXT, signed_at INTEGER, sender TEXT NOT NULL,
    target_seq INTEGER, parent_seq INTEGER)`,
  'CREATE INDEX IF NOT EXISTS ql1_actions_caw ON ql1_actions (caw_id, sender_id, type, seq)',
  'CREATE INDEX IF NOT EXISTS ql1_actions_sender ON ql1_actions (sender_id, seq)',
  'CREATE INDEX IF NOT EXISTS ql1_actions_receiver ON ql1_actions (receiver_id, type)',
  'CREATE INDEX IF NOT EXISTS ql1_actions_target ON ql1_actions (target_seq, type)',
  'CREATE INDEX IF NOT EXISTS ql1_actions_parent ON ql1_actions (parent_seq)',
  'CREATE TABLE IF NOT EXISTS ql1_names (id INTEGER PRIMARY KEY, name TEXT, at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS ql1_names_name ON ql1_names (name)',
  // Each name's card picture, read once when the screen first asks (it never changes; image NULL: no usable picture).
  'CREATE TABLE IF NOT EXISTS ql1_cards (id INTEGER PRIMARY KEY, image TEXT, at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS ql1_locks (name TEXT PRIMARY KEY, holder TEXT NOT NULL, until INTEGER NOT NULL)'
];
const COLUMNS = ['seq', 'tx', 'block', 'time', 'type', 'sender_id', 'receiver_id', 'caw_id', 'text', 'parent', 'ref_kind', 'norm', 'signed_at', 'sender'];
export const FINGERPRINT = [QL1.chainId, QL1.actions, QL1.names, QL1.startBlock].join(':');

function insertMany(db, head, width, rows, tail = '') {
  const per = Math.max(1, Math.floor(100 / width));
  const out = [];
  for (let i = 0; i < rows.length; i += per) {
    const part = rows.slice(i, i + per);
    out.push(db.prepare(head + ' VALUES ' + part.map(() => '(' + Array(width).fill('?').join(',') + ')').join(',') + tail).bind(...part.flat()));
  }
  return out;
}
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);

export function ql1Store(db) {
  const all = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
  const first = (sql, ...args) => db.prepare(sql).bind(...args).first();
  const meta = async () => Object.fromEntries((await all('SELECT k, v FROM ql1_meta')).map((r) => [r.k, r.v]));

  // Posts (with their names and counts) for the given seqs.
  async function postsBySeq(seqs) {
    const ids = [...new Set(seqs.filter((x) => x != null).map(Number))].slice(0, 90);
    if (!ids.length) return new Map();
    const marks = ids.map(() => '?').join(',');
    const rows = await all(`SELECT a.*, n.name AS author_name FROM ql1_actions a LEFT JOIN ql1_names n ON n.id = a.sender_id
      WHERE a.type = 0 AND a.seq IN (${marks})`, ...ids);
    const counts = await all(`SELECT target_seq AS seq, type, COUNT(DISTINCT sender_id) AS n FROM ql1_actions
      WHERE type IN (1, 2) AND target_seq IN (${marks}) GROUP BY target_seq, type`, ...ids);
    const replies = await all(`SELECT parent_seq AS seq, COUNT(*) AS n FROM ql1_actions WHERE type = 0 AND parent_seq IN (${marks}) GROUP BY parent_seq`, ...ids);
    const out = new Map(rows.map((r) => [r.seq, postView(r)]));
    for (const c of counts) { const p = out.get(c.seq); if (p) p.counts[c.type === 1 ? 'likes' : 'recaws'] = c.n; }
    for (const c of replies) { const p = out.get(c.seq); if (p) p.counts.replies = c.n; }
    return out;
  }
  function postView(r) {
    return {
      chain: 'QL1', key: 'QL1:' + r.seq, kind: r.ref_kind || 'post', cawId: r.caw_id, seq: r.seq, time: r.time,
      block: r.block, tx: r.tx, author: { id: r.sender_id, name: r.author_name ?? null },
      text: r.text ?? '', parent: r.parent_seq ?? null, counts: { likes: 0, recaws: 0, replies: 0 }
    };
  }
  // Timeline rows (posts, and recaws of a known post) as items.
  async function items(rows) {
    const posts = await postsBySeq(rows.map((r) => (r.type === 0 ? r.seq : r.target_seq)));
    return rows.map((r) => {
      if (r.type === 0) return posts.get(r.seq) ?? null;
      const target = posts.get(r.target_seq);
      return target ? { chain: 'QL1', key: 'QL1:recaw:' + r.seq, kind: 'recaw', seq: r.seq, time: r.time, block: r.block, tx: r.tx,
        author: { id: r.sender_id, name: r.author_name ?? null }, target } : null;
    }).filter(Boolean);
  }
  const TIMELINE = `SELECT a.seq, a.type, a.target_seq, a.time, a.block, a.tx, a.sender_id, n.name AS author_name FROM ql1_actions a
    LEFT JOIN ql1_names n ON n.id = a.sender_id
    WHERE (a.type = 0 OR (a.type = 2 AND a.target_seq IS NOT NULL))`;

  return {
    async ensure() {
      await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
      const m = await meta();
      if (m.fingerprint && m.fingerprint !== FINGERPRINT) throw Object.assign(new Error('database made for another source'), { code: 'INVALID_DATABASE' });
      if (!m.fingerprint) await db.prepare('INSERT OR IGNORE INTO ql1_meta (k, v) VALUES (?, ?)').bind('fingerprint', FINGERPRINT).run();
    },
    async state() {
      const m = await meta();
      return { cursor: m.cursor ? Number(m.cursor) : null, head: m.head ? Number(m.head) : null, status: m.status || 'EMPTY',
        updatedAt: m.updated_at ? Number(m.updated_at) : null, rejected: Number(m.rejected || 0), unreadable: Number(m.unreadable || 0),
        haltedCode: m.status === 'HALTED' ? m.halted_code || null : null };
    },
    async knownNames(ids) {
      const out = new Set();
      for (let i = 0; i < ids.length; i += 90) {
        const part = ids.slice(i, i + 90);
        for (const r of await all(`SELECT id FROM ql1_names WHERE id IN (${part.map(() => '?').join(',')})`, ...part)) out.add(r.id);
      }
      return out;
    },
    /** The kept card pictures of these ids: Map id -> image (or null); ids not read yet are missing. */
    async storedCards(ids) {
      const out = new Map();
      for (let i = 0; i < ids.length; i += 90) {
        const part = ids.slice(i, i + 90);
        for (const r of await all(`SELECT id, image FROM ql1_cards WHERE id IN (${part.map(() => '?').join(',')})`, ...part)) out.set(r.id, r.image);
      }
      return out;
    },
    /** Keeps card pictures read from the chain: [[id, image or null]]. */
    async saveCards(entries, at) {
      if (entries.length) await db.batch(insertMany(db, 'INSERT OR REPLACE INTO ql1_cards (id, image, at)', 3, entries.map(([id, image]) => [id, image, at])));
    },
    /** One atomic write: the rows, the names, and the new cursor (D1 runs a batch as one transaction). */
    async save({ rows, names, cursor, head, rejected, unreadable, at }) {
      const m = await meta();
      const statements = [
        ...insertMany(db, `INSERT OR IGNORE INTO ql1_actions (${COLUMNS.join(',')})`, COLUMNS.length,
          rows.map((r) => [r.seq, r.tx, r.block, r.time, r.type, r.senderId, r.receiverId, r.cawId, r.text, r.parent, r.refKind, r.norm, r.signedAt, r.sender])),
        ...insertMany(db, 'INSERT OR REPLACE INTO ql1_names (id, name, at)', 3, Object.entries(names).map(([id, name]) => [Number(id), name, at])),
        ...insertMany(db, 'INSERT OR REPLACE INTO ql1_meta (k, v)', 2, [
          ['head', String(head)], ['updated_at', String(at)], ['status', 'READY'],
          ['rejected', String(Number(m.rejected || 0) + rejected)], ['unreadable', String(Number(m.unreadable || 0) + unreadable)]]),
        // The cursor only moves forward, even if two runs ever overlap.
        db.prepare(`INSERT INTO ql1_meta (k, v) VALUES ('cursor', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v
          WHERE CAST(ql1_meta.v AS INTEGER) < CAST(excluded.v AS INTEGER)`).bind(String(cursor))
      ];
      if (rows.length) {
        const from = Math.min(...rows.map((r) => r.seq));
        statements.push(
          db.prepare(`UPDATE ql1_actions SET target_seq = (SELECT p.seq FROM ql1_actions p WHERE p.caw_id = ql1_actions.caw_id
            AND p.sender_id = ql1_actions.receiver_id AND p.type = 0 AND p.seq < ql1_actions.seq ORDER BY p.seq DESC LIMIT 1)
            WHERE seq >= ? AND type IN (1, 2) AND target_seq IS NULL`).bind(from),
          db.prepare(`UPDATE ql1_actions SET parent_seq = (SELECT p.seq FROM ql1_actions p WHERE p.caw_id = ql1_actions.parent
            AND p.type = 0 AND p.seq < ql1_actions.seq ORDER BY p.seq DESC LIMIT 1)
            WHERE seq >= ? AND type = 0 AND parent IS NOT NULL AND parent_seq IS NULL`).bind(from));
      }
      await db.batch(statements);
    },
    async halt(code) {
      await db.batch(insertMany(db, 'INSERT OR REPLACE INTO ql1_meta (k, v)', 2, [['status', 'HALTED'], ['halted_code', String(code || '')]]));
    },
    async lock(holder, ms = 180_000) {
      const now = Date.now();
      const r = await db.prepare('INSERT INTO ql1_locks (name, holder, until) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET holder=excluded.holder, until=excluded.until WHERE ql1_locks.until < ?')
        .bind('sync', holder, now + ms, now).run();
      return r.meta.changes === 1;
    },
    async unlock(holder) { await db.prepare('DELETE FROM ql1_locks WHERE name = ? AND holder = ?').bind('sync', holder).run(); },

    // ---- reads for the screen ----
    async status() {
      const s = await this.state();
      const c = await first(`SELECT (SELECT COUNT(*) FROM ql1_actions WHERE type = 0) AS posts, (SELECT COUNT(*) FROM ql1_actions) AS actions,
        (SELECT COUNT(*) FROM ql1_names WHERE name IS NOT NULL) AS names`);
      return { chainId: QL1.chainId, ...s, counts: c };
    },
    /** Newest first. `before` = a seq from the previous page; `authorId` limits it to one name. */
    async feed({ before = null, limit = 30, authorId = null } = {}) {
      const n = Math.min(50, Math.max(1, Number(limit) || 30));
      const args = [];
      let sql = TIMELINE;
      if (before != null) { sql += ' AND a.seq < ?'; args.push(Number(before)); }
      if (authorId != null) { sql += ' AND a.sender_id = ?'; args.push(Number(authorId)); }
      const rows = await all(sql + ' ORDER BY a.seq DESC LIMIT ?', ...args, n + 1);
      const page = rows.slice(0, n);
      return { items: await items(page), next: rows.length > n ? page.at(-1).seq : null };
    },
    /** A post by its seq, with its replies (oldest first). */
    async post(seq) {
      if (!/^\d{1,16}$/.test(String(seq))) return null;
      const post = (await postsBySeq([Number(seq)])).get(Number(seq));
      if (!post) return null;
      const replyRows = await all('SELECT seq FROM ql1_actions WHERE type = 0 AND parent_seq = ? ORDER BY seq LIMIT 80', post.seq);
      const replies = await postsBySeq(replyRows.map((r) => r.seq));
      return { post, replies: replyRows.map((r) => replies.get(r.seq)).filter(Boolean) };
    },
    async name(nameOrId) {
      const row = /^\d+$/.test(String(nameOrId))
        ? await first('SELECT id, name FROM ql1_names WHERE id = ?', Number(nameOrId))
        : await first('SELECT id, name FROM ql1_names WHERE name = ?', String(nameOrId).toLowerCase());
      if (!row) return null;
      const follow = async (col, other) => (await first(`SELECT COUNT(*) AS n FROM (SELECT type, ROW_NUMBER() OVER (PARTITION BY ${other} ORDER BY seq DESC) AS rn
        FROM ql1_actions WHERE ${col} = ? AND type IN (3, 4)) WHERE rn = 1 AND type = 3`, row.id)).n;
      const posts = (await first('SELECT COUNT(*) AS n FROM ql1_actions WHERE type = 0 AND sender_id = ?', row.id)).n;
      return { chain: 'QL1', id: row.id, name: row.name, followers: await follow('receiver_id', 'sender_id'), following: await follow('sender_id', 'receiver_id'), posts };
    },
    /**
     * The names one follows (list 'following') or that follow it ('followers'), as the contract
     * counts them (the latest follow / unfollow between the two decides), newest first (CAWGRAM, 2026-12-12).
     */
    async follows(id, list = 'following', limit = 1000) {
      const n = Math.min(1000, Math.max(1, Number(limit) || 1000));
      const [col, other] = list === 'followers' ? ['receiver_id', 'sender_id'] : ['sender_id', 'receiver_id'];
      const rows = await all(`SELECT x.other AS id, n.name AS name FROM (SELECT ${other} AS other, type, seq,
        ROW_NUMBER() OVER (PARTITION BY ${other} ORDER BY seq DESC) AS rn FROM ql1_actions WHERE ${col} = ? AND type IN (3, 4)) x
        LEFT JOIN ql1_names n ON n.id = x.other WHERE x.rn = 1 AND x.type = 3 ORDER BY x.seq DESC LIMIT ?`, Number(id), n);
      return { items: rows.map((r) => ({ id: r.id, name: r.name ?? null })) };
    },
    /** Who liked (kind 'like') or ReCAWed ('recaw') a post, each name once, newest first (CAWGRAM, 2026-12-12). */
    async actors(seq, kind = 'like', limit = 500) {
      const n = Math.min(500, Math.max(1, Number(limit) || 500));
      const rows = await all(`SELECT a.sender_id AS id, n.name AS name, MAX(a.seq) AS seq, MAX(a.time) AS time FROM ql1_actions a
        LEFT JOIN ql1_names n ON n.id = a.sender_id WHERE a.type = ? AND a.target_seq = ? GROUP BY a.sender_id ORDER BY seq DESC LIMIT ?`,
        kind === 'recaw' ? 2 : 1, Number(seq), n);
      return { items: rows.map((r) => ({ id: r.id, name: r.name ?? null, time: r.time })) };
    },
    /** Posts by their seqs, in the order asked (CAWGRAM's bookmarks, 2026-12-12). */
    async posts(seqs) {
      const found = await postsBySeq(seqs);
      return { items: seqs.map((s) => found.get(Number(s))).filter(Boolean) };
    },
    async search(q, limit = 30) {
      const words = searchText(q).split(/\s+/).filter(Boolean).slice(0, 5);
      if (!words.length) return { items: [] };
      const n = Math.min(50, Math.max(1, Number(limit) || 30));
      const cond = words.map(() => "(a.norm LIKE ? ESCAPE '\\' OR n.name LIKE ? ESCAPE '\\')").join(' AND ');
      const args = words.flatMap((w) => ['%' + likeEscape(w) + '%', '%' + likeEscape(w) + '%']);
      const rows = await all(TIMELINE + ' AND a.type = 0 AND ' + cond + ' ORDER BY a.seq DESC LIMIT ?', ...args, n);
      return { items: await items(rows) };
    }
  };
}
