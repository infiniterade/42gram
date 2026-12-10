// SPDX-License-Identifier: AGPL-3.0-or-later
// A small JSON-RPC client for the QL1 reader: single calls and batches (an
// array of calls in one HTTP request, which the QL1 nodes accept). It counts
// HTTP requests, so a Cloudflare run can stay within its subrequest budget.
export class SourceError extends Error {
  constructor(message) { super(message); this.code = 'SOURCE_UNAVAILABLE'; }
}

export function jsonRpc(url, { fetchImpl = (...a) => fetch(...a), timeoutMs = 20000, maxBatch = 50 } = {}) {
  let nextId = 1;
  let requests = 0;
  async function send(body) {
    requests += 1;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res, text;
    try {
      res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
      text = await res.text();
    } catch (error) {
      throw new SourceError('QL1 RPC did not answer: ' + (error?.message || error));
    } finally { clearTimeout(timer); }
    if (!res.ok) throw new SourceError('QL1 RPC HTTP ' + res.status);
    try { return JSON.parse(text); } catch { throw new SourceError('QL1 RPC sent something that is not JSON'); }
  }
  const unwrap = (method, reply) => {
    if (!reply || typeof reply !== 'object') throw new SourceError(method + ': no answer');
    if (reply.error) throw new SourceError(method + ': ' + JSON.stringify(reply.error).slice(0, 200));
    return reply.result;
  };
  return {
    get requests() { return requests; },
    async call(method, params = []) {
      return unwrap(method, await send({ jsonrpc: '2.0', id: nextId++, method, params }));
    },
    /** Results in the order of `calls` ([{ method, params }]); one HTTP request per `maxBatch` calls. */
    async batch(calls) {
      const out = [];
      for (let i = 0; i < calls.length; i += maxBatch) {
        const part = calls.slice(i, i + maxBatch).map((c) => ({ jsonrpc: '2.0', id: nextId++, method: c.method, params: c.params }));
        const replies = await send(part);
        if (!Array.isArray(replies)) throw new SourceError('QL1 RPC does not accept batches');
        const byId = new Map(replies.map((r) => [r?.id, r]));
        for (const c of part) out.push(unwrap(c.method, byId.get(c.id)));
      }
      return out;
    }
  };
}
