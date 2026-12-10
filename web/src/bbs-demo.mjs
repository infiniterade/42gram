// SPDX-License-Identifier: AGPL-3.0-or-later
// 42GRAM BBS demo (bbs.html with data-mode="demo"): no wallet, no chain.
// The sample board is made the same way every time (a fixed seed); what you
// write, ❤ and 👎 is kept in this browser only and is not shown to anyone else.
// The snapshot has the shape of the Indexer's (posts, anchors with positions,
// likes, bads), so bbs-data.mjs reads it exactly as it reads the chain.
import { BBS_SPACE, COMMENT_LIMIT, anchorText, cidToBytes, shareProblem, topicText } from './bbs-data.mjs';
// Photos as in 42GRAM's public demo: checked and made smaller (media.mjs), kept in this browser
// (demo-media.mjs, IndexedDB) under their CID. Loaded when a photo is first needed.
import { T } from './i18n/index.mjs';

// v2 (2026-11-30): the sample ids no longer follow the order the samples are made in.
// What v1 kept may point at other samples, so it is left behind (and removed).
const KEY = 'idgram.bbs.demo.v2';
const OLD_KEYS = ['idgram.bbs.demo.v1'];
const CHAIN = 421018;
const NFT = '0x' + '42'.repeat(20);
const ref = (n) => 'cawdbp:eip155:' + CHAIN + ':' + NFT + ':' + n;
export const DEMO_ME = ref(4242);
// The demo's wallet has two CAW NAMEs, so 「CAW NAME を切り替える」 can be tried.
export const DEMO_SUB = ref(4243);
const MINE = () => [
  { ref: DEMO_ME, tokenId: '4242', name: 'you', display: T('あなた') },
  { ref: DEMO_SUB, tokenId: '4243', name: 'you2', display: T('あなた（サブ）') }
];
const PEOPLE = [
  ['cawlover', 'カウ好き'], ['mineoshi', 'みねおし'], ['kumo', 'くも'], ['neko42', 'ねこ'], ['yamada', '山田'],
  ['ql1fan', 'QL1ファン'], ['hana', 'はな'], ['tanuki', 'たぬき'], ['moon', 'ムーン'], ['gram', 'ぐらむ'],
  ['sora', 'そら'], ['poorboy', 'poorboy'], ['taro', 'たろう'], ['miso', 'みそ'], ['zen', '禅']
];
const people = PEOPLE.map(([name, display], i) => ({ ref: ref(101 + i), name, display }));

/** A small fixed-seed random source (mulberry32). */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hex = (n, size) => n.toString(16).padStart(size, '0').slice(-size);
/**
 * A sample post id from a name of its own ("lobby", "lobby:3"), not from the order the
 * samples are made in: adding or removing samples never moves another sample's id, so
 * anchors written in this browser keep pointing where they did (as on the chain,
 * where an id is the hash of the post). 64-bit FNV-1a, then mixed: the first 8
 * bytes (the short id) differ for every name in practice; the test checks it.
 */
export function seedId(name) {
  let x = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(String(name))) x = ((x ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
  x = (x ^ (x >> 33n)) * 0xff51afd7ed558ccdn & 0xffffffffffffffffn;
  x ^= x >> 33n;
  return '0x' + hex(Number(x >> 32n), 8) + hex(Number(x & 0xffffffffn), 8) + 'b0'.repeat(24);
}
function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return '0x' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const FILLER = ['埋め', 'うめ', 'ｳﾒ', 'ume', '1000 なら CAW が上がる', 'まだ埋まらない', 'あと少し', 'のんびり埋める',
  '今日も 42 Chain は平和', '送り役さんいつもありがとう', 'ここまで読んだ', 'がんばれ', 'まったり', '寝る前に1つ', 'おはよう埋め'];

/**
 * The sample board: a snapshot made the same way every time. `T0` is when
 * its first record was made (seconds); the newest sample is about an hour ago.
 */
export function sampleSnapshot(now = Math.floor(Date.now() / 1000)) {
  const rnd = random(4242);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const posts = [], anchors = [], likes = [], bads = [];
  let block = 1_000_000;
  const plan = [];
  const add = (name, by, text, replyTo = null) => {
    const postId = seedId(name);
    plan.push({ by, text, replyTo, postId });
    return postId;
  };
  const linkTo = (topic, no) => anchorText(topic.comments[no - 1]);
  // Each sample topic has a name; its replies are "<name>:1", "<name>:2" … (their ids come from these).
  const topic = (name, by, title, body = '') => {
    const id = add(name, by, topicText({ title, body }));
    return { name, id, comments: [] };
  };
  const comment = (t, by, text) => {
    const id = add(t.name + ':' + (t.comments.length + 1), by, text, t.id);
    t.comments.push(id);
    return id;
  };
  // Each vote from a different account (the Indexer keeps one per account and post).
  const voters = Array.from({ length: 40 }, (_, i) => ref(500 + i));
  const vote = (list, postId, count, offset = 0) => {
    for (let i = 0; i < count; i++) list.push({ accountRef: voters[(i + offset) % voters.length], postId });
  };
  const P = (i) => people[i].ref;

  // Oldest first: a closed topic (1 + 999 replies, then 2 late ones), one at 998, then the lively ones.
  // The topic post is comment 1, so a topic takes 999 replies.
  const done = topic('done', P(9), '42GRAM 雑談 Part3', '前のトピックが埋まったので立てました。');
  for (let i = 0; i < COMMENT_LIMIT + 1; i++) comment(done, P(i % people.length), i === 0 ? anchorText(done.id) + ' 立て乙' : pick(FILLER));
  const near = topic('near', P(3), '1000 まであと少しのトピック', '埋まったらどうなるか見てみよう。\n1000 の次は自動でお知らせが出ます。');
  for (let i = 0; i < COMMENT_LIMIT - 3; i++) comment(near, P((i * 7) % people.length), i === 0 ? 'に' : pick(FILLER));

  const validator = topic('validator', P(4), '42 Chain の送り役（バリデーター）を立てた人いる？');
  comment(validator, P(4), 'Cloudflare Workers で動かしてる人いますか');
  comment(validator, P(10), 'いる。チップは最低額にしてる');
  comment(validator, P(4), linkTo(validator, 2) + ' どのくらいで元が取れます？');
  comment(validator, P(10), linkTo(validator, 3) + ' 42 の手数料しだい。趣味です');

  const names = topic('names', P(0), 'CAW NAME 何文字で取った？', '短い名前は高いけど、かっこいい。');
  const nameLines = ['8文字。いちばん安いやつ', '5文字いった', '3文字は高すぎて無理', '自分の名前そのまま取れた',
    '数字だけの名前もあり？', '4文字。後悔はしてない', 'ミントの画面わかりやすかった'];
  nameLines.forEach((line, i) => comment(names, P((i * 3 + 1) % people.length), line));
  comment(names, P(2), linkTo(names, 5) + ' ありです。0〜9 と a〜z が使える');
  comment(names, P(6), linkTo(names, 2) + ' ' + linkTo(names, 6) + ' 5文字以上なら手が届く');

  const bad = topic('bad', P(7), '👎 Bad の使いどころ', 'ガルちゃん形式の ❤ と 👎。どう使い分ける？');
  comment(bad, P(7), '荒らしには 👎、が基本？');
  comment(bad, P(8), '👎 は相手に CAW が行かないのがいい');
  comment(bad, P(11), '❤ は 2,000 CAW のうち 1,600 が相手に行く。👎 は送り役へのチップだけ');
  comment(bad, P(1), linkTo(bad, 3) + ' そうなのか。❤ の方が重いんだな');
  comment(bad, P(5), 'Bad 押されまくってて草');
  comment(bad, P(12), linkTo(bad, 5) + ' 草');

  const lobby = topic('lobby', P(1), '【雑談】42Channel 総合 Part1', 'BBS ができたので雑談しましょう。\n❤ が多いコメントほど大きく・太く・赤くなります。');
  const lobbyLines = [
    [0, anchorText(lobby.id) + ' 立て乙。2 ゲット'], [2, 'BBS きた'], [3, 'これ全部チェーンに乗ってるの？'],
    [1, '乗ってる。トピックもコメントも 42GRAM の投稿と同じ記録'], [5, '42GRAM のタイムラインには出ないけど、CAWGRAM だと返信として並ぶのね'],
    [6, '番号を押すとアンカーが入るの便利'], [8, 'アンカー複数つけられるのが地味にうれしい'],
    [4, 'ここ伸びそう'], [9, '1000 行ったら終わり？'], [1, 'そう。1001 に終了のお知らせが出る'],
    [10, '昔の掲示板っぽくて好き'], [11, '❤ が多いと文字がでかくなるのガルちゃんっぽい'],
    [12, 'Togetter っぽさもある'], [13, '👎 もあるのね'], [14, 'まったり使いたい'],
    [3, '42GRAM のアカウントのまま書けるのが楽'], [0, 'プロフィールの表示名もそのまま出る'],
    [7, '書き込み 1 回 5,000 CAW だから、みんな言葉を選ぶ'], [2, 'それがいい']
  ];
  for (const [who, line] of lobbyLines) comment(lobby, P(who), line);
  comment(lobby, P(6), linkTo(lobby, 4) + ' ' + linkTo(lobby, 5) + ' なるほど、同じ記録を2つの画面で見てるのか');
  comment(lobby, P(9), linkTo(lobby, 10) + ' ありがとう');
  comment(lobby, P(5), linkTo(lobby, 18) + ' 名言');

  // ❤ and 👎 from the sample people (heat: 1 / 3 / 5 / 10 / 20 ❤).
  vote(likes, lobby.comments[3], 22);
  vote(likes, lobby.comments[17], 12, 3);
  vote(likes, lobby.comments[11], 7, 5);
  vote(likes, lobby.comments[6], 4, 2);
  vote(likes, lobby.comments[1], 2, 1);
  vote(likes, lobby.comments[9], 1, 4);
  vote(bads, lobby.comments[13], 2, 6);
  vote(likes, names.comments[0], 6);
  vote(likes, names.comments[8], 3, 4);
  vote(likes, bad.comments[2], 10, 2);
  vote(bads, bad.comments[4], 9, 1);
  vote(likes, bad.comments[5], 1, 9);
  vote(likes, validator.comments[1], 3, 7);
  vote(likes, done.comments[0], 5);

  // Times: spread over the last day and a half, the newest about an hour ago.
  const step = 50;
  const T0 = now - 3600 - plan.length * step;
  plan.forEach((p, i) => {
    const at = T0 + i * step;
    block += 1;
    // Every sample post is the board's: recorded with its place (space), as the board writes them.
    posts.push({ accountRef: p.by, postId: p.postId, text: p.text, createdAt: String(at), anchoredAt: String(at),
      blockNumber: block, media: [], deleted: false, replyTo: p.replyTo, space: BBS_SPACE });
    anchors.push({ position: [block, 0, 0], txHash: null, accountRef: p.by, eventCommitment: p.postId,
      admission: 'VALID_PENDING_FINALITY', kind: 'post.create' });
  });
  const position = [block, 0, 0];
  for (const v of likes) v.position = position;
  for (const v of bads) v.position = position;
  return { snapshot: { chainId: String(CHAIN), posts, anchors, likes, bads, recaws: [], follows: [], transfers: [], asOfBlockNumber: block }, lastBlock: block };
}

const EMPTY = () => ({ version: 1, as: '4242', posts: [], likes: [], bads: [] });
/** What this browser keeps. Before there were two CAW NAMEs, posts had no `by` and ❤ / 👎 were bare ids: those are @you's. */
function readSaved(storage) {
  for (const old of OLD_KEYS) { try { storage.removeItem(old); } catch { /* nothing to remove */ } }
  try {
    const data = JSON.parse(storage.getItem(KEY) || 'null');
    if (data && data.version === 1 && Array.isArray(data.posts) && Array.isArray(data.likes) && Array.isArray(data.bads)) {
      const vote = (v) => (typeof v === 'string' ? { by: DEMO_ME, postId: v } : v);
      return { version: 1, as: MINE().some((m) => m.tokenId === data.as) ? data.as : '4242',
        posts: data.posts.map((p) => ({ ...p, by: p.by || DEMO_ME })), likes: data.likes.map(vote), bads: data.bads.map(vote) };
    }
  } catch { /* start again */ }
  return EMPTY();
}

export function createDemoBackend({ storage = globalThis.localStorage, now = () => Math.floor(Date.now() / 1000), host = '42g.pages.dev' } = {}) {
  const sample = sampleSnapshot(now());
  let saved = readSaved(storage);
  let saveOk = true;
  const persist = () => {
    try { storage.setItem(KEY, JSON.stringify(saved)); saveOk = true; } catch { saveOk = false; }
  };
  const names = Object.fromEntries([...MINE().map((m) => [m.ref, m.name]), ...people.map((p) => [p.ref, p.name])]);
  const profiles = Object.fromEntries([...MINE().map((m) => [m.ref, { name: m.display }]), ...people.map((p) => [p.ref, { name: p.display }])]);
  const me = () => MINE().find((m) => m.tokenId === saved.as)?.ref || DEMO_ME;
  function snapshot() {
    const base = sample.snapshot;
    const posts = [...base.posts], anchors = [...base.anchors];
    saved.posts.forEach((p, i) => {
      const block = sample.lastBlock + 1 + i;
      posts.push({ accountRef: p.by, postId: p.postId, text: p.text, createdAt: String(p.at), anchoredAt: String(p.at),
        blockNumber: block, deleted: Boolean(p.deleted), replyTo: p.replyTo, space: BBS_SPACE,
        // The Indexer's shape: cidBytes, mime, sizeBytes as text.
        media: (p.media || []).map((m) => ({ cidBytes: cidToBytes(m.cid), mime: m.mime, sizeBytes: String(m.sizeBytes) })) });
      anchors.push({ position: [block, 0, 0], accountRef: p.by, eventCommitment: p.postId, admission: 'VALID_PENDING_FINALITY', kind: 'post.create' });
    });
    const mine = (list) => list.map(({ by, postId }) => ({ accountRef: by, postId, position: [sample.lastBlock + saved.posts.length + 1, 0, 0] }));
    return { ...base, posts, anchors, likes: [...base.likes, ...mine(saved.likes)], bads: [...base.bads, ...mine(saved.bads)] };
  }
  // Photos this browser could not keep (no IndexedDB): their addresses for this visit.
  const visitUrls = new Map();
  const known = (postId) => sample.snapshot.posts.some((p) => p.postId === postId) || saved.posts.some((p) => p.postId === postId);
  return {
    host,
    hosts: [host],
    poll: 0,
    links: null,
    load: async () => ({ snapshot: snapshot(), names, profiles }),
    account: () => ({ ref: me(), connected: true, canWrite: true, why: '' }),
    /** 「CAW NAME を切り替える」: the CAW NAMEs of the (pretend) wallet. */
    loginAccounts: () => MINE().map(({ ref, tokenId }) => ({ ref, tokenId, active: ref === me() })),
    async logInAs(tokenId) {
      if (!MINE().some((m) => m.tokenId === String(tokenId))) throw new Error(T('この CAW NAME は使えません。'));
      saved.as = String(tokenId);
      persist();
    },
    loginNote: () => T('デモでは、ウォレットに CAW NAME が 2 つ（@you と @you2）あることにしています。選んだものは、このブラウザーに保存されます。'),
    /** Another tab of the demo changed what is kept (a CAW NAME chosen, a comment written). */
    watchAccount(fn) {
      globalThis.addEventListener?.('storage', (event) => {
        if (event.key !== KEY && event.key !== null) return;
        saved = readSaved(storage);
        fn();
      });
    },
    async createPost({ text, replyTo, media = [], check }) {
      if (check) check(snapshot());
      if (replyTo && !known(replyTo)) throw new Error(T('書き込み先が見つかりません。'));
      const postId = randomId();
      const photos = media.slice(0, 4).map(({ cid, mime, sizeBytes }) => ({ cid, mime, sizeBytes }));
      saved.posts.push({ postId, by: me(), text, replyTo: replyTo || null, at: now(), ...(photos.length ? { media: photos } : {}) });
      persist();
      return postId;
    },
    async vote(kind, postId) {
      if (!known(postId)) throw new Error(T('対象のコメントが見つかりません。'));
      const [list, add] = { 'post.like': ['likes', true], 'post.unlike': ['likes', false], 'post.bad': ['bads', true], 'post.unbad': ['bads', false] }[kind];
      const by = me();
      const has = saved[list].some((v) => v.by === by && v.postId === postId);
      if (add && has) throw new Error(T('すでに押しています。'));
      if (!add && !has) throw new Error(T('まだ押していません。'));
      saved[list] = add ? [...saved[list], { by, postId }] : saved[list].filter((v) => !(v.by === by && v.postId === postId));
      persist();
    },
    async remove(postId) {
      const post = saved.posts.find((p) => p.postId === postId && p.by === me());
      if (!post) throw new Error(T('削除できるのは、あなたの書き込みだけです。'));
      if (post.deleted) throw new Error(T('もう削除されています。'));
      post.deleted = true;
      persist();
    },
    /** A photo for a comment, kept in this browser: { cid, mime, sizeBytes, src }. */
    async addImage(file) {
      const [{ prepareImage }, { putImage, imageUrl }] = await Promise.all([import('./media.mjs'), import('./demo-media.mjs')]);
      const photo = await prepareImage(file);
      let src = null;
      try { await putImage(photo.cid, photo.bytes, photo.mime); src = await imageUrl(photo.cid); } catch { /* kept for this visit only */ }
      if (!src) { src = URL.createObjectURL(new Blob([photo.bytes], { type: photo.mime })); visitUrls.set(photo.cid, src); }
      return { cid: photo.cid, mime: photo.mime, sizeBytes: photo.sizeBytes, src };
    },
    imageSrc: (cid) => visitUrls.get(cid) || import('./demo-media.mjs').then(({ imageUrl }) => imageUrl(cid)),
    /** 「42GRAM に投稿する」 in the demo: checked, not sent (there is no 42GRAM here). */
    async share(text) {
      const problem = shareProblem(text);
      if (problem) throw new Error(problem);
      return { demo: true };
    },
    shareNote: () => T('デモなので、「ポストする」を押しても 42GRAM には送りません。本番では 42GRAM のふつうの投稿として記録され、投稿と同じ CAW がかかります。「閉じる」を押せば何も送りません。'),
    writeNote: () => (saveOk ? T('デモでは、書き込みはこのブラウザーだけに保存されます（チェーンには送りません）。')
      : T('このブラウザーは保存できないため、ページを閉じると書き込みは消えます。')),
    notices: () => [T('これはウォレット不要のデモです。見本のトピックは毎回同じに作られ、あなたの書き込み・❤・👎はこのブラウザーにだけ保存されます。本番では、トピックとコメントは 42 Chain に投稿・返信として記録され、42GRAM の CAW NAME で書き込みます。42GRAM のタイムラインには出ず、CAWGRAM には出ます。')],
    pendingNote: () => '',
    reset() { saved = EMPTY(); persist(); }
  };
}
