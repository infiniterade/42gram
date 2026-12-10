// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountsShown } from '../src/social.mjs';
import { buildNotifications } from '../src/notifications.mjs';

const ME = '421018001:0xnames:2', LIKER = '421018001:0xnames:10', FAN = '421018001:0xnames:4', TOPIC = '421018001:0xnames:6';

test('the accounts whose profiles are read include those who only liked (2026-12-08)', () => {
  const snapshot = {
    posts: [{ postId: '0xaa', accountRef: ME }],
    likes: [{ postId: '0xaa', accountRef: LIKER, position: [1, 0, 0] }],
    recaws: [], follows: [{ accountRef: FAN, target: ME, position: [2, 0, 0] }],
    boardTopics: [{ postId: '0xbb', accountRef: TOPIC }]
  };
  const shown = accountsShown(snapshot);
  // Every actor of a notification has its profile read, so its icon is drawn (not the letter tile).
  for (const note of buildNotifications(snapshot, ME)) assert.ok(shown.includes(note.actor), note.type);
  assert.deepEqual(new Set(shown), new Set([ME, LIKER, FAN, TOPIC]));
});

test('accountsShown takes an empty or older snapshot', () => {
  assert.deepEqual(accountsShown(null), []);
  assert.deepEqual(accountsShown({ posts: [{ postId: '0x1', accountRef: ME }] }), [ME]);
});
