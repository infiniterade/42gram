// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { agoText, bbsTime } from '../src/bbs.mjs';

test('board times are in the time zone chosen on 42GRAM (設定 → タイムゾーン)', () => {
  const t = 1_800_000_000; // 2027-01-15 08:00:00 UTC
  assert.match(bbsTime(t, 'Asia/Tokyo'), /^2027\/01\/15\(.+\) 17:00:00$/);
  assert.match(bbsTime(t, 'America/New_York'), /^2027\/01\/15\(.+\) 03:00:00$/);
  assert.match(bbsTime(t, 'UTC'), /^2027\/01\/15\(.+\) 08:00:00$/);
  // Not a zone 42GRAM offers: its default (Asia/Tokyo).
  assert.equal(bbsTime(t, 'Mars/Base'), bbsTime(t, 'Asia/Tokyo'));
  // Midnight is 00, not 24.
  assert.match(bbsTime(1_800_000_000 + 7 * 3600, 'Asia/Tokyo'), / 00:00:00$/);
  assert.equal(agoText(t, t + 3 * 86400, 'America/New_York'), '1/15 03:00');
  assert.equal(agoText(t, t + 3 * 86400, 'Asia/Tokyo'), '1/15 17:00');
});
