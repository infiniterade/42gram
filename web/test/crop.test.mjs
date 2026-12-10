// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { initialCrop, moveCrop, sourceRect, zoomCrop } from '../src/crop.mjs';

test('icon crop: centred square that always stays inside the photo', () => {
  // A wide 600×300 photo in a 300px square: zoom 1 shows its middle 300×300.
  const start = initialCrop(600, 300, 300);
  assert.deepEqual(sourceRect(start), { sx: 150, sy: 0, size: 300 });
  // Dragging the photo left shows more of its right side, but never past the edge.
  assert.deepEqual(sourceRect(moveCrop(start, -100, 0)), { sx: 250, sy: 0, size: 300 });
  assert.deepEqual(sourceRect(moveCrop(start, -1000, 50)), { sx: 300, sy: 0, size: 300 });
  assert.deepEqual(sourceRect(moveCrop(start, 1000, 0)), { sx: 0, sy: 0, size: 300 });
  // Zoom 2 keeps the centre and shows a 150×150 part.
  assert.deepEqual(sourceRect(zoomCrop(start, 2)), { sx: 225, sy: 75, size: 150 });
  // Zoom stays between 1 and 4.
  assert.equal(zoomCrop(start, 9).zoom, 4);
  assert.equal(zoomCrop(start, 0.2).zoom, 1);
  // A tall photo works the same way.
  assert.deepEqual(sourceRect(initialCrop(200, 800, 400)), { sx: 0, sy: 300, size: 200 });
});

test('header crop (3:1): the frame is covered, the middle shown first, and the box is 3:1 inside the photo', async () => {
  const { sourceBox } = await import('../src/crop.mjs');
  // A 1200×1200 photo in a 600×200 frame: zoom 1 fits its width, showing the middle 1200×400.
  const start = initialCrop(1200, 1200, 600, 200);
  assert.deepEqual(sourceBox(start), { sx: 0, sy: 400, sw: 1200, sh: 400 });
  // Dragging up shows lower parts, never past the bottom.
  assert.deepEqual(sourceBox(moveCrop(start, 0, -1000)), { sx: 0, sy: 800, sw: 1200, sh: 400 });
  // Zoom 2 keeps the centre: a 600×200 part.
  assert.deepEqual(sourceBox(zoomCrop(start, 2)), { sx: 300, sy: 500, sw: 600, sh: 200 });
  // A very wide photo (3000×500) fits its height instead.
  assert.deepEqual(sourceBox(initialCrop(3000, 500, 600, 200)), { sx: 750, sy: 0, sw: 1500, sh: 500 });
  // The square case is unchanged.
  assert.deepEqual(sourceRect(initialCrop(600, 300, 300)), { sx: 150, sy: 0, size: 300 });
});
