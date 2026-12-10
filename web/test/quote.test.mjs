// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { SHORT_ID_LENGTH, commentLimit, quoteIndex, quoteLink, quoteText, shortPostId, splitQuote } from '../src/quote.mjs';

const id = (n) => '0x' + n.toString(16).padStart(2, '0').repeat(32);
const HOST = '42g.pages.dev';

test('short ids: 11 base58 characters from the first 8 bytes, the same for upper and lower case', () => {
  const short = shortPostId(id(0xab));
  assert.equal(short.length, SHORT_ID_LENGTH);
  assert.match(short, /^[1-9A-HJ-NP-Za-km-z]{11}$/);
  assert.equal(shortPostId(id(0xab).toUpperCase().replace('0X', '0x')), short);
  assert.equal(shortPostId('0x' + '0'.repeat(64)), '11111111111');
  assert.equal(shortPostId('0x' + 'f'.repeat(64)), 'jpXCZedGfVQ');
  assert.notEqual(shortPostId(id(1)), shortPostId(id(2)));
  assert.throws(() => shortPostId('0x12'), /INVALID_POST_ID/);
});

test('the quote text: comment, line break, short link; the comment limit keeps it within 420', () => {
  const link = quoteLink(id(7), HOST);
  assert.equal(link, HOST + '/#/q/' + shortPostId(id(7)));
  assert.equal(link.length, 29);
  assert.equal(commentLimit(id(7), HOST), 420 - 29 - 1);
  assert.equal(quoteText('いいね  \n', id(7), HOST), 'いいね\n' + link);
  assert.equal(quoteText('', id(7), HOST), link);
  assert.equal([...quoteText('あ'.repeat(390), id(7), HOST)].length, 420);
  assert.throws(() => quoteText('あ'.repeat(391), id(7), HOST));
  // A link with another site's address (an older one, or CAWGRAM's) is read the same way.
  assert.deepEqual(splitQuote('これ\nidgram.pages.dev/#/q/' + shortPostId(id(7))), { comment: 'これ', short: shortPostId(id(7)), own: true });
  assert.deepEqual(splitQuote('いいね\n' + link), { comment: 'いいね', short: shortPostId(id(7)), own: true });
  assert.deepEqual(splitQuote(link), { comment: '', short: shortPostId(id(7)), own: true });
  assert.deepEqual(splitQuote('a\nhttps://other.example:8080/#/q/' + shortPostId(id(7)) + ' '), { comment: 'a', short: shortPostId(id(7)), own: true });
  for (const text of ['いいね ' + link, link + '\nあとがき', 'ふつうの投稿', 'x\nhost/#/q/0OIl0OIl0OI', '']) assert.equal(splitQuote(text), null);
});

test('quote index: finds the quoted post, merges the ReCAW of the same account, ignores the rest', () => {
  const A = 'cawdbp:eip155:421018:0x' + '11'.repeat(20) + ':1', B = A.replace(/1$/, '2');
  const quoted = { postId: id(1), accountRef: B, text: 'もと', replyTo: null };
  const quote = { postId: id(2), accountRef: A, text: 'これ\n' + quoteLink(id(1), HOST), replyTo: null };
  const plain = { postId: id(3), accountRef: A, text: 'ふつう', replyTo: null };
  const reply = { postId: id(4), accountRef: A, text: 'x\n' + quoteLink(id(1), HOST), replyTo: id(1) };
  const self = { postId: id(5), accountRef: A, text: quoteLink(id(5), HOST), replyTo: null };
  const unknown = { postId: id(6), accountRef: A, text: quoteLink(id(9), HOST), replyTo: null };
  const index = quoteIndex([quoted, quote, plain, reply, self, unknown]);
  assert.equal(index.postOf(shortPostId(id(1))), quoted);
  assert.deepEqual(index.quoteOf(quote), { comment: 'これ', quoted, own: true });
  for (const post of [plain, reply, self, unknown, null]) assert.equal(index.quoteOf(post), null);
  assert.equal(index.merged(A.toUpperCase(), id(1).toUpperCase().replace('0X', '0x')), true);
  assert.equal(index.merged(B, id(1)), false);
  assert.equal(quoteIndex([quoted, { ...quote, deleted: true }]).merged(A, id(1)), false, 'a deleted quote leaves the ReCAW shown');
  // Two posts with the same short id: neither is named (never the wrong one).
  const twin = { postId: id(1).slice(0, 18) + 'f'.repeat(48), accountRef: B, text: 'twin', replyTo: null };
  assert.equal(quoteIndex([quoted, twin, quote]).quoteOf(quote), null);
});

test('a 引用 ReCAW link opens the quoted post', async () => {
  const { parseRoute } = await import('../src/router.mjs');
  const short = shortPostId(id(7));
  assert.deepEqual(parseRoute('#/q/' + short), { view: 'post', id: null, short });
  assert.deepEqual(parseRoute('#/qo/' + short), { view: 'post', id: null, short });
  assert.deepEqual(parseRoute('#/q/0OIl'), { view: 'home' });
  assert.deepEqual(parseRoute('#/q/' + short + '/x'), { view: 'home' });
});

test('a 引用 ReCAW stopped at its comment says the ReCAW is recorded and how to send only the comment', async () => {
  const { halfQuoteText, QUOTE_AGAIN } = await import('../src/quote.mjs');
  for (const stage of ['cancelled', 'rejected', 'failed']) {
    const text = halfQuoteText(stage, '記録されませんでした。');
    assert.ok(text.startsWith('ReCAW（1/2）は記録されました。'), stage);
    assert.ok(text.endsWith(QUOTE_AGAIN), stage);
    assert.ok(!text.includes('何も送信していません'), stage);
  }
  assert.match(halfQuoteText('rejected'), /署名されなかったので送っていません/);
  assert.match(halfQuoteText('failed', '記録されませんでした。'), /記録されていません（記録されませんでした。）/);
  // Waiting: no "press again" (that could send the comment twice).
  const waiting = halfQuoteText('waiting', '再送せず、少し待って「前の送信結果を確認」を押してください。');
  assert.ok(waiting.startsWith('ReCAW（1/2）は記録されました。'));
  assert.ok(!waiting.includes('もう一度「引用 ReCAW する」'));
});

test('a quote of a post ReCAWed earlier on its own: link #/qo/, read the same, and that ReCAW stays in view', () => {
  const A = 'cawdbp:eip155:421018:0x' + '11'.repeat(20) + ':1';
  const link = quoteLink(id(1), HOST, { own: false });
  assert.equal(link, HOST + '/#/qo/' + shortPostId(id(1)));
  assert.equal(commentLimit(id(1), HOST, { own: false }), 420 - 30 - 1);
  assert.deepEqual(splitQuote('これ\n' + link), { comment: 'これ', short: shortPostId(id(1)), own: false });
  assert.deepEqual(splitQuote('これ\n' + quoteLink(id(1), HOST)), { comment: 'これ', short: shortPostId(id(1)), own: true });
  const target = { postId: id(1), accountRef: A, text: 'target', replyTo: null };
  const separate = { postId: id(2), accountRef: A, text: 'これ\n' + link, replyTo: null };
  const index = quoteIndex([target, separate]);
  assert.equal(index.quoteOf(separate).quoted, target, 'still shown as a quote');
  assert.equal(index.quoteOf(separate).own, false);
  assert.equal(index.merged(A, id(1)), false, 'the earlier ReCAW is not hidden');
  const own = { postId: id(3), accountRef: A, text: 'これ\n' + quoteLink(id(1), HOST), replyTo: null };
  assert.equal(quoteIndex([target, own]).merged(A, id(1)), true);
});
