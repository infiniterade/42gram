// SPDX-License-Identifier: AGPL-3.0-or-later
// Records the public CAW history on QL1 (chain 766) so the QL1 reader can be tested
// against real data without network access: every log of the CawActions contract,
// the transactions behind them, their block times, and every CawName card.
// Read-only: it sends eth_* reads only, a few at a time.
//
//   node indexer/ql1/scripts/fetch-dump.mjs <out-dir>
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// An archive node: evm-rpc-ql1.mschihuahua.org keeps only about a week and answers
// older ranges with nothing (no error), so it cannot read the history.
const RPC = process.env.QL1_RPC || 'https://evm-rpc-ql1.foxxone.one';
const ACTIONS = '0x95c2AFEc2dE8b09323Cdc7E40Bcce42C3C49E496';
const NAMES = '0x864f08Af11F6DC2c0De42562e4664d4f033D393f';
const START_BLOCK = 5170681; // CawActions creation block
const SPAN = 10000; // the RPC refuses wider eth_getLogs ranges
const OUT = process.argv[2] || 'ql1-dump';

const hex = (n) => '0x' + n.toString(16);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let nextId = 1;
let calls = 0;

async function post(body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 30000);
  try {
    const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
    const text = await res.text();
    if (!res.ok) { const e = new Error('HTTP ' + res.status + ' ' + text.slice(0, 200)); e.retry = res.status === 429 || res.status >= 500; throw e; }
    return JSON.parse(text);
  } finally { clearTimeout(timer); }
}

async function rpc(method, params, tries = 7) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      calls += 1;
      const j = await post({ jsonrpc: '2.0', id: nextId++, method, params });
      if (j.error) { const e = new Error(method + ': ' + JSON.stringify(j.error)); e.rpc = j.error; e.retry = /rate|limit|busy|timeout/i.test(JSON.stringify(j.error)); throw e; }
      return j.result;
    } catch (e) {
      last = e;
      if (e.rpc && !e.retry) throw e;
      await sleep(Math.min(30000, 1000 * 2 ** i));
    }
  }
  throw last;
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

function abiString(ret) {
  const h = ret.slice(2);
  const off = parseInt(h.slice(0, 64), 16) * 2;
  const len = parseInt(h.slice(off, off + 64), 16);
  return Buffer.from(h.slice(off + 64, off + 64 + len * 2), 'hex').toString('utf8');
}

const word = (n) => BigInt(n).toString(16).padStart(64, '0');

async function main() {
  await mkdir(OUT, { recursive: true });
  const started = new Date().toISOString();
  const chainId = parseInt(await rpc('eth_chainId', []), 16);
  if (chainId !== 766) throw new Error('not QL1: chain ' + chainId);
  const head = parseInt(await rpc('eth_blockNumber', []), 16);

  // What the RPC offers, so the Worker can rely on it (or not).
  let batch = null;
  try { const r = await post([{ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }, { jsonrpc: '2.0', id: 2, method: 'eth_chainId', params: [] }]); batch = Array.isArray(r) ? r.length : typeof r; } catch (e) { batch = 'error: ' + e.message.slice(0, 120); }
  let wide = null;
  try { await rpc('eth_getLogs', [{ address: ACTIONS, fromBlock: hex(head - SPAN), toBlock: hex(head) }], 1); wide = 'accepted'; } catch (e) { wide = String(e.message).slice(0, 160); }

  const ranges = [];
  for (let from = START_BLOCK; from <= head; from += SPAN) ranges.push([from, Math.min(from + SPAN - 1, head)]);
  console.log('ranges', ranges.length, 'head', head);
  const logChunks = await pool(ranges, 4, async ([a, b], k) => {
    const r = await rpc('eth_getLogs', [{ address: ACTIONS, fromBlock: hex(a), toBlock: hex(b) }]);
    if (k % 100 === 0) console.log('logs range', k, '/', ranges.length);
    return r;
  });
  const logs = logChunks.flat();
  const topics = {};
  for (const l of logs) topics[l.topics[0]] = (topics[l.topics[0]] || 0) + 1;
  console.log('logs', logs.length, topics);

  const hashes = [...new Set(logs.map((l) => l.transactionHash))];
  const txs = await pool(hashes, 6, async (h, k) => {
    const t = await rpc('eth_getTransactionByHash', [h]);
    if (k % 500 === 0) console.log('tx', k, '/', hashes.length);
    return { hash: t.hash, blockNumber: t.blockNumber, transactionIndex: t.transactionIndex, from: t.from, to: t.to, input: t.input };
  });
  const receiptsSample = await pool(hashes.slice(0, 3), 3, (h) => rpc('eth_getTransactionReceipt', [h]));
  const code = await rpc('eth_getCode', [ACTIONS, 'latest']);
  const nameCode = await rpc('eth_getCode', [NAMES, 'latest']);

  const blockNums = [...new Set(logs.map((l) => l.blockNumber))];
  const blocks = {};
  await pool(blockNums, 6, async (n, k) => {
    const b = await rpc('eth_getBlockByNumber', [n, false]);
    blocks[parseInt(n, 16)] = parseInt(b.timestamp, 16);
    if (k % 500 === 0) console.log('block', k, '/', blockNums.length);
  });

  const supply = parseInt(await rpc('eth_call', [{ to: NAMES, data: '0x18160ddd' }, 'latest']), 16);
  let zero = null;
  try { zero = abiString(await rpc('eth_call', [{ to: NAMES, data: '0xc87b56dd' + word(0) }, 'latest'], 1)).slice(0, 80); } catch (e) { zero = 'reverted: ' + String(e.message).slice(0, 160); }
  const ids = Array.from({ length: supply + 1 }, (_, i) => i + 1); // one past the supply shows what a missing id returns
  const names = {};
  await pool(ids, 6, async (id, k) => {
    try { names[id] = abiString(await rpc('eth_call', [{ to: NAMES, data: '0xc87b56dd' + word(id) }, 'latest'], 3)); } catch (e) { names[id] = { error: String(e.message).slice(0, 200) }; }
    if (k % 500 === 0) console.log('name', k, '/', ids.length);
  });

  const meta = {
    started, finished: new Date().toISOString(), rpc: RPC, chainId, head, startBlock: START_BLOCK, span: SPAN,
    actions: ACTIONS, names: NAMES, logCount: logs.length, txCount: txs.length, blockCount: blockNums.length,
    topics, nameSupply: supply, tokenUri0: zero, batch, wideLogs: wide, logKeys: Object.keys(logs[0] || {}), calls,
  };
  await writeFile(join(OUT, 'meta.json'), JSON.stringify(meta, null, 1));
  await writeFile(join(OUT, 'logs.json'), JSON.stringify(logs));
  await writeFile(join(OUT, 'txs.json'), JSON.stringify(txs));
  await writeFile(join(OUT, 'blocks.json'), JSON.stringify(blocks));
  await writeFile(join(OUT, 'names.json'), JSON.stringify(names));
  await writeFile(join(OUT, 'receipts-sample.json'), JSON.stringify(receiptsSample));
  await writeFile(join(OUT, 'code.json'), JSON.stringify({ actions: code, names: nameCode }));
  console.log(JSON.stringify(meta, null, 1));
}

main().catch((e) => { console.error(e); process.exit(1); });
