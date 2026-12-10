// SPDX-License-Identifier: AGPL-3.0-or-later
// What a page of 42GRAM or 42Channel needs, and no more (idgram-view, 2026-12-06). Until then
// every page load read the whole snapshot (idgram-state), which grows with every post, ❤, ReCAW
// and follow. Here the Indexer reads the snapshot once, keeps an index
// of it, and answers one view at a time: the newest posts of a timeline (30, then 「もっと見る」
// for 30 more), an account's posts, one post with its thread, search results, notifications,
// the board's topics (50 at a time) or one topic with its comments. What the page used to count
// itself over everything (❤, ReCAW, replies, 👎, followers) comes with it as counts.
//
// Two more (2026-12-06, the owner): ホーム →「フォロー中」 (feed=following: only the viewer's own
// items and those of the accounts it follows), and 🔔 (bells=…: the accounts whose new posts the
// viewer wants among its notifications, and the topics they start on 42Channel; kept in the
// viewer's browser, sent with every view so the unread count has them too).
//
// The answer has the snapshot's own shape, so the pages read it as before:
//   posts    the view's posts. A post the page only needs to show something else (the post a
//            reply answers, a quoted post, a pinned one, a ReCAWed one) is there with
//            context: true and is not one of the view's items.
//   recaws   the view's ReCAWs (items), and the viewer's own ReCAWs of the posts shown (context).
//   likes, bads   the viewer's own, on the posts shown.
//   follows  the viewer's own; in a follow list, the list's.
//   anchors  none (unless the page is about to write, below); each post carries its position and txHash.
//   transfers, delegations   all of them, as before (one per CAW NAME, or per key).
//   counts   posts: { id: { replies, likes, recaws, bads } }, accounts: { ref: { following, followers, items } }
//   view     { name, limit, total, more } (total: how many items the view has in all)
//   notes    { unread, newest } for the viewer, against the position it saw last (seen)
//   board    42Channel's numbers: topics { id: { count, overflow, lastPosition, lastAt } },
//            numbers { postId: { topic, no } }, refs { short: { topic, no } }
//   senders  設定 → 送り役 (only when asked)
// A page about to write asks for its view with write=<its CAW NAMEs> (and events=<records it waits
// for>): the same answer then also has what the write is checked against, at the same block —
//   heads    each of those CAW NAMEs' history: { events, last, valid, lastValid, validInOrder, unresolved }
//   anchors  their last anchors, and the anchors of the events asked about (with the posts they made)
// Pure functions on a snapshot. The search, short id and 引用 rules are the pages' own
// (web/src/search.mjs, short-id.mjs, quote.mjs, bbs-data.mjs); test/page-views.test.mjs checks
// that both sides agree.

import { mentionsIn } from '../../shared/mentions.mjs';
const lower = (value) => String(value ?? '').toLowerCase();
const comparePosition = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const newestFirst = (a, b) => comparePosition(b.position, a.position);
const push = (map, key, value) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };

export const BBS_SPACE = '42gram.bbs';
export const COMMENT_LIMIT = 1000;
// How many items a view gives (limit), and the most a page may ask for at once.
export const LIMITS = Object.freeze({
  posts: { first: 30, max: 600 },
  topics: { first: 50, max: 1000 },
  follows: { first: 50, max: 2000 },
  ids: 150,
  bells: 100
});
const MAX_ANCESTORS = 30;
const MAX_THREAD = 1000;
const WRITE_ANCHORS = 50;
const REF = /^cawdbp:eip155:\d{1,20}:0x[0-9a-f]{40}:\d{1,78}$/;
const POST_ID = /^0x[0-9a-f]{64}$/;

// ---- The pages' own rules (kept the same; the tests compare) ----
/** web/src/search.mjs */
export function normalizeForSearch(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}
export function searchTerms(query) {
  return normalizeForSearch(query).split(/\s+/).filter(Boolean).slice(0, 8);
}
// `haystack`: the text already normalized (index.searchText).
const matchesSearch = (terms, haystack) => terms.length > 0 && terms.every((term) => haystack.includes(term));
/** web/src/short-id.mjs */
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function shortPostId(postId) {
  const hex = lower(postId).replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('INVALID_POST_ID');
  let n = BigInt('0x' + hex.slice(0, 16)), out = '';
  for (let i = 0; i < 11; i++) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  return out;
}
const SHORT = /^[1-9A-HJ-NP-Za-km-z]{11}$/;
/** web/src/quote.mjs splitQuote: the 引用 link at the very end of a post's text. */
const QUOTE_TAIL = /(?:^|\n)[ \t]*(?:https?:\/\/)?[A-Za-z0-9.-]+(?::\d{1,5})?\/#\/(qo?)\/([1-9A-HJ-NP-Za-km-z]{11})[ \t]*$/;
export function quoteTail(text) {
  const match = QUOTE_TAIL.exec(String(text ?? ''));
  return match ? { short: match[2], own: match[1] === 'q' } : null;
}
/** The anchors (">>" + short id) and board links ("…/bbs/#/r|t/<short>") in a comment (bbs-data.mjs). */
const BOARD_REFS = /(?:>>([1-9A-HJ-NP-Za-km-z]{11})(?![0-9A-Za-z])|\/bbs\/#\/[rt]\/([1-9A-HJ-NP-Za-km-z]{11})(?![0-9A-Za-z]))/g;
const boardShorts = (text) => [...String(text ?? '').matchAll(BOARD_REFS)].map((m) => m[1] || m[2]);
/** web/src/notifications.mjs anchorShorts: the anchors alone (">>" + short id), in the order written. */
const ANCHOR = />>([1-9A-HJ-NP-Za-km-z]{11})(?![0-9A-Za-z])/g;
const anchorShorts = (text) => [...String(text ?? '').matchAll(ANCHOR)].map((m) => m[1]);
/** The board's title search (bbs.mjs fold): NFKC, lower case. */
const fold = (text) => String(text ?? '').normalize('NFKC').toLowerCase();
const titleOf = (text) => {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  return (lines[0] || '').trim();
};

/** A short id → post id lookup; a short id two posts share names neither. */
function shortIndex(ids) {
  const map = new Map(), taken = new Set();
  for (const id of ids) {
    let short;
    try { short = shortPostId(id); } catch { continue; }
    if (map.has(short)) taken.add(short); else map.set(short, id);
  }
  for (const short of taken) map.delete(short);
  return map;
}

/**
 * Everything a view looks up, made once per published snapshot (the Worker keeps it while the
 * snapshot is the same). Times are linear in the snapshot.
 */
export function indexSnapshot(snapshot) {
  const meta = {};
  for (const [key, value] of Object.entries(snapshot || {})) if (!Array.isArray(value)) meta[key] = value;
  const posts = new Map();
  for (const post of snapshot.posts || []) posts.set(lower(post.postId), post);
  const created = new Map(), txOf = new Map(), byCommitment = new Map(), anchorsOf = new Map();
  for (const a of snapshot.anchors || []) {
    const commitment = lower(a.eventCommitment);
    if (a.eventCommitment) byCommitment.set(commitment, a);
    if (a.admission === 'VALID_PENDING_FINALITY' && a.kind === 'post.create' && a.eventCommitment) created.set(commitment, a.position);
    if (a.eventCommitment && /^0x[0-9a-fA-F]{64}$/.test(a.txHash || '')) txOf.set(commitment, a.txHash);
    push(anchorsOf, a.accountRef, a);
  }
  const positionOf = (id) => created.get(id) || [Number(posts.get(id)?.blockNumber) || 0, 0, 0];
  // The place of each post: the space of the post its reply chain starts from (bbs-data.mjs spacesOf).
  const spaceOf = new Map(), rootOf = new Map();
  for (const id of posts.keys()) {
    const trail = [];
    let at = posts.get(id), space = null, root = null;
    for (let step = 0; at && step < 4096; step++) {
      const here = lower(at.postId);
      if (spaceOf.has(here)) { space = spaceOf.get(here); root = rootOf.get(here); break; }
      trail.push(here);
      if (!at.replyTo) { space = typeof at.space === 'string' && at.space ? at.space : null; root = here; break; }
      at = posts.get(lower(at.replyTo)) || null;
    }
    for (const here of trail) { spaceOf.set(here, space); rootOf.set(here, root); }
  }
  const common = (id) => posts.has(id) && !spaceOf.get(id); // 42GRAM's timeline: no place
  const children = new Map(), replyCount = new Map(), postsBy = new Map();
  for (const [id, post] of posts) {
    push(postsBy, post.accountRef, id);
    if (!post.replyTo) continue;
    const parent = lower(post.replyTo);
    push(children, parent, id);
    if (!post.deleted) replyCount.set(parent, (replyCount.get(parent) || 0) + 1);
  }
  const actions = (list) => {
    const byPost = new Map(), byKey = new Map();
    for (const entry of list || []) {
      const id = lower(entry.postId);
      push(byPost, id, entry);
      byKey.set(entry.accountRef + '|' + id, entry);
    }
    return { byPost, byKey, count: (id) => byPost.get(id)?.length || 0 };
  };
  const likes = actions(snapshot.likes), recaws = actions(snapshot.recaws), bads = actions(snapshot.bads);
  const following = new Map(), followers = new Map();
  for (const follow of [...(snapshot.follows || [])].sort((a, b) => comparePosition(b.position || [0, 0, 0], a.position || [0, 0, 0]))) {
    push(following, follow.accountRef, follow);
    push(followers, follow.target, follow);
  }
  // 引用 ReCAW, as 42GRAM reads it from its own posts (quote.mjs quoteIndex).
  const commonIds = [...posts.keys()].filter(common);
  const commonShorts = shortIndex(commonIds);
  const quoted = new Map(), merged = new Set();
  for (const id of commonIds) {
    const post = posts.get(id);
    if (post.replyTo) continue;
    const tail = quoteTail(post.text);
    const target = tail && commonShorts.get(tail.short);
    if (!target || target === id) continue;
    quoted.set(id, target);
    if (!post.deleted && tail.own) merged.add(lower(post.accountRef) + '|' + target);
  }
  // Declared deleted (2026-12-07, the owner): a deleted post is not on 42GRAM's lists (ホーム・
  // フォロー中・プロフィール・検索). It is shown where something points at it: the post a reply
  // answers, a quoted post, its own address, a bookmark. In a thread it stays while a reply under
  // it (at any depth) is not deleted, so the thread stays joined (web/src/conversation.mjs).
  const liveBelow = new Set();
  for (const post of posts.values()) {
    if (post.deleted) continue;
    for (let at = post, n = 0; at?.replyTo && n < 4096; n++) {
      const parent = lower(at.replyTo);
      if (liveBelow.has(parent)) break;
      liveBelow.add(parent);
      at = posts.get(parent);
    }
  }
  const inThread = (id) => posts.has(id) && (!posts.get(id).deleted || liveBelow.has(id));
  // 42GRAM's timeline (social.mjs buildTimeline and withoutDeleted, without the ReCAWs a quote
  // stands for), newest first.
  const timeline = [];
  for (const id of commonIds) if (!posts.get(id).deleted) timeline.push({ type: 'post', id, position: positionOf(id) });
  for (const recaw of snapshot.recaws || []) {
    const id = lower(recaw.postId);
    const post = posts.get(id);
    if (!post || post.deleted || !common(id) || merged.has(lower(recaw.accountRef) + '|' + id)) continue;
    timeline.push({ type: 'recaw', id, by: recaw.accountRef, entry: recaw, position: recaw.position });
  }
  timeline.sort(newestFirst);
  const itemsBy = new Map();
  for (const item of timeline) push(itemsBy, item.type === 'recaw' ? item.by : posts.get(item.id).accountRef, item);
  // 42Channel (bbs-data.mjs buildBoard): topics, their counted comments and numbers.
  const topics = new Map(), numbers = new Map();
  for (const [id, post] of posts) {
    if (!post.replyTo && post.space === BBS_SPACE) topics.set(id, { id, position: positionOf(id), replies: [] });
  }
  for (const [id, post] of posts) {
    if (!post.replyTo) continue;
    const topic = topics.get(rootOf.get(id));
    if (topic) topic.replies.push(id);
  }
  for (const topic of topics.values()) {
    topic.replies.sort((a, b) => comparePosition(positionOf(a), positionOf(b)) || a.localeCompare(b));
    topic.overflow = Math.max(0, topic.replies.length - (COMMENT_LIMIT - 1));
    topic.comments = [topic.id, ...topic.replies.slice(0, COMMENT_LIMIT - 1)];
    topic.comments.forEach((id, i) => numbers.set(id, { topic: topic.id, no: i + 1 }));
    topic.last = topic.comments.at(-1);
    topic.lastPosition = positionOf(topic.last);
    topic.lastAt = String(posts.get(topic.last).anchoredAt ?? '');
    topic.title = titleOf(posts.get(topic.id).text);
  }
  const topicList = [...topics.values()].filter((t) => !posts.get(t.id).deleted)
    .sort((a, b) => comparePosition(b.lastPosition, a.lastPosition));
  const allShorts = shortIndex([...posts.keys()]);
  // Each account's own history (protocol.mjs deriveWriteContext reads the same from anchors).
  const heads = new Map();
  for (const [ref, list] of anchorsOf) {
    const valid = list.filter((a) => a.admission === 'VALID_PENDING_FINALITY');
    heads.set(ref, {
      events: list.length, last: list.at(-1)?.eventCommitment || null,
      unresolved: list.some((a) => a.admission === 'PENDING_DEPENDENCY' || a.admission === 'REORG_PENDING'),
      valid: valid.length, lastValid: valid.at(-1)?.eventCommitment || null,
      validInOrder: valid.every((v, i) => /^\d+$/.test(String(v.sequence ?? '')) && BigInt(v.sequence) === BigInt(i))
    });
  }
  // A post's text as search reads it, made once per snapshot (not again on every search).
  const searchTexts = new Map();
  const searchText = (id) => {
    let text = searchTexts.get(id);
    if (text === undefined) searchTexts.set(id, text = normalizeForSearch(posts.get(id)?.text));
    return text;
  };
  // メンション (2026-12-09): which posts name which CAW NAME (shared/mentions.mjs), on 42GRAM and 42Channel.
  const mentions = new Map();
  for (const [id, post] of posts) {
    if (post.deleted || !(common(id) || spaceOf.get(id) === BBS_SPACE)) continue;
    for (const name of mentionsIn(post.text)) push(mentions, name, id);
  }
  // 42Channel's anchors (2026-12-09): which board posts anchor which short id (for 「返信」 notifications).
  const anchoredBy = new Map();
  for (const [id, post] of posts) {
    if (spaceOf.get(id) !== BBS_SPACE) continue;
    for (const short of new Set(anchorShorts(post.text))) push(anchoredBy, short, id);
  }
  return {
    searchText, snapshot, meta, posts, positionOf, txOf, byCommitment, anchorsOf, spaceOf, common, children, replyCount, postsBy, inThread,
    likes, recaws, bads, following, followers, quoted, commonShorts, timeline, itemsBy, topics, topicList, numbers,
    allShorts, heads, mentions, anchoredBy, hasBads: Array.isArray(snapshot.bads), hasDelegations: Array.isArray(snapshot.delegations)
  };
}

/** 設定 → 送り役: senders as the anchors show them (web/src/validator-stats.mjs activeSenders; tips as text). */
export function senderStats(anchors = []) {
  const byRef = new Map();
  for (const a of anchors) {
    if (!a?.validator || !a.payment || a.validator === a.accountRef) continue;
    let s = byRef.get(a.validator);
    if (!s) byRef.set(a.validator, s = { ref: a.validator, events: 0, tipsCaw: 0n, lastAt: null, wallets: new Set() });
    s.events += 1;
    if (/^\d+$/.test(String(a.payment.tip ?? ''))) s.tipsCaw += BigInt(a.payment.tip);
    const at = Number(a.anchoredAt);
    if (Number.isSafeInteger(at) && at > 0 && (s.lastAt === null || at > s.lastAt)) s.lastAt = at;
    if (typeof a.publisher === 'string') s.wallets.add(a.publisher);
  }
  return [...byRef.values()].map((s) => ({ ...s, tipsCaw: s.tipsCaw.toString(), wallets: [...s.wallets] }))
    .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0) || b.events - a.events || a.ref.localeCompare(b.ref));
}

// ---- Reading a request ----
const VIEWS = new Set(['home', 'account', 'post', 'search', 'posts', 'follows', 'likers', 'notifications', 'none', 'board', 'topic']);
function limitOf(value, { first, max }) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, max) : first;
}
const refOrNull = (value) => (typeof value === 'string' && REF.test(value.toLowerCase()) ? canonicalRef(value.toLowerCase()) : null);
// Account keys are written with the contract in lower case (core.mjs ownerKey).
function canonicalRef(value) {
  const parts = value.split(':');
  return [parts[0], parts[1], String(BigInt(parts[2])), parts[3].toLowerCase(), String(BigInt(parts[4]))].join(':');
}
const postIdOrNull = (value) => (typeof value === 'string' && POST_ID.test(value.toLowerCase()) ? value.toLowerCase() : null);
const positionOrNull = (value) => {
  const parts = String(value ?? '').split('.').map(Number);
  return parts.length === 3 && parts.every((n) => Number.isSafeInteger(n) && n >= 0) ? parts : null;
};
const listOf = (value, read, most) => [...new Set(String(value ?? '').split(',').map((x) => read(x.trim())).filter(Boolean))].slice(0, most);
/**
 * 🔔: "<account>@<since>,…" → Map(ref → since). An account is its full ref or, when it is a CAW
 * NAME of the viewer's collection (always, today), just its token id; since is the Unix second the
 * 🔔 was turned on (posts before it are not notified). Without a viewer there is nobody to notify.
 */
export function readBells(value, viewer) {
  const bells = new Map();
  if (!viewer) return bells;
  const prefix = viewer.slice(0, viewer.lastIndexOf(':') + 1);
  for (const entry of String(value ?? '').split(',').slice(0, LIMITS.bells)) {
    const [who, at = '0'] = entry.trim().split('@');
    const ref = /^\d{1,78}$/.test(who || '') ? refOrNull(prefix + who) : refOrNull(who);
    const since = Number(at);
    if (ref && ref !== viewer && Number.isSafeInteger(since) && since >= 0) bells.set(ref, since);
  }
  return bells;
}

/** The view a page asked for (URLSearchParams), checked; throws { status: 400 } when it cannot be read. */
export function readViewQuery(params) {
  const get = (name) => params.get(name);
  const view = get('view') || 'home';
  if (!VIEWS.has(view)) throw Object.assign(new Error('BAD_VIEW'), { status: 400 });
  const query = { view, viewer: refOrNull(get('viewer')), seen: positionOrNull(get('seen')), senders: get('senders') === '1' };
  query.bells = readBells(get('bells'), query.viewer);
  if (view === 'home') query.feed = get('feed') === 'following' ? 'following' : 'all';
  const need = (value) => { if (!value) throw Object.assign(new Error('BAD_VIEW'), { status: 400 }); return value; };
  if (view === 'account' || view === 'follows') query.ref = need(refOrNull(get('ref')));
  if (view === 'follows') query.list = get('list') === 'followers' ? 'followers' : 'following';
  if (['home', 'account', 'search', 'notifications', 'posts', 'post'].includes(view)) query.limit = limitOf(get('limit'), LIMITS.posts);
  if (view === 'follows' || view === 'likers') query.limit = limitOf(get('limit'), LIMITS.follows);
  if (view === 'likers') query.id = need(postIdOrNull(get('id')));
  if (view === 'board') query.limit = limitOf(get('limit'), LIMITS.topics);
  if (view === 'search' || view === 'account' || view === 'board') query.q = String(get('q') ?? '').slice(0, 200);
  if (view === 'account') query.pins = listOf(get('pins'), postIdOrNull, 4);
  if (view === 'posts') query.ids = listOf(get('ids'), postIdOrNull, LIMITS.ids);
  if (view === 'post') {
    query.id = postIdOrNull(get('id'));
    query.short = SHORT.test(get('short') || '') ? get('short') : null;
    need(query.id || query.short);
  }
  if (view === 'topic') query.topic = need(SHORT.test(get('t') || '') ? get('t') : null);
  // About to write: these CAW NAMEs' history and these events (writeState).
  const write = listOf(get('write'), refOrNull, 4);
  if (write.length) query.write = { accounts: write, events: listOf(get('events'), postIdOrNull, 8) };
  return query;
}


// ---- Answering ----
/** What a view picked, closed over what its posts need on the screen. */
function picker(index, viewer) {
  const posts = new Map(), recaws = new Map();
  const addPost = (id, context = false) => {
    if (!index.posts.has(id)) return false;
    const had = posts.get(id);
    if (had === undefined || (had && !context)) posts.set(id, context);
    return true;
  };
  const addRecaw = (entry, context = false) => {
    const key = entry.accountRef + '|' + lower(entry.postId);
    const had = recaws.get(key);
    if (!had || (had.context && !context)) recaws.set(key, { entry, context });
  };
  return {
    posts, addPost, addRecaw,
    /**
     * The posts shown also need: the post each ReCAW shows, the post each answers (its name and
     * words above the reply), the post each quotes, and the post that one quotes (a quote card of
     * a quote shows its comment without the link).
     */
    close() {
      for (const { entry } of recaws.values()) addPost(lower(entry.postId), true);
      for (const id of [...posts.keys()]) {
        const post = index.posts.get(id);
        if (post.replyTo) addPost(lower(post.replyTo), true);
      }
      for (let round = 0; round < 2; round++) {
        for (const id of [...posts.keys()]) {
          const target = index.quoted.get(id);
          if (target) addPost(target, true);
        }
      }
    },
    answer(extra = {}) {
      const ids = [...posts.keys()];
      const own = (table) => (viewer ? ids.map((id) => table.byKey.get(viewer + '|' + id)).filter(Boolean) : []);
      if (viewer) for (const entry of own(index.recaws)) addRecaw(entry, true);
      const counts = { posts: {}, accounts: {} };
      const accounts = new Set([viewer, extra.ref].filter(Boolean));
      for (const id of ids) {
        counts.posts[id] = { replies: index.replyCount.get(id) || 0, likes: index.likes.count(id), recaws: index.recaws.count(id),
          ...(index.hasBads ? { bads: index.bads.count(id) } : {}) };
        accounts.add(index.posts.get(id).accountRef);
      }
      for (const ref of accounts) {
        counts.accounts[ref] = { following: index.following.get(ref)?.length || 0, followers: index.followers.get(ref)?.length || 0,
          items: index.itemsBy.get(ref)?.length || 0 };
      }
      const outPost = (id) => {
        const post = index.posts.get(id);
        const tx = index.txOf.get(id);
        return { ...post, position: index.positionOf(id), ...(tx ? { txHash: tx } : {}), ...(posts.get(id) ? { context: true } : {}) };
      };
      const snapshot = {
        ...index.meta, partial: true,
        anchors: [], transfers: index.snapshot.transfers || [],
        ...(index.hasDelegations ? { delegations: index.snapshot.delegations } : {}),
        posts: ids.map(outPost),
        recaws: [...recaws.values()].map(({ entry, context }) => (context ? { ...entry, context: true } : entry)),
        likes: extra.likes || own(index.likes),
        follows: extra.follows || (viewer ? index.following.get(viewer) || [] : []),
        ...(index.hasBads ? { bads: own(index.bads) } : {}),
        counts,
        totals: { anchors: index.snapshot.anchors?.length || 0, posts: index.posts.size, transfers: index.snapshot.transfers?.length || 0 }
      };
      if (extra.board) snapshot.board = extra.board;
      return snapshot;
    }
  };
}

/**
 * The viewer's notifications on 42GRAM (notifications.mjs buildNotifications), newest first:
 * ❤, ReCAW and replies to its posts (and ❤ on its 42Channel topics and comments, and the board comments
 * that anchor them, type 'boardReply'), new followers, and the new posts (not replies) of the
 * accounts it follows and turned 🔔 on for (bells: ref → since), with the topics they start on
 * 42Channel (type 'topic'; their comments are not notified, 2026-12-06 the owner).
 */
function notificationsOf(index, viewer, bells = new Map(), viewerName = null) {
  const items = [];
  // The posts above one, up to its topic, go along so the page sees it is the board's (bbs-data.mjs spacesOf).
  const chainAbove = (start) => {
    const out = [];
    for (let at = start, step = 0; index.posts.get(at)?.replyTo && step < 64; step++) out.push(at = lower(index.posts.get(at).replyTo));
    return out;
  };
  // 42Channel (2026-12-09, the owner): someone's comment that anchors the viewer's topic or comment (>>N),
  // or answers its comment directly; one per comment, for the first of the viewer's it names
  // (notifications.mjs). A plain comment under the viewer's topic is not notified.
  const ownBoard = new Map(), ownBoardIds = new Set();
  for (const id of index.postsBy.get(viewer) || []) {
    if (index.posts.get(id).deleted || index.spaceOf.get(id) !== BBS_SPACE) continue;
    ownBoardIds.add(id);
    try { ownBoard.set(shortPostId(id), id); } catch { /* not a post id */ }
  }
  const candidates = new Set();
  for (const [short, id] of ownBoard) {
    for (const reply of index.anchoredBy.get(short) || []) candidates.add(reply);
    if (index.posts.get(id).replyTo) for (const child of index.children.get(id) || []) if (index.spaceOf.get(child) === BBS_SPACE) candidates.add(child);
  }
  const boardReplied = new Set();
  for (const id of candidates) {
    const reply = index.posts.get(id);
    if (reply.accountRef === viewer || reply.deleted) continue;
    const targets = anchorShorts(reply.text).map((short) => ownBoard.get(short)).filter(Boolean);
    const parent = reply.replyTo && lower(reply.replyTo);
    if (parent && ownBoardIds.has(parent) && index.posts.get(parent).replyTo) targets.push(parent);
    if (!targets.length) continue;
    boardReplied.add(id);
    items.push({ type: 'boardReply', post: targets[0], reply: id, above: [...chainAbove(targets[0]), ...chainAbove(id)], position: index.positionOf(id) });
  }
  // メンション: posts and 42Channel comments by others that write @<the viewer's CAW NAME> (2026-12-09).
  // A reply to the viewer's own 42GRAM post is notified as the reply only.
  for (const id of (viewerName && index.mentions.get(String(viewerName).toLowerCase())) || []) {
    const post = index.posts.get(id);
    if (post.accountRef === viewer || post.deleted) continue;
    if (index.common(id) && post.replyTo && index.posts.get(lower(post.replyTo))?.accountRef === viewer) continue;
    if (boardReplied.has(id)) continue; // a board comment that anchors the viewer's: notified as that only
    const above = [];
    if (!index.common(id)) for (let at = id, step = 0; index.posts.get(at)?.replyTo && step < 64; step++) above.push(at = lower(index.posts.get(at).replyTo));
    items.push({ type: 'mention', post: id, above, position: index.positionOf(id) });
  }
  if (bells.size) {
    const followed = new Set((index.following.get(viewer) || []).map((f) => f.target));
    for (const [ref, since] of bells) {
      if (!followed.has(ref)) continue;
      for (const id of index.postsBy.get(ref) || []) {
        const post = index.posts.get(id);
        const type = index.common(id) ? 'post' : post.space === BBS_SPACE ? 'topic' : null;
        if (!type || post.deleted || post.replyTo || !(Number(post.anchoredAt) >= since)) continue;
        items.push({ type, post: id, position: index.positionOf(id) });
      }
    }
  }
  for (const id of index.postsBy.get(viewer) || []) {
    const post = index.posts.get(id);
    if (post.deleted) continue;
    // 42Channel: a ❤ on the viewer's topic or comment is notified too (2026-12-09, the owner: 「掲示板で
    // いいねされたけど通知が来なかった」). The post goes along so 42GRAM can say which one (bbs-data.mjs
    // withoutSpaces keeps the board's posts and ❤ aside for notifications.mjs).
    if (!index.common(id)) {
      if (index.spaceOf.get(id) !== BBS_SPACE) continue;
      // The posts above it up to its topic go along too, so the page sees the post is the board's
      // (a place is read from the topic, bbs-data.mjs spacesOf).
      const above = [];
      for (let at = id, step = 0; index.posts.get(at)?.replyTo && step < 64; step++) above.push(at = lower(index.posts.get(at).replyTo));
      for (const like of index.likes.byPost.get(id) || []) if (like.accountRef !== viewer) items.push({ type: 'like', entry: like, post: id, above, position: like.position });
      continue;
    }
    for (const like of index.likes.byPost.get(id) || []) if (like.accountRef !== viewer) items.push({ type: 'like', entry: like, post: id, position: like.position });
    for (const recaw of index.recaws.byPost.get(id) || []) if (recaw.accountRef !== viewer) items.push({ type: 'recaw', entry: recaw, post: id, position: recaw.position });
    for (const reply of index.children.get(id) || []) {
      const r = index.posts.get(reply);
      if (r.accountRef !== viewer && !r.deleted) items.push({ type: 'reply', post: id, reply, position: index.positionOf(reply) });
    }
  }
  for (const follow of index.followers.get(viewer) || []) items.push({ type: 'follow', entry: follow, position: follow.position });
  return items.filter((item) => Array.isArray(item.position)).sort(newestFirst);
}

/**
 * One view of the index, for a query from readViewQuery. Returns the snapshot-shaped answer
 * (see the top of this file) with view, and notes / senders when they apply.
 */
export function pageView(index, query) {
  const viewer = query.viewer || null;
  const pick = picker(index, viewer);
  let view = { name: query.view, limit: query.limit ?? null, total: 0, more: false };
  const take = (list, limit) => { view.total = list.length; view.more = list.length > limit; return list.slice(0, limit); };
  const addItems = (items) => {
    for (const item of items) {
      if (item.type === 'recaw') pick.addRecaw(item.entry);
      else pick.addPost(item.id);
    }
  };
  let extra = {};
  if (query.view === 'home') {
    // 「フォロー中」: the viewer's own items and those of the accounts it follows (posts and ReCAWs).
    let list = index.timeline;
    if (query.feed === 'following') {
      const who = new Set(viewer ? [viewer, ...(index.following.get(viewer) || []).map((f) => f.target)] : []);
      list = list.filter((item) => who.has(item.type === 'recaw' ? item.by : index.posts.get(item.id).accountRef));
      view.feed = 'following';
    }
    addItems(take(list, query.limit));
    pick.close();
  } else if (query.view === 'account') {
    let items = index.itemsBy.get(query.ref) || [];
    const terms = searchTerms(query.q || '');
    if (terms.length) items = items.filter((item) => !index.posts.get(item.id).deleted && matchesSearch(terms, index.searchText(item.id)));
    addItems(take(items, query.limit));
    for (const id of query.pins || []) if (index.common(id) && index.posts.get(id).accountRef === query.ref) pick.addPost(id, true);
    pick.close();
    extra.ref = query.ref;
  } else if (query.view === 'search') {
    const terms = searchTerms(query.q || '');
    const found = terms.length ? index.timeline.filter((item) => item.type === 'post' && !index.posts.get(item.id).deleted &&
      matchesSearch(terms, index.searchText(item.id))) : [];
    addItems(take(found, query.limit));
    pick.close();
  } else if (query.view === 'posts') {
    // ブックマーク: these posts, in the order asked.
    const ids = query.ids.filter((id) => index.common(id));
    for (const id of take(ids, query.limit)) pick.addPost(id);
    pick.close();
  } else if (query.view === 'post') {
    const focus = query.id || index.commonShorts.get(query.short) || null;
    view.focus = focus && index.common(focus) ? focus : null;
    if (view.focus) {
      pick.addPost(view.focus);
      const seen = new Set([view.focus]);
      for (let at = index.posts.get(view.focus), n = 0; at?.replyTo && n < MAX_ANCESTORS; n++) {
        const parent = lower(at.replyTo);
        if (seen.has(parent) || !pick.addPost(parent)) break;
        seen.add(parent);
        at = index.posts.get(parent);
      }
      // Everything under it, nearest first, up to MAX_THREAD posts.
      const queue = [view.focus];
      let count = 0;
      while (queue.length && count < MAX_THREAD) {
        for (const kid of index.children.get(queue.shift()) || []) {
          // A deleted reply with nothing left under it is not shown (and so has nothing to read below).
          if (seen.has(kid) || count >= MAX_THREAD || !index.inThread(kid)) continue;
          seen.add(kid); pick.addPost(kid); queue.push(kid); count++;
        }
      }
      view.more = queue.length > 0;
      view.total = seen.size;
    }
    pick.close();
  } else if (query.view === 'follows') {
    const list = (query.list === 'followers' ? index.followers.get(query.ref) : index.following.get(query.ref)) || [];
    const shown = take(list, query.limit);
    const listed = new Set(shown.map((f) => (query.list === 'followers' ? f.accountRef : f.target)));
    const mine = viewer ? index.following.get(viewer) || [] : [];
    // Who of the list follows the viewer (「フォローされています」).
    const back = viewer ? (index.followers.get(viewer) || []).filter((f) => listed.has(f.accountRef)) : [];
    const follows = new Map();
    for (const f of [...shown, ...mine, ...back]) follows.set(f.accountRef + '|' + f.target, f);
    extra = { ref: query.ref, follows: [...follows.values()] };
  } else if (query.view === 'likers') {
    // Who liked one post (2026-12-09, the owner: 「誰が❤したかわからない」), newest first, with the post
    // and whom the viewer follows (the rows' follow buttons). 42GRAM's posts and 42Channel's alike.
    const list = [...(index.likes.byPost.get(query.id) || [])].sort((a, b) => newestFirst(a, b));
    const shown = take(list, query.limit);
    pick.addPost(query.id);
    extra = { likes: shown, follows: viewer ? index.following.get(viewer) || [] : [] };
  } else if (query.view === 'notifications') {
    const notes = viewer ? take(notificationsOf(index, viewer, query.bells, query.viewerName), query.limit) : [];
    const likes = [], follows = [];
    for (const note of notes) {
      if (note.post) pick.addPost(note.post, true);
      for (const id of note.above || []) pick.addPost(id, true);
      if (note.reply) pick.addPost(note.reply, true);
      if (note.type === 'like') likes.push(note.entry);
      if (note.type === 'recaw') pick.addRecaw(note.entry, true);
      if (note.type === 'follow') follows.push(note.entry);
    }
    extra = { likes, follows: [...follows, ...(viewer ? index.following.get(viewer) || [] : [])] };
  } else if (query.view === 'board') {
    const terms = fold(query.q || '').split(/\s+/).filter(Boolean);
    const list = terms.length ? index.topicList.filter((t) => terms.every((term) => fold(t.title).includes(term))) : index.topicList;
    const board = { topics: {}, numbers: {}, refs: {} };
    for (const topic of take(list, query.limit)) {
      addTopic(index, pick, board, topic, false);
      // The newest comment's words show under the title; its anchors are written as >>N.
      refsOf(index, pick, board, topic.last);
    }
    extra = { board };
  } else if (query.view === 'topic') {
    // A topic by its short id, or by any of its comments' (an anchor link opens its topic).
    const id = index.allShorts.get(query.topic);
    const at = id ? index.numbers.get(id) : null;
    const topic = at ? index.topics.get(at.topic) : null;
    const board = { topics: {}, numbers: {}, refs: {} };
    view.focus = topic ? topic.id : null;
    if (topic) {
      addTopic(index, pick, board, topic, true);
      for (const comment of topic.comments) refsOf(index, pick, board, comment);
      view.total = topic.comments.length;
    }
    extra = { board };
  }
  const snapshot = pick.answer(extra);
  snapshot.view = view;
  if (viewer) {
    const all = notificationsOf(index, viewer, query.bells, query.viewerName);
    const seen = query.seen;
    snapshot.notes = { unread: seen ? all.filter((n) => comparePosition(n.position, seen) > 0).length : all.length,
      newest: all[0]?.position || null };
  }
  if (query.senders || query.view === 'none') snapshot.senders = senderStats(index.snapshot.anchors);
  if (query.write) {
    const state = writeState(index, query.write);
    snapshot.write = true;
    snapshot.heads = state.heads;
    snapshot.anchors = state.anchors;
    const have = new Set(snapshot.posts.map((p) => lower(p.postId)));
    for (const post of state.posts) if (!have.has(lower(post.postId))) snapshot.posts.push({ ...post, context: true });
  }
  return snapshot;
}

/** A topic on the board: its post, its numbers and counts; with `whole`, every counted comment. */
function addTopic(index, pick, board, topic, whole) {
  board.topics[topic.id] = { count: topic.comments.length, overflow: topic.overflow, lastPosition: topic.lastPosition, lastAt: topic.lastAt };
  for (const id of whole ? topic.comments : [topic.id, topic.last]) {
    pick.addPost(id);
    board.numbers[id] = index.numbers.get(id);
  }
}
/** A comment's anchors and board links to other comments: their numbers (and their topic, when it is another). */
function refsOf(index, pick, board, id) {
  for (const short of boardShorts(index.posts.get(id)?.text)) {
    const target = index.allShorts.get(short);
    const at = target ? index.numbers.get(target) : null;
    if (!at) continue;
    board.refs[short] = { topic: at.topic, no: at.no };
    if (!board.topics[at.topic]) {
      const other = index.topics.get(at.topic);
      board.topics[at.topic] = { count: other.comments.length, overflow: other.overflow, lastPosition: other.lastPosition, lastAt: other.lastAt };
      pick.addPost(at.topic, true);
      board.numbers[at.topic] = { topic: at.topic, no: 1 };
    }
  }
}

/**
 * What a write is checked against, for the page's CAW NAMEs: their history (heads: how many
 * events, the last one, nothing unresolved), their last anchors, and the anchors of the events
 * asked about (a send waiting for its result) with the posts they made.
 */
export function writeState(index, { accounts, events = [] }) {
  const anchors = new Map();
  const heads = {};
  for (const ref of accounts) {
    const list = index.anchorsOf.get(ref) || [];
    for (const a of list.slice(-WRITE_ANCHORS)) anchors.set(lower(a.eventCommitment), a);
    heads[ref] = index.heads.get(ref) || { events: 0, last: null, unresolved: false, valid: 0, lastValid: null, validInOrder: true };
  }
  const posts = [];
  for (const id of events) {
    const a = index.byCommitment.get(id);
    if (a) anchors.set(id, a);
    if (index.posts.has(id)) posts.push({ ...index.posts.get(id), position: index.positionOf(id) });
  }
  const ordered = [...anchors.values()].sort((a, b) => comparePosition(a.position, b.position));
  const slim = ({ envelopeHex, bodyCID, envelopeCID, blockHash, ...rest }) => rest;
  return { heads, anchors: ordered.map(slim), posts };
}
