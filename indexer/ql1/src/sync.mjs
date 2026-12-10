// SPDX-License-Identifier: AGPL-3.0-or-later
// Reads new QL1 blocks into a store (D1 on Cloudflare, node:sqlite in tests).
//
// One run: check the source (chain 766, the CawActions code unchanged, an
// archive node), then read ActionProcessed logs 10,000 blocks at a time, fetch
// the transactions behind them (batched), keep the actions the contract
// accepted, read the names it has not seen yet, and save it all in one write.
// The cursor (the last block fully read) only moves when that write succeeds,
// so a run that stops half way leaves nothing half-saved.
import { keccak256 } from 'ethers';
import { QL1, ACTION_PROCESSED, decodeBatch, acceptedActions, splitMarker, nameFromCard, searchText } from './decode.mjs';

export const DEFAULTS = Object.freeze({
  confirmations: 3,          // about 18 seconds behind the newest block
  span: 10000,               // the QL1 nodes refuse wider eth_getLogs ranges
  budget: 300,               // HTTP requests per run (Cloudflare counts subrequests)
  rangesPerRequest: 10,      // eth_getLogs ranges sent together (a JSON-RPC batch)
  maxRows: 2000,             // actions saved per run (D1 statements per invocation)
  deadline: null,            // Date.now() value after which a run stops and saves what it has
  // The transaction that created CawActions: a node that has pruned it cannot read the history.
  creationTx: '0xfd672f5d422cbe56a6469ee30197b2e125a7b7f12ebf9c4dcddeb2ea012f231d',
  // keccak256 of the CawActions runtime code (read 2026-11-15). The contract is not
  // verified, so a change of code stops the reader instead of guessing.
  codeHash: '0x01548e9e3fc4f6d0fadaa78a67b7694dde0f3012c5aaf687fa50fd8dfebdb1cf'
});

export class Ql1Error extends Error {
  constructor(code, message = code) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new Ql1Error(code, message); };
const hex = (n) => '0x' + n.toString(16);
const num = (h) => parseInt(h, 16);
const SEQ = (block, txIndex, actionIndex) => block * 1_000_000 + txIndex * 1000 + actionIndex;
const word = (n) => BigInt(n).toString(16).padStart(64, '0');

function abiString(ret) {
  const h = String(ret).slice(2);
  const off = parseInt(h.slice(0, 64), 16) * 2;
  const len = parseInt(h.slice(off, off + 64), 16);
  if (!Number.isFinite(off) || !Number.isFinite(len) || len > 100000) return null;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = parseInt(h.slice(off + 64 + i * 2, off + 66 + i * 2), 16);
  return new TextDecoder().decode(bytes);
}

/** A row for the store from one accepted action. */
export function actionRow(a, tx, time) {
  const block = num(tx.blockNumber);
  const txIndex = num(tx.transactionIndex);
  const row = {
    seq: SEQ(block, txIndex, a.index), tx: tx.hash.toLowerCase(), block, time,
    type: a.type, senderId: a.senderId, receiverId: a.receiverId, cawId: a.cawId,
    text: null, parent: null, refKind: null, norm: null, signedAt: a.signedAt, sender: a.sender
  };
  if (a.type === 0) {
    const { body, kind, parent } = splitMarker(a.text);
    row.text = body; row.parent = parent; row.refKind = kind; row.norm = searchText(body);
  }
  return row;
}

/**
 * One sync run. `rpc` is jsonRpc() on an archive node. Returns what happened;
 * throws Ql1Error (SOURCE_UNAVAILABLE when the node does not answer, other codes
 * when the source is not what it should be).
 */
export async function syncQl1(store, rpc, options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const state = await store.state();
  if (state.status === 'HALTED') return { status: 'HALTED', cursor: state.cursor };
  const address = QL1.actions;

  const [chainId, headHex, code, creation] = await rpc.batch([
    { method: 'eth_chainId', params: [] },
    { method: 'eth_blockNumber', params: [] },
    { method: 'eth_getCode', params: [address, 'latest'] },
    { method: 'eth_getTransactionByHash', params: [cfg.creationTx] }
  ]);
  if (num(chainId) !== QL1.chainId) fail('WRONG_CHAIN', 'chain ' + num(chainId));
  if (cfg.codeHash && keccak256(code) !== cfg.codeHash) fail('CONTRACT_CHANGED');
  if (!creation) fail('RPC_NOT_ARCHIVE', 'the node does not have the CawActions history');
  const head = num(headHex);
  const safe = head - cfg.confirmations;

  let cursor = state.cursor ?? QL1.startBlock - 1;
  const rows = [];
  let rejected = 0, unreadable = 0;
  const inTime = () => cfg.deadline == null || Date.now() < cfg.deadline;
  const valid = (l) => String(l.address).toLowerCase() === address && !l.removed;
  while (cursor < safe && rows.length < cfg.maxRows && inTime() && rpc.requests + 1 <= cfg.budget) {
    // Several 10,000-block ranges in one request; the node reads them one after another.
    const ranges = [];
    for (let from = cursor + 1; from <= safe && ranges.length < cfg.rangesPerRequest; from += cfg.span) {
      ranges.push([from, Math.min(from + cfg.span - 1, safe)]);
    }
    const results = await rpc.batch(ranges.map(([a, b]) => ({ method: 'eth_getLogs',
      params: [{ address, topics: [ACTION_PROCESSED], fromBlock: hex(a), toBlock: hex(b) }] })));
    // Take the ranges in order while they fit in this run (the first one always).
    const logs = [];
    let taken = 0, txCount = 0;
    for (let i = 0; i < ranges.length; i++) {
      const part = (results[i] || []).filter(valid);
      const txs = new Set(part.map((l) => l.transactionHash.toLowerCase())).size;
      const fits = rows.length + txCount + txs <= cfg.maxRows && rpc.requests + 2 * Math.ceil((txCount + txs) / 50) <= cfg.budget;
      if ((taken || rows.length) && !fits) break;
      logs.push(...part); txCount += txs; taken += 1;
    }
    if (!taken) break;
    const byTx = new Map();
    for (const l of logs) {
      const h = l.transactionHash.toLowerCase();
      if (!byTx.has(h)) byTx.set(h, []);
      byTx.get(h).push(l);
    }
    const blocks = [...new Set(logs.map((l) => num(l.blockNumber)))];
    const hashes = [...byTx.keys()];
    const txs = await rpc.batch(hashes.map((h) => ({ method: 'eth_getTransactionByHash', params: [h] })));
    const headers = await rpc.batch(blocks.map((b) => ({ method: 'eth_getBlockByNumber', params: [hex(b), false] })));
    const timeOf = new Map(blocks.map((b, i) => [b, headers[i] ? num(headers[i].timestamp) : null]));
    const found = [];
    hashes.forEach((h, i) => {
      const tx = txs[i];
      const txLogs = byTx.get(h);
      if (!tx || String(tx.to).toLowerCase() !== address || tx.hash.toLowerCase() !== h) { unreadable += txLogs.length; return; }
      const actions = decodeBatch(tx.input);
      if (!actions) { unreadable += txLogs.length; return; }
      const result = acceptedActions(actions, txLogs);
      rejected += result.rejected;
      unreadable += result.unmatchedLogs;
      const time = timeOf.get(num(tx.blockNumber));
      if (time == null) fail('SOURCE_UNAVAILABLE', 'block ' + num(tx.blockNumber) + ' has no header');
      for (const a of result.accepted) {
        if (a.type > 4 || a.senderId == null || a.receiverId == null || a.text == null) { unreadable += 1; continue; }
        found.push(actionRow(a, tx, time));
      }
    });
    found.sort((x, y) => x.seq - y.seq);
    rows.push(...found);
    cursor = ranges[taken - 1][1];
  }

  // Names the store has not seen (a name never changes once minted).
  const ids = [...new Set(rows.flatMap((r) => [r.senderId, r.receiverId]).filter((n) => n > 0))];
  const known = ids.length ? await store.knownNames(ids) : new Set();
  const missing = ids.filter((n) => !known.has(n));
  const names = {};
  for (let i = 0; i < missing.length; i += 50) {
    if (rpc.requests + 1 > cfg.budget + 10) break; // names may run a little over; the rest come with the next actions
    const part = missing.slice(i, i + 50);
    let cards;
    try {
      cards = await rpc.batch(part.map((n) => ({ method: 'eth_call', params: [{ to: QL1.names, data: '0xc87b56dd' + word(n) }, 'latest'] })));
    } catch { cards = null; }
    if (!cards) { // one missing token reverts the whole batch on some nodes: read them one by one
      cards = [];
      for (const n of part) { try { cards.push(await rpc.call('eth_call', [{ to: QL1.names, data: '0xc87b56dd' + word(n) }, 'latest'])); } catch { cards.push(null); } }
    }
    part.forEach((n, k) => { names[n] = cards[k] ? nameFromCard(abiString(cards[k])) : null; });
  }

  await store.save({ rows, names, cursor, head, rejected, unreadable, at: Date.now() });
  return { status: cursor >= safe ? 'READY' : 'CATCHING_UP', cursor, head, added: rows.length, rejected, unreadable, requests: rpc.requests };
}
