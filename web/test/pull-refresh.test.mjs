// SPDX-License-Identifier: AGPL-3.0-or-later
// Pull to refresh on phones (2026-12-02): when a touch may start a pull, and how far it goes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PULL_THRESHOLD, pullBlocked, pullDistance } from '../src/pull-refresh.mjs';

const node = (tag, { matches = [], scrollTop = 0, parent = null } = {}) => ({
  tagName: tag, scrollTop, parentElement: parent,
  matches: (selector) => matches.some((m) => selector.split(',').map((s) => s.trim()).includes(m))
});

test('a pull starts only at the top of the page, on the page itself', () => {
  const body = node('BODY');
  const card = node('ARTICLE', { parent: body });
  const ok = { scrollY: 0, running: false, allowed: true, dialogOpen: false, target: card };
  assert.equal(pullBlocked(ok), false);
  assert.equal(pullBlocked({ ...ok, scrollY: 1 }), true, 'not at the top');
  assert.equal(pullBlocked({ ...ok, running: true }), true, 'already reading');
  assert.equal(pullBlocked({ ...ok, allowed: false }), true, 'sending, or the side panel open');
  assert.equal(pullBlocked({ ...ok, dialogOpen: true }), true, 'a window is open');
  assert.equal(pullBlocked({ ...ok, target: node('TEXTAREA', { matches: ['textarea'], parent: body }) }), true, 'in a text box');
  const list = node('DIV', { scrollTop: 40, parent: body });
  assert.equal(pullBlocked({ ...ok, target: node('P', { parent: list }) }), true, 'in a part scrolled down by itself');
});

test('the mark comes down half as far as the finger, up to a limit; past the threshold letting go refreshes', () => {
  assert.deepEqual(pullDistance(-30), { pull: 0, ready: false });
  assert.deepEqual(pullDistance(100), { pull: 50, ready: false });
  assert.equal(pullDistance(PULL_THRESHOLD * 2).ready, true);
  assert.equal(pullDistance(1000).pull, 110);
});

test('42GRAM and 42Channel use it with their own 更新, and turn the browser\'s whole-page pull off', async () => {
  const read = (name) => readFile(new URL('../src/' + name, import.meta.url), 'utf8');
  assert.match(await read('main.mjs'), /createPullRefresh\(\{ refresh: refreshClick, canRefresh: \(\) => !state\.busy && !document\.documentElement\.classList\.contains\('side-drawer-open'\) \}\)/);
  assert.match(await read('bbs.mjs'), /createPullRefresh\(\{ doc, win, canRefresh: \(\) => !state\.busy && !state\.photoBusy, refresh: async \(\) => \{\s*try \{ await reload\(\); redraw\(\); \}/);
  for (const css of ['public.css', 'bbs.css']) {
    assert.match(await read(css), /html\.pull-refresh-on, html\.pull-refresh-on body \{ overscroll-behavior-y: contain; \}/, css);
  }
});
