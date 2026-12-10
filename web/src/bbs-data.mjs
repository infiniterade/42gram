// SPDX-License-Identifier: AGPL-3.0-or-later
// 42Channel (42GRAM BBS until 2026-12-01): a 2ch-style board read out of a CAWDBP (42GRAM)
// snapshot. On the chain: posts with space "42gram.bbs" (docs/CAWDBP-EXTENSIONS.md), and
// 👎 (post.bad / post.unbad); see docs/BBS.md.
//
//   Topic    a post with no replyTo and space "42gram.bbs" (BBS_SPACE). Its first line is
//            the title; the lines after it are its text. (Until 2026-12-01 a topic was told
//            by its last line, "<host>/bbs/": words in the text, which other screens could not
//            know, and which moved with the site's address. That is not read any more.)
//   Comment  the topic post itself is comment 1 (as on 2ch: >>1 is whoever
//            started it; decided 2026-11-30). The replies to the topic
//            (replyTo = the topic) are 2, 3, 4 … in chain order (the position of
//            its create event). A reply to a comment (made on another screen)
//            also counts, with an anchor to that comment. Only 1 … 1000 are
//            shown (999 replies). A deleted comment keeps its number.
//   1001     not on the chain: every BBS screen shows the same closing note
//            after comment 1000 (closingNote), so no bot account has to sign.
//   Anchor   ">>3" in the post box becomes ">>" and the post's short id in the
//            recorded text (">>QxUuzHreFFB", 13 characters: the 11-character
//            short id of 引用 ReCAW links), so one comment may anchor several.
//            The board shows it as >>3 (decided 2026-11-30: shorter than a URL).
//   Order    the topic with the newest counted comment comes first (age).
//   Heat     the more ❤, the larger, bolder and redder a comment (heatTier).
// Pure functions only (no ethers), so the demo page and tests can load it.
import { SHORT_ID_PATTERN, shortPostId } from './short-id.mjs';
import { createdPositions } from './social.mjs';
// Words for the screen in the language chosen on 42GRAM (i18n/index.mjs). This module is
// also loaded by 42GRAM itself, so every text given to T() here has English in i18n/en.mjs.
import { T } from './i18n/index.mjs';

export const TEXT_LIMIT = 420;
export const TEXT_BYTES = 2048;
export const COMMENT_LIMIT = 1000;
export const CLOSING_NO = COMMENT_LIMIT + 1;
export const TITLE_LIMIT = 60;
export const BBS_PATH = '/bbs/';
/**
 * The board's place (CAWDBP space, docs/CAWDBP-EXTENSIONS.md): written on its topics and
 * comments. A fixed name, kept when the board's name or address changes.
 */
export const BBS_SPACE = '42gram.bbs';
/** ❤ counts from which a comment reaches heat 1, 2, 3, 4, 5. */
export const HEAT_STEPS = Object.freeze([1, 3, 5, 10, 20]);

const lower = (value) => String(value ?? '').toLowerCase();
const comparePosition = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
// ---- The board's address (links to topics and comments) ----
// Only this site's own address, and the ones it had before (site-config.mjs formerHosts), so a
// post cannot make the board or 42GRAM link somewhere else.
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The board's hosts: lower case, no scheme, no slash; duplicates and anything that is not a host left out. */
export function boardHosts(hosts) {
  const list = (Array.isArray(hosts) ? hosts : [hosts]).map((h) => cleanHost(h).toLowerCase());
  return [...new Set(list.filter((h) => /^[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?$/.test(h)))];
}
/** A site's board addresses (site-config.mjs): its host now, and the ones it had before. */
export const siteBoardHosts = (site) => boardHosts([site?.host, ...(Array.isArray(site?.formerHosts) ? site.formerHosts : [])]);
const patterns = new Map();
function patternsFor(hosts) {
  const list = boardHosts(hosts);
  const key = list.join(' ');
  if (!patterns.has(key)) {
    // No host: nothing is a board link (42GRAM pages that have no board).
    const host = list.length ? '(?:' + list.map(escapeRegExp).join('|') + ')' : '(?!)';
    // A board link in text: "<host>/bbs/#/r/<short>" (a comment) or "#/t/<short>" (a topic),
    // with or without https:// (as 「42GRAM に投稿する」 writes it). Not glued to a host-like
    // character before it, nor to a base58 one after it.
    const link = '(?<![A-Za-z0-9.\\-/:])(?:https?:\\/\\/)?' + host + '\\/bbs\\/#\\/(r|t)\\/(' + SHORT_ID_PATTERN + ')(?![0-9A-Za-z])';
    patterns.set(key, {
      link,
      // What the board reads in recorded text: an anchor ">>" + short id (a comment or a topic), or a board link.
      ref: '(?:>>(' + SHORT_ID_PATTERN + ')(?![0-9A-Za-z])|' + link + ')'
    });
  }
  return patterns.get(key);
}
const linkPattern = (hosts) => new RegExp(patternsFor(hosts).link, 'g');
const refPattern = (hosts) => new RegExp(patternsFor(hosts).ref, 'g');
// ">>" + a short id already in the post box (pasted): kept as it is.
const RECORDED_ANCHOR = new RegExp('^>>' + SHORT_ID_PATTERN + '(?![0-9A-Za-z])');
// ">>3", "＞＞3", "≫3" (full-width digits too) in the post box; and a range ">>2-6" (2026-12-02, as on
// 2ch: comments 2 to 6), also "＞＞２－６", ">>2〜6" and ">>2->>6". Spaces around the dash, but not
// a line break (audit 2026-12-02: ">>3" and a next line "- 5個買った" are not a range).
const ANCHOR_INPUT = /(?:>>|＞＞|≫)([0-9０-９]{1,4})(?:[^\S\r\n\u2028\u2029]*[-－‐−〜～][^\S\r\n\u2028\u2029]*((?:>>|＞＞|≫)?)([0-9０-９]{1,4}))?/dg;
const SINGLE_ANCHOR_INPUT = /^(?:>>|＞＞|≫)[0-9０-９]{1,4}/;
const halfDigits = (s) => s.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));

/** How many characters the chain counts (Unicode scalars). */
export const textLength = (text) => [...String(text ?? '')].length;
const byteLength = (text) => new TextEncoder().encode(String(text ?? '')).length;
const cleanHost = (host) => String(host ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, '');

/** The board's address: "<host>/bbs/". */
export const boardAddress = (host) => cleanHost(host) + BBS_PATH;
/** A link to a comment (in 「42GRAM に投稿する」). */
export const commentLink = (postId, host) => boardAddress(host) + '#/r/' + shortPostId(postId);
/** A link to a topic (in 「42GRAM に投稿する」). */
export const topicLink = (postId, host) => boardAddress(host) + '#/t/' + shortPostId(postId);
/** An anchor as recorded: ">>" and the short id of the comment (or topic) it points at. */
export const anchorText = (postId) => '>>' + shortPostId(postId);
/** Characters an anchor takes in the recorded text. */
export const ANCHOR_LENGTH = 13;

/**
 * { title, body } of a topic post's text: its first line (blank lines before it aside) is the
 * title, the rest its text. A topic written on another screen may have no words (photos
 * only): it is shown as untitled.
 */
export function parseTopicText(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  const title = (lines[0] || '').trim() || T('（タイトルなし）');
  const body = lines.slice(1).join('\n').replace(/^\s*\n|\s+$/gu, '');
  return { title, body };
}

/**
 * { title, body } of a post that is a topic (a post of the board's place with no replyTo),
 * or null. Its place is set when it is written and no edit changes it, so an old post cannot
 * be edited into a topic (the audit's item 3 of 2026-11-30 no longer arises).
 */
export const topicOf = (post) => (post && !post.replyTo && post.space === BBS_SPACE ? parseTopicText(post.text) : null);

/** Why a title cannot be used ('' when it can). */
export function titleProblem(title) {
  const value = String(title ?? '').trim();
  if (!value) return T('タイトルを入れてください。');
  if (/[\r\n]/.test(value)) return T('タイトルは1行にしてください。');
  if (textLength(value) > TITLE_LIMIT) return T('タイトルは{n}文字以内にしてください。', { n: TITLE_LIMIT });
  return '';
}

function checkText(text) {
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text)) throw new Error(T('使えない制御文字があります。'));
  if (textLength(text) > TEXT_LIMIT) throw new Error(T('記録する本文が{limit}文字を超えます（いま {n} 文字）。', { limit: TEXT_LIMIT, n: textLength(text) }));
  if (byteLength(text) > TEXT_BYTES) throw new Error(T('記録する本文が{limit}バイトを超えます。', { limit: TEXT_BYTES }));
  return text;
}

/** The whole text of a new topic post: the title, and its text on the next lines. */
export function topicText({ title, body = '' }) {
  const problem = titleProblem(title);
  if (problem) throw new Error(problem);
  const rest = String(body ?? '').replace(/\r\n?/g, '\n').replace(/^\s*\n|\s+$/gu, '');
  return checkText(String(title).trim() + (rest ? '\n' + rest : ''));
}

/**
 * Why a new topic cannot be started here ('' when it can): a title, and words in its first post
 * (2026-12-06, the owner: without them comment 1 showed the title again). Topics written on
 * other screens may still have none; they are shown as before (comment 1 shows the title).
 */
export function topicProblem({ title, body = '' }) {
  const problem = titleProblem(title);
  if (problem) return problem;
  if (!String(body ?? '').trim()) return T('本文を入れてください。');
  try { topicText({ title, body }); } catch (error) { return error.message; }
  return '';
}

/** Characters left for a topic's text, with the title and its line break in the 420. */
export const topicRoom = (title) => TEXT_LIMIT - textLength(String(title ?? '').trim()) - 1;

/** "スレ Part2" → "スレ Part3"; anything else gets " Part2". Kept within the title limit. */
export function nextPartTitle(title) {
  const value = String(title ?? '').trim();
  const match = /^(.*?)(\s*)(Part|part|PART|パート|その)\s*([0-9０-９]+)\s*$/u.exec(value);
  let base, tail;
  if (match) {
    base = match[1];
    tail = match[2] + match[3] + (Number(halfDigits(match[4])) + 1);
  } else {
    base = value;
    tail = ' Part2';
  }
  const room = TITLE_LIMIT - textLength(tail);
  if (textLength(base) > room) base = [...base].slice(0, Math.max(0, room - 1)).join('') + '…';
  return (base + tail).trim();
}

/** The new-topic form filled in for the continuation of a closed topic. */
export const continuationDraft = (topic) => ({
  title: nextPartTitle(topic.title),
  body: T('前のトピック：') + anchorText(topic.postId)
});

/** ❤ count → 0 (none) … 5 (most): the size, weight and colour step of a comment. */
export function heatTier(likes) {
  const n = Number(likes) || 0;
  return HEAT_STEPS.filter((step) => n >= step).length;
}

/**
 * ❤ and 👎 of a snapshot. `bads` is false when the Indexer is older than 👎
 * (its snapshot has no bads list): the screen then offers ❤ only.
 */
export function summarizeVotes(snapshot, self = null) {
  const count = (list) => {
    const map = new Map(), mine = new Set();
    for (const entry of list || []) {
      const id = lower(entry.postId);
      map.set(id, (map.get(id) || 0) + 1);
      if (self && entry.accountRef === self) mine.add(id);
    }
    return { map, mine };
  };
  const likes = count(snapshot?.likes), bads = count(snapshot?.bads);
  // A view's counts (the Indexer counted everything; its lists are the viewer's own votes).
  const counted = (id, field, map) => {
    const given = snapshot?.counts?.posts?.[lower(id)]?.[field];
    return Number.isSafeInteger(given) ? given : map.get(lower(id)) || 0;
  };
  return {
    bads: Array.isArray(snapshot?.bads),
    likeCount: (id) => counted(id, 'likes', likes.map),
    badCount: (id) => counted(id, 'bads', bads.map),
    liked: (id) => likes.mine.has(lower(id)),
    badded: (id) => bads.mine.has(lower(id))
  };
}

/**
 * The board of a snapshot:
 *   topics            live topics, newest activity first (age)
 *   topic(short)      a topic by its short id (deleted ones too), or null
 *   resolve(short)    { topic, no } for a comment (no 1 is the topic post itself), or null
 *   locate(postId)    the same, by post id
 * topic.comments[0] is comment 1, the topic post (head: true); comments[n - 1] is comment n.
 */
export function buildBoard(snapshot, { hosts = [] } = {}) {
  const posts = snapshot?.posts || [];
  // A view of the board (idgram-view board / topic, indexer/src/page-views.mjs): only some topics,
  // and of a topic in the list only its post and its newest comment. The Indexer, which read
  // everything, gives their numbers, counts and the anchors' targets (snapshot.board).
  const hint = snapshot?.board && typeof snapshot.board === 'object' ? snapshot.board : null;
  const created = createdPositions(snapshot);
  const positionOf = (post) => created(post) || [Number(post.blockNumber) || 0, 0, 0];
  const byId = new Map(posts.map((post) => [lower(post.postId), post]));
  // The post a reply chain starts from (memoised; ids are commitments of earlier
  // posts, so there is no loop, but the walk is bounded anyway).
  const rootCache = new Map();
  const rootOf = (post) => {
    const trail = [];
    let at = post;
    for (let step = 0; at && at.replyTo && step < 4096; step++) {
      const id = lower(at.postId);
      if (rootCache.has(id)) { at = rootCache.get(id); break; }
      trail.push(id);
      at = byId.get(lower(at.replyTo)) || null;
    }
    const root = at && !at.replyTo ? at : null;
    for (const id of trail) rootCache.set(id, root);
    return root;
  };
  const topics = new Map();
  for (const post of posts) {
    const parsed = topicOf(post);
    if (!parsed) continue;
    let short;
    try { short = shortPostId(post.postId); } catch { continue; }
    topics.set(lower(post.postId), {
      postId: post.postId, short, title: parsed.title, body: parsed.body, post,
      accountRef: post.accountRef, position: positionOf(post), deleted: Boolean(post.deleted),
      comments: [], overflow: 0,
      // Only there because a comment points at it (a view): not one of the list's topics.
      ...(post.context ? { context: true } : {})
    });
  }
  const gathered = new Map();
  for (const post of posts) {
    if (!post.replyTo) continue;
    // A view has a topic's newest comment without the comments between: the Indexer says whose it is.
    const hinted = hint?.numbers?.[lower(post.postId)];
    const root = hinted ? null : rootOf(post);
    const topic = hinted ? topics.get(lower(hinted.topic)) : root && topics.get(lower(root.postId));
    if (!topic) continue;
    if (!gathered.has(topic)) gathered.set(topic, []);
    gathered.get(topic).push(post);
  }
  const located = new Map();
  for (const topic of topics.values()) {
    const replies = (gathered.get(topic) || []).map((post) => ({ post, position: positionOf(post) }))
      .sort((a, b) => comparePosition(a.position, b.position) || lower(a.post.postId).localeCompare(lower(b.post.postId)));
    const counted = replies.slice(0, COMMENT_LIMIT - 1);
    topic.overflow = replies.length - counted.length;
    const entry = ({ post, position }, no) => ({
      no, post, postId: post.postId, short: shortPostId(post.postId), accountRef: post.accountRef,
      position, deleted: Boolean(post.deleted), edited: Boolean(post.editedAt), parentNo: 0, head: no === 1
    });
    const numberOf = (reply, i) => {
      const given = hint?.numbers?.[lower(reply.post.postId)]?.no;
      return Number.isSafeInteger(given) ? given : i + 2;
    };
    topic.comments = [entry({ post: topic.post, position: topic.position }, 1), ...counted.map((reply, i) => entry(reply, numberOf(reply, i)))];
    for (const comment of topic.comments) located.set(lower(comment.postId), { topic, no: comment.no });
    // A reply to a comment of this topic (another screen's 返信) shows as an anchor to it.
    for (const comment of topic.comments) {
      if (comment.head) continue;
      const parent = lower(comment.post.replyTo);
      if (parent === lower(topic.postId)) continue;
      const at = located.get(parent);
      if (at && at.topic === topic && at.no) comment.parentNo = at.no;
    }
    const last = topic.comments.at(-1);
    const stats = hint?.topics?.[lower(topic.postId)];
    topic.count = Number.isSafeInteger(stats?.count) ? stats.count : topic.comments.length;
    if (Number.isSafeInteger(stats?.overflow)) topic.overflow = stats.overflow;
    // A topic of a view's list has only some of its comments (the first and the newest).
    if (topic.comments.length < topic.count) topic.partial = true;
    topic.closed = topic.count >= COMMENT_LIMIT;
    topic.lastPosition = Array.isArray(stats?.lastPosition) ? stats.lastPosition : last ? last.position : topic.position;
    topic.lastAt = stats && stats.lastAt !== undefined ? String(stats.lastAt ?? '') : String((last ? last.post : topic.post).anchoredAt ?? '');
  }
  // Short ids: two posts sharing one (8 bytes of a hash) name neither.
  const byShort = new Map(), taken = new Set();
  for (const post of posts) {
    let short;
    try { short = shortPostId(post.postId); } catch { continue; }
    if (byShort.has(short)) taken.add(short); else byShort.set(short, lower(post.postId));
  }
  const locate = (postId) => located.get(lower(postId)) || null;
  // A view: an anchor to a comment that is not in it, by the number the Indexer gave.
  const hinted = (short) => {
    const ref = hint?.refs?.[short];
    const topic = ref && topics.get(lower(ref.topic));
    return topic && Number.isSafeInteger(ref.no) ? { topic, no: ref.no } : null;
  };
  const resolve = (short) => (taken.has(short) ? null : (byShort.has(short) && locate(byShort.get(short))) || hinted(short));
  const list = [...topics.values()].filter((topic) => !topic.deleted && !topic.context)
    .sort((a, b) => comparePosition(b.lastPosition, a.lastPosition));
  return {
    topics: list,
    topic: (short) => { const at = resolve(short); return at && at.no === 1 ? at.topic : null; },
    resolve, locate,
    // The addresses whose board links are read in comments (textParts).
    hosts: boardHosts(hosts)
  };
}

/**
 * The place of each post (docs/CAWDBP-EXTENSIONS.md): the space of the post its reply chain
 * starts from, so a reply written on a screen that does not set space is still in its thread's
 * place; a reply's own space is not what decides. Returns post id (lowercase) → space, for the
 * posts that are in a place (the common timeline's posts are left out).
 */
export function spacesOf(posts = []) {
  const byId = new Map((posts || []).map((post) => [lower(post.postId), post]));
  const verdict = new Map();
  const placeOf = (post) => {
    const trail = [];
    let at = post, answer = null;
    for (let step = 0; at && step < 4096; step++) {
      const id = lower(at.postId);
      if (verdict.has(id)) { answer = verdict.get(id); break; }
      trail.push(id);
      if (!at.replyTo) { answer = typeof at.space === 'string' && at.space ? at.space : null; break; }
      at = byId.get(lower(at.replyTo)) || null;
    }
    for (const id of trail) verdict.set(id, answer);
    return answer;
  };
  const out = new Map();
  for (const post of posts || []) {
    const space = placeOf(post);
    if (space) out.set(lower(post.postId), space);
  }
  return out;
}

/**
 * The snapshot as 42GRAM shows it: the common timeline only. Posts in a place (42Channel's
 * "42gram.bbs", or any other screen's) and the likes, reCAWs and 👎 of them are left out
 * (CAWGRAM and other screens may still show them; docs/BBS.md). Anchors, transfers and
 * follows stay as they are: writing (sequence, ownership) depends on them.
 */
export function withoutSpaces(snapshot) {
  const ids = spacesOf(snapshot?.posts);
  if (!ids.size) return snapshot;
  const keep = (list) => (list || []).filter((entry) => !ids.has(lower(entry.postId)));
  const out = { ...snapshot, posts: keep(snapshot.posts), likes: keep(snapshot.likes), recaws: keep(snapshot.recaws) };
  // 42Channel's topics, kept aside (not shown as posts): 🔔 notifies the ones an account starts
  // (notifications.mjs, 2026-12-06).
  out.boardTopics = (snapshot.posts || []).filter((post) => !post.replyTo && post.space === BBS_SPACE);
  // 42Channel's posts and the ❤ on them, kept aside too: a ❤ on your topic or comment is notified
  // (notifications.mjs 'boardLike', 2026-12-09).
  const board = new Set([...ids].filter(([, space]) => space === BBS_SPACE).map(([id]) => id));
  out.boardPosts = (snapshot.posts || []).filter((post) => board.has(lower(post.postId)));
  out.boardLikes = (snapshot.likes || []).filter((like) => board.has(lower(like.postId)));
  if (Array.isArray(snapshot.bads)) out.bads = keep(snapshot.bads);
  return out;
}

/**
 * The text of a comment for the chain: each ">>N" (N a comment of this topic)
 * becomes ">>" and that comment's short id; a range ">>A-B" (A before B) becomes
 * ">>" A's short id, "-", ">>" B's short id (27 characters), read back as one
 * anchor (textParts). Throws for a number the topic does not have, except the end
 * of a range: ">>5-2024年版" is comment 5 and the words "-2024年版". A "range" going
 * backwards (">>6-2") is the first anchor and the rest as written; a dash on the next
 * line is not a range. (`host` is no longer used; kept so callers need not change.)
 */
export function expandAnchors(text, topic, host) { // eslint-disable-line no-unused-vars
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  const anchors = [];
  const hasComment = (no) => topic.comments[no - 1]?.no === no;
  const commentAt = (no) => {
    const comment = topic.comments[no - 1];
    if (!hasComment(no)) {
      throw new Error(T('>>{no} はまだありません（このトピックは {last} 番までです）。', { no, last: topic.comments.length }));
    }
    return comment;
  };
  const note = (no) => { if (!anchors.includes(no)) anchors.push(no); };
  const pattern = new RegExp(ANCHOR_INPUT.source, ANCHOR_INPUT.flags);
  let out = '', last = 0, match;
  while ((match = pattern.exec(source))) {
    // ">>3vQB7B6MrGQ" pasted as it is recorded: not ">>3" and the rest.
    if (match[0].startsWith('>>') && RECORDED_ANCHOR.test(source.slice(match.index))) {
      pattern.lastIndex = match.index + SINGLE_ANCHOR_INPUT.exec(match[0])[0].length;
      continue;
    }
    const no = Number(halfDigits(match[1]));
    let to = match[3] ? Number(halfDigits(match[3])) : null;
    // The end of a range pasted as recorded (">>2->>3vQB…"), going backwards, or a number the topic
    // does not have (">>5-2024年版", audit 2026-12-02): the first anchor alone, the rest as written.
    if (to !== null && (to <= no || !hasComment(to) || (match[2] && RECORDED_ANCHOR.test(source.slice(match.indices[2][0]))))) to = null;
    const end = to === null ? match.index + SINGLE_ANCHOR_INPUT.exec(match[0])[0].length : match.index + match[0].length;
    pattern.lastIndex = end;
    out += source.slice(last, match.index) + anchorText(commentAt(no).postId);
    if (to !== null) out += '-' + anchorText(commentAt(to).postId);
    last = end;
    if (/^[0-9A-Za-z]/.test(source.slice(last))) out += ' ';
    for (let n = no; n <= (to ?? no); n++) note(n);
  }
  return { text: out + source.slice(last), anchors };
}

/**
 * The recorded text of a comment: anchors expanded, then checked against the chain's limits.
 * photos: a comment with photos may have no words (as a 42GRAM post).
 */
export function commentText(text, topic, host, { photos = 0 } = {}) {
  const expanded = expandAnchors(text, topic, host);
  if (!expanded.text.trim()) {
    if (!photos) throw new Error(T('コメントを入れてください。'));
    // Photos only: no words are recorded (not blanks).
    return { ...expanded, text: '' };
  }
  checkText(expanded.text);
  return expanded;
}

/**
 * A recorded text as parts for the screen, in order:
 *   { type: 'text', text }
 *   { type: 'anchor', no, topic, here, head }   a comment (here: of `topic`); head: no 1, the topic post
 *   { type: 'anchor', no, to, … }               a range: comments no to `to` of one topic (">>A->>B", A before B)
 * Anchors (">>" + short id) and board links to posts the board does not know stay text.
 */
export function textParts(text, board, topic = null) {
  const source = String(text ?? '');
  const parts = [];
  let last = 0;
  const push = (value) => {
    if (!value) return;
    if (parts.at(-1)?.type === 'text') parts.at(-1).text += value; else parts.push({ type: 'text', text: value });
  };
  for (const match of source.matchAll(refPattern(board.hosts))) {
    const at = board.resolve(match[1] || match[3]);
    const fits = at && (match[1] || match[2] === 'r' ? true : at.no === 1);
    if (!fits) continue;
    push(source.slice(last, match.index));
    parts.push({ type: 'anchor', no: at.no, topic: at.topic, here: Boolean(topic) && at.topic === topic, head: at.no === 1 });
    last = match.index + match[0].length;
  }
  push(source.slice(last));
  // A range: an anchor, "-", an anchor of the same topic with a later number (as expandAnchors writes it).
  for (let i = 0; i + 2 < parts.length; i++) {
    const [from, dash, to] = parts.slice(i, i + 3);
    if (from.type === 'anchor' && !from.to && dash.type === 'text' && dash.text === '-' && to.type === 'anchor' && !to.to &&
      to.topic === from.topic && to.no > from.no) {
      parts.splice(i, 3, { ...from, to: to.no });
    }
  }
  return parts;
}

/** The anchors (comment numbers of `topic`) a comment points at, for the "replies" counts. */
export function anchorsOf(comment, board, topic) {
  const found = new Set();
  if (comment.parentNo) found.add(comment.parentNo);
  for (const part of textParts(comment.post.text, board, topic)) {
    if (part.type !== 'anchor' || !part.here || !part.no) continue;
    for (let no = part.no; no <= (part.to ?? part.no); no++) found.add(no);
  }
  return [...found];
}

/** Which comments anchor each comment: no → [numbers that point at it]. */
export function backLinks(topic, board) {
  const map = new Map();
  for (const comment of topic.comments) {
    if (comment.deleted) continue;
    for (const no of anchorsOf(comment, board, topic)) {
      if (!map.has(no)) map.set(no, []);
      map.get(no).push(comment.no);
    }
  }
  return map;
}

// ---- 「42GRAM に投稿する」: after writing on the board, a normal 42GRAM post about it ----
export const SHARE_TOPIC = '掲示板でトピックを立てました！';
export const SHARE_COMMENT = 'BBSに返信を投稿しました！';
const clipTitle = (text, size) => ([...text].length > size ? [...text].slice(0, size).join('') + '…' : text);
/**
 * The words the window starts with, one item a line: what was done, the
 * topic's title, the words written (a topic's text, or the comment as typed,
 * with its >>N), and the link (with https://, so CAWGRAM and other screens make
 * it a link too). The words are cut with … when all of it would pass 420.
 * kind 'topic' (topic) or 'comment' (topic, postId of the comment, body).
 * The title in 『』 and the words in 「」 (2026-12-02, the owner; a comment's
 * first, then a topic's the same), as one quotes a thread and what was said in it.
 */
export function shareText({ kind, topic, postId = null, body = null }, host) {
  const link = 'https://' + (kind === 'topic' ? topicLink(topic.postId, host) : commentLink(postId, host));
  // The first line in the screen's language (it is the user's own post; they may change it).
  const done = kind === 'topic' ? T('掲示板でトピックを立てました！') : T('BBSに返信を投稿しました！');
  const head = done + '\n『' + clipTitle(topic.title, TITLE_LIMIT) + '』\n';
  let words = String((kind === 'topic' ? topic.body : body) ?? '').replace(/\r\n?/g, '\n').replace(/^\s+|\s+$/gu, '');
  // The words go in 「」 (two more characters within the 420); none when there are no words.
  const quotes = words ? 2 : 0;
  const room = TEXT_LIMIT - textLength(head) - textLength(link) - 1 - quotes;
  if (textLength(words) > room) words = [...words].slice(0, Math.max(0, room - 1)).join('').replace(/\s+$/u, '') + '…';
  if (quotes) words = '「' + words + '」';
  return head + (words ? words + '\n' : '') + link;
}
/** Why the words cannot be posted to 42GRAM ('' when they can). */
export function shareProblem(text) {
  const value = String(text ?? '');
  if (!value.trim()) return T('投稿する文を入れてください。');
  try { checkText(value); } catch (error) { return error.message; }
  return '';
}
/**
 * For 42GRAM's post text: board links ("<host>/bbs/#/t/<short>", "#/r/<short>")
 * as { link: { kind, short }, text } parts, the rest as { text }. Only links to
 * this site's board (`hosts`, with or without https://); the page links them to its
 * own /bbs/, so a post cannot make 42GRAM link somewhere else.
 */
export function boardLinkParts(text, hosts = []) {
  const source = String(text ?? '');
  const parts = [];
  let last = 0;
  for (const match of source.matchAll(linkPattern(hosts))) {
    if (match.index > last) parts.push({ text: source.slice(last, match.index) });
    parts.push({ text: match[0], link: { kind: match[1], short: match[2] } });
    last = match.index + match[0].length;
  }
  if (last < source.length) parts.push({ text: source.slice(last) });
  return parts;
}

// ---- Photos (the same as 42GRAM's: up to 4, CIDv1 sha2-256, stored by the site's photo server) ----
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** "b…" (CIDv1, base32) of the Indexer's cidBytes ("0x" + 72 hex), or null. */
export function cidFromBytes(hex) {
  const clean = String(hex ?? '').replace(/^0x/i, '');
  if (!/^[0-9a-f]{72}$/i.test(clean)) return null;
  let bits = 0, value = 0, out = 'b';
  for (let i = 0; i < clean.length; i += 2) {
    value = (value << 8) | parseInt(clean.slice(i, i + 2), 16);
    bits += 8;
    while (bits >= 5) { out += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}
/** "0x" + 72 hex of a "b…" CID (the Indexer's cidBytes), or null. */
export function cidToBytes(cid) {
  const text = String(cid ?? '');
  if (!/^b[a-z2-7]+$/.test(text)) return null;
  let bits = 0, value = 0, out = '0x';
  for (const char of text.slice(1)) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) { out += ((value >>> (bits - 8)) & 0xff).toString(16).padStart(2, '0'); bits -= 8; }
  }
  return out.length === 74 ? out : null;
}
/** A post's photos as { cid, mime, sizeBytes } (from the Indexer's snapshot). */
export const photosOf = (post) => (post?.media || []).map((m) => ({
  cid: m.cid || cidFromBytes(m.cidBytes), mime: m.mime, sizeBytes: Number(m.sizeBytes)
})).filter((m) => m.cid);

/** The note every BBS screen shows as 1001 once a topic is full. */
export const closingNote = () => ({
  no: CLOSING_NO,
  name: '42Channel ★',
  text: T('このトピックは {limit} コメントに達したので終了しました。\nもう書き込めません。続きは新しいトピックを立ててください。', { limit: COMMENT_LIMIT })
});

/**
 * Hash routes of the board page:
 *   #/             topics          #/new           a new topic
 *   #/t/<short>    a topic         #/new/<short>   the continuation of a topic
 *   #/t/<short>/<n>  a topic at comment n
 *   #/r/<short>    the comment an anchor link names (resolved by the page)
 */
export function parseBbsRoute(hash) {
  const path = String(hash ?? '').replace(/^#/, '').split('?')[0];
  const short = SHORT_ID_PATTERN;
  let match;
  if ((match = new RegExp('^/t/(' + short + ')(?:/(\\d{1,4}))?/?$').exec(path))) {
    return { view: 'topic', short: match[1], no: match[2] ? Number(match[2]) : 0 };
  }
  if ((match = new RegExp('^/r/(' + short + ')/?$').exec(path))) return { view: 'anchor', short: match[1] };
  if ((match = new RegExp('^/new(?:/(' + short + '))?/?$').exec(path))) return { view: 'new', from: match[1] || null };
  if (/^\/login\/?$/.test(path)) return { view: 'login' };
  return { view: 'topics' };
}
export const topicHref = (topic, no = 0) => '#/t/' + topic.short + (no ? '/' + no : '');
