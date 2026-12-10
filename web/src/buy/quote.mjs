// SPDX-License-Identifier: AGPL-3.0-or-later
// CAW購入ガイドの見積もり：各プールの残高を直接読んで、手順2・手順4のスワップで届く量を計算する。
// どのプールも Uniswap V2 型（x·y = k）。署名も送信もしない（eth_call だけ）。

export const RPC_42 = 'https://evm-rpc.infinitedrive.xyz';
export const RPC_QL1 = 'https://evm-rpc-ql1.foxxone.one';

export const TOKENS = {
  USDT: '0xc2684966e5c95b2bc636fb4a1f3da9ad23d94753', // 42 Chain
  C42: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', // 42 Chain の 42
  FISH: '0x2c32120a12b754272d9e85c57f64b50ca2c43513', // 42 Chain
  QOM42: '0x53465cbbba5b14f5dc00794330f0f4afb30eaa1d', // 42 Chain 上の QOM
  WQOM: '0xa26dfbf98dd1a32fae56a3d2b2d60a8a41b0bdf0', // QL1
  QCAW: '0xd2140e16adf37194036865e90bbca1139b739d0d' // QL1
};

// 手順2（Dontpanic、42 Chain）：USDT → 42 → FISH → QOM。手順4（QomSwap、QL1）：QOM → qCAW。
export const ROUTE = [
  { name: 'USDT → 42', rpc: RPC_42, pair: '0xfac6a97837fd3ef5876e18457eea52415296c613', from: TOKENS.USDT, to: TOKENS.C42 },
  { name: '42 → FISH', rpc: RPC_42, pair: '0x46cce7b6b48e1627d7e3f69a68f425cba833dcc3', from: TOKENS.C42, to: TOKENS.FISH },
  { name: 'FISH → QOM', rpc: RPC_42, pair: '0x1bad45bbdf6ec8a6477fc84f63b383d331510d99', from: TOKENS.FISH, to: TOKENS.QOM42 },
  { name: 'QOM → qCAW', rpc: RPC_QL1, pair: '0xce0959d8669264192f6e4e525e55711dc1e1acf6', from: TOKENS.WQOM, to: TOKENS.QCAW }
];

// 各スワップの手数料（V2 型の標準 0.3% を見込む）。
export const SWAP_FEE = 0.003;

// x·y = k：in を入れたとき届く量。
export function amountOut(amountIn, reserveIn, reserveOut, fee = SWAP_FEE) {
  if (!(amountIn > 0) || !(reserveIn > 0) || !(reserveOut > 0)) return 0;
  const x = amountIn * (1 - fee);
  return (x * reserveOut) / (reserveIn + x);
}

// out を受け取るのに要る量。プールにそれだけ無ければ Infinity。
export function amountIn(amountOutWanted, reserveIn, reserveOut, fee = SWAP_FEE) {
  if (!(amountOutWanted > 0)) return 0;
  if (!(reserveIn > 0) || !(amountOutWanted < reserveOut)) return Infinity;
  return (reserveIn * amountOutWanted) / ((reserveOut - amountOutWanted) * (1 - fee));
}

// pools: [{ rin, rout }]（ROUTE と同じ順）。
export function quoteFromUsdt(usdt, pools) {
  let amount = usdt;
  const steps = [];
  for (const p of pools) { amount = amountOut(amount, p.rin, p.rout); steps.push(amount); }
  return { caw: amount, qom: steps[2], steps };
}

export function quoteForCaw(caw, pools) {
  let amount = caw;
  const steps = [];
  for (let i = pools.length - 1; i >= 0; i--) { amount = amountIn(amount, pools[i].rin, pools[i].rout); steps.unshift(amount); }
  return { usdt: amount, qom: steps[3], steps };
}

// 今の値段（ごく少額のとき）：1 USDT で何 CAW。
export function spotCawPerUsdt(pools) {
  return pools.reduce((acc, p) => acc * (p.rout / p.rin), 1);
}

// 価格インパクト：今の値段と比べて、実際に届く量がどれだけ少ないか（手数料を含む）。
export function priceImpact(usdt, caw, pools) {
  const ideal = usdt * spotCawPerUsdt(pools);
  return ideal > 0 ? 1 - caw / ideal : 0;
}

// 大きな数は 万・億・兆 で読みやすく。
export function jpBig(n) {
  if (!Number.isFinite(n)) return '—';
  const units = [[1e12, '兆'], [1e8, '億'], [1e4, '万']];
  for (const [v, u] of units) {
    if (n >= v) {
      const x = n / v;
      return (x >= 100 ? Math.round(x).toLocaleString('ja-JP') : String(Number(x.toPrecision(3)))) + u;
    }
  }
  return n >= 1 ? Math.round(n).toLocaleString('ja-JP') : String(Number(n.toPrecision(3)));
}

export function fmtUsd(n) {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1) return n.toLocaleString('ja-JP', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return String(Number(n.toPrecision(3)));
}

// --- チェーンから読む ---
const SEL = { token0: '0x0dfe1681', getReserves: '0x0902f1ac' };
const word = (hex, i) => BigInt('0x' + hex.slice(2 + i * 64, 2 + (i + 1) * 64));
const toUnits = (big) => Number(big) / 1e18; // どのトークンも 18 桁

async function rpcBatch(fetchFn, url, calls) {
  const body = calls.map((c, id) => ({ jsonrpc: '2.0', id, method: 'eth_call', params: [{ to: c.to, data: c.data }, 'latest'] }));
  const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json();
  const byId = new Map((Array.isArray(json) ? json : [json]).map((r) => [r.id, r]));
  return calls.map((_, id) => {
    const r = byId.get(id);
    if (!r || r.error || typeof r.result !== 'string' || r.result.length < 66) throw new Error('rpc ' + url);
    return r.result;
  });
}

// ROUTE の各プールについて { rin, rout }（from 側・to 側の残高）を返す。
export async function readPools(fetchFn = globalThis.fetch, route = ROUTE) {
  const byRpc = new Map();
  route.forEach((p, i) => { if (!byRpc.has(p.rpc)) byRpc.set(p.rpc, []); byRpc.get(p.rpc).push(i); });
  const pools = new Array(route.length);
  await Promise.all([...byRpc].map(async ([url, idx]) => {
    const calls = idx.flatMap((i) => [{ to: route[i].pair, data: SEL.token0 }, { to: route[i].pair, data: SEL.getReserves }]);
    const out = await rpcBatch(fetchFn, url, calls);
    idx.forEach((i, k) => {
      const token0 = '0x' + out[2 * k].slice(26).toLowerCase();
      const r0 = toUnits(word(out[2 * k + 1], 0));
      const r1 = toUnits(word(out[2 * k + 1], 1));
      const fromIs0 = token0 === route[i].from.toLowerCase();
      if (!fromIs0 && token0 !== route[i].to.toLowerCase()) throw new Error('unexpected pool ' + route[i].name);
      pools[i] = fromIs0 ? { rin: r0, rout: r1 } : { rin: r1, rout: r0 };
    });
  }));
  return pools;
}
