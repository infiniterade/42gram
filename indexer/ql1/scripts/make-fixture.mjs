// SPDX-License-Identifier: AGPL-3.0-or-later
// Makes test/fixtures/ql1-sample.json.gz from a dump (scripts/fetch-dump.mjs):
// the first transactions, the newest ones, every batch with several actions,
// every reply/quote, and some transactions with rejected actions, with the
// logs, block times and name cards they need.
//
//   node indexer/ql1/scripts/make-fixture.mjs <dump-dir>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { decodeBatch, acceptedActions, splitMarker, ACTION_PROCESSED } from '../src/decode.mjs';

const dir = process.argv[2];
if (!dir) throw new Error('usage: make-fixture.mjs <dump-dir>');
const read = (f) => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const meta = read('meta.json');
const logs = read('logs.json');
const txs = read('txs.json').sort((a, b) => parseInt(a.blockNumber, 16) - parseInt(b.blockNumber, 16) || parseInt(a.transactionIndex, 16) - parseInt(b.transactionIndex, 16));
const blocks = read('blocks.json');
const cards = read('names.json');
const code = read('code.json').actions;

const byTx = new Map();
for (const l of logs) { const h = l.transactionHash.toLowerCase(); if (!byTx.has(h)) byTx.set(h, []); byTx.get(h).push(l); }
const pick = new Set();
txs.slice(0, 150).forEach((t) => pick.add(t.hash));
txs.slice(-300).forEach((t) => pick.add(t.hash));
let rejectedTaken = 0;
for (const t of txs) {
  const actions = decodeBatch(t.input) || [];
  const r = acceptedActions(actions, byTx.get(t.hash.toLowerCase()) || []);
  if (actions.length > 1) pick.add(t.hash);
  if (r.accepted.some((a) => a.type === 0 && splitMarker(a.text).kind)) pick.add(t.hash);
  if (r.rejected && rejectedTaken < 40) { pick.add(t.hash); rejectedTaken += 1; }
}
const chosen = txs.filter((t) => pick.has(t.hash));
const chosenLogs = chosen.flatMap((t) => byTx.get(t.hash.toLowerCase()) || [])
  .map(({ address, topics, data, blockNumber, transactionHash, transactionIndex, logIndex }) => ({ address, topics, data, blockNumber, transactionHash, transactionIndex, logIndex, removed: false }));
const ids = new Set();
for (const t of chosen) for (const a of decodeBatch(t.input) || []) { if (a.senderId) ids.add(a.senderId); if (a.receiverId) ids.add(a.receiverId); }
const fixture = {
  source: { rpc: meta.rpc, head: meta.head, recorded: meta.finished, note: 'a sample of the public QL1 CAW history (chain 766)' },
  head: meta.head,
  creationTx: '0xfd672f5d422cbe56a6469ee30197b2e125a7b7f12ebf9c4dcddeb2ea012f231d',
  code,
  txs: chosen.map(({ hash, blockNumber, transactionIndex, from, to, input }) => ({ hash, blockNumber, transactionIndex, from, to, input })),
  logs: chosenLogs,
  blocks: Object.fromEntries(chosen.map((t) => [parseInt(t.blockNumber, 16), blocks[parseInt(t.blockNumber, 16)]])),
  cards: Object.fromEntries([...ids].sort((a, b) => a - b).filter((n) => typeof cards[n] === 'string').map((n) => [n, cards[n]])),
  processedLogs: chosenLogs.filter((l) => l.topics[0] === ACTION_PROCESSED).length
};
const out = fileURLToPath(new URL('../test/fixtures/ql1-sample.json.gz', import.meta.url));
writeFileSync(out, gzipSync(Buffer.from(JSON.stringify(fixture)), { level: 9 }));
console.log({ txs: fixture.txs.length, logs: fixture.logs.length, processed: fixture.processedLogs, cards: Object.keys(fixture.cards).length, out });
