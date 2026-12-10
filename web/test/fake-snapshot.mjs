// SPDX-License-Identifier: AGPL-3.0-or-later
// A made-up Indexer snapshot with the shape replay() gives (indexer/src/core.mjs), for the tests of
// the Indexer's views (page-views.test.mjs): posts, replies, 引用 ReCAWs, ❤, ReCAWs, follows, 👎,
// edits, deletions, 42Channel topics and comments, and a few anchors that were not valid.
// Deterministic: the same seed gives the same snapshot.
import { shortPostId } from '../src/short-id.mjs';

export const CHAIN = '421018001';
export const NFT = '0x685d8cfae1c6205f117569941c144454b6733eeb';
export const refOf = (n) => 'cawdbp:eip155:' + CHAIN + ':' + NFT + ':' + n;

function random(seed) {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; };
}

export function fakeSnapshot({ seed = 7, accounts = 12, events = 1500, host = '42g.pages.dev' } = {}) {
  const rnd = random(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  let hexCount = 0;
  const hex = () => { hexCount++; let out = '0x'; for (let i = 0; i < 64; i++) out += '0123456789abcdef'[Math.floor(rnd() * 16)]; return out; };
  const refs = Array.from({ length: accounts }, (_, i) => refOf(i + 1));
  const transfers = refs.map((ref, i) => ({ accountRef: ref, blockNumber: 1000, from: '0x' + '00'.repeat(20),
    logIndex: i, revision: '0', to: '0x' + String(i + 1).padStart(40, '0'), transactionIndex: 0, txHash: hex() }));
  const anchors = [], posts = new Map(), likes = new Map(), recaws = new Map(), follows = new Map(), bads = new Map();
  let block = 2000, time = 1796000000;
  const counts = new Map();
  const anchor = (ref, kind, valid = true) => {
    block += 1 + Math.floor(rnd() * 3); time += 5;
    const commitment = hex();
    const seq = counts.get(ref) || 0;
    counts.set(ref, seq + 1);
    const a = { accountRef: ref, admission: valid ? 'VALID_PENDING_FINALITY' : 'INVALID', anchoredAt: String(time), commitIndex: String(seq),
      eventCommitment: commitment, kind: valid ? kind : null, payment: { action: 0, receiver: null, tip: '25200' }, position: [block, 0, 0],
      publisher: '0x31C45AB514585433713828fa3DF9bdC160d3F640', reason: valid ? null : 'PAYMENT_MISMATCH', sequence: String(seq),
      transferRevision: '0', txHash: hex(), validator: refOf(3), envelopeHex: '0x' + 'ab'.repeat(40), bodyCID: 'bafy', envelopeCID: 'bafy2', blockHash: hex() };
    anchors.push(a);
    return a;
  };
  const live = () => [...posts.values()].filter((p) => !p.deleted);
  const create = (ref, { text, replyTo = null, space }) => {
    const a = anchor(ref, 'post.create');
    const post = { accountRef: ref, anchoredAt: a.anchoredAt, blockNumber: block, createdAt: a.anchoredAt, deleted: false, media: [],
      postId: a.eventCommitment, replyTo, text, ...(space ? { space } : {}), client: space ? '42channel' : '42gram' };
    posts.set(post.postId, post);
    return post;
  };
  const spaceOfRoot = (post) => { let at = post; while (at?.replyTo) at = posts.get(at.replyTo); return at?.space || null; };
  for (let i = 0; i < events; i++) {
    const ref = pick(refs);
    const r = rnd();
    const alive = live();
    if (r < 0.02) { anchor(ref, null, false); continue; } // an anchored event that was not valid
    if (r < 0.2 || alive.length < 5) {
      create(ref, { text: pick(['おはよう', 'Hello world', 'カフェに行った', 'testCAW をもらった', 'ミントしました', 'BBS は楽しい']) + ' ' + i });
    } else if (r < 0.3) {
      const parent = pick(alive);
      create(ref, { text: '返信 ' + i, replyTo: parent.postId });
    } else if (r < 0.34) {
      create(ref, { text: 'トピック ' + i + '\n本文 ' + i, space: '42gram.bbs' });
    } else if (r < 0.46) {
      const topics = alive.filter((p) => spaceOfRoot(p) === '42gram.bbs');
      if (!topics.length) continue;
      const parent = pick(topics);
      const anchored = rnd() < 0.3 ? '>>' + shortPostId(pick(topics).postId) + ' ' : '';
      create(ref, { text: anchored + 'コメント ' + i, replyTo: parent.postId, space: rnd() < 0.8 ? '42gram.bbs' : undefined });
    } else if (r < 0.58) {
      const target = pick(alive);
      const key = ref + '|' + target.postId;
      if (likes.has(key)) { anchor(ref, 'post.unlike'); likes.delete(key); continue; }
      const a = anchor(ref, 'post.like');
      likes.set(key, { accountRef: ref, eventCommitment: a.eventCommitment, position: a.position, postId: target.postId });
    } else if (r < 0.66) {
      const target = pick(alive.filter((p) => !spaceOfRoot(p)));
      if (!target) continue;
      const key = ref + '|' + target.postId;
      if (recaws.has(key)) { anchor(ref, 'post.unrecaw'); recaws.delete(key); continue; }
      const a = anchor(ref, 'post.recaw');
      recaws.set(key, { accountRef: ref, eventCommitment: a.eventCommitment, position: a.position, postId: target.postId });
      // 引用 ReCAW: the ReCAW, then a post that ends with a link to the quoted post.
      if (rnd() < 0.4) create(ref, { text: '引用です ' + i + '\n' + host + '/#/q/' + shortPostId(target.postId) });
    } else if (r < 0.68) {
      const target = pick(alive.filter((p) => !spaceOfRoot(p) && !p.replyTo));
      if (target) create(ref, { text: '引用だけ ' + i + '\nhttps://' + host + '/#/qo/' + shortPostId(target.postId) });
    } else if (r < 0.78) {
      const target = pick(refs.filter((x) => x !== ref));
      const key = ref + '|' + target;
      if (follows.has(key)) { anchor(ref, 'account.unfollow'); follows.delete(key); continue; }
      const a = anchor(ref, 'account.follow');
      follows.set(key, { accountRef: ref, eventCommitment: a.eventCommitment, position: a.position, target });
    } else if (r < 0.84) {
      const target = pick(alive);
      const key = ref + '|' + target.postId;
      if (bads.has(key)) { anchor(ref, 'post.unbad'); bads.delete(key); continue; }
      const a = anchor(ref, 'post.bad');
      bads.set(key, { accountRef: ref, eventCommitment: a.eventCommitment, position: a.position, postId: target.postId });
    } else if (r < 0.9) {
      const own = alive.filter((p) => p.accountRef === ref);
      if (!own.length) continue;
      const target = pick(own);
      const a = anchor(ref, 'post.update');
      target.text += '（編集）';
      target.editedAt = a.anchoredAt;
    } else if (r < 0.93) {
      const own = alive.filter((p) => p.accountRef === ref);
      if (!own.length) continue;
      anchor(ref, 'post.delete');
      pick(own).deleted = true;
    } else {
      create(ref, { text: 'ひとこと ' + i });
    }
  }
  const byPosition = (a, b) => a.position[0] - b.position[0] || a.position[1] - b.position[1] || a.position[2] - b.position[2];
  return {
    chainId: CHAIN, anchorAddress: '0xc486Cb8AAd8122e9062bDAFcaDDb85e5A0f86B8A', trustLevel: 'UNVERIFIED_RPC', finality: 'FINALITY_UNKNOWN',
    asOfBlockNumber: block, asOfBlockHash: hex(), observedHead: block, confirmations: 0, scannedBlocks: block - 999, replayRevision: 5,
    anchors, transfers,
    posts: [...posts.values()].sort((a, b) => a.accountRef.localeCompare(b.accountRef) || a.postId.localeCompare(b.postId)),
    likes: [...likes.values()].sort(byPosition), recaws: [...recaws.values()].sort(byPosition),
    follows: [...follows.values()].sort(byPosition), bads: [...bads.values()].sort(byPosition),
    delegations: [{ accountRef: refOf(6), key: '0xE8266d48B279C94fbfd3337a1E7795e4a1410D73', current: true, dailyCap: '200000', day: null,
      epoch: '0', expiresAt: '1804315052', scope: 4031, setAt: [1500, 0, 0], spent: '0', transferRevision: '0' }]
  };
}
