// SPDX-License-Identifier: AGPL-3.0-or-later
// The list for the delivery trial on Infinite Drive (CAW NAME TEST V2, /airdrop/):
// 300 real QL1 names (#3-#300, #1983 with 51 digits, #3927), each "owned" by a
// made-up address that nobody holds, so no real QL1 owner receives a test NFT.
// elonmusk #1 and donaldtrump #2 are launch names, as in exclude.json, and go
// to whoever launches. Batches of 60 with their proofs (Infinite Drive's block
// gas limit is 10,000,000; 100 names take about 10.8M), and the card mark.
//   node scripts/make-trial-list.mjs snapshot.json ../web/src/names-airdrop-trial.json
import { readFile, writeFile } from 'node:fs/promises';
import { batches, buildList, loadList } from '../src/list.mjs';
import { BATCH, trialOwner, TRIAL_IDS } from '../src/trial.mjs';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('Usage: node scripts/make-trial-list.mjs snapshot.json out.json');
  process.exit(2);
}
const snapshot = JSON.parse(await readFile(input, 'utf8'));
const exclude = JSON.parse(await readFile(new URL('../exclude.json', import.meta.url), 'utf8'));
const byId = new Map(snapshot.entries.map((e) => [Number(e.tokenId), e]));
const entries = TRIAL_IDS.map((id) => {
  const e = byId.get(id);
  if (!e) throw new Error('The snapshot has no #' + id);
  return { tokenId: id, name: e.name, owner: trialOwner(id), ownerIsContract: false };
});
const list = buildList({ ...snapshot, entries }, exclude);
const tree = loadList(list);
const mark = 'data:image/png;base64,' + (await readFile(new URL('../../assets/caw-round-mark.png', import.meta.url))).toString('base64');
const out = {
  ...list,
  trial: 'CAW NAME TEST V2 delivery trial: real QL1 names, made-up owners',
  mark,
  batches: batches(tree, BATCH).map((b) => b.map((d) => ({ tokenId: d.tokenId.toString(), owner: d.owner, name: d.name, proof: d.proof })))
};
await writeFile(output, JSON.stringify(out) + '\n');
console.log(JSON.stringify({ output, deploy: list.deploy, batches: out.batches.map((b) => b.length) }));
