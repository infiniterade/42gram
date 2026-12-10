// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { FAST_SCROLL_MS, PAGE_MARGIN, revealScrollTop, easeOut } from '../src/fast-scroll.mjs';

test('the quick scroll is short and settles smoothly', () => {
  assert.ok(FAST_SCROLL_MS > 0 && FAST_SCROLL_MS <= 400, 'quick, not the slow smooth scroll');
  assert.equal(easeOut(0), 0);
  assert.equal(easeOut(1), 1);
  assert.ok(easeOut(0.5) > 0.5, 'most of the way in the first half');
});

test('it scrolls only as far as needed to bring the element into view', () => {
  const m = { top: 20, bottom: 20 };
  // Already in view: no scroll.
  assert.equal(revealScrollTop({ current: 500, elementTop: 300, elementHeight: 40, boxTop: 0, boxHeight: 800, scrollHeight: 5000, margin: m }), 500);
  // Below the screen: just enough to show it above the bottom edge (bottom 1540 → 780).
  assert.equal(revealScrollTop({ current: 0, elementTop: 1500, elementHeight: 40, boxTop: 0, boxHeight: 800, scrollHeight: 5000, margin: m }), 760);
  // Above the screen: just enough to show it below the top edge.
  assert.equal(revealScrollTop({ current: 1000, elementTop: -100, elementHeight: 40, boxTop: 0, boxHeight: 800, scrollHeight: 5000, margin: m }), 880);
  // Never past the end of the page.
  assert.equal(revealScrollTop({ current: 0, elementTop: 4980, elementHeight: 40, boxTop: 0, boxHeight: 800, scrollHeight: 5000, margin: m }), 4200);
  // On the page, it stays clear of the top bar and the bottom menu (phones).
  assert.equal(revealScrollTop({ current: 0, elementTop: 800, elementHeight: 40, boxTop: 0, boxHeight: 800, scrollHeight: 5000, margin: PAGE_MARGIN }), 144);
});
