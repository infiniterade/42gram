// SPDX-License-Identifier: AGPL-3.0-or-later
// CAWGRAM: what the screen shows, worked out from the two readers.
//   ID  — a 42GRAM Indexer's idgram-state: the 42 Chain Testnet now (421018001), the
//         42 Chain itself (421018) from production day. Which one is set in the page's
//         HTML (data-id-chain). 42Channel's topics and comments (CAWDBP space "42gram.bbs")
//         are shown too since 2026-12-12, marked (item.board).
//   QL1 — CAWGRAM's QL1 reader (indexer/ql1/worker): /api/ql1/feed and friends
// Both become the same item shape, so one timeline can hold both:
//   { chain: 'ID' | 'QL1', key, kind: 'post' | 'reply' | 'quote' | 'recaw', time (unix seconds),
//     seq (order within a second), author: { chain, id, name }, text, parentKey, counts, tx, media,
//     edited, target (a recaw's post) }
// Pure: no DOM, no fetch. Words go through T (i18n/index.mjs: Japanese outside a page).
import { T } from './i18n/index.mjs';
import { BBS_SPACE, parseTopicText } from './bbs-data.mjs';
import { shortPostId } from './short-id.mjs';
import { summarizeSocial } from './social.mjs';
import { matchesSearch, searchTerms } from './search.mjs';

export const EXPLORERS = Object.freeze({ ID: 'https://scan.infinitedrive.xyz', QL1: 'https://scan.qom.network' });
// QL1's CawName (the name NFT) and the community app CAWGRAM links to (CAW SocialFi, QL1).
export const QL1_NAMES = '0x864f08af11f6dc2c0de42562e4664d4f033d393f';
export const SOCIALFI = 'https://ql1-infinite42-guppy-histoire.github.io/caw-social-ql1/';
// The first QL1 app gave every post this cawId (keccak256 of nothing): such a post cannot be linked by it.
const SHARED_CAW_ID = '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470';
const CAW_ID = /^0x[0-9a-f]{64}$/;

/** A QL1 post on CAW SocialFi (its ?post=<cawId> page), or null when its cawId does not tell it apart. */
export function socialFiPostUrl(cawId, language = 'ja') {
  const id = lower(cawId ?? '');
  if (!CAW_ID.test(id) || id === SHARED_CAW_ID) return null;
  return SOCIALFI + (language === 'en' ? 'en' : 'ja') + '.html?post=' + id;
}
/** A 42 post on 42GRAM (#/post/<postId> on the network's site). */
export const gramPostUrl = (site, postId) => (CAW_ID.test(lower(postId ?? '')) ? site + '#/post/' + lower(postId) : null);

/** A name NFT on the explorer (Blockscout: /token/<contract>/instance/<id>): 42 from its accountRef, QL1's CawName by id. */
export function nftUrl(author, idExplorer) {
  if (author?.chain === 'ID') {
    const parts = String(author.ref ?? '').split(':');
    if (parts.length === 5 && /^0x[0-9a-f]{40}$/i.test(parts[3]) && /^\d{1,78}$/.test(parts[4])) return idExplorer + '/token/' + parts[3] + '/instance/' + parts[4];
    return null;
  }
  if (author?.chain === 'QL1' && /^\d{1,16}$/.test(String(author.id ?? ''))) return EXPLORERS.QL1 + '/token/' + QL1_NAMES + '/instance/' + author.id;
  return null;
}
/**
 * The 42 networks the ID side may read (2026-12-12: the testnet's 42GRAM is shown until
 * production). label: what the screen calls it; tab: the home tab and the network chip;
 * badge: the chip on each card; explorer: 記録; site: where to write (42GRAM).
 */
export const ID_NETWORKS = Object.freeze({
  421018: Object.freeze({ chainId: 421018, testnet: false, label: '42 Chain', tab: '42', badge: '42Chain',
    explorer: 'https://scan.infinitedrive.xyz', site: 'https://42g.pages.dev/' }),
  421018001: Object.freeze({ chainId: 421018001, testnet: true, label: '42 Chain Testnet', tab: '42 Testnet', badge: '42Testnet',
    explorer: 'https://testnet-scan.infinitedrive.xyz', site: 'https://42g-testnet.pages.dev/' })
});
/** The page's data-id-chain ("421018001") as one of ID_NETWORKS; anything else is refused. */
export function idNetwork(value) {
  const found = Object.hasOwn(ID_NETWORKS, String(value)) ? ID_NETWORKS[String(value)] : null;
  if (!found) throw new Error('ID_NETWORK_UNKNOWN');
  return found;
}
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
 * Each post's place: the CAWDBP space of the post its reply chain starts from (as
 * bbs-data.mjs spacesOf and the Indexer's page-views.mjs read it), and that first post.
 * 42GRAM's own posts have none; 42Channel's are in "42gram.bbs". Post id (lowercase) ->
 * { space or null, root: the id its chain starts from }.
 */
function placesOf(posts) {
  const byId = new Map(posts.map((p) => [lower(p.postId), p]));
  const place = new Map();
  for (const id of byId.keys()) {
    const trail = [];
    let at = byId.get(id), found = { space: null, root: null };
    for (let step = 0; at && step < 4096; step++) {
      const here = lower(at.postId);
      if (place.has(here)) { found = place.get(here); break; }
      trail.push(here);
      if (!at.replyTo) { found = { space: typeof at.space === 'string' && at.space ? at.space : null, root: here }; break; }
      at = byId.get(lower(at.replyTo)) || null;
    }
    for (const here of trail) place.set(here, found);
  }
  return place;
}
/** A 42Channel post's page on the board (<site>bbs/#/t/<short> for a topic, #/r/<short> for a comment). */
export function boardUrl(site, item) {
  if (!item?.board || !/^0x[0-9a-f]{64}$/.test(item.id ?? '')) return null;
  return new URL('bbs/', site).href + (item.board.kind === 'topic' ? '#/t/' : '#/r/') + shortPostId(item.id);
}

/**
 * The ID side from idgram-state. Throws when the answer is not the expected network's
 * (another chain, another shape), so nothing unchecked reaches the screen. 42Channel's
 * topics and comments are shown with the rest (2026-12-12), each with item.board:
 * { kind: 'topic' | 'comment', topicKey, title, deleted } (and item.place for another space).
 * A topic deleted by the one who started it: deleted true and no title, on the topic and on its
 * comments, as its other words (2026-12-12, the owner): the title is the topic's first line.
 * The topic shows it with the rest when 「内容を表示」 is pressed.
 * CAWGRAM shows the CAWDBP record (2026-12-12): a post deleted on 42GRAM stays, marked
 * deleted (its words shown only when asked); counts and search take live posts only.
 */
export function idModel(state, { chainId = 421018 } = {}) {
  const network = idNetwork(chainId);
  if (state?.mode !== 'MAINNET_READ_ONLY' || state.profile?.chainId !== network.chainId || !Array.isArray(state.snapshot?.posts)) {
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
  const valid = snap.posts.filter((p) => p && typeof p.postId === 'string');
  const places = placesOf(valid);
  const shown = valid;
  const live = shown.filter((p) => !p.deleted);
  const byId = new Map(shown.map((p) => [lower(p.postId), p]));
  const replies = new Map();
  for (const p of live) if (p.replyTo && byId.has(lower(p.replyTo))) replies.set(lower(p.replyTo), (replies.get(lower(p.replyTo)) || 0) + 1);
  const seqOf = (pos) => (Array.isArray(pos) ? pos[0] * 1e6 + pos[1] * 1000 + Math.min(999, pos[2]) : 0);
  // Block -> time, from the posts (each carries its block's time), for a ReCAW without its own.
  const marks = shown.map((p) => [Number(p.blockNumber), Number(p.anchoredAt)]).filter(([b, t]) => b > 0 && isTime(t)).sort((x, y) => x[0] - y[0]);
  const estimate = (block) => {
    if (!marks.length) return null;
    let lo = marks[0], hi = marks.at(-1);
    for (const m of marks) { if (m[0] <= block) lo = m; if (m[0] >= block) { hi = m; break; } }
    if (hi[0] === lo[0]) return lo[1];
    return Math.round(lo[1] + ((block - lo[0]) * (hi[1] - lo[1])) / (hi[0] - lo[0]));
  };
  // 42Channel: a topic is the first post of a chain in its space; the rest of the chain are its comments.
  const boardOf = (id) => {
    const where = places.get(id);
    if (!where?.space) return { board: null, place: null };
    if (where.space !== BBS_SPACE) return { board: null, place: where.space };
    const topic = byId.get(where.root);
    const deleted = Boolean(topic?.deleted);
    return { board: { kind: where.root === id ? 'topic' : 'comment', topicKey: 'ID:' + where.root,
      title: topic && !deleted ? parseTopicText(topic.text).title : null, deleted }, place: BBS_SPACE };
  };
  const postItem = (p) => {
    const id = lower(p.postId);
    const anchor = created.get(id);
    return {
      ...boardOf(id),
      chain: 'ID', key: 'ID:' + id, id, kind: p.replyTo ? 'reply' : 'post', time: Number(p.anchoredAt),
      seq: seqOf(anchor?.position), author: author(p.accountRef), text: String(p.text ?? ''),
      parentKey: p.replyTo ? 'ID:' + lower(p.replyTo) : null,
      counts: { likes: social.likes(id), recaws: social.recaws(id), replies: replies.get(id) || 0 },
      tx: anchor?.txHash || null, media: Array.isArray(p.media) ? p.media.length : 0, edited: Boolean(p.editedAt),
      editedAt: isTime(Number(p.editedAt)) ? Number(p.editedAt) : null, deleted: Boolean(p.deleted)
    };
  };
  const posts = shown.map(postItem).filter((x) => isTime(x.time));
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
  const newest = (list) => [...list].sort((a, b) => seqOf(b.position) - seqOf(a.position));
  return {
    items: sortItems([...posts, ...recaws]),
    post: (key) => postByKey.get(key) || null,
    repliesOf: (key) => sortItems(posts.filter((x) => x.parentKey === key)).reverse(),
    nameInfo(name) {
      const ref = refByName.get(name);
      if (!ref) return null;
      return { chain: 'ID', name, id: tokenOf(ref), ref, followers: social.followerCount(ref), following: social.followingCount(ref),
        posts: posts.filter((x) => x.author.ref === ref && !x.deleted).length };
    },
    byAuthor: (name) => sortItems([...posts, ...recaws].filter((x) => x.author.name === name)),
    /** フォロー中 ('following') or フォロワー ('followers') of an account, newest first (2026-12-12). */
    followsOf(ref, list = 'following') {
      const rows = (snap.follows || []).filter((f) => f && (list === 'followers' ? f.target === ref : f.accountRef === ref));
      return newest(rows).map((f) => author(list === 'followers' ? f.accountRef : f.target));
    },
    /** Who liked ('like') or ReCAWed ('recaw') a post, newest first. */
    actorsOf(postId, kind = 'like') {
      const rows = ((kind === 'recaw' ? snap.recaws : snap.likes) || []).filter((x) => x && lower(x.postId) === lower(postId));
      return newest(rows).map((x) => author(x.accountRef));
    },
    search(query) {
      const terms = searchTerms(query);
      // The name only, not the chain after it: a search for "2" must not find every "@…@42Chain".
      // Deleted posts are not searched: their words are shown only on the post, when asked.
      return sortItems(posts.filter((x) => !x.deleted && matchesSearch(terms, x.text, x.author?.name ? '@' + x.author.name : '')));
    },
    asOfBlock: Number(snap.asOfBlockNumber) || null,
    network
  };
}

// ---- The icons: each name's CAW NAME NFT picture (2026-12-12) ----
// The readers give each card's picture as an inline SVG or PNG (data: URI), shown with <img>
// (an SVG there runs no script; the page's CSP allows data: images and nothing else outside).
const CARD_IMAGE = /^data:image\/(?:svg\+xml|png);base64,[A-Za-z0-9+/]+={0,2}$/;
export const MAX_CARD_IMAGE = 64_000;
export const CARDS_PER_REQUEST = 50;
const ID_REF = /^cawdbp:eip155:\d{1,20}:0x[0-9a-f]{40}:\d{1,78}$/;

/** Which card an author's icon is: "ID:<accountRef>" / "QL1:<id>"; null when there is none to ask for. */
export function cardKey(author) {
  if (author?.chain === 'ID' && typeof author.ref === 'string' && ID_REF.test(author.ref)) return 'ID:' + author.ref;
  if (author?.chain === 'QL1' && Number.isSafeInteger(author.id) && author.id > 0) return 'QL1:' + author.id;
  return null;
}

/** The reads for these card keys: [{ chain, values }] with at most CARDS_PER_REQUEST values each. */
export function cardRequests(keys) {
  const by = { ID: [], QL1: [] };
  for (const key of new Set(keys)) {
    const cut = String(key).indexOf(':');
    const chain = String(key).slice(0, cut), value = String(key).slice(cut + 1);
    if (by[chain] && cardKey(chain === 'QL1' ? { chain, id: Number(value) } : { chain, ref: value }) === key) by[chain].push(value);
  }
  const out = [];
  for (const chain of ['ID', 'QL1']) {
    for (let i = 0; i < by[chain].length; i += CARDS_PER_REQUEST) out.push({ chain, values: by[chain].slice(i, i + CARDS_PER_REQUEST) });
  }
  return out;
}

/** A reader's answer to one card request: Map key -> picture for the asked ones whose picture is usable. */
export function acceptCards(request, body) {
  const out = new Map();
  const cards = body?.cards && typeof body.cards === 'object' ? body.cards : {};
  for (const value of request.values) {
    const image = Object.hasOwn(cards, value) ? cards[value] : null;
    if (typeof image === 'string' && image.length <= MAX_CARD_IMAGE && CARD_IMAGE.test(image)) out.set(request.chain + ':' + value, image);
  }
  return out;
}

/**
 * The asked cards a reader could not read now (its answer's `pending`: the node was slow or
 * down): their keys, to be asked for again later rather than taken as "no picture" (audit, 2026-12-12).
 */
export function pendingCards(request, body) {
  const pending = new Set((Array.isArray(body?.pending) ? body.pending : []).map(String));
  return request.values.filter((value) => pending.has(String(value))).map((value) => request.chain + ':' + value);
}

/**
 * The 42 Indexer's post-history answer (the versions of a post's words and its deletion,
 * read back from the chain): { deleted, deletion: { time, tx } | null, versions: [{ kind,
 * text (null: not readable), media, time, tx }] }, oldest first. Throws when it is not one.
 */
export function historyModel(body, postId) {
  if (!body || typeof body !== 'object' || lower(body.postId) !== lower(postId) || !Array.isArray(body.versions) || !body.versions.length) {
    throw new Error('HISTORY_INVALID');
  }
  const tx = (v) => (/^0x[0-9a-fA-F]{64}$/.test(v || '') ? v : null);
  const time = (v) => (isTime(Number(v)) ? Number(v) : null);
  const versions = body.versions.map((v) => ({
    kind: v?.kind === 'post.update' ? 'post.update' : 'post.create',
    text: typeof v?.text === 'string' ? v.text : null,
    media: Number.isSafeInteger(v?.media) && v.media > 0 ? v.media : 0,
    time: time(v?.anchoredAt), tx: tx(v?.txHash)
  }));
  const deletion = body.deletion && typeof body.deletion === 'object' ? { time: time(body.deletion.anchoredAt), tx: tx(body.deletion.txHash) } : null;
  return { deleted: Boolean(body.deleted), deletion, versions };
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
    tx: /^0x[0-9a-f]{64}$/.test(x.tx) ? x.tx : null, media: 0, edited: false,
    cawId: CAW_ID.test(lower(x.cawId ?? '')) ? lower(x.cawId) : null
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

/** QL1 reader accounts ({ id, name }) as authors; anything malformed is left out. */
export function ql1Accounts(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((x) => x && Number.isSafeInteger(x.id) && x.id > 0)
    .map((x) => ({ chain: 'QL1', id: x.id, name: typeof x.name === 'string' && NAME.test(x.name) ? x.name : null }));
}

/**
 * A post's bookmark entry: "ID@<chainId>:<postId>" for a 42 post (its network kept, so a testnet
 * bookmark is still told apart once CAWGRAM shows production; audit, 2026-12-12), "QL1:<seq>" for QL1.
 */
export function bookmarkId(post, idChainId) {
  if (post?.chain === 'ID' && CAW_ID.test(lower(post.id ?? '')) && Object.hasOwn(ID_NETWORKS, String(idChainId))) return 'ID@' + idChainId + ':' + lower(post.id);
  if (post?.chain === 'QL1' && /^QL1:\d{1,16}$/.test(post.key ?? '')) return post.key;
  return null;
}
/** A bookmark entry as { chain, id } (and chainId, one of ID_NETWORKS, for 42), or null. */
export function bookmarkKey(key) {
  const id = /^ID@(\d{1,12}):(0x[0-9a-f]{64})$/.exec(String(key));
  if (id) return Object.hasOwn(ID_NETWORKS, id[1]) ? { chain: 'ID', chainId: Number(id[1]), id: id[2] } : null;
  const ql1 = /^QL1:(\d{1,16})$/.exec(String(key));
  return ql1 ? { chain: 'QL1', id: ql1[1] } : null;
}
/**
 * The address of a post to share (2026-12-12 audit): a 42 post with its network
 * ("#/post/ID/<postId>?net=<chainId>"), so a link shared while CAWGRAM shows the testnet still says
 * so once it shows production; a QL1 post by its seq ("#/post/QL1/<seq>"). Null for anything else.
 */
export function sharedPostHash(post, idChainId) {
  if (post?.chain === 'ID' && CAW_ID.test(lower(post.id ?? '')) && Object.hasOwn(ID_NETWORKS, String(idChainId))) {
    return '#/post/ID/' + lower(post.id) + '?net=' + idChainId;
  }
  if (post?.chain === 'QL1' && Number.isSafeInteger(post.seq) && post.seq >= 0) return '#/post/QL1/' + post.seq;
  return null;
}
/** A shared address's ?net= as one of ID_NETWORKS' chain ids, or null (none, or not one of them). */
export function sharedNetwork(value) {
  return typeof value === 'string' && /^\d{1,12}$/.test(value) && Object.hasOwn(ID_NETWORKS, value) ? Number(value) : null;
}

/**
 * A bookmark kept before the network was written ("ID:<postId>"): all of those are the 42 Chain
 * Testnet's (CAWGRAM showed only it when bookmarks began, 2026-12-12). The entry it becomes, or null.
 */
export function upgradeBookmark(key) {
  const old = /^ID:(0x[0-9a-f]{64})$/.exec(String(key));
  return old ? 'ID@421018001:' + old[1] : null;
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

/** Text as plain parts and web addresses as links; nothing is ever read as HTML. */
export function linkParts(text) {
  const out = [];
  // An address with http(s)://, or one written without it as a host and a path (2026-12-13, the owner:
  // 42GRAM's quote links are "42g-testnet.pages.dev/#/q/<short id>"). Without a scheme it needs a
  // dotted host ending in letters and a "/", not inside a word or an e-mail address, so "v1.2" or
  // "a.b" stay text; it opens as https:// and is shown as written ({ url, shown }).
  // The characters of an address are ASCII, as in 42GRAM (post-links.mjs): it ends at a space, a quote
  // or Japanese text ("cawgram.pages.dev/です" links cawgram.pages.dev/).
  const re = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&*+,;=%()]+|(?<![A-Za-z0-9@._\/-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(?::\d{1,5})?\/[A-Za-z0-9\-._~:/?#[\]@!$&*+,;=%()]*/g;
  let last = 0, m;
  const s = String(text ?? '');
  while ((m = re.exec(s))) {
    const written = m[0].replace(/[.,!?;:)\]、。！？]+$/u, '');
    const bare = !/^https?:\/\//i.test(written);
    const url = bare ? 'https://' + written : written;
    let ok = false;
    try { const u = new URL(url); ok = (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password; } catch { ok = false; }
    if (!ok) continue;
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    out.push(bare ? { url, shown: written } : { url });
    last = m.index + written.length;
    re.lastIndex = last;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/**
 * 「たった今」「5分前」「3時間前」, then the date in the chosen time zone (設定 → タイムゾーン):
 * 「11月14日」, with the year when it is not this year there 「2025年5月1日」 (English: "Nov 14",
 * "May 1, 2025"). The words follow 表示言語 (T); `locale` writes the date.
 */
export function relativeTime(seconds, now = Date.now(), { timeZone = 'Asia/Tokyo', locale = 'ja-JP' } = {}) {
  const diff = Math.max(0, Math.floor(now / 1000) - seconds);
  if (diff < 60) return T('たった今');
  if (diff < 3600) return T('{n}分前', { n: Math.floor(diff / 60) });
  if (diff < 86400) return T('{n}時間前', { n: Math.floor(diff / 3600) });
  const at = new Date(seconds * 1000);
  const yearOf = (date) => new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric' }).format(date);
  const options = { timeZone, month: /^ja\b/.test(locale) ? 'long' : 'short', day: 'numeric' };
  if (yearOf(at) !== yearOf(new Date(now))) options.year = 'numeric';
  return new Intl.DateTimeFormat(locale, options).format(at);
}
