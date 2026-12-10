// SPDX-License-Identifier: AGPL-3.0-or-later
// client (docs/CAWDBP-EXTENSIONS.md, 2026-12-02): every record 42GRAM and 42Channel write says which app
// wrote it. Each app has one path that builds its records, and the name is added there.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const source = (name) => readFile(new URL('../src/' + name, import.meta.url), 'utf8');

test('42GRAM writes client 42gram on every record (both of its paths that build one)', async () => {
  const main = await source('main.mjs');
  // Every record is built in publishEvent (the test chain) or publishMainnet (42 Chain).
  assert.equal((main.match(/withClient\(buildBody\(/g) || []).length, 2);
  assert.match(main, /const body = withClient\(buildBody\(\{ createdAt: checkpoint\.timestamp, ctx \}\), CLIENT_42GRAM\);/);
  assert.match(main, /const body = withClient\(buildBody\(\{ createdAt: verified\.block\.timestamp, ctx: verified\.ctx \}\), CLIENT_42GRAM\);/);
  // No record is signed outside them.
  assert.equal((main.match(/= buildBody\(/g) || []).length, 0);
});

test('42Channel writes client 42channel on every record (its one publish path), with its place', async () => {
  const chain = await source('bbs-chain.mjs');
  assert.match(chain, /const body = withClient\(buildBody\(\{ createdAt: verified\.block\.timestamp, snapshot: verified\.snapshot \}\), CLIENT_42CHANNEL\);/);
  // publish is the only place a record is built: its parameter and its one call.
  assert.equal((chain.match(/buildBody/g) || []).length, 2);
  assert.equal((chain.match(/writer\.sign\(/g) || []).length, 1);
  // The place is separate: topics and comments are in 42gram.bbs; client only says the app.
  assert.match(chain, /space: BBS_SPACE/);
});
