// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { singleFlight } from '../real-post-trial/single-flight.mjs';

test('callers that arrive during a run share that run and its result', async () => {
  let runs = 0, release;
  const once = singleFlight(async () => { runs++; await new Promise((done) => { release = done; }); return { run: runs }; });
  const first = once(), second = once(), third = once();
  await Promise.resolve();
  assert.equal(runs, 1);
  release();
  const answers = await Promise.all([first, second, third]);
  assert.deepEqual(answers, [{ run: 1 }, { run: 1 }, { run: 1 }]);
  assert.equal(answers[0], answers[1]);
});

test('a new run starts after the previous one ended, also after a failure', async () => {
  let runs = 0;
  const once = singleFlight(async () => { runs++; if (runs === 2) throw new Error('boom'); return runs; });
  assert.equal(await once(), 1);
  await assert.rejects(once(), /boom/);
  assert.equal(await once(), 3);
  assert.equal(runs, 3);
});
