// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortPostId } from '../src/short-id.mjs';
import { acceptCards, boardUrl, bookmarkId, bookmarkKey, cardKey, cardRequests, gramPostUrl, handle, historyModel, idModel, idNetwork, linkParts, nftUrl, pendingCards, ql1Accounts, sharedNetwork, sharedPostHash, socialFiPostUrl, mergeTimeline, parseNameRoute, ql1Items, relativeTime, sortItems, upgradeBookmark } from '../src/cawgram-data.mjs';

const ref = (n) => 'cawdbp:eip155:421018:0x2c18e5b70723c345e02ab5937f8cf75d54dae556:' + n;
const pid = (n) => '0x' + String(n).padStart(64, '0');
function idState() {
  const post = (n, account, block, at, extra = {}) => ({ postId: pid(n), accountRef: ref(account), text: 'post ' + n, media: [], deleted: false,
    anchoredAt: String(at), blockNumber: block, ...extra });
  return {
    mode: 'MAINNET_READ_ONLY', profile: { chainId: 421018 },
    names: { [ref(1)]: 'alice', [ref(2)]: 'bob', [ref(3)]: '<b>x</b>' },
    blockTimes: { 300: 1763000300 },
    snapshot: {
      asOfBlockNumber: 500,
      posts: [
        post(1, 1, 100, 1763000100),
        post(2, 2, 200, 1763000200, { replyTo: pid(1) }),
        post(3, 1, 250, 1763000250, { deleted: true }),
        post(4, 3, 400, 1763000400, { editedAt: '1763000450', media: [{}, {}] })
      ],
      anchors: [
        { admission: 'VALID_PENDING_FINALITY', kind: 'post.create', eventCommitment: pid(1), position: [100, 0, 1], txHash: '0x' + 'a'.repeat(64) },
        { admission: 'VALID_PENDING_FINALITY', kind: 'post.create', eventCommitment: pid(2), position: [200, 0, 1], txHash: '0x' + 'b'.repeat(64) }
      ],
      likes: [{ postId: pid(1), accountRef: ref(2) }, { postId: pid(1), accountRef: ref(3) }],
      recaws: [
        { postId: pid(1), accountRef: ref(2), position: [300, 0, 0] },  // its block time is known
        { postId: pid(2), accountRef: ref(1), position: [350, 1, 0] },  // estimated between blocks 200 and 400
        { postId: pid(3), accountRef: ref(2), position: [360, 0, 0] }   // a deleted post: not shown
      ],
      follows: [{ accountRef: ref(2), target: ref(1) }, { accountRef: ref(3), target: ref(1) }, { accountRef: ref(1), target: ref(2) }]
    }
  };
}

test('ID: posts, replies, ReCAWs with their times, counts and names', () => {
  const m = idModel(idState());
  assert.deepEqual(m.items.map((x) => x.key), ['ID:' + pid(4), 'ID:recaw:360:0:0', 'ID:recaw:350:1:0', 'ID:recaw:300:0:0', 'ID:' + pid(3), 'ID:' + pid(2), 'ID:' + pid(1)]);
  const [p4, rc3, rc2, rc1, p3, p2, p1] = m.items;
  assert.equal(rc1.time, 1763000300, 'the ReCAW block time from the Indexer');
  assert.equal(rc2.time, 1763000350, 'estimated from the posts around it');
  assert.equal(rc1.target.key, p1.key);
  assert.deepEqual(p1.counts, { likes: 2, recaws: 1, replies: 1 });
  assert.equal(p2.kind, 'reply');
  assert.equal(p2.parentKey, p1.key);
  assert.equal(p1.tx, '0x' + 'a'.repeat(64));
  assert.equal(handle(p1.author), '@alice@42Chain');
  assert.equal(handle(p4.author), 'CAW NAME #3@42Chain', 'a name that is not a name is not shown');
  assert.equal(p4.edited, true);
  assert.equal(p4.media, 2);
  // CAWGRAM shows the record (2026-12-12): a deleted post stays, marked; its words kept for 「表示する」.
  assert.equal(p3.deleted, true);
  assert.equal(p3.text, 'post 3');
  assert.equal(rc3.target.key, p3.key, 'a ReCAW of a deleted post shows it, marked');
  assert.equal(p1.deleted, false);
  assert.equal(p4.editedAt, 1763000450);
  assert.deepEqual(m.search('post 3'), [], 'deleted posts are not searched');
  assert.deepEqual(m.nameInfo('alice'), { chain: 'ID', name: 'alice', id: '1', ref: ref(1), followers: 2, following: 1, posts: 1 });
  assert.equal(m.nameInfo('nobody'), null);
  assert.deepEqual(m.repliesOf(p1.key).map((x) => x.key), [p2.key]);
  assert.deepEqual(m.search('POST 2').map((x) => x.key), [p2.key]);
  assert.deepEqual(m.search('@bob').map((x) => x.key), [p2.key]);
  assert.deepEqual(m.search('42chain').map((x) => x.key), [], 'the chain shown after a name is not searched');
  assert.deepEqual(m.byAuthor('alice').map((x) => x.key), ['ID:recaw:350:1:0', p3.key, p1.key]);
});

test('ID: an answer that is not the expected 42 network is refused', () => {
  assert.throws(() => idModel({ ...idState(), profile: { chainId: 1 } }), /ID_STATE_INVALID/);
  assert.throws(() => idModel({ mode: 'LOCAL_ONLY', profile: { chainId: 421018 }, snapshot: { posts: [] } }), /ID_STATE_INVALID/);
  assert.throws(() => idModel(null), /ID_STATE_INVALID/);
  // The page built for the testnet takes only the testnet's answer, and the other way round.
  assert.throws(() => idModel(idState(), { chainId: 421018001 }), /ID_STATE_INVALID/);
  assert.throws(() => idModel({ ...idState(), profile: { chainId: 421018001 } }), /ID_STATE_INVALID/);
  assert.throws(() => idModel(idState(), { chainId: 1 }), /ID_NETWORK_UNKNOWN/);
});

test('ID: the 42 Chain Testnet (2026-12-12), and 42Channel\'s topics and comments, marked', () => {
  const state = idState();
  state.profile = { chainId: 421018001 };
  const at = 1763000500;
  state.snapshot.posts.push(
    // a 42Channel topic, a comment on it, and a reply to that comment (no space of its own)
    { postId: pid(10), accountRef: ref(1), text: '\n雑談スレ\n本文です', media: [], deleted: false, anchoredAt: String(at), blockNumber: 450, space: '42gram.bbs' },
    { postId: pid(11), accountRef: ref(2), text: 'comment', media: [], deleted: false, anchoredAt: String(at + 1), blockNumber: 451, replyTo: pid(10), space: '42gram.bbs' },
    { postId: pid(12), accountRef: ref(1), text: 'reply', media: [], deleted: false, anchoredAt: String(at + 2), blockNumber: 452, replyTo: pid(11) },
    { postId: pid(13), accountRef: ref(1), text: 'elsewhere', media: [], deleted: false, anchoredAt: String(at + 3), blockNumber: 453, space: 'other.place' });
  state.snapshot.recaws.push({ postId: pid(10), accountRef: ref(2), position: [460, 0, 0] });
  const m = idModel(state, { chainId: 421018001 });
  assert.equal(m.network.label, '42 Chain Testnet');
  assert.equal(m.network.explorer, 'https://testnet-scan.infinitedrive.xyz');
  const topic = m.post('ID:' + pid(10)), comment = m.post('ID:' + pid(11)), reply = m.post('ID:' + pid(12));
  assert.deepEqual(topic.board, { kind: 'topic', topicKey: 'ID:' + pid(10), title: '雑談スレ', deleted: false });
  assert.deepEqual(comment.board, { kind: 'comment', topicKey: 'ID:' + pid(10), title: '雑談スレ', deleted: false });
  assert.equal(reply.board.kind, 'comment', 'a reply under a comment is in the topic too');
  assert.equal(m.post('ID:' + pid(13)).board, null);
  assert.equal(m.post('ID:' + pid(13)).place, 'other.place');
  assert.equal(m.post('ID:' + pid(1)).board, null, '42GRAM\'s own posts have no board');
  assert.equal(topic.counts.replies, 1);
  assert.ok(m.items.some((x) => x.kind === 'recaw' && x.target.key === topic.key));
  assert.deepEqual(m.search('雑談').map((x) => x.key), [topic.key]);
  assert.equal(boardUrl('https://42g-testnet.pages.dev/', topic), 'https://42g-testnet.pages.dev/bbs/#/t/' + shortPostId(pid(10)));
  assert.equal(boardUrl('https://42g-testnet.pages.dev/', comment), 'https://42g-testnet.pages.dev/bbs/#/r/' + shortPostId(pid(11)));
  assert.equal(boardUrl('https://42g-testnet.pages.dev/', m.post('ID:' + pid(1))), null);
  // No tab of its own (2026-12-12): the board's posts are on the 42 side with 42GRAM's.
  const tab = mergeTimeline({ id: m.items, tab: 'ID' }).items;
  assert.ok(tab.some((x) => x.board) && tab.some((x) => !x.board && x.kind !== 'recaw'));
});

test('ID networks: the page names one of the two', () => {
  assert.equal(idNetwork('421018001').tab, '42 Testnet');
  assert.equal(idNetwork('421018001').site, 'https://42g-testnet.pages.dev/');
  assert.equal(idNetwork(421018).label, '42 Chain');
  assert.equal(idNetwork(421018).testnet, false);
  for (const bad of [undefined, '', '1', 'toString', '__proto__']) assert.throws(() => idNetwork(bad), /ID_NETWORK_UNKNOWN/);
});

const q = (seq, extra = {}) => ({ chain: 'QL1', key: 'QL1:' + seq, kind: 'post', seq, time: 1763000000 + seq, block: 1, tx: '0x' + 'c'.repeat(64),
  author: { id: 7, name: 'neptune' }, text: 'hello ' + seq, parent: null, counts: { likes: 1, recaws: 0, replies: 2 }, ...extra });

test('QL1: items are checked one by one, and recaws keep their post', () => {
  const items = ql1Items([
    q(5), q(6, { kind: 'reply', parent: 5 }),
    { chain: 'QL1', kind: 'recaw', seq: 9, time: 1763000009, author: { id: 8, name: 'x' }, target: q(5), tx: 'nope' },
    q(7, { chain: 'ID' }), q(8, { time: 'yesterday' }), q(10, { author: { id: 1, name: '<img>' } }), null, 'x'
  ]);
  assert.deepEqual(items.map((x) => x.key), ['QL1:5', 'QL1:6', 'QL1:recaw:9', 'QL1:10']);
  assert.equal(items[1].parentKey, 'QL1:5');
  assert.equal(items[2].target.key, 'QL1:5');
  assert.equal(items[2].tx, null);
  assert.equal(handle(items[3].author), 'CawName #1@QL1');
  assert.equal(handle(items[0].author), '@neptune@QL1');
  assert.deepEqual(ql1Items('nope'), []);
});

test('the merged timeline waits for older QL1 pages before showing older ID posts', () => {
  const id = [{ chain: 'ID', key: 'a', time: 100, seq: 1 }, { chain: 'ID', key: 'b', time: 50, seq: 1 }, { chain: 'ID', key: 'c', time: 10, seq: 1 }];
  const ql1 = [{ chain: 'QL1', key: 'x', time: 90, seq: 2 }, { chain: 'QL1', key: 'y', time: 40, seq: 1 }];
  assert.deepEqual(mergeTimeline({ id, ql1, ql1More: true }).items.map((x) => x.key), ['a', 'x', 'b', 'y']);
  assert.deepEqual(mergeTimeline({ id, ql1, ql1More: false }).items.map((x) => x.key), ['a', 'x', 'b', 'y', 'c']);
  assert.deepEqual(mergeTimeline({ id, ql1, ql1More: true, tab: 'ID' }).items.map((x) => x.key), ['a', 'b', 'c']);
  assert.deepEqual(mergeTimeline({ id, ql1, ql1More: true, tab: 'QL1' }), { items: ql1, more: true });
  assert.deepEqual(mergeTimeline({ id, ql1: [], ql1More: true }).items.map((x) => x.key), ['a', 'b', 'c'], 'no QL1 page yet');
  assert.deepEqual(sortItems([{ chain: 'QL1', time: 5, seq: 1, key: 'q' }, { chain: 'ID', time: 5, seq: 1, key: 'i' }]).map((x) => x.key), ['i', 'q']);
});

test('links: only http(s), without the punctuation after them', () => {
  assert.deepEqual(linkParts('see https://caw.is/x. ok'), [{ text: 'see ' }, { url: 'https://caw.is/x' }, { text: '. ok' }]);
  assert.deepEqual(linkParts('javascript:alert(1) and data:text/html,x'), [{ text: 'javascript:alert(1) and data:text/html,x' }]);
  assert.deepEqual(linkParts('「https://example.com」です'), [{ text: '「' }, { url: 'https://example.com' }, { text: '」です' }]);
  assert.deepEqual(linkParts('https://user:pw@example.com/'), [{ text: 'https://user:pw@example.com/' }]);
  assert.deepEqual(linkParts(''), []);
  // Written without https:// (42GRAM's quote links, 2026-12-13): a host and a path, opened as https://.
  assert.deepEqual(linkParts('Mentions are working✅\n42g-testnet.pages.dev/#/q/QjF7tqNsHnx'), [
    { text: 'Mentions are working✅\n' },
    { url: 'https://42g-testnet.pages.dev/#/q/QjF7tqNsHnx', shown: '42g-testnet.pages.dev/#/q/QjF7tqNsHnx' }
  ]);
  assert.deepEqual(linkParts('こちら caw.is/manifesto。'), [{ text: 'こちら ' }, { url: 'https://caw.is/manifesto', shown: 'caw.is/manifesto' }, { text: '。' }]);
  assert.deepEqual(linkParts('見て→cawgram.pages.dev/#/u/alice@42Chain'), [{ text: '見て→' }, { url: 'https://cawgram.pages.dev/#/u/alice@42Chain', shown: 'cawgram.pages.dev/#/u/alice@42Chain' }]);
  assert.deepEqual(linkParts('localhost:8080/x'), [{ text: 'localhost:8080/x' }]);
  assert.deepEqual(linkParts('サイトはcawgram.pages.dev/です'), [{ text: 'サイトは' }, { url: 'https://cawgram.pages.dev/', shown: 'cawgram.pages.dev/' }, { text: 'です' }]);
  assert.deepEqual(linkParts('https://caw.is/aです'), [{ url: 'https://caw.is/a' }, { text: 'です' }]);
  // Not addresses: no "/", a version number, a word around it, an e-mail address, a file name.
  for (const plain of ['caw.is', 'v1.2/3', 'see caw.is', 'me@caw.is/x', 'abc.caw.is/x'.replace('abc.', 'abc_.'), 'readme.md', '1.5/2.0']) {
    assert.ok(linkParts(plain).every((part) => !part.url), plain);
  }
  // An address after https:// is taken whole, not again without it.
  assert.deepEqual(linkParts('https://caw.is/a b'), [{ url: 'https://caw.is/a' }, { text: ' b' }]);
});

test('times and name addresses', () => {
  const now = Date.UTC(2026, 10, 15, 12, 0, 0);
  const s = now / 1000;
  assert.equal(relativeTime(s - 10, now), 'たった今');
  assert.equal(relativeTime(s - 300, now), '5分前');
  assert.equal(relativeTime(s - 7200, now), '2時間前');
  assert.match(relativeTime(s - 86400 * 3, now), /^11月1[12]日$/);
  assert.match(relativeTime(Date.UTC(2025, 4, 1) / 1000, now), /^2025年5月1日$/);
  // 設定 → タイムゾーン: the date is read in the chosen zone (2026-12-12).
  const lateUtc = Date.UTC(2026, 10, 10, 20, 0) / 1000; // 11/10 20:00 UTC = 11/11 05:00 in Tokyo
  assert.equal(relativeTime(lateUtc, Date.UTC(2026, 10, 15) , { timeZone: 'Asia/Tokyo' }), '11月11日');
  assert.equal(relativeTime(lateUtc, Date.UTC(2026, 10, 15), { timeZone: 'America/New_York' }), '11月10日');
  assert.equal(relativeTime(lateUtc, Date.UTC(2026, 10, 15), { timeZone: 'UTC', locale: 'en-US' }), 'Nov 10');
  assert.equal(relativeTime(Date.UTC(2025, 4, 1, 12) / 1000, Date.UTC(2026, 10, 15), { timeZone: 'UTC', locale: 'en-US' }), 'May 1, 2025');
  assert.deepEqual(parseNameRoute('neptune@QL1'), { name: 'neptune', chain: 'QL1' });
  assert.deepEqual(parseNameRoute('@alice@ID'), { name: 'alice', chain: 'ID' });
  assert.deepEqual(parseNameRoute('@alice@42Chain'), { name: 'alice', chain: 'ID' }, 'what CAWGRAM shows is also a link');
  assert.equal(parseNameRoute('alice@ETH'), null);
  assert.equal(parseNameRoute('<x>@ID'), null);
});

test('CAWGRAM opens only on its own address (or this PC)', async () => {
  const { assertCawgramOrigin } = await import('../src/runtime-policy.mjs');
  assert.doesNotThrow(() => assertCawgramOrigin(new URL('https://cawgram.pages.dev/#/')));
  assert.doesNotThrow(() => assertCawgramOrigin(new URL('http://127.0.0.1:5173/')));
  assert.throws(() => assertCawgramOrigin(new URL('http://cawgram.pages.dev/')));
  assert.throws(() => assertCawgramOrigin(new URL('https://cawgram.pages.dev.evil.test/')));
  assert.throws(() => assertCawgramOrigin(new URL('https://idgram-trial.pages.dev/')));
});

test('icons: which CAW NAME card each author is, the reads for them, and what is accepted (2026-12-12)', () => {
  const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  assert.equal(cardKey({ chain: 'ID', ref: ref(1), id: '1' }), 'ID:' + ref(1));
  assert.equal(cardKey({ chain: 'QL1', id: 190 }), 'QL1:190');
  for (const author of [null, {}, { chain: 'ID', ref: 'junk' }, { chain: 'ID', id: '1' }, { chain: 'QL1', id: 0 }, { chain: 'QL1', id: '190' }, { chain: 'ETH', id: 1 }]) {
    assert.equal(cardKey(author), null, JSON.stringify(author));
  }
  const many = Array.from({ length: 52 }, (_, i) => 'QL1:' + (i + 1));
  const reqs = cardRequests(['ID:' + ref(1), 'QL1:7', 'ID:' + ref(1), 'ID:junk', 'QL1:x', ...many]);
  assert.deepEqual(reqs.map((r) => [r.chain, r.values.length]), [['ID', 1], ['QL1', 50], ['QL1', 2]]);
  assert.deepEqual(reqs[0].values, [ref(1)]);
  assert.equal(reqs[1].values[0], '7');
  // Only asked keys, only inline SVG/PNG pictures.
  const got = acceptCards({ chain: 'QL1', values: ['7', '8', '9', '10'] },
    { cards: { 7: svg, 8: 'https://example.invalid/8.svg', 9: 'data:image/svg+xml,<svg onload="x()"/>', 11: svg, 10: svg.slice(0, 26) + 'A'.repeat(64_000) } });
  assert.deepEqual([...got.entries()], [['QL1:7', svg]]);
  assert.deepEqual([...acceptCards({ chain: 'ID', values: [ref(1)] }, { cards: { [ref(1)]: svg } }).keys()], ['ID:' + ref(1)]);
  assert.equal(acceptCards({ chain: 'ID', values: [ref(1)] }, null).size, 0);
  assert.equal(acceptCards({ chain: 'ID', values: ['__proto__'] }, JSON.parse('{"cards":{"__proto__":"' + svg + '"}}')).size, 1, 'a key is a key');
  // Not read now (the node was down): asked again later, only the asked ones (audit, 2026-12-12).
  assert.deepEqual(pendingCards({ chain: 'QL1', values: ['7', '8', '9'] }, { cards: {}, pending: [8, 9, 12] }), ['QL1:8', 'QL1:9']);
  assert.deepEqual(pendingCards({ chain: 'ID', values: [ref(1), ref(2)] }, { pending: [ref(2)] }), ['ID:' + ref(2)]);
  for (const body of [null, {}, { pending: 'x' }]) assert.deepEqual(pendingCards({ chain: 'QL1', values: ['7'] }, body), []);
});

test('post history: the versions and the deletion as the Indexer reads them back (2026-12-12)', () => {
  const tx = '0x' + 'f'.repeat(64);
  const h = historyModel({ postId: pid(3).toUpperCase().replace('0X', '0x'), deleted: true, deletion: { anchoredAt: '1763000900', txHash: tx },
    versions: [{ kind: 'post.create', text: 'first', media: 1, anchoredAt: '1763000250', txHash: tx },
      { kind: 'post.update', text: null, media: 0, anchoredAt: 'x', txHash: 'junk' }] }, pid(3));
  assert.deepEqual(h, { deleted: true, deletion: { time: 1763000900, tx },
    versions: [{ kind: 'post.create', text: 'first', media: 1, time: 1763000250, tx }, { kind: 'post.update', text: null, media: 0, time: null, tx: null }] });
  for (const bad of [null, {}, { postId: pid(4), versions: [{}] }, { postId: pid(3), versions: [] }]) assert.throws(() => historyModel(bad, pid(3)), /HISTORY_INVALID/);
  // Every version, however many (no cap, audit 2026-12-12).
  const many = Array.from({ length: 250 }, (_, i) => ({ kind: i ? 'post.update' : 'post.create', text: 'v' + i, media: 0, anchoredAt: String(1763000000 + i), txHash: tx }));
  const all = historyModel({ postId: pid(3), deleted: false, deletion: null, versions: many }, pid(3)).versions;
  assert.equal(all.length, 250);
  assert.equal(all.at(-1).text, 'v249');
});

test('follows and who liked / ReCAWed, newest first; links to 42GRAM, CAW SocialFi and the explorer (2026-12-12)', () => {
  const state = idState();
  state.snapshot.follows = [
    { accountRef: ref(2), target: ref(1), position: [10, 0, 0] }, { accountRef: ref(3), target: ref(1), position: [20, 0, 0] },
    { accountRef: ref(1), target: ref(2), position: [30, 0, 0] }];
  state.snapshot.likes = [{ postId: pid(1), accountRef: ref(2), position: [5, 0, 0] }, { postId: pid(1), accountRef: ref(3), position: [6, 0, 0] }];
  const m = idModel(state);
  assert.deepEqual(m.followsOf(ref(1), 'followers').map((a) => a.ref), [ref(3), ref(2)]);
  assert.deepEqual(m.followsOf(ref(1), 'following').map((a) => a.name), ['bob']);
  assert.deepEqual(m.actorsOf(pid(1).toUpperCase().replace('0X', '0x'), 'like').map((a) => a.ref), [ref(3), ref(2)]);
  assert.deepEqual(m.actorsOf(pid(1), 'recaw').map((a) => a.name), ['bob']);

  const caw = '0x' + 'ab'.repeat(32);
  assert.equal(socialFiPostUrl(caw.toUpperCase().replace('0X', '0x')), 'https://ql1-infinite42-guppy-histoire.github.io/caw-social-ql1/ja.html?post=' + caw);
  assert.equal(socialFiPostUrl(caw, 'en'), 'https://ql1-infinite42-guppy-histoire.github.io/caw-social-ql1/en.html?post=' + caw);
  assert.equal(socialFiPostUrl('0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470'), null, 'the first app\'s shared cawId');
  assert.equal(socialFiPostUrl(null), null);
  assert.equal(gramPostUrl('https://42g-testnet.pages.dev/', pid(1)), 'https://42g-testnet.pages.dev/#/post/' + pid(1));
  assert.equal(gramPostUrl('https://42g-testnet.pages.dev/', 'x'), null);
  assert.equal(nftUrl({ chain: 'ID', ref: ref(5) }, 'https://testnet-scan.infinitedrive.xyz'),
    'https://testnet-scan.infinitedrive.xyz/token/0x2c18e5b70723c345e02ab5937f8cf75d54dae556/instance/5');
  assert.equal(nftUrl({ chain: 'QL1', id: 190 }), 'https://scan.qom.network/token/0x864f08af11f6dc2c0de42562e4664d4f033d393f/instance/190');
  assert.equal(nftUrl({ chain: 'ID', ref: 'junk' }, 'x'), null);
  assert.equal(ql1Items([{ ...q(3), cawId: caw.toUpperCase().replace('0X', '0x') }])[0].cawId, caw);
  assert.equal(ql1Items([q(4)])[0].cawId, null);
  assert.deepEqual(ql1Accounts([{ id: 7, name: 'neptune' }, { id: 8, name: '<x>' }, { id: 0 }, null]),
    [{ chain: 'QL1', id: 7, name: 'neptune' }, { chain: 'QL1', id: 8, name: null }]);
  // 42 bookmarks keep their network (audit, 2026-12-12); "ID:<postId>" from before is the testnet's.
  assert.deepEqual(bookmarkKey('ID@421018001:' + pid(1)), { chain: 'ID', chainId: 421018001, id: pid(1) });
  assert.deepEqual(bookmarkKey('ID@421018:' + pid(1)), { chain: 'ID', chainId: 421018, id: pid(1) });
  assert.deepEqual(bookmarkKey('QL1:12'), { chain: 'QL1', id: '12' });
  for (const bad of ['ID:' + pid(1), 'ID@1:' + pid(1), 'ID@421018:0x12', 'QL1:x', 'ETH:1', '']) assert.equal(bookmarkKey(bad), null, bad);
  assert.equal(upgradeBookmark('ID:' + pid(1)), 'ID@421018001:' + pid(1));
  for (const other of ['ID@421018:' + pid(1), 'QL1:12', 'ID:0x12', '']) assert.equal(upgradeBookmark(other), null, other);
  assert.equal(bookmarkId({ chain: 'ID', key: 'ID:' + pid(1), id: pid(1).toUpperCase().replace('0X', '0x') }, 421018001), 'ID@421018001:' + pid(1));
  assert.equal(bookmarkId({ chain: 'ID', key: 'ID:' + pid(1), id: pid(1) }, 421018), 'ID@421018:' + pid(1));
  assert.equal(bookmarkId({ chain: 'QL1', key: 'QL1:12', seq: 12 }, 421018), 'QL1:12');
  for (const [post, chain] of [[{ chain: 'ID', id: pid(1) }, 1], [{ chain: 'ID', id: '0x12' }, 421018], [{ chain: 'QL1', key: 'QL1:recaw:12' }, 421018], [null, 421018]]) {
    assert.equal(bookmarkId(post, chain), null, JSON.stringify(post));
  }
});

test('a shared post\'s address keeps its 42 network; only a known network is read back (2026-12-12 audit)', () => {
  assert.equal(sharedPostHash({ chain: 'ID', id: pid(1).toUpperCase().replace('0X', '0x') }, 421018001), '#/post/ID/' + pid(1) + '?net=421018001');
  assert.equal(sharedPostHash({ chain: 'ID', id: pid(1) }, 421018), '#/post/ID/' + pid(1) + '?net=421018');
  assert.equal(sharedPostHash({ chain: 'QL1', seq: 13776903000000 }, 421018001), '#/post/QL1/13776903000000');
  for (const [post, chain] of [[{ chain: 'ID', id: '0x12' }, 421018001], [{ chain: 'ID', id: pid(1) }, 1], [{ chain: 'QL1', seq: 'x' }, 421018], [null, 421018]]) {
    assert.equal(sharedPostHash(post, chain), null, JSON.stringify(post));
  }
  assert.equal(sharedNetwork('421018001'), 421018001);
  assert.equal(sharedNetwork('421018'), 421018);
  for (const bad of [null, '', '1', '421018001x', ' 421018', 'toString', '__proto__', 421018]) assert.equal(sharedNetwork(bad), null, String(bad));
});

test('a deleted 42Channel topic: its title is not given, on the topic or on its comments (2026-12-12, the owner)', () => {
  const state = idState();
  state.profile = { chainId: 421018001 };
  const at = 1763000500;
  state.snapshot.posts.push(
    { postId: pid(20), accountRef: ref(1), text: '消したいタイトル\n本文', media: [], deleted: true, anchoredAt: String(at), blockNumber: 450, space: '42gram.bbs' },
    { postId: pid(21), accountRef: ref(2), text: 'comment', media: [], deleted: false, anchoredAt: String(at + 1), blockNumber: 451, replyTo: pid(20), space: '42gram.bbs' },
    { postId: pid(22), accountRef: ref(1), text: 'reply', media: [], deleted: false, anchoredAt: String(at + 2), blockNumber: 452, replyTo: pid(21) });
  const m = idModel(state, { chainId: 421018001 });
  const topic = m.post('ID:' + pid(20));
  assert.deepEqual(topic.board, { kind: 'topic', topicKey: 'ID:' + pid(20), title: null, deleted: true });
  assert.equal(topic.text, '消したいタイトル\n本文', 'kept for 「内容を表示」');
  for (const id of [pid(21), pid(22)]) assert.deepEqual(m.post('ID:' + id).board, { kind: 'comment', topicKey: 'ID:' + pid(20), title: null, deleted: true });
  assert.deepEqual(m.search('消したい'), [], 'not found by its title either');
});
