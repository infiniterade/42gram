// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MAX_MARK_LENGTH, markDataUriFromFile } from '../src/mark-data-uri.mjs';

test('mark image becomes a CawNames data URI', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cawnames-mark-'));
  assert.equal(await markDataUriFromFile(undefined), '');
  const svg = join(dir, 'mark.SVG');
  await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  assert.equal(await markDataUriFromFile(svg),
    'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'));
  const png = join(dir, 'mark.png');
  await writeFile(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  assert.equal(await markDataUriFromFile(png), 'data:image/png;base64,iVBORw==');

  await writeFile(join(dir, 'mark.jpg'), 'x');
  await assert.rejects(markDataUriFromFile(join(dir, 'mark.jpg')), /\.svg or \.png/);
  await writeFile(join(dir, 'empty.svg'), '');
  await assert.rejects(markDataUriFromFile(join(dir, 'empty.svg')), /empty/);
  await writeFile(join(dir, 'big.png'), Buffer.alloc(MAX_MARK_LENGTH));
  await assert.rejects(markDataUriFromFile(join(dir, 'big.png')), /too large/);
});
