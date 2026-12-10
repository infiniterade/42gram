// SPDX-License-Identifier: AGPL-3.0-or-later
// Loopback-only comparison and read/sync API. Wallet writes occur in the browser.
// CAW NAME TEST also has /api/names-trial/chain: chain reads for the writing
// pages through the RPC the Indexer reads (chain-reads.mjs; reads only), and
// /profiles-api/...: photos and shared profiles (display names, icons) for its
// IDGRAM screen, passed on to the photo server on Cloudflare named in
// names-trial-photos.json (photos-proxy.mjs).
//
// Record sources, each with its own Indexer database on this PC:
//   CAWID          the first trial (anchor 0x6ae1…): /api/sync, /api/snapshot, /api/idgram-state
//   CAW NAME TEST  the names trial (anchor 0x24e8…): /api/names-trial/{sync,snapshot,idgram-state,chain}
//   V3             the same names on Anchor V3 (validator mode), once names-v3-profile.json exists:
//                  /api/names-v3/{sync,snapshot,idgram-state,chain}, and /validator-api/...: the
//                  validator named in names-v3-validator.json (validator-proxy.mjs).
//   V4             the same names on Anchor V4 (caw.is payments in testCAW), once
//                  names-v4-profile.json exists: /api/names-v4/{sync,snapshot,idgram-state,chain},
//                  and /validator-v4-api/...: the validator in names-v4-validator.json.
import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openIndexDatabase } from '../src/database.mjs';
import { syncDatabase } from '../src/persistent-sync.mjs';
import { createRpc } from '../src/node.mjs';
import { makeHeaderReader } from './batch-headers.mjs';
import { createNameResolver } from './token-names.mjs';
import { singleFlight } from './single-flight.mjs';
import { forwardRead } from './chain-reads.mjs';
import { MEDIA_LIMIT_BYTES, forwardPhoto, photoRoute, photoServer, readBody } from './photos-proxy.mjs';
import { forwardValidator, validatorRoute, validatorServer } from './validator-proxy.mjs';

const port = 8797;
const origin = `127.0.0.1:${port}`;
// Rehearsals only: a throw-away local chain and a test profile. Never a remote host.
const testRpc = process.env.CAWDBP_TEST_RPC || null;
const testNamesDir = process.env.CAWDBP_TEST_NAMES_DIR || null;
// Rehearsals only: a local photo server (a Worker in Miniflare) on this PC.
const testPhotos = process.env.CAWDBP_TEST_PHOTOS || null;
if (testPhotos && (!testRpc || !photoServer(testPhotos, { test: true }))) throw new Error('CAWDBP_TEST_PHOTOS must be http://127.0.0.1:<port>, with CAWDBP_TEST_RPC');
if (testRpc && !/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(testRpc)) throw new Error('CAWDBP_TEST_RPC must be http://127.0.0.1:<port>');
// Rehearsals only: an Anchor V3 profile on the local chain and a validator on this PC.
const testV3Dir = process.env.CAWDBP_TEST_V3_DIR || null;
const testValidator = process.env.CAWDBP_TEST_VALIDATOR || null;
// Rehearsals only: an Anchor V4 profile on the local chain and its validator on this PC.
const testV4Dir = process.env.CAWDBP_TEST_V4_DIR || null;
const testValidatorV4 = process.env.CAWDBP_TEST_VALIDATOR_V4 || null;
if (Boolean(testRpc) !== Boolean(testNamesDir || testV3Dir || testV4Dir)) throw new Error('CAWDBP_TEST_RPC goes with CAWDBP_TEST_NAMES_DIR, CAWDBP_TEST_V3_DIR or CAWDBP_TEST_V4_DIR');
if (testValidator && (!testV3Dir || !validatorServer(testValidator, { test: true }))) throw new Error('CAWDBP_TEST_VALIDATOR must be http://127.0.0.1:<port>, with CAWDBP_TEST_V3_DIR');
if (testValidatorV4 && (!testV4Dir || !validatorServer(testValidatorV4, { test: true }))) throw new Error('CAWDBP_TEST_VALIDATOR_V4 must be http://127.0.0.1:<port>, with CAWDBP_TEST_V4_DIR');
const endpoint = testRpc || 'https://evm-rpc.infinitedrive.xyz';
if (testRpc) console.log('TEST MODE: reading the local chain at ' + testRpc + ' only.');

const page = readFileSync(new URL('./compare.html', import.meta.url));
const script = readFileSync(new URL('./compare.mjs', import.meta.url));
const social = readFileSync(new URL('../../web/src/social.mjs', import.meta.url));
const action = readFileSync(new URL('./action.js', import.meta.url));
// Pages built by `npm run build:trial` in web/ (names.js, post.js).
const optional = (file) => (existsSync(new URL(file, import.meta.url)) ? readFileSync(new URL(file, import.meta.url)) : null);
const namesScript = optional('./names.js');
const namesPage = namesScript ? readFileSync(new URL('./names.html', import.meta.url)) : null;
// /v3/: the owner places CAWDBPAnchorV3 (validator mode) for CAW NAME TEST.
const v3Script = optional('./v3.js');
const v3Page = v3Script ? readFileSync(new URL('./v3.html', import.meta.url)) : null;
const v4Script = optional('./v4.js');
const v4Page = v4Script ? readFileSync(new URL('./v4.html', import.meta.url)) : null;
// The delivery trial (CAW NAME TEST V2): place the trial names contract and deliver real QL1 names to made-up owners.
const airdropScript = optional('./airdrop.js');
const airdropPage = airdropScript ? readFileSync(new URL('./airdrop.html', import.meta.url)) : null;
// Production placement (42GRAM CAW Social): place CawNamesV2 and CAWDBPAnchorV4Bound with real CAW.
const placeNamesScript = optional('./place-names.js');
const placeNamesPage = placeNamesScript ? readFileSync(new URL('./place-names.html', import.meta.url)) : null;
const placeAnchorScript = optional('./place-anchor.js');
const placeAnchorPage = placeAnchorScript ? readFileSync(new URL('./place-anchor.html', import.meta.url)) : null;
// The rehearsal (通し稽古) of the placement with testCAW, and the testCAW tool
// (web: npm run build:place-rehearsal -- 0x… / npm run build:rehearsal-token).
const rehearsalNamesScript = optional('./place-rehearsal-names.js');
const rehearsalNamesPage = rehearsalNamesScript ? optional('./place-rehearsal-names.html') : null;
const rehearsalAnchorScript = optional('./place-rehearsal-anchor.js');
const rehearsalAnchorPage = rehearsalAnchorScript ? optional('./place-rehearsal-anchor.html') : null;
const rehearsalTokenScript = optional('./rehearsal-token.js');
const rehearsalTokenPage = rehearsalTokenScript ? readFileSync(new URL('./rehearsal-token.html', import.meta.url)) : null;
const postScript = optional('./post.js');
const postPage = postScript ? readFileSync(new URL('./post.html', import.meta.url)) : null;
const pagePolicy = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'";

function createRpcFor() {
  const rpc = createRpc(endpoint);
  if (endpoint.startsWith('https://')) rpc.readHeaders = makeHeaderReader(endpoint);
  return rpc;
}
const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** One Indexer database and what is served from it. */
function createSource({ database, profile }) {
  // One chain read at a time. A request that arrives during a read shares its
  // result (two tabs, or a reload while reading), instead of being turned away.
  const syncOnce = singleFlight(async () => {
    let db;
    try {
      db = openIndexDatabase(database, profile);
      const result = await syncDatabase(db, profile, createRpcFor());
      return { status: result.status === 'READY' ? 200 : 503, body: JSON.stringify(result) };
    } catch { return { status: 503, body: '{"error":"SYNC_FAILED"}' }; }
    finally { db?.close(); }
  });
  function readSnapshot() {
    let db;
    try {
      if (!existsSync(database)) return { error: 'NOT_READY' };
      db = new DatabaseSync(database, { readOnly: true });
      const row = db.prepare('SELECT status, snapshot FROM metadata WHERE id=1').get();
      if (row?.status !== 'READY' || !row.snapshot) return { error: 'NOT_READY' };
      const value = JSON.parse(row.snapshot);
      if (String(value.chainId) !== String(profile.chainId) || !eq(value.anchorAddress, profile.anchorAddress) ||
        value.finality !== 'FINALITY_UNKNOWN') throw new Error('Unexpected snapshot');
      return { value };
    } catch { return { error: 'UNAVAILABLE' }; }
    finally { db?.close(); }
  }
  // Account names for the IDGRAM screen, read from the NFT's metadata (tokenURI).
  const resolveNames = createNameResolver({ rpc: createRpc(endpoint), chainId: profile.chainId, collection: profile.collections[0].address });
  async function idgramState() {
    const { value, error } = readSnapshot();
    if (error) return { status: 503, body: JSON.stringify({ error }) };
    let names = {};
    try { names = await resolveNames(value.transfers); } catch { /* numbers only */ }
    return { status: 200, body: JSON.stringify({ mode: 'MAINNET_READ_ONLY',
      profile: { chainId: profile.chainId, anchorAddress: profile.anchorAddress, nftContract: profile.collections[0].address },
      snapshot: value, names }) };
  }
  // Chain reads for the writing pages: the trial's contracts, and for the names
  // trial also testCAW (`tokenAddress`, which the mint screen reads and asks
  // gas estimates for; the Indexer does not use it).
  if (profile.tokenAddress !== undefined && !/^0x[0-9a-fA-F]{40}$/.test(profile.tokenAddress)) throw new Error('Bad tokenAddress');
  const contracts = [profile.anchorAddress, ...profile.collections.map((c) => c.address), ...(profile.tokenAddress ? [profile.tokenAddress] : [])];
  const chainRead = (request) => forwardRead(request, { endpoint, contracts });
  return { syncOnce, readSnapshot, idgramState, chainRead };
}
async function readJson(req, limit = 65536) {
  let size = 0; const parts = [];
  for await (const part of req) { size += part.length; if (size > limit) throw new Error('TOO_LARGE'); parts.push(part); }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

const cawid = testRpc ? null : createSource({
  database: fileURLToPath(new URL('./mainnet-readonly-data/observation.sqlite', import.meta.url)),
  profile: JSON.parse(readFileSync(new URL('./mainnet-readonly-data/profile.json', import.meta.url)))
});
const namesDirectory = testNamesDir ? pathToFileURL(testNamesDir.replace(/\/?$/, '/')) : new URL('./names-trial-data/', import.meta.url);
const namesProfileFile = testNamesDir ? new URL('profile.json', namesDirectory) : new URL('./names-trial-profile.json', import.meta.url);
const namesTrial = (!testRpc || testNamesDir) && existsSync(namesProfileFile) ? createSource({
  database: fileURLToPath(new URL('observation.sqlite', namesDirectory)),
  profile: JSON.parse(readFileSync(namesProfileFile))
}) : null;
// Anchor V3: its own Indexer database. The profile must say anchorVersion 3.
const v3Directory = testV3Dir ? pathToFileURL(testV3Dir.replace(/\/?$/, '/')) : new URL('./names-v3-data/', import.meta.url);
const v3ProfileFile = testV3Dir ? new URL('profile.json', v3Directory) : new URL('./names-v3-profile.json', import.meta.url);
const v3Profile = (!testRpc || testV3Dir) && existsSync(v3ProfileFile) ? JSON.parse(readFileSync(v3ProfileFile)) : null;
if (v3Profile && v3Profile.anchorVersion !== 3) throw new Error('names-v3-profile.json must have "anchorVersion": 3');
const namesV3 = v3Profile ? createSource({ database: fileURLToPath(new URL('observation.sqlite', v3Directory)), profile: v3Profile }) : null;
const validatorFile = new URL('./names-v3-validator.json', import.meta.url);
const validator = testValidator ? validatorServer(testValidator, { test: true }) :
  !testRpc && namesV3 && existsSync(validatorFile) ? validatorServer(readFileSync(validatorFile, 'utf8')) : null;
// Anchor V4: its own Indexer database and its own validator. The profile must say anchorVersion 4.
const v4Directory = testV4Dir ? pathToFileURL(testV4Dir.replace(/\/?$/, '/')) : new URL('./names-v4-data/', import.meta.url);
const v4ProfileFile = testV4Dir ? new URL('profile.json', v4Directory) : new URL('./names-v4-profile.json', import.meta.url);
const v4Profile = (!testRpc || testV4Dir) && existsSync(v4ProfileFile) ? JSON.parse(readFileSync(v4ProfileFile)) : null;
if (v4Profile && v4Profile.anchorVersion !== 4) throw new Error('names-v4-profile.json must have "anchorVersion": 4');
const namesV4 = v4Profile ? createSource({ database: fileURLToPath(new URL('observation.sqlite', v4Directory)), profile: v4Profile }) : null;
const validatorV4File = new URL('./names-v4-validator.json', import.meta.url);
const validatorV4 = testValidatorV4 ? validatorServer(testValidatorV4, { test: true }) :
  !testRpc && namesV4 && existsSync(validatorV4File) ? validatorServer(readFileSync(validatorV4File, 'utf8')) : null;

// The real IDGRAM screen, read-only (web/mainnet.html and web/mainnet-names.html
// built by `npm run build:mainnet-view` in web/). Read once at startup.
const viewTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2' };
const view = new Map();
const viewRoot = new URL('./idgram-view/', import.meta.url);
function loadView(directory, prefix) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.name)) continue;
    const next = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
    if (entry.isDirectory()) loadView(next, prefix + entry.name + '/');
    else {
      const type = viewTypes[/\.[a-z0-9]+$/.exec(entry.name)?.[0]];
      if (type) view.set(prefix + entry.name, { type, data: readFileSync(next) });
    }
  }
}
if (existsSync(viewRoot)) loadView(viewRoot, '/idgram/');
const viewPage = view.get('/idgram/mainnet.html');
const namesViewPage = view.get('/idgram/mainnet-names.html');
const v3ViewPage = view.get('/idgram/mainnet-names-v3.html');
const v4ViewPage = view.get('/idgram/mainnet-names-v4.html');
const viewPolicy = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'";

function reply(res, status, type, data, policy = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'none'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'") {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': policy });
  res.end(data);
}
const json = 'application/json; charset=utf-8';
function redirect(res, location) { res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' }); res.end(); }
const sources = { '/api/': cawid, '/api/names-trial/': namesTrial, '/api/names-v3/': namesV3, '/api/names-v4/': namesV4 };
// Where the IDGRAM screen of the names trial keeps photos (read once at startup).
const photosFile = new URL('./names-trial-photos.json', import.meta.url);
const photos = testPhotos ? photoServer(testPhotos, { test: true }) :
  !testRpc && existsSync(photosFile) ? photoServer(readFileSync(photosFile, 'utf8')) : null;
async function photoRequest(req, res) {
  const path = req.url.slice('/profiles-api'.length);
  const route = photoRoute(req.method, path);
  if (!route || !(namesTrial || namesV3 || namesV4)) return reply(res, 404, json, '{"error":"NOT_FOUND"}');
  const sends = req.method === 'POST' || req.method === 'PUT';
  if (sends && req.headers.origin !== `http://${origin}`) return reply(res, 403, json, '{"error":"ORIGIN_DENIED"}');
  let body = null;
  if (sends) {
    try { body = await readBody(req, route === 'upload' ? MEDIA_LIMIT_BYTES : 4096); }
    catch { return reply(res, 413, json, route === 'upload' ? '{"error":"IMAGE_TOO_LARGE"}' : '{"error":"BODY_TOO_LARGE"}'); }
  }
  const out = await forwardPhoto({ method: req.method, path, body, contentType: req.headers['content-type'], server: photos,
    pageOrigin: `http://${origin}` });
  res.writeHead(out.status, { ...out.headers, 'referrer-policy': 'no-referrer' });
  res.end(req.method === 'HEAD' ? undefined : out.body);
}

// Anchor V3 (/validator-api) and V4 (/validator-v4-api): the IDGRAM screen hands
// signed events to its validator through here.
async function validatorRequest(req, res) {
  const v4 = req.url.startsWith('/validator-v4-api/');
  const path = req.url.slice(v4 ? '/validator-v4-api'.length : '/validator-api'.length);
  const route = validatorRoute(req.method, path);
  if (!route || !(v4 ? namesV4 : namesV3)) return reply(res, 404, json, '{"error":"NOT_FOUND"}');
  const target = v4 ? validatorV4 : validator;
  if (!target) return reply(res, 503, json, '{"error":"NO_VALIDATOR"}');
  let body = null;
  if (req.method === 'POST') {
    if (req.headers.origin !== `http://${origin}` || !/^application\/json(;|$)/.test(req.headers['content-type'] || '')) {
      return reply(res, 403, json, '{"error":"FORBIDDEN"}');
    }
    try { body = await readBody(req, 20000); } catch { return reply(res, 413, json, '{"error":"ENVELOPE_TOO_LARGE"}'); }
  }
  const out = await forwardValidator({ method: req.method, path, body, server: target });
  return reply(res, out.status, json, out.body);
}

const server = createServer(async (req, res) => {
  if (req.headers.host !== origin) return reply(res, 403, 'text/plain', 'Forbidden');
  const base = ['/api/names-trial/', '/api/names-v3/', '/api/names-v4/'].find((prefix) => req.url.startsWith(prefix)) ||
    (req.url.startsWith('/api/') ? '/api/' : null);
  const source = base ? sources[base] : null;
  const call = base ? req.url.slice(base.length) : null;
  if (req.method === 'POST' && call === 'sync') {
    if (req.headers.origin !== `http://${origin}` || req.headers['content-type'] !== 'application/json')
      return reply(res, 403, json, '{"error":"FORBIDDEN"}');
    if (!source) return reply(res, 404, json, '{"error":"NO_SOURCE"}');
    const result = await source.syncOnce();
    return reply(res, result.status, json, result.body);
  }
  if (req.method === 'POST' && call === 'chain' && base !== '/api/') {
    if (req.headers.origin !== `http://${origin}` || !/^application\/json(;|$)/.test(req.headers['content-type'] || ''))
      return reply(res, 403, json, '{"error":"FORBIDDEN"}');
    if (!source) return reply(res, 404, json, '{"error":"NO_SOURCE"}');
    let request;
    try { request = await readJson(req); } catch { return reply(res, 400, json, '{"error":"BAD_REQUEST"}'); }
    return reply(res, 200, json, JSON.stringify(await source.chainRead(request)));
  }
  if (req.url.startsWith('/profiles-api/')) return photoRequest(req, res);
  if (req.url.startsWith('/validator-api/') || req.url.startsWith('/validator-v4-api/')) return validatorRequest(req, res);
  if (req.method !== 'GET') return reply(res, 403, 'text/plain', 'Forbidden');
  if (call === 'snapshot' || call === 'idgram-state') {
    if (!source) return reply(res, 404, json, '{"error":"NO_SOURCE"}');
    if (call === 'idgram-state') { const r = await source.idgramState(); return reply(res, r.status, json, r.body); }
    const { value, error } = source.readSnapshot();
    if (error) return reply(res, 503, json, JSON.stringify({ error }));
    return reply(res, 200, json, JSON.stringify(value));
  }
  if (req.url === '/') return reply(res, 200, 'text/html; charset=utf-8', page);
  if (req.url === '/compare.mjs') return reply(res, 200, 'text/javascript; charset=utf-8', script);
  if (req.url === '/action.js') return reply(res, 200, 'text/javascript; charset=utf-8', action);
  if (req.url === '/social.mjs') return reply(res, 200, 'text/javascript; charset=utf-8', social);
  if (req.url === '/names') return redirect(res, '/names/');
  if (req.url === '/names/' && namesPage) return reply(res, 200, 'text/html; charset=utf-8', namesPage, pagePolicy);
  if (req.url === '/names.js' && namesScript) return reply(res, 200, 'text/javascript; charset=utf-8', namesScript);
  if (req.url === '/v3') return redirect(res, '/v3/');
  if (req.url === '/v3/' && v3Page) return reply(res, 200, 'text/html; charset=utf-8', v3Page, pagePolicy);
  if (req.url === '/v3.js' && v3Script) return reply(res, 200, 'text/javascript; charset=utf-8', v3Script);
  if (req.url === '/v4') return redirect(res, '/v4/');
  if (req.url === '/v4/' && v4Page) return reply(res, 200, 'text/html; charset=utf-8', v4Page, pagePolicy);
  if (req.url === '/v4.js' && v4Script) return reply(res, 200, 'text/javascript; charset=utf-8', v4Script);
  if (req.url === '/airdrop') return redirect(res, '/airdrop/');
  if (req.url === '/airdrop/' && airdropPage) return reply(res, 200, 'text/html; charset=utf-8', airdropPage, pagePolicy);
  if (req.url === '/airdrop.js' && airdropScript) return reply(res, 200, 'text/javascript; charset=utf-8', airdropScript);
  if (req.url === '/place-names') return redirect(res, '/place-names/');
  if (req.url === '/place-names/' && placeNamesPage) return reply(res, 200, 'text/html; charset=utf-8', placeNamesPage, pagePolicy);
  if (req.url === '/place-names.js' && placeNamesScript) return reply(res, 200, 'text/javascript; charset=utf-8', placeNamesScript);
  if (req.url === '/place-anchor') return redirect(res, '/place-anchor/');
  if (req.url === '/place-anchor/' && placeAnchorPage) return reply(res, 200, 'text/html; charset=utf-8', placeAnchorPage, pagePolicy);
  if (req.url === '/place-anchor.js' && placeAnchorScript) return reply(res, 200, 'text/javascript; charset=utf-8', placeAnchorScript);
  for (const [path, page, script] of [['/place-rehearsal-names', rehearsalNamesPage, rehearsalNamesScript],
    ['/place-rehearsal-anchor', rehearsalAnchorPage, rehearsalAnchorScript], ['/rehearsal-token', rehearsalTokenPage, rehearsalTokenScript]]) {
    if (!page || !script) continue;
    if (req.url === path) return redirect(res, path + '/');
    if (req.url === path + '/') return reply(res, 200, 'text/html; charset=utf-8', page, pagePolicy);
    if (req.url === path + '.js') return reply(res, 200, 'text/javascript; charset=utf-8', script);
  }
  if (req.url === '/post') return redirect(res, '/post/');
  if (req.url === '/post/' && postPage && namesTrial) return reply(res, 200, 'text/html; charset=utf-8', postPage, pagePolicy);
  if (req.url === '/post.js' && postScript && namesTrial) return reply(res, 200, 'text/javascript; charset=utf-8', postScript);
  if (req.url === '/idgram') return redirect(res, '/idgram/');
  if (req.url === '/idgram/') {
    if (!viewPage) return reply(res, 404, 'text/plain; charset=utf-8', 'IDGRAMの読み取り画面のファイル（idgram-view）がありません。');
    return reply(res, 200, viewPage.type, viewPage.data, viewPolicy);
  }
  if (req.url === '/idgram-v3' || req.url === '/idgram-v3/') {
    if (!v3ViewPage || !namesV3) return reply(res, 404, 'text/plain; charset=utf-8', 'IDGRAM（バリデーター方式）の画面のファイルか、V3 の設定（names-v3-profile.json）がありません。');
    return redirect(res, '/idgram/mainnet-names-v3.html');
  }
  if (req.url === '/idgram-v4' || req.url === '/idgram-v4/') {
    if (!v4ViewPage || !namesV4) return reply(res, 404, 'text/plain; charset=utf-8', 'IDGRAM（CAW の支払いの試験）の画面のファイルか、V4 の設定（names-v4-profile.json）がありません。');
    return redirect(res, '/idgram/mainnet-names-v4.html');
  }
  if (req.url === '/idgram-test' || req.url === '/idgram-test/') {
    if (!namesViewPage || !namesTrial) return reply(res, 404, 'text/plain; charset=utf-8', 'IDGRAM（CAW NAME TEST）の画面のファイルがありません。');
    return redirect(res, '/idgram/mainnet-names.html');
  }
  const file = view.get(req.url);
  if (file) return reply(res, 200, file.type, file.data, viewPolicy);
  return reply(res, 404, 'text/plain', 'Not found');
});
server.listen(port, '127.0.0.1', () => {
  console.log(`Local read-only comparison: http://${origin}/`);
  if (viewPage) console.log(`IDGRAM screen (read-only, Infinite Drive): http://${origin}/idgram/`);
  if (namesPage) console.log(`Names trial (testCAW and CAW NAME TEST): http://${origin}/names/`);
  if (v3Page) console.log(`Place Anchor V3 (validator mode) for CAW NAME TEST: http://${origin}/v3/`);
  if (v4Page) console.log(`Place Anchor V4 (CAW payments, testCAW) for CAW NAME TEST: http://${origin}/v4/`);
  if (airdropPage) console.log(`Delivery trial (CAW NAME TEST V2, QL1 names to made-up owners): http://${origin}/airdrop/`);
  if (placeNamesPage) console.log(`Place production CawNamesV2 (real CAW): http://${origin}/place-names/`);
  if (placeAnchorPage) console.log(`Place production AnchorV4Bound (bound-v1, real CAW): http://${origin}/place-anchor/`);
  if (rehearsalTokenPage && rehearsalTokenScript) console.log(`通し稽古: testCAW を作って渡す: http://${origin}/rehearsal-token/`);
  if (rehearsalNamesPage && rehearsalNamesScript) console.log(`通し稽古: 名前コントラクトを置く（testCAW）: http://${origin}/place-rehearsal-names/`);
  if (rehearsalAnchorPage && rehearsalAnchorScript) console.log(`通し稽古: 投稿コントラクトを置く（testCAW）: http://${origin}/place-rehearsal-anchor/`);
  if (postPage && namesTrial) console.log(`Post as CAW NAME TEST: http://${origin}/post/`);
  if (namesViewPage && namesTrial) console.log(`IDGRAM screen (CAW NAME TEST): http://${origin}/idgram-test/`);
  if (namesTrial) console.log(photos ? 'Photos for CAW NAME TEST: ' + photos : 'Photos for CAW NAME TEST: off (no names-trial-photos.json)');
  if (v3ViewPage && namesV3) console.log(`IDGRAM screen (Anchor V3, validator mode): http://${origin}/idgram-v3/`);
  if (namesV3) console.log(validator ? 'Validator for Anchor V3: ' + validator : 'Validator for Anchor V3: off (no names-v3-validator.json)');
  if (v4ViewPage && namesV4) console.log(`IDGRAM screen (Anchor V4, CAW payments in testCAW): http://${origin}/idgram-v4/`);
  if (namesV4) console.log(validatorV4 ? 'Validator for Anchor V4: ' + validatorV4 : 'Validator for Anchor V4: off (no names-v4-validator.json)');
});
