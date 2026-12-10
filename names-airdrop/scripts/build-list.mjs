// SPDX-License-Identifier: AGPL-3.0-or-later
// Builds the delivery list (the file to publish) from a snapshot.
//   node scripts/build-list.mjs snapshot.json list.json
// Names in exclude.json (next to this folder's package.json) are left out, each
// with its reason. Prints the three values for the CawNamesV2 constructor:
// root, total, firstMintId.
import { readFile, writeFile } from 'node:fs/promises';
import { buildList, loadList } from '../src/list.mjs';

const [input, output = 'list.json'] = process.argv.slice(2);
if (!input) {
  console.error('Usage: node scripts/build-list.mjs snapshot.json [list.json]');
  process.exit(2);
}
const exclude = JSON.parse(await readFile(new URL('../exclude.json', import.meta.url), 'utf8'));
const list = buildList(JSON.parse(await readFile(input, 'utf8')), exclude);
loadList(list); // the file must load back exactly as published
await writeFile(output, JSON.stringify(list) + '\n');
console.log(JSON.stringify({ output, source: list.source, deploy: list.deploy, leftOut: list.leftOut.counts }, null, 1));
