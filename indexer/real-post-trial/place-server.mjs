// SPDX-License-Identifier: AGPL-3.0-or-later
// Serves only the placement pages on this PC (http://127.0.0.1:8797/), with no
// Indexer, no chain reads and nothing else: what compare-server.mjs serves for
// placement, without the trial files it also needs (action.js, the read-only
// copy). The pages talk to the chain only through MetaMask. Same address and
// port as compare-server.mjs, so a page finds what it kept in this browser
// before (its record, in localStorage of 127.0.0.1:8797).
//
//   cd web && npm run build:place-rehearsal -- 0x…   (or build:place, build:rehearsal-token, build:place-testnet)
//   cd ../indexer/real-post-trial && node place-server.mjs
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';

const port = 8797;
const origin = '127.0.0.1:' + port;
const pagePolicy = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'";
const PAGES = [
  ['/testnet-token', 'テストネット: testCAW（だれでももらえる）を置く'],
  ['/place-testnet-names', 'テストネット: 名前コントラクトを置く'],
  ['/place-testnet-anchor', 'テストネット: 投稿コントラクトを置く'],
  ['/place-rehearsal-anchor', '通し稽古: 投稿コントラクトを置く（testCAW）'],
  ['/place-rehearsal-names', '通し稽古: 名前コントラクトを置く（testCAW）'],
  ['/rehearsal-token', '通し稽古: testCAW を渡す'],
  ['/place-anchor', '本番: 投稿コントラクトを置く'],
  ['/place-names', '本番: 名前コントラクトを置く']
];
const read = (file) => (existsSync(new URL(file, import.meta.url)) ? readFileSync(new URL(file, import.meta.url)) : null);
const served = PAGES.map(([path, label]) => ({ path, label, page: read('.' + path + '.html'), script: read('.' + path + '.js') }))
  .filter((one) => one.page && one.script);

function reply(res, status, type, data, policy = "default-src 'none'; frame-ancestors 'none'") {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': policy });
  res.end(data);
}

const server = createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, 'text/plain; charset=utf-8', 'GET only');
  for (const { path, page, script } of served) {
    if (req.url === path) { res.writeHead(302, { Location: path + '/', 'Cache-Control': 'no-store' }); return res.end(); }
    if (req.url === path + '/') return reply(res, 200, 'text/html; charset=utf-8', page, pagePolicy);
    if (req.url === path + '.js') return reply(res, 200, 'text/javascript; charset=utf-8', script);
  }
  if (req.url === '/') {
    const lines = served.map(({ path, label }) => label + ': http://' + origin + path + '/');
    return reply(res, 200, 'text/plain; charset=utf-8', lines.length ? lines.join('\n') : '配置画面のファイルがありません（web で npm run build:place-rehearsal -- 0x… を実行してください）。');
  }
  return reply(res, 404, 'text/plain; charset=utf-8', 'Not found');
});
server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error('8797 番はほかのプログラムが使っています。compare-server.mjs などを止めてから、もう一度起動してください。');
  } else console.error(error.message);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  if (!served.length) console.log('配置画面のファイルがありません。web で npm run build:place-rehearsal -- 0x… を実行してください。');
  for (const { path, label } of served) console.log(label + ': http://' + origin + path + '/');
  console.log('止めるときは Ctrl+C');
});
