// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { REPLY_LIMIT, canSendReply, replyLength } from '../src/inline-reply.mjs';

test('inline replies follow the 420-character post rule', () => {
  assert.equal(REPLY_LIMIT, 420);
  assert.equal(replyLength('🐦あa'), 3);
  assert.equal(canSendReply('返信です'), true);
  assert.equal(canSendReply(''), false);
  assert.equal(canSendReply('  \n '), false);
  assert.equal(canSendReply('あ'.repeat(420)), true);
  assert.equal(canSendReply('あ'.repeat(421)), false);
  assert.equal(canSendReply('🐦'.repeat(420)), true);
  assert.equal(canSendReply(null), false);
  // A photo-only reply is fine; the length limit still applies with photos.
  assert.equal(canSendReply('', 1), true);
  assert.equal(canSendReply('  ', 2), true);
  assert.equal(canSendReply('あ'.repeat(421), 1), false);
});

test('the post window follows the post rules', async () => {
  const { canPost, COMPOSE_LIMIT, COMPOSE_MAX_IMAGES } = await import('../src/compose-dialog.mjs');
  assert.equal(COMPOSE_LIMIT, 420);
  assert.equal(COMPOSE_MAX_IMAGES, 4);
  assert.equal(canPost('こんにちは'), true);
  assert.equal(canPost('  '), false);
  assert.equal(canPost('', 1), true);
  assert.equal(canPost('🐦'.repeat(420)), true);
  assert.equal(canPost('🐦'.repeat(421), 1), false);
});
