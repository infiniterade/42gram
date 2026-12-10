// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import * as data from '../src/bbs-data.mjs';
import {
  CLOSING_NO, COMMENT_LIMIT, TEXT_LIMIT, TITLE_LIMIT, anchorsOf, backLinks, closingNote, commentLink,
  commentText, continuationDraft, expandAnchors, heatTier, nextPartTitle, parseBbsRoute,
  summarizeVotes, textLength, textParts, topicLink, boardAddress, topicRoom, topicProblem, topicText, BBS_SPACE, spacesOf,
  SHARE_COMMENT, SHARE_TOPIC, shareText, ANCHOR_LENGTH, anchorText,
  cidFromBytes, cidToBytes, photosOf, boardHosts, siteBoardHosts
} from '../src/bbs-data.mjs';
import { createHash } from 'node:crypto';
import { shortPostId } from '../src/short-id.mjs';
import { SITES } from '../src/site-config.mjs';

const HOST = '42g.pages.dev';
// The board of the production site (42g.pages.dev): what most tests read with.
const HOSTS = [HOST];
const buildBoard = (snapshot, options = {}) => data.buildBoard(snapshot, { hosts: HOSTS, ...options });
const { parseTopicText, withoutSpaces, shareProblem, titleProblem } = data;
const boardLinkParts = (text, hosts = HOSTS) => data.boardLinkParts(text, hosts);
const ref = (n) => 'cawdbp:eip155:421018:0x' + 'ab'.repeat(20) + ':' + n;
// Ids whose first 8 bytes differ, so every short id is distinct.
const id = (n) => '0x' + n.toString(16).padStart(16, '0') + 'cd'.repeat(24);

/** A snapshot made of posts listed in chain order (block n for the n-th). */
function snapshotOf(list, extra = {}) {
  const posts = [], anchors = [];
  list.forEach((p, i) => {
    const postId = p.postId || id(i + 1);
    posts.push({ accountRef: p.by || ref(1), postId, text: p.text, createdAt: String(1000 + i), anchoredAt: String(2000 + i),
      blockNumber: 10 + i, media: [], deleted: Boolean(p.deleted), replyTo: p.replyTo ?? null, ...(p.editedAt ? { editedAt: p.editedAt } : {}),
      ...(p.space ? { space: p.space } : {}) });
    anchors.push({ position: [10 + i, 0, 0], admission: 'VALID_PENDING_FINALITY', kind: 'post.create', eventCommitment: postId, accountRef: p.by || ref(1) });
  });
  // The Indexer lists posts by hash, not by time.
  posts.sort((a, b) => b.postId.localeCompare(a.postId));
  return { posts, anchors, likes: [], recaws: [], follows: [], ...extra };
}
// A topic as the board records it: its words, in the board's place (space).
const topicPost = (title, body = '') => ({ text: topicText({ title, body }), space: BBS_SPACE });

test('a topic is a post of the board\'s place (space 42gram.bbs) with no replyTo; its first line is the title', () => {
  assert.equal(BBS_SPACE, '42gram.bbs');
  const text = topicText({ title: '  雑談スレ ', body: 'なんでも\n書いてね' });
  assert.equal(text, '雑談スレ\nなんでも\n書いてね');
  assert.deepEqual(parseTopicText(text), { title: '雑談スレ', body: 'なんでも\n書いてね' });
  assert.deepEqual(parseTopicText('\nタイトルだけ\n\n'), { title: 'タイトルだけ', body: '' });
  // Written on another screen with no words (photos only): untitled.
  assert.deepEqual(parseTopicText(''), { title: '（タイトルなし）', body: '' });
  assert.equal(boardAddress('https://42g.pages.dev/'), '42g.pages.dev/bbs/');
  const board = buildBoard(snapshotOf([topicPost('雑談スレ'), { text: 'ふつうの投稿' }, { text: 'ほかの場所', space: 'other.app' }]));
  assert.deepEqual(board.topics.map((t) => t.title), ['雑談スレ']);
});

test('titles: one line, up to the limit; the whole topic within 420', () => {
  assert.equal(titleProblem(''), 'タイトルを入れてください。');
  assert.match(titleProblem('a\nb'), /1行/);
  assert.equal(titleProblem('あ'.repeat(TITLE_LIMIT)), '');
  assert.match(titleProblem('あ'.repeat(TITLE_LIMIT + 1)), /以内/);
  const title = 'タイトル';
  const room = topicRoom(title);
  assert.equal(room, TEXT_LIMIT - textLength(title) - 1); // no marker line any more
  assert.equal(textLength(topicText({ title, body: 'x'.repeat(room) })), TEXT_LIMIT);
  assert.throws(() => topicText({ title, body: 'x'.repeat(room + 1) }), /420文字/);
});

test('the topic post is comment 1; the replies follow in chain order from 2; replies to comments count too', () => {
  const s = snapshotOf([
    topicPost('質問スレ'),
    { text: 'いち', replyTo: id(1), by: ref(2) },
    { text: '別の投稿' },
    { text: 'に', replyTo: id(1) },
    { text: '42GRAM から 1 への返信', replyTo: id(2), by: ref(3) },
    { text: '関係ない返信', replyTo: id(3) }
  ]);
  const board = buildBoard(s);
  assert.equal(board.topics.length, 1);
  const topic = board.topics[0];
  assert.equal(topic.title, '質問スレ');
  assert.deepEqual(topic.comments.map((c) => [c.no, c.head ? 'head' : c.post.text, c.parentNo]),
    [[1, 'head', 0], [2, 'いち', 0], [3, 'に', 0], [4, '42GRAM から 1 への返信', 2]]);
  assert.equal(topic.comments[0].post, topic.post);
  assert.equal(topic.count, 4);
  assert.deepEqual(board.resolve(shortPostId(id(4))), { topic, no: 3 });
  assert.deepEqual(board.resolve(topic.short), { topic, no: 1 });
  assert.equal(board.topic(topic.short), topic);
  assert.equal(board.topic(shortPostId(id(2))), null);
  assert.equal(board.resolve(shortPostId(id(3))), null);
  assert.equal(topic.lastAt, '2004');
});

test('the topic with the newest comment comes first (age)', () => {
  const s = snapshotOf([
    topicPost('A'), topicPost('B'), topicPost('C'),
    { text: 'A に書く', replyTo: id(1) }
  ]);
  assert.deepEqual(buildBoard(s).topics.map((t) => t.title), ['A', 'C', 'B']);
});

test('only 1 … 1000 are comments (the topic post and 999 replies); the rest are overflow and do not bump the topic', () => {
  const list = [topicPost('長いスレ'), topicPost('ほかのスレ')];
  for (let i = 0; i < COMMENT_LIMIT + 3; i++) {
    list.push({ text: 'c' + (i + 1), replyTo: id(1) });
    if (i === COMMENT_LIMIT - 1) list.push({ text: 'ほかに書く', replyTo: id(2) });
  }
  const board = buildBoard(snapshotOf(list));
  const long = board.topics.find((t) => t.title === '長いスレ');
  assert.equal(long.count, COMMENT_LIMIT);
  assert.equal(long.closed, true);
  assert.equal(long.overflow, 4);
  assert.equal(long.comments.at(-1).no, COMMENT_LIMIT);
  assert.equal(long.comments.at(-1).post.text, 'c999');
  // The replies after 1000 came last on the chain, yet ほかのスレ stays on top.
  assert.deepEqual(board.topics.map((t) => t.title), ['ほかのスレ', '長いスレ']);
  assert.equal(closingNote().no, CLOSING_NO);
  assert.match(closingNote().text, /新しいトピック/);
});

test('a deleted comment keeps its number; a deleted topic leaves the list but its link still opens', () => {
  const s = snapshotOf([
    topicPost('消えるスレ'),
    { text: 'one', replyTo: id(1), deleted: true },
    { text: 'two', replyTo: id(1) },
    { ...topicPost('消したスレ'), deleted: true }
  ]);
  const board = buildBoard(s);
  assert.deepEqual(board.topics.map((t) => t.title), ['消えるスレ']);
  assert.deepEqual(board.topics[0].comments.map((c) => [c.no, c.deleted]), [[1, false], [2, true], [3, false]]);
  assert.equal(board.topic(shortPostId(id(4))).deleted, true);
});

test('>>N is recorded as >> and the short id of comment N (13 characters); several in one comment', () => {
  const s = snapshotOf([topicPost('アンカー'), { text: 'a', replyTo: id(1) }, { text: 'b', replyTo: id(1) }, { text: 'c', replyTo: id(1) }]);
  const topic = buildBoard(s).topics[0];
  // >>1 is the topic post; the replies a, b, c are >>2, >>3, >>4.
  const out = commentText('>>1 >>３\nそれな≫2abc', topic, HOST);
  assert.equal(out.text, anchorText(id(1)) + ' ' + anchorText(id(3)) + '\nそれな' + anchorText(id(2)) + ' abc');
  assert.deepEqual(out.anchors, [1, 3, 2]);
  assert.equal(anchorText(id(2)), '>>' + shortPostId(id(2)));
  assert.equal(textLength(anchorText(id(2))), ANCHOR_LENGTH);
  // Typed ">>3" costs 13 in the 420, not 3.
  assert.equal(textLength(commentText('>>1', topic, HOST).text), ANCHOR_LENGTH);
  assert.equal(expandAnchors('see>>2', topic, HOST).text, 'see' + anchorText(id(2)));
  // An anchor pasted as recorded stays as it is (also one whose id starts with digits).
  const pasted = anchorText(id(3)) + ' と >>1';
  assert.equal(expandAnchors(pasted, topic, HOST).text, anchorText(id(3)) + ' と ' + anchorText(id(1)));
  const digits = '>>' + '3' + shortPostId(id(4)).slice(1);
  assert.equal(expandAnchors(digits + ' x', topic, HOST).text, digits + ' x');
  assert.equal(expandAnchors('>>4', topic, HOST).text, anchorText(id(4)));
  assert.throws(() => expandAnchors('>>5', topic, HOST), />>5 はまだありません（このトピックは 4 番までです）/);
  assert.throws(() => expandAnchors('>>0', topic, HOST), /まだありません/);
  assert.throws(() => commentText('   ', topic, HOST), /コメントを入れて/);
  assert.equal(expandAnchors('>3 と >>> そのまま', topic, HOST).text, '>3 と >>> そのまま');
});

test('the board shows anchors as >>N, in this topic or another; board links too; unknown ones stay text', () => {
  const list = [topicPost('一'), { text: 'x', replyTo: id(1) }, topicPost('二')];
  const first = buildBoard(snapshotOf(list)).topics.find((t) => t.title === '一');
  const text = 'これ ' + anchorText(id(2)) + ' と前スレ ' + anchorText(id(1)) + ' と ' + anchorText(id(99)) +
    ' とリンク https://42g.pages.dev/bbs/#/r/' + shortPostId(id(2)) + ' と ' + anchorText(id(2)) + 'x' +
    ' とよそ https://other.host/bbs/#/r/' + shortPostId(id(2));
  list.push({ text, replyTo: id(3) });
  const board = buildBoard(snapshotOf(list));
  const second = board.topics.find((t) => t.title === '二');
  const parts = textParts(text + ' と ' + anchorText(id(3)), board, second);
  assert.deepEqual(parts.map((p) => p.type === 'text' ? p.text : ['>>' + p.no, p.topic.title, p.here, p.head]), [
    'これ ', ['>>2', '一', false, false], ' と前スレ ', ['>>1', '一', false, true], ' と ' + anchorText(id(99)) + ' とリンク ',
    ['>>2', '一', false, false], ' と ' + anchorText(id(2)) + 'x とよそ https://other.host/bbs/#/r/' + shortPostId(id(2)) + ' と ',
    ['>>1', '二', true, true]
  ]);
  assert.equal(first.short, shortPostId(id(1)));
});

test('back links: which comments point at each comment (1 included)', () => {
  const list = [topicPost('逆参照'), { text: 'a', replyTo: id(1) }, { text: 'b', replyTo: id(1) }];
  const board0 = buildBoard(snapshotOf(list));
  const topic0 = board0.topics[0];
  list.push({ text: commentText('>>1 >>2', topic0, HOST).text, replyTo: id(1) });
  list.push({ text: 'ほかの画面で 2 に返信', replyTo: id(2) });
  list.push({ text: commentText('>>1', topic0, HOST).text, replyTo: id(1), deleted: true });
  const board = buildBoard(snapshotOf(list));
  const topic = board.topics[0];
  assert.deepEqual(anchorsOf(topic.comments[3], board, topic), [1, 2]);
  assert.equal(topic.comments[4].parentNo, 2);
  assert.deepEqual([...backLinks(topic, board)].sort(), [[1, [4]], [2, [4, 5]]]);
});

test('a range >>2-6 (2026-12-02): recorded as two anchors with "-", read back as one; it points at every comment in it', () => {
  const list = [topicPost('範囲'), ...Array.from({ length: 7 }, (_, i) => ({ text: 'c' + (i + 2), replyTo: id(1) }))];
  const board0 = buildBoard(snapshotOf(list));
  const topic0 = board0.topics[0];
  const range = anchorText(id(2)) + '-' + anchorText(id(6));
  // The ways to write it (half / full width, 〜, >>A->>B), each 27 characters in the record.
  for (const typed of ['>>2-6', '＞＞２－６', '>>2〜6', '>>2->>6', '>>2 - 6']) {
    const out = commentText(typed + ' それな', topic0, HOST);
    assert.equal(out.text, range + ' それな', typed);
    assert.deepEqual(out.anchors, [2, 3, 4, 5, 6], typed);
  }
  assert.equal(textLength(range), ANCHOR_LENGTH * 2 + 1);
  // Backwards is not a range: the first anchor, and the rest as written.
  assert.equal(expandAnchors('>>6-2', topic0, HOST).text, anchorText(id(6)) + '-2');
  assert.equal(expandAnchors('>>6->>2', topic0, HOST).text, anchorText(id(6)) + '-' + anchorText(id(2)));
  // A start the topic does not have stops it; an end it does not have is not a range (audit
  // 2026-12-02: ">>5-2024年版" is comment 5 and the words "-2024年版").
  assert.throws(() => expandAnchors('>>9-12', topic0, HOST), />>9 はまだありません/);
  assert.equal(expandAnchors('>>2-9', topic0, HOST).text, anchorText(id(2)) + '-9');
  assert.equal(expandAnchors('>>5-2024年版', topic0, HOST).text, anchorText(id(5)) + '-2024年版');
  assert.deepEqual(expandAnchors('>>5-2024年版', topic0, HOST).anchors, [5]);
  // A dash on the next line is not a range (audit 2026-12-02).
  for (const typed of ['>>3\n- 5個買った', '>>3\n-5', '>>3 \n 〜 5', '>>3\r\n-5']) {
    assert.equal(expandAnchors(typed, topic0, HOST).text, anchorText(id(3)) + typed.replace(/\r\n/, '\n').slice(3), JSON.stringify(typed));
    assert.deepEqual(expandAnchors(typed, topic0, HOST).anchors, [3], JSON.stringify(typed));
  }
  // Spaces and a full-width space on the same line still make one.
  assert.equal(expandAnchors('>>2\u3000〜\u30006', topic0, HOST).text, range);
  // Shown as one anchor >>2-6; backwards as two.
  list.push({ text: range + ' それな', replyTo: id(1) });
  list.push({ text: anchorText(id(6)) + '-' + anchorText(id(2)), replyTo: id(1) });
  const board = buildBoard(snapshotOf(list));
  const topic = board.topics[0];
  const shown = (text) => textParts(text, board, topic).map((p) => (p.type === 'text' ? p.text : '>>' + p.no + (p.to ? '-' + p.to : '')));
  assert.deepEqual(shown(range + ' それな'), ['>>2-6', ' それな']);
  assert.deepEqual(shown(anchorText(id(6)) + '-' + anchorText(id(2))), ['>>6', '-', '>>2']);
  // Every comment in the range gets the reply (back link): 2, 3, 4, 5 and 6 from comment 9.
  assert.deepEqual(anchorsOf(topic.comments[8], board, topic), [2, 3, 4, 5, 6]);
  const backs = backLinks(topic, board);
  for (const no of [3, 4, 5]) assert.deepEqual(backs.get(no), [9], String(no));
  assert.deepEqual(backs.get(2), [9, 10]);
});

test('heat: more ❤ makes a higher step', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9, 10, 19, 20, 500].map(heatTier), [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
});

test('votes: ❤ and 👎 counts and your own; no 👎 from an Indexer that predates it', () => {
  const a = id(1), b = id(2);
  const votes = summarizeVotes({
    likes: [{ accountRef: ref(1), postId: a }, { accountRef: ref(2), postId: a.toUpperCase().replace('0X', '0x') }],
    bads: [{ accountRef: ref(2), postId: b }]
  }, ref(2));
  assert.equal(votes.bads, true);
  assert.equal(votes.likeCount(a), 2);
  assert.equal(votes.badCount(b), 1);
  assert.equal(votes.liked(a), true);
  assert.equal(votes.badded(b), true);
  assert.equal(votes.badded(a), false);
  assert.equal(summarizeVotes({ likes: [] }).bads, false);
});

test('continuation: Part numbers go up, and the new topic links the old one', () => {
  assert.equal(nextPartTitle('雑談スレ'), '雑談スレ Part2');
  assert.equal(nextPartTitle('雑談スレ Part9'), '雑談スレ Part10');
  assert.equal(nextPartTitle('雑談 その２'), '雑談 その3');
  const long = nextPartTitle('あ'.repeat(TITLE_LIMIT));
  assert.equal(textLength(long), TITLE_LIMIT);
  assert.match(long, /… Part2$/);
  const board = buildBoard(snapshotOf([topicPost('雑談スレ Part1')]));
  const draft = continuationDraft(board.topics[0]);
  assert.deepEqual(draft, { title: '雑談スレ Part2', body: '前のトピック：' + anchorText(id(1)) });
  assert.doesNotThrow(() => topicText(draft));
});

test('routes', () => {
  const s = shortPostId(id(7));
  assert.deepEqual(parseBbsRoute(''), { view: 'topics' });
  assert.deepEqual(parseBbsRoute('#/'), { view: 'topics' });
  assert.deepEqual(parseBbsRoute('#/t/' + s), { view: 'topic', short: s, no: 0 });
  assert.deepEqual(parseBbsRoute('#/t/' + s + '/12'), { view: 'topic', short: s, no: 12 });
  assert.deepEqual(parseBbsRoute('#/r/' + s), { view: 'anchor', short: s });
  assert.deepEqual(parseBbsRoute('#/new'), { view: 'new', from: null });
  assert.deepEqual(parseBbsRoute('#/new/' + s), { view: 'new', from: s });
  assert.deepEqual(parseBbsRoute('#/t/short'), { view: 'topics' });
  assert.deepEqual(parseBbsRoute('#/login'), { view: 'login' });
});

test('42GRAM shows the common timeline: posts in any place, every reply under them, their likes and reCAWs left out; anchors stay', () => {
  const list = [
    { text: 'ふつうの投稿' },
    topicPost('掲示板のトピック'),
    // A comment written on a screen that sets no space: in its thread's place all the same.
    { text: 'コメント', replyTo: id(2) },
    { text: 'コメントへの返信', replyTo: id(3), deleted: true, space: BBS_SPACE },
    { text: 'ふつうの返信', replyTo: id(1) },
    // The old marker as words: an ordinary post now.
    { text: '見て\n42g.pages.dev/bbs/' }
  ];
  for (let i = 0; i < COMMENT_LIMIT + 1; i++) list.push({ text: 'c', replyTo: id(2) });
  const s = snapshotOf(list, {
    likes: [{ accountRef: ref(2), postId: id(1) }, { accountRef: ref(2), postId: id(3) }],
    recaws: [{ accountRef: ref(3), postId: id(2) }, { accountRef: ref(3), postId: id(5) }],
    bads: [{ accountRef: ref(2), postId: id(3) }],
    follows: [{ accountRef: ref(2), target: ref(1) }],
    transfers: [{ accountRef: ref(1) }]
  });
  const shown = withoutSpaces(s);
  assert.deepEqual(shown.posts.map((p) => p.text).sort(), ['ふつうの投稿', 'ふつうの返信', '見て\n42g.pages.dev/bbs/'].sort());
  assert.deepEqual(shown.likes.map((x) => x.postId), [id(1)]);
  assert.deepEqual(shown.recaws.map((x) => x.postId), [id(5)]);
  assert.deepEqual(shown.bads, []);
  assert.equal(shown.anchors, s.anchors);
  assert.equal(shown.follows, s.follows);
  assert.equal(shown.transfers, s.transfers);
  // Nothing of the board: the same snapshot, untouched.
  const plain = snapshotOf([{ text: 'a' }, { text: 'b', replyTo: id(1) }]);
  assert.equal(withoutSpaces(plain), plain);
  assert.equal(withoutSpaces(null), null);
  // Another screen's place is left out too (42GRAM shows the common timeline only).
  const other = snapshotOf([{ text: 'x', space: 'cawgram.chat' }, { text: 'y', replyTo: id(1) }, { text: 'z' }]);
  assert.deepEqual(withoutSpaces(other).posts.map((p) => p.text), ['z']);
});

test('「42GRAM に投稿する」: the words, and they stay on 42GRAM (not a topic, not hidden)', () => {
  const list = [topicPost('雑談スレ', 'なんでも\n書いてね'), { text: 'a', replyTo: id(1) }];
  const board = buildBoard(snapshotOf(list));
  const topic = board.topics[0];
  const forTopic = shareText({ kind: 'topic', topic }, HOST);
  // The title in 『』, the words in 「」 (2026-12-02), for a topic as for a comment.
  assert.equal(forTopic, SHARE_TOPIC + '\n『雑談スレ』\n「なんでも\n書いてね」\nhttps://' + topicLink(id(1), HOST));
  const forComment = shareText({ kind: 'comment', topic, postId: id(2), body: '  >>1 それな\n' }, HOST);
  assert.equal(forComment, SHARE_COMMENT + '\n『雑談スレ』\n「>>1 それな」\nhttps://' + commentLink(id(2), HOST));
  // A comment of photos only: no 「」.
  assert.equal(shareText({ kind: 'comment', topic, postId: id(2), body: '' }, HOST), SHARE_COMMENT + '\n『雑談スレ』\nhttps://' + commentLink(id(2), HOST));
  // A topic with no text: title and link only.
  const bare = buildBoard(snapshotOf([topicPost('タイトルだけ')])).topics[0];
  assert.equal(shareText({ kind: 'topic', topic: bare }, HOST), SHARE_TOPIC + '\n『タイトルだけ』\nhttps://' + topicLink(id(1), HOST));
  // A title of the full 60 stays whole.
  const longTitle = buildBoard(snapshotOf([topicPost('あ'.repeat(TITLE_LIMIT))])).topics[0];
  assert.match(shareText({ kind: 'topic', topic: longTitle }, HOST), new RegExp('『あ{' + TITLE_LIMIT + '}』'));
  // Long words are cut so that the whole fits in 420.
  const long = shareText({ kind: 'comment', topic, postId: id(2), body: 'あ'.repeat(TEXT_LIMIT) }, HOST);
  assert.equal(textLength(long), TEXT_LIMIT);
  assert.match(long, /\n「あ+…」\nhttps:/);
  assert.equal(shareProblem(long), '');
  assert.equal(shareProblem(forTopic), '');
  assert.match(shareProblem('   '), /入れて/);
  // The old marker as the last line: an ordinary post now (it was refused before).
  assert.equal(shareProblem('見て\n42g.pages.dev/bbs/'), '');
  assert.match(shareProblem('x'.repeat(TEXT_LIMIT + 1)), /420文字/);
  // Posted as a normal post, it is not taken for the board, so 42GRAM shows it.
  const shared = snapshotOf([...list, { text: forTopic }, { text: forComment }]);
  assert.equal(withoutSpaces(shared).posts.length, 2);
  // On the board, its link reads as >>2 (the reply; the topic post is >>1).
  assert.deepEqual(textParts(forComment, buildBoard(shared), topic).filter((p) => p.type === 'anchor').map((p) => p.no), [2]);
});

test('42GRAM links board links of its own address (to its own /bbs/), and nothing else', () => {
  const short = shortPostId(id(1));
  const parts = boardLinkParts('見て https://evil.example/bbs/#/t/' + short + ' と https://example.com と 42g.pages.dev/bbs/#/r/' + short +
    ' と https://42g.pages.dev/bbs/#/t/' + short);
  assert.deepEqual(parts.map((p) => p.link ? [p.link.kind, p.link.short, p.text] : p.text), [
    '見て https://evil.example/bbs/#/t/' + short + ' と https://example.com と ', ['r', short, '42g.pages.dev/bbs/#/r/' + short],
    ' と ', ['t', short, 'https://42g.pages.dev/bbs/#/t/' + short]
  ]);
  // A page with no board (no hosts) links nothing.
  assert.deepEqual(boardLinkParts('42g.pages.dev/bbs/#/r/' + short, []), [{ text: '42g.pages.dev/bbs/#/r/' + short }]);
  assert.deepEqual(boardLinkParts('ただの文'), [{ text: 'ただの文' }]);
  assert.deepEqual(boardLinkParts(''), []);
});

test('photos: the Indexer keeps cidBytes; the board shows the same "b…" CID as 42GRAM', () => {
  // CIDv1 raw sha2-256 of no bytes: a well-known value.
  const hex = '0x01551220' + createHash('sha256').update(new Uint8Array()).digest('hex');
  const cid = 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku';
  assert.equal(cidFromBytes(hex), cid);
  assert.equal(cidToBytes(cid), hex);
  assert.equal(cidFromBytes('0x12'), null);
  assert.equal(cidToBytes('Qm…'), null);
  const post = { media: [{ cidBytes: hex, mime: 'image/webp', sizeBytes: '1234' }, { cidBytes: 'bad', mime: 'image/png', sizeBytes: '1' }] };
  assert.deepEqual(photosOf(post), [{ cid, mime: 'image/webp', sizeBytes: 1234 }]);
  assert.deepEqual(photosOf({}), []);
});

test('a comment may be photos only; with no photos it needs words', () => {
  const topic = buildBoard(snapshotOf([topicPost('写真スレ')])).topics[0];
  assert.throws(() => commentText('  ', topic, HOST), /コメントを入れて/);
  assert.equal(commentText('  ', topic, HOST, { photos: 1 }).text, '');
  assert.equal(commentText('>>1', topic, HOST, { photos: 2 }).text, anchorText(id(1)));
});

test('the place is set when a post is written: an edited topic stays one, a timeline post cannot be edited into one', () => {
  // A topic edited on another screen (its words change; post.update has no space).
  const edited = snapshotOf([{ ...topicPost('あとで編集された'), editedAt: '1800000500' }, { text: 'ほかの人の返信', replyTo: id(1), by: ref(2) }]);
  assert.equal(buildBoard(edited).topics.length, 1);
  assert.equal(withoutSpaces(edited).posts.length, 0);
  // A timeline post edited to look like a topic (the old marker): still on 42GRAM, with its replies.
  const timeline = snapshotOf([{ text: '雑談\n42g.pages.dev/bbs/', editedAt: '1800000500' }, { text: 'ほかの人の返信', replyTo: id(1), by: ref(2) }]);
  assert.equal(buildBoard(timeline).topics.length, 0);
  assert.equal(withoutSpaces(timeline), timeline);
});

test('space decides, not words: the old marker is an ordinary post; a reply\'s own space does not move it', () => {
  // The words of the old marker (until 2026-12-01) make nothing a topic any more.
  for (const text of ['雑談\n42g.pages.dev/bbs/', '昔よく見てた掲示板\nhttps://2ch.net/bbs/', 'r/bbs']) {
    const s = snapshotOf([{ text }]);
    assert.equal(buildBoard(s).topics.length, 0, text);
    assert.equal(withoutSpaces(s), s, text);
  }
  // A reply carrying the board's space under a timeline post is the timeline's (its thread decides).
  const s = snapshotOf([{ text: 'ふつうの投稿' }, { text: 'まぎれた返信', replyTo: id(1), space: BBS_SPACE }]);
  assert.equal(spacesOf(s.posts).size, 0);
  assert.equal(withoutSpaces(s), s);
  // A topic of another place is not this board's.
  assert.equal(buildBoard(snapshotOf([{ text: '別の掲示板', space: '42gram.bbs2' }])).topics.length, 0);
  // Links to the board: this site's address, and the ones it had before (site-config.mjs formerHosts).
  const moved = siteBoardHosts({ host: 'new.example', formerHosts: ['42g.pages.dev', 'https://Old.Example/'] });
  assert.deepEqual(moved, ['new.example', '42g.pages.dev', 'old.example']);
  assert.deepEqual(siteBoardHosts(SITES.production), ['42g.pages.dev']);
  assert.deepEqual(siteBoardHosts(SITES.rehearsal), ['idgram-rehearsal.pages.dev']);
  assert.deepEqual(boardHosts(['42g.pages.dev', '42G.pages.dev/', 'not a host', '']), ['42g.pages.dev']);
  // Titles: any one line within the limit (an address too).
  assert.equal(titleProblem('42g.pages.dev/bbs/'), '');
});


test('a new topic needs words in its first post (2026-12-06, the owner)', () => {
  assert.equal(topicProblem({ title: '雑談スレ', body: '' }), '本文を入れてください。');
  assert.equal(topicProblem({ title: '雑談スレ', body: ' \n  ' }), '本文を入れてください。');
  assert.equal(topicProblem({ title: '', body: 'なんでも' }), 'タイトルを入れてください。');
  assert.equal(topicProblem({ title: '雑談スレ', body: 'なんでも' }), '');
  assert.match(topicProblem({ title: '雑談スレ', body: 'x'.repeat(TEXT_LIMIT) }), /420文字/);
  // A continuation starts with a line pointing at the topic before it, so it can be started as it is.
  const board = buildBoard(snapshotOf([topicPost('雑談スレ Part1')]));
  assert.equal(topicProblem(continuationDraft(board.topics[0])), '');
  // A topic without words written elsewhere is still read (comment 1 shows the title).
  assert.equal(buildBoard(snapshotOf([topicPost('本文なし')])).topics[0].body, '');
});
