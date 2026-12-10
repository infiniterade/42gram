// SPDX-License-Identifier: AGPL-3.0-or-later
// A built site (dist-production, dist-rehearsal) served on this PC only, with
// the same headers Cloudflare Pages gives it (the site's _headers: CSP etc.).
// Used for the rehearsal while MetaMask warns about the pages.dev address:
// the rehearsal Workers also allow http://127.0.0.1:8798 (docs/REHEARSAL.md).
//
//   node serve-site.mjs                    （このファイルの隣の site フォルダーを、ポート 8798 で）
//   node scripts/serve-site.mjs dist-rehearsal 8798
//
// Only 127.0.0.1 (this PC) can open it. Nothing is written; stop it with Ctrl+C.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.argv[2] || join(here, 'site'));
const port = Number(process.argv[3] || 8798);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.wasm': 'application/wasm'
};

/** The headers _headers gives every path ("/*"), as Pages applies them. */
export function headersFrom(text) {
  const out = {};
  let all = false;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) { all = line.trim() === '/*'; continue; }
    const at = line.indexOf(':');
    if (all && at > 0) out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

async function main() {
  try { if (!(await stat(join(root, 'index.html'))).isFile()) throw new Error(); } catch {
    console.error('index.html が見つかりません: ' + root);
    process.exit(1);
  }
  let site = {};
  try { site = headersFrom(await readFile(join(root, '_headers'), 'utf8')); } catch { /* no _headers */ }
  createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    // A folder's address serves its index.html, as Pages does (/ and 42GRAM BBS's /bbs/).
    const file = normalize(join(root, path.endsWith('/') ? path + 'index.html' : path));
    if ((file !== root && !file.startsWith(root + sep)) || /(^|[\\/])_headers$/.test(file) || !['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(404, site); return res.end();
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { ...site, 'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch { res.writeHead(404, site); res.end(); }
  }).listen(port, '127.0.0.1', () => {
    console.log('通し稽古の画面（このパソコンだけ）: http://127.0.0.1:' + port + '/');
    console.log('止めるときは Ctrl+C を押します。');
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
