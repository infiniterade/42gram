// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { qrMatrix, qrPath } from '../src/qr.mjs';

const text = (m) => m.map((row) => row.map((v) => (v ? 1 : 0)).join('')).join('\n');
const hash = (m) => createHash('sha256').update(text(m)).digest('hex');

test('QR: the size grows with the text, up to version 10 (213 bytes at level M)', () => {
  assert.equal(qrMatrix('A').length, 21);
  assert.equal(qrMatrix('x'.repeat(14)).length, 21);
  assert.equal(qrMatrix('x'.repeat(15)).length, 25);
  assert.equal(qrMatrix('x'.repeat(213)).length, 57);
  assert.throws(() => qrMatrix('x'.repeat(214)), /QR_TOO_LONG/);
});

test('QR: finder, timing and dark-module patterns where the standard puts them', () => {
  const m = qrMatrix('https://42g.pages.dev/#/key/permit/42/0x8ba1f109551bD432803012645Ac136ddd64DBA72');
  const size = m.length;
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let d = -3; d <= 3; d++) {
      assert.equal(m[cy - 3][cx + d], true); assert.equal(m[cy + 3][cx + d], true);
      assert.equal(m[cy + d][cx - 3], true); assert.equal(m[cy + d][cx + 3], true);
    }
    assert.equal(m[cy][cx], true);
    assert.equal(m[cy - 2][cx], false);
  }
  for (let i = 8; i < size - 8; i++) { assert.equal(m[6][i], i % 2 === 0); assert.equal(m[i][6], i % 2 === 0); }
  assert.equal(m[size - 8][8], true);
  // The format bits (both copies agree) say level M.
  const first = [0, 1, 2, 3, 4, 5, 7, 8].map((y) => m[y][8]).concat([7, 5, 4, 3, 2, 1, 0].map((x) => m[8][x]));
  const second = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => m[8][size - 1 - i]).concat([8, 9, 10, 11, 12, 13, 14].map((i) => m[size - 15 + i][8]));
  assert.deepEqual(first, second);
  const bits = first.reduce((acc, v, i) => acc | ((v ? 1 : 0) << i), 0) ^ 0x5412;
  assert.equal(bits >>> 13, 0, 'level M');
});

test('QR: the same modules as the codes OpenCV\'s reader decoded (checked when this was written)', () => {
  // Read back with cv2.QRCodeDetector (OpenCV 5.0) when qr.mjs was written: these are the codes it read.
  assert.equal(hash(qrMatrix('https://42g.pages.dev/#/key/permit/42/0x8ba1f109551bD432803012645Ac136ddd64DBA72')),
    'e3b6af470c9a5c62e966005f6bcfc3c62dfa1534f584e756d54c4e7598d1cd13');
  assert.equal(hash(qrMatrix('hello world')), '851bd1031e2539fc5e015f26d9096341dd6514602a440a5806dd968b7c1c2355');
});

test('QR path: one square per dark module, inside the quiet zone', () => {
  const m = qrMatrix('A');
  const path = qrPath(m);
  assert.equal(path.split('M').length - 1, m.flat().filter(Boolean).length);
  assert.match(path, /^M4 4h1v1h-1z/);
});
