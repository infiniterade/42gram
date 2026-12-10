// SPDX-License-Identifier: AGPL-3.0-or-later
// Chain reads for the writing pages, through this PC's server to the same RPC
// the Indexer reads. The pages use this instead of the wallet for reading:
// MetaMask keeps a block number for a while (about 20 s), so on a chain with a
// block every ~5 s its "latest" is often several blocks older than the Indexer,
// and a page that compared the two stopped with an error. The wallet is still
// used to check the chain (id and genesis), to sign and to send.
//
// Only reading methods are passed on, and calls, gas estimates and logs only
// for the trial's own contracts. Nothing here can send a transaction.
const HEX = /^0x[0-9a-f]+$/i;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const HASH = /^0x[0-9a-f]{64}$/i;
const TAGS = new Set(['latest', 'pending', 'earliest', 'safe', 'finalized']);
const MAX_LOG_BLOCKS = 1000n;
const isTag = (x) => typeof x === 'string' && (TAGS.has(x) || (HEX.test(x) && x.length <= 18));
const isQuantity = (x) => typeof x === 'string' && HEX.test(x) && x.length <= 66;
const isData = (x) => typeof x === 'string' && /^0x([0-9a-f]{2})*$/i.test(x) && x.length <= 2 + 2 * 24576;

/** null when the request may be passed on; otherwise the reason it may not. */
export function rejectReason(request, contracts) {
  const allowed = new Set(contracts.map((a) => String(a).toLowerCase()));
  const ours = (a) => typeof a === 'string' && ADDRESS.test(a) && allowed.has(a.toLowerCase());
  if (!request || typeof request !== 'object' || Array.isArray(request)) return 'NOT_A_REQUEST';
  const { method, params = [] } = request;
  if (!Array.isArray(params)) return 'BAD_PARAMS';
  const call = (tx) => tx && typeof tx === 'object' && ours(tx.to) && isData(tx.data ?? tx.input ?? '0x') &&
    (tx.from === undefined || ADDRESS.test(tx.from)) && (tx.value === undefined || tx.value === '0x0' || tx.value === '0x00') &&
    Object.keys(tx).every((k) => ['to', 'data', 'input', 'from', 'value', 'gas', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas', 'type', 'chainId', 'nonce'].includes(k));
  switch (method) {
    case 'eth_chainId': case 'eth_blockNumber': case 'eth_gasPrice': case 'eth_maxPriorityFeePerGas':
      return params.length === 0 ? null : 'BAD_PARAMS';
    case 'eth_getBlockByNumber':
      return params.length === 2 && isTag(params[0]) && params[1] === false ? null : 'BAD_PARAMS';
    case 'eth_getCode': case 'eth_getTransactionCount':
      return params.length === 2 && ADDRESS.test(params[0] || '') && isTag(params[1]) ? null : 'BAD_PARAMS';
    case 'eth_getTransactionReceipt': case 'eth_getTransactionByHash':
      return params.length === 1 && HASH.test(params[0] || '') ? null : 'BAD_PARAMS';
    case 'eth_call':
      return params.length === 2 && call(params[0]) && isTag(params[1]) ? null : 'BAD_PARAMS';
    case 'eth_estimateGas':
      return (params.length === 1 || (params.length === 2 && isTag(params[1]))) && call(params[0]) ? null : 'BAD_PARAMS';
    case 'eth_getLogs': {
      const filter = params[0];
      if (params.length !== 1 || !filter || typeof filter !== 'object') return 'BAD_PARAMS';
      const addresses = Array.isArray(filter.address) ? filter.address : [filter.address];
      if (!addresses.length || !addresses.every(ours)) return 'BAD_PARAMS';
      if (!isQuantity(filter.fromBlock) || !isQuantity(filter.toBlock)) return 'BAD_PARAMS';
      const from = BigInt(filter.fromBlock), to = BigInt(filter.toBlock);
      if (to < from || to - from >= MAX_LOG_BLOCKS) return 'BAD_RANGE';
      if (!Object.keys(filter).every((k) => ['address', 'fromBlock', 'toBlock', 'topics'].includes(k))) return 'BAD_PARAMS';
      return null;
    }
    default: return 'METHOD_NOT_ALLOWED';
  }
}

/** Passes one allowed JSON-RPC request on to `endpoint` and returns the answer for the page. */
export async function forwardRead(request, { endpoint, contracts, fetcher = fetch }) {
  const id = typeof request?.id === 'number' || typeof request?.id === 'string' ? request.id : null;
  const reason = rejectReason(request, contracts);
  if (reason) return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Not allowed here: ' + reason } };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetcher(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: request.method, params: request.params ?? [] }), signal: controller.signal });
    if (!res.ok) return { jsonrpc: '2.0', id, error: { code: -32000, message: 'RPC HTTP ' + res.status } };
    const answer = await res.json();
    // Only the result or the error goes back, with the page's own id.
    return answer && 'error' in answer && answer.error ? { jsonrpc: '2.0', id, error: answer.error }
      : { jsonrpc: '2.0', id, result: answer?.result ?? null };
  } catch { return { jsonrpc: '2.0', id, error: { code: -32000, message: 'RPC unavailable' } }; }
  finally { clearTimeout(timer); }
}
