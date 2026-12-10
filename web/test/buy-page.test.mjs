// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('../buy.html');
const js = read('../src/buy/buy-guide.mjs');
const css = read('../src/buy/buy-guide.css');

test('the buying guide fits the 42GRAM page rules (CSP: no inline scripts, no outside fonts)', () => {
  assert.equal((html.match(/<script\b/g) || []).length, 1, 'one script tag');
  assert.match(html, /<script type="module" src="\/src\/buy\/buy-guide\.mjs"><\/script>/);
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'no inline event handlers');
  assert.doesNotMatch(html + css, /fonts\.googleapis|fonts\.gstatic/);
  assert.match(css, /@fontsource\/space-mono/);
  assert.match(html, /data-gram-home href="\/"/, 'back to 42GRAM on the same site');
  // Balances and the wallet status go in as text, never as HTML (audit 2026-12-10).
  assert.doesNotMatch(js, /\.innerHTML\b|insertAdjacentHTML|outerHTML/);
});

test('the five steps link to the right places, buying (not selling) qCAW', () => {
  assert.match(html, /https:\/\/bridge\.zaphod\.one\//);
  // Step 2: three Dontpanic swaps, the same pools the calculator reads.
  assert.match(html, /https:\/\/dontpanic\.finance\/#\/swap\?poolId=42-usdt/);
  assert.match(html, /dontpanic\.finance\/#\/swap\?pair=0x46Cce7B6b48E1627D7e3f69a68F425cBa833DCC3/);
  assert.match(html, /dontpanic\.finance\/#\/swap\?pair=0x1baD45BBDF6ec8A6477Fc84f63B383D331510D99/);
  assert.doesNotMatch(html, /0xB647ce2a/i, 'not the ZAP pair');
  // QomSwap: pay QOM, receive qCAW, on QL1 (766).
  assert.match(html, /qomswap\.com\/swap\?inputCurrency=QOM&(amp;)?outputCurrency=0xd2140E16aDf37194036865E90BbCA1139b739d0D&(amp;)?chainId=766/);
  assert.doesNotMatch(html, /inputCurrency=0xd2140E16/i, 'not the reverse (selling qCAW)');
  assert.match(html, /0xce8aEE7148DaA8943453239C42B7b93f984A49F0/, 'the CAW to import on 42 Chain');
  for (let step = 1; step <= 5; step++) assert.match(html, new RegExp('data-step="' + step + '"'));
});

test('chain IDs used for switching are right', () => {
  const ids = { '0x1': 1, '0x38': 56, '0x66c9a': 421018, '0x2fe': 766 };
  for (const [hex, dec] of Object.entries(ids)) {
    assert.equal(parseInt(hex, 16), dec);
    assert.match(js, new RegExp('id:"' + hex + '",\\s*dec:' + dec + '\\b'));
  }
  assert.match(js, /https:\/\/evm-rpc\.infinitedrive\.xyz/);
  assert.match(js, /https:\/\/evm-rpc-ql1\.foxxone\.one/);
  assert.doesNotMatch(js + read('../src/buy/quote.mjs'), /dexscreener/i, 'no outside price service');
  assert.doesNotMatch(js, /eth_sendTransaction|eth_sign|personal_sign|signTypedData/, 'the guide never asks to sign or send');
});

test('the calculator quotes from the real pools (x·y = k), with price impact', async () => {
  const q = await import('../src/buy/quote.mjs');
  // reserves read on 2026-11-25: USDT/42, 42/FISH, FISH/QOM (42 Chain), WQOM/qCAW (QL1)
  const pools = [{ rin: 8883.918, rout: 19349.479 }, { rin: 48130.334, rout: 25071.594 },
    { rin: 1137.2028, rout: 2445502701186.79 }, { rin: 13420538547354.2, rout: 6193413066833.8 }];
  const out = q.quoteFromUsdt(100, pools);
  assert.ok(out.caw > 9e10 && out.caw < 1.1e11, 'about 98 billion CAW for 100 USDT');
  const back = q.quoteForCaw(out.caw, pools);
  assert.ok(Math.abs(back.usdt - 100) < 1e-6, 'the reverse quote gives back 100 USDT');
  const impact = q.priceImpact(100, out.caw, pools);
  assert.ok(impact > 0.1 && impact < 0.15);
  assert.equal(q.quoteForCaw(1e13, pools).usdt, Infinity, 'more than the pool holds');
  assert.equal(q.jpBig(98_200_000_000), '982億');
  assert.equal(q.jpBig(1.13e9), '11.3億');
  // ROUTE is the guide's path and every pool reads both tokens in the right order
  assert.deepEqual(q.ROUTE.map((p) => p.name), ['USDT → 42', '42 → FISH', 'FISH → QOM', 'QOM → qCAW']);
  const fakeFetch = async (url, init) => {
    const calls = JSON.parse(init.body);
    return { json: async () => calls.map((c) => {
      const p = q.ROUTE.find((r) => r.pair === c.params[0].to);
      const pad = (h) => h.replace(/^0x/, '').padStart(64, '0');
      const result = c.params[0].data === '0x0dfe1681' ? '0x' + pad(p.to) // token0 = the "to" side
        : '0x' + pad((5n * 10n ** 18n).toString(16)) + pad((2n * 10n ** 18n).toString(16)) + pad('0');
      return { jsonrpc: '2.0', id: c.id, result };
    }) };
  };
  const read = await q.readPools(fakeFetch);
  assert.deepEqual(read, q.ROUTE.map(() => ({ rin: 2, rout: 5 })), 'token0 = to side, so rin is reserve1');
});

test('the build serves it at /buy/, and links it from CAW Deposit on the real-CAW site only', () => {
  const config = read('../vite.production.config.mjs');
  assert.match(config, /input: \{ site: 'production\.html', buy: 'buy\.html' \}/);
  assert.match(config, /resolve\(OUT, 'buy', 'index\.html'\)/);
  assert.match(read('../production.html'), /<!--BUY_LINK-->/);
  assert.match(config, /<!--BUY_LINK-->', ''\); \/\/ testCAW is not bought/);
  assert.match(config, /<a href="\/buy\/">CAW を買う/);
});
