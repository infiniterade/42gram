// SPDX-License-Identifier: AGPL-3.0-or-later
// メンション (2026-12-09): the rule 42GRAM, 42Channel and the Indexer share (shared/mentions.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_MENTIONS, mentionParts, mentionsIn } from '../../shared/mentions.mjs';

test('@CAW NAME in words: a-z and 0-9, case folded, each once, in order', () => {
  assert.deepEqual(mentionsIn('hi @elonmusk and @RyoshiResearch, @elonmusk again'), ['elonmusk', 'ryoshiresearch']);
  assert.deepEqual(mentionsIn('@a1 at the start, (@b2) in brackets, 「@c3」 in Japanese quotes, @d4。'), ['a1', 'b2', 'c3', 'd4']);
  assert.deepEqual(mentionsIn('@elonmusk@42Chain is still the name'), ['elonmusk']);
});

test('not a mention: e-mail addresses, @ glued to a letter, a bare @, names with other letters', () => {
  assert.deepEqual(mentionsIn('mail me at someone@example.com or a@b'), []);
  assert.deepEqual(mentionsIn('x@name y_@name .@name @@name'), []);
  assert.deepEqual(mentionsIn('@ alone, @_under, @名前'), []);
  assert.deepEqual(mentionsIn(''), []);
  assert.deepEqual(mentionsIn(null), []);
});

test('at most MAX_MENTIONS names from one post', () => {
  const many = Array.from({ length: MAX_MENTIONS + 5 }, (_, i) => '@n' + i).join(' ');
  assert.equal(mentionsIn(many).length, MAX_MENTIONS);
});

test('parts keep the words exactly as written, with the name of each mention', () => {
  assert.deepEqual(mentionParts('hi @ElonMusk!'), [{ text: 'hi ' }, { text: '@ElonMusk', name: 'elonmusk' }, { text: '!' }]);
  assert.deepEqual(mentionParts('no mention'), [{ text: 'no mention' }]);
  assert.equal(mentionParts('a @b c @d e').map((p) => p.text).join(''), 'a @b c @d e');
});
