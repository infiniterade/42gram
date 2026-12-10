// SPDX-License-Identifier: AGPL-3.0-or-later
// A tap on the dimmed background outside a modal window closes it (2026-12-02).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { closeOnOutsideTap } from '../src/dialog-dismiss.mjs';

/** A <dialog> at 100..300 × 100..400 on the screen; its ::backdrop is the dialog itself as the event target. */
function fakeDialog() {
  const handlers = {};
  const dialog = {
    open: true, closed: 0,
    addEventListener: (type, fn) => { handlers[type] = fn; },
    getBoundingClientRect: () => ({ left: 100, right: 300, top: 100, bottom: 400 }),
    close() { this.closed += 1; this.open = false; }
  };
  const inner = {};
  const fire = (type, target, x, y) => handlers[type]({ target, clientX: x, clientY: y });
  const tap = (down, up = down) => { fire('pointerdown', down.target, down.x, down.y); fire('click', up.target, up.x, up.y); };
  return { dialog, inner, tap };
}

test('a tap that starts and ends outside the window closes it', () => {
  const { dialog, tap } = fakeDialog();
  closeOnOutsideTap(dialog);
  tap({ target: dialog, x: 20, y: 20 });
  assert.equal(dialog.closed, 1);
});

test('not: a tap inside, on its edge (padding), or a drag from inside that ends outside', () => {
  const { dialog, inner, tap } = fakeDialog();
  closeOnOutsideTap(dialog);
  tap({ target: inner, x: 150, y: 150 });
  tap({ target: dialog, x: 102, y: 102 }); // the window's own padding is still the <dialog> element
  tap({ target: inner, x: 150, y: 150 }, { target: dialog, x: 20, y: 20 }); // choosing text, moving a crop
  tap({ target: dialog, x: 20, y: 20 }, { target: dialog, x: 150, y: 150 }); // started outside, ended inside
  assert.equal(dialog.closed, 0);
});

test('not while something is being sent; and closing can mean the window\'s own やめる', () => {
  const { dialog, tap } = fakeDialog();
  let busy = true, own = 0;
  closeOnOutsideTap(dialog, { canClose: () => !busy, close: () => { own += 1; } });
  tap({ target: dialog, x: 20, y: 20 });
  assert.equal(own, 0);
  busy = false;
  tap({ target: dialog, x: 20, y: 20 });
  assert.equal(own, 1);
  assert.equal(dialog.closed, 0, 'its own close, not dialog.close()');
});

test('every modal window of 42GRAM, 42Channel and the demo uses it', async () => {
  const read = (name) => readFile(new URL('../src/' + name, import.meta.url), 'utf8');
  const uses = {
    'main.mjs': [/closeOnOutsideTap\(dialog, \{ canClose: \(\) => !state\.busy \}\)/, /closeOnOutsideTap\(profileDialog, /],
    'bbs.mjs': [/closeOnOutsideTap\(share, /, /closeOnOutsideTap\(dep, /],
    'compose-dialog.mjs': [/closeOnOutsideTap\(dialog, \{ canClose: \(\) => !busy \}\)/],
    'crop-dialog.mjs': [/closeOnOutsideTap\(dialog, \{ close: \(\) => finish\(null\) \}\)/],
    'demo.mjs': [/closeOnOutsideTap\(\$\('confirm-dialog'\)\)/]
  };
  for (const [name, patterns] of Object.entries(uses)) {
    const source = await read(name);
    for (const pattern of patterns) assert.match(source, pattern, name);
    assert.doesNotMatch(source, /addEventListener\('click', \(event\) => \{ if \(event\.target === dialog && !busy\)/, name);
  }
});
