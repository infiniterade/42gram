// SPDX-License-Identifier: AGPL-3.0-or-later
// CAWGRAM: what the screen shows, worked out from the two readers.
//   ID  — the IDGRAM Indexer's idgram-state (Anchor V4 on Infinite Drive)
//   QL1 — CAWGRAM's QL1 reader (indexer/ql1/worker): /api/ql1/feed and friends
// Both become the same item shape, so one timeline can hold both:
//   { chain: 'ID' | 'QL1', key, kind: 'post' | 'reply' | 'quote' | 'recaw', time (unix seconds),
//     seq (order within a second), author: { chain, id, name }, text, parentKey, counts, tx, media,
//     edited, target (a recaw's post) }
// Pure: no DOM, no fetch.
import { summarizeSocial } from './social.mjs';
import { matchesSearch, searchTerms } from './search.mjs';

export const EXPLORERS = Object.freeze({ ID: 'https://scan.infinitedrive.xyz', QL1: 'https://scan.qom.network' });
const NAME = /^[a-z0-9_]{1,64}$/;
const lower = (v) => String(v).toLowerCase();
const isTime = (t) => Number.isSafeInteger(t) && t > 1_500_000_000 && t < 4_000_000_000;

/** What a chain is called after a name: the chain keys ("ID", links like #/u/name@ID) stay as they are. */
export const CHAIN_DISPLAY = Object.freeze({ ID: '42Chain', QL1: 'QL1' });
const shown = (chain) => CHAIN_DISPLAY[chain] ?? chain ?? '?';

export function handle(author) {
  if (author?.name && NAME.test(author.name)) return '@' + author.name + '@' + shown(author.chain);
  return (author?.chain === 'QL1' ? 'CawName' : 'CAW NAME') + ' #' + (author?.id ?? '?') + '@' + shown(author.chain);
}

/** "neptune@QL1" / "@neptune@ID" / "@neptune@42Chain" -> { name, chain }; null when it is not one. */
export function parseNameRoute(text) {
  const m = /^@?([a-z0-9_]{1,64})@(ID|QL1|42Chain)$/.exec(String(text));
  return m ? { name: m[1], chain: m[2] === '42Chain' ? 'ID' : m[2] } : null;
}

/** The token id at the end of an accountRef ("cawdbp:eip155:421018:0x…:5"). */
function tokenOf(ref) {
  const last = String(ref).split(':').at(-1);
  return /^\d{1,30}$/.test(last) ? last : null;
}

/**
 * The ID side from idgram-state. Throws when the answer is not the V4 trial's
 * (another chain, another shape), so nothing unchecked reaches the screen.
 */
export function idModel(state) {
  if (state?.mode !== 'MAINNET_READ_ONLY' || state.profile?.chainId !== 421018 || !Array.isArray(state.snapshot?.posts)) {
    throw new Error('ID_STATE_INVALID');
  }
  const snap = state.snapshot;
  const names = state.names && typeof state.names === 'object' ? state.names : {};
  const author = (ref) => ({ chain: 'ID', ref, id: tokenOf(ref), name: typeof names[ref] === 'string' && NAME.test(names[ref]) ? names[ref] : null });
  const created = new Map();
  for (const a of snap.anchors || []) {
    if (a.admission === 'VALID_PENDING_FINALITY' && a.kind === 'post.create' && a.eventCommitment) created.set(lower(a.eventCommitment), a);
  }
  const social = summarizeSocial(snap);
  const live = snap.posts.filter((p) => p && !p.deleted && typeof p.postId === 'string');
  const byId = new Map(live.map((p) => [lower(p.postId), p]));
  const replies = new Map();
  for (const p of live) if (p.replyTo && byId.has(lower(p.replyTo))) replies.set(lower(p.replyTo), (replies.get(lower(p.replyTo)) || 0) + 1);
  const seqOf = (pos) => (Array.isArray(pos) ? pos[0] * 1e6 + pos[1] * 1000 + Math.min(999, pos[2]) : 0);
  // Block -> time, from the posts (each carries its block's time), for a ReCAW without its own.
  const marks = live.map((p) => [Number(p.blockNumber), Number(p.anchoredAt)]).filter(([b, t]) => b > 0 && isTime(t)).sort((x, y) => x[0] - y[0]);
  const estimate = (block) => {
    if (!marks.length) return null;
    let lo = marks[0], hi = marks.at(-1);
    for (const m of marks) { if (m[0] <= block) lo = m; if (m[0] >= block) { hi = m; break; } }
    if (hi[0] === lo[0]) return lo[1];
    return Math.round(lo[1] + ((block - lo[0]) * (hi[1] - lo[1])) / (hi[0] - lo[0]));
  };
  const postItem = (p) => {
    const id = lower(p.postId);
    const anchor = created.get(id);
    return {
      chain: 'ID', key: 'ID:' + id, id, kind: p.replyTo ? 'reply' : 'post', time: Number(p.anchoredAt),
      seq: seqOf(anchor?.position), author: author(p.accountRef), text: String(p.text ?? ''),
      parentKey: p.replyTo ? 'ID:' + lower(p.replyTo) : null,
      counts: { likes: social.likes(id), recaws: social.recaws(id), replies: replies.get(id) || 0 },
      tx: anchor?.txHash || null, media: Array.isArray(p.media) ? p.media.length : 0, edited: Boolean(p.editedAt)
    };
  };
  const posts = live.map(postItem).filter((x) => isTime(x.time));
  const postByKey = new Map(posts.map((x) => [x.key, x]));
  const times = state.blockTimes && typeof state.blockTimes === 'object' ? state.blockTimes : {};
  const recaws = [];
  for (const r of snap.recaws || []) {
    const target = postByKey.get('ID:' + lower(r.postId));
    if (!target || !Array.isArray(r.position)) continue;
    const time = isTime(Number(times[r.position[0]])) ? Number(times[r.position[0]]) : estimate(r.position[0]);
    if (!isTime(time)) continue;
    recaws.push({ chain: 'ID', key: 'ID:recaw:' + r.position.join(':'), kind: 'recaw', time, seq: seqOf(r.position),
      author: author(r.accountRef), target });
  }
  const refByName = new Map();
  for (const [ref, name] of Object.entries(names)) if (typeof name === 'string' && NAME.test(name)) refByName.set(name, ref);
  return {
    items: sortItems([...posts, ...recaws]),
    post: (key) => postByKey.get(key) || null,
    repliesOf: (key) => sortItems(posts.filter((x) => x.parentKey === key)).reverse(),
    nameInfo(name) {
      const ref = refByName.get(name);
      if (!ref) return null;
      return { chain: 'ID', name, id: tokenOf(ref), ref, followers: social.followerCount(ref), following: social.followingCount(ref),
        posts: posts.filter((x) => x.author.ref === ref).length };
    },
    byAuthor: (name) => sortItems([...posts, ...recaws].filter((x) => x.author.name === name)),
    search(query) {
      const terms = searchTerms(query);
      // The name only, not the chain after it: a search for "2" must not find every "@…@42Chain".
      return sortItems(posts.filter((x) => matchesSearch(terms, x.text, x.author?.name ? '@' + x.author.name : '')));
    },
    asOfBlock: Number(snap.asOfBlockNumber) || null
  };
}

/** Newest first; in the same second ID before QL1, then by the order on the chain. */
export function sortItems(list) {
  return [...list].sort((a, b) => b.time - a.time || (a.chain === b.chain ? b.seq - a.seq : a.chain === 'ID' ? -1 : 1));
}

/** QL1 reader items, checked one by one (anything malformed is left out). */
export function ql1Items(list) {
  if (!Array.isArray(list)) return [];
  const ok = (x) => x && x.chain === 'QL1' && isTime(x.time) && Number.isSafeInteger(x.seq) && x.author && Number.isSafeInteger(x.author.id);
  const post = (x) => ok(x) && ['post', 'reply', 'quote'].includes(x.kind) && typeof x.text === 'string';
  const shape = (x) => ({
    chain: 'QL1', key: 'QL1:' + x.seq, kind: x.kind, time: x.time, seq: x.seq, text: x.text,
    author: { chain: 'QL1', id: x.author.id, name: typeof x.author.name === 'string' && NAME.test(x.author.name) ? x.author.name : null },
    parentKey: Number.isSafeInteger(x.parent) ? 'QL1:' + x.parent : null,
    counts: { likes: Number(x.counts?.likes) || 0, recaws: Number(x.counts?.recaws) || 0, replies: Number(x.counts?.replies) || 0 },
    tx: /^0x[0-9a-f]{64}$/.test(x.tx) ? x.tx : null, media: 0, edited: false
  });
  return list.flatMap((x) => {
    if (post(x)) return [shape(x)];
    if (ok(x) && x.kind === 'recaw' && post(x.target)) {
      return [{ chain: 'QL1', key: 'QL1:recaw:' + x.seq, kind: 'recaw', time: x.time, seq: x.seq,
        author: { chain: 'QL1', id: x.author.id, name: typeof x.author.name === 'string' && NAME.test(x.author.name) ? x.author.name : null },
        target: shape(x.target), tx: /^0x[0-9a-f]{64}$/.test(x.tx) ? x.tx : null }];
    }
    return [];
  });
}

/**
 * The timeline for a tab. ID is read whole; QL1 a page at a time, so while QL1
 * has older pages, ID items older than the last QL1 item loaded wait for the next page.
 */
export function mergeTimeline({ id = [], ql1 = [], ql1More = false, tab = 'all' }) {
  if (tab === 'ID') return { items: sortItems(id), more: false };
  if (tab === 'QL1') return { items: sortItems(ql1), more: ql1More };
  const floor = ql1More && ql1.length ? Math.min(...ql1.map((x) => x.time)) : -Infinity;
  return { items: sortItems([...ql1, ...id.filter((x) => x.time >= floor)]), more: ql1More };
}

/** Text as plain parts and http(s) links; nothing is ever read as HTML. */
export function linkParts(text) {
  const out = [];
  const re = /https?:\/\/[^\s<>"'「」（）]+/g;
  let last = 0, m;
  const s = String(text ?? '');
  while ((m = re.exec(s))) {
    let url = m[0].replace(/[.,!?;:)\]、。！？]+$/u, '');
    let ok = false;
    try { const u = new URL(url); ok = (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password; } catch { ok = false; }
    if (!ok) continue;
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    out.push({ url });
    last = m.index + url.length;
    re.lastIndex = last;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/** 「たった今」「5分前」「3時間前」「11月14日」「2025年5月1日」. */
export function relativeTime(seconds, now = Date.now()) {
  const diff = Math.max(0, Math.floor(now / 1000) - seconds);
  if (diff < 60) return 'たった今';
  if (diff < 3600) return Math.floor(diff / 60) + '分前';
  if (diff < 86400) return Math.floor(diff / 3600) + '時間前';
  const at = new Date(seconds * 1000);
  const sameYear = at.getFullYear() === new Date(now).getFullYear();
  return (sameYear ? '' : at.getFullYear() + '年') + (at.getMonth() + 1) + '月' + at.getDate() + '日';
}
