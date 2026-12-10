// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { batches, loadList } from '../src/list.mjs';
import { BATCH, TRIAL_IDS, trialOwner } from '../src/trial.mjs';

const trial = JSON.parse(readFileSync(new URL('../../web/src/names-airdrop-trial.json', import.meta.url), 'utf8'));

test('the trial list loads and its batches are exactly the list, with proofs', () => {
  const tree = loadList(trial);
  assert.equal(tree.root, trial.deploy.root);
  const expected = batches(tree, BATCH).map((b) => b.map((d) => ({ tokenId: d.tokenId.toString(), owner: d.owner, name: d.name, proof: d.proof })));
  assert.deepEqual(trial.batches, expected);
  assert.deepEqual(trial.batches.map((b) => b.length), [60, 60, 60, 60, 60]);
});

test('the trial uses real names with made-up owners, and the same launch names and IDs as production', () => {
  assert.equal(trial.deploy.total, 300);
  assert.equal(trial.deploy.firstMintId, '3928');
  assert.deepEqual(trial.deploy.launchNames, [{ tokenId: '1', name: 'elonmusk' }, { tokenId: '2', name: 'donaldtrump' }]);
  const delivered = trial.batches.flat();
  assert.deepEqual(delivered.map((d) => Number(d.tokenId)), TRIAL_IDS.slice(2));
  for (const d of delivered) assert.equal(d.owner, trialOwner(Number(d.tokenId)), 'a made-up owner for #' + d.tokenId);
  assert.equal(delivered.find((d) => d.tokenId === '1983').name.length, 51);
});

test('the card mark is the round CAW logo in assets', () => {
  const png = readFileSync(new URL('../../assets/caw-round-mark.png', import.meta.url));
  assert.equal(trial.mark, 'data:image/png;base64,' + png.toString('base64'));
  assert.ok(trial.mark.length <= 16_384);
});
