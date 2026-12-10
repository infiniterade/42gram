// SPDX-License-Identifier: AGPL-3.0-or-later
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Miniflare, Response as MfResponse, fetch as mfFetch } from 'miniflare';
import { Interface, Wallet, getAddress } from 'ethers';
import { buildWorker } from '../scripts/build.mjs';
import { RELEASE_HOLD_SECONDS } from '../src/media.mjs';
import {
  blockListRequestBody, blockListTypedData, normalizeBlockList, normalizeProfile, profileRequestBody, profileTypedData, safeImageUrl,
  normalizePinList, pinListRequestBody, pinListTypedData
} from '../../web/src/profile-schema.mjs';

// Local Miniflare + an in-memory fake JSON-RPC. No real chain or Cloudflare account.
const CHAIN = 421018;
const NAMES = '0x' + '11'.repeat(20);
const ART = '0x' + '22'.repeat(20);
// A dressed avatar contract (42gAvatarMaker): DRESSED_AVATAR_CONTRACTS.
const AVATAR = '0x' + '44'.repeat(20);
const dressedAbi = new Interface(['function dressedTokenURI(uint256) view returns (string)']);
const ORIGIN = 'https://idgram.example';
const alice = new Wallet('0x' + '01'.padStart(64, '0'));
const bob = new Wallet('0x' + '02'.padStart(64, '0'));
const ref = (token, collection = NAMES, chain = CHAIN) => `cawdbp:eip155:${chain}:${collection}:${token}`;
const erc721 = new Interface(['function ownerOf(uint256) view returns (address)', 'function tokenURI(uint256) view returns (string)']);
const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
const dressedSvg = (item) => 'data:image/svg+xml;base64,' +
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><g id="body"/><g id="${item}"/></svg>`).toString('base64');
const BARE = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><g id="body"/></svg>').toString('base64');
const metadata = (image) => 'data:application/json;base64,' + Buffer.from(JSON.stringify({ name: 'art', image })).toString('base64');

let dressedUris;
let owners, uris, logs, logRequests, rpcDown, rpc, mf, db, schema, explorerItems, explorerRequests, explorerDown;
let batchSizes = [];
function answer(call) {
  if (call.method === 'eth_getLogs') {
    logRequests.push(call.params[0]);
    if (logs === null) return { error: { code: -32005, message: 'query returned more than 10000 results' } };
    return { result: logs.filter((log) => log.topics[2] === call.params[0].topics[2]) };
  }
  const { to, data } = call.params[0];
  const selector = data.slice(0, 10);
  if (selector === erc721.getFunction('ownerOf').selector) {
    const [token] = erc721.decodeFunctionData('ownerOf', data);
    const owner = owners.get(to.toLowerCase() + ':' + token);
    return owner ? { result: erc721.encodeFunctionResult('ownerOf', [owner]) } : { error: { code: 3, message: 'execution reverted' } };
  }
  if (selector === dressedAbi.getFunction('dressedTokenURI').selector) {
    const [token] = dressedAbi.decodeFunctionData('dressedTokenURI', data);
    const uri = dressedUris.get(to.toLowerCase() + ':' + token);
    return uri ? { result: dressedAbi.encodeFunctionResult('dressedTokenURI', [uri]) } : { error: { code: 3, message: 'execution reverted' } };
  }
  if (selector === erc721.getFunction('tokenURI').selector) {
    const [token] = erc721.decodeFunctionData('tokenURI', data);
    const uri = uris.get(to.toLowerCase() + ':' + token);
    return uri ? { result: erc721.encodeFunctionResult('tokenURI', [uri]) } : { error: { code: 3, message: 'execution reverted' } };
  }
  return { error: { code: -32601, message: 'unsupported' } };
}

before(async () => {
  schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  rpc = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      // The same local server stands in for the explorer (Blockscout API v2).
      const explorer = /^\/api\/v2\/addresses\/(0x[0-9a-fA-F]{40})\/nft\?(.*)$/.exec(req.url);
      if (req.method === 'GET' && explorer) {
        explorerRequests.push(req.url);
        if (explorerDown) { res.writeHead(500); res.end('down'); return; }
        const params = new URLSearchParams(explorer[2]);
        const items = explorerItems.filter((item) => item.owner === explorer[1]);
        const start = Number(params.get('items_count') || 0);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ items: items.slice(start, start + 3),
          next_page_params: start + 3 < items.length ? { items_count: start + 3, token_type: 'ERC-721' } : null }));
        return;
      }
      const instance = /^\/api\/v2\/tokens\/(0x[0-9a-fA-F]{40})\/instances\/(\d+)$/.exec(req.url);
      if (req.method === 'GET' && instance) {
        explorerRequests.push(req.url);
        const item = !explorerDown && explorerItems.find((one) =>
          String(one.token.address_hash).toLowerCase() === instance[1].toLowerCase() && one.id === instance[2]);
        if (!item) { res.writeHead(404); res.end('{}'); return; }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ id: item.id, metadata: item.metadata, image_url: item.image_url }));
        return;
      }
      if (rpcDown) { res.writeHead(502); res.end('down'); return; }
      const calls = JSON.parse(body);
      batchSizes.push(Array.isArray(calls) ? calls.length : 1);
      res.setHeader('content-type', 'application/json');
      if (!Array.isArray(calls)) { res.end(JSON.stringify({ jsonrpc: '2.0', id: calls.id, ...answer(calls) })); return; }
      res.end(JSON.stringify(calls.map((call) => ({ jsonrpc: '2.0', id: call.id, ...answer(call) }))));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => rpc.once('listening', resolve));
  mf = new Miniflare({
    modules: true, scriptPath: await buildWorker(), compatibilityDate: '2025-01-01', cf: false,
    d1Databases: { DB: '00000000-0000-0000-0000-0000000000a1' },
    bindings: {
      CHAIN_ID: String(CHAIN), ACCOUNT_COLLECTIONS: NAMES, ALLOWED_ORIGINS: ORIGIN,
      RPC_URL: `http://127.0.0.1:${rpc.address().port}`, DRESSED_AVATAR_CONTRACTS: getAddress(AVATAR)
    }
  });
  db = await mf.getD1Database('DB');
});
after(async () => { await mf?.dispose(); rpc?.close(); });
beforeEach(async () => {
  rpcDown = false;
  owners = new Map([
    [NAMES + ':1', alice.address], [NAMES + ':2', bob.address],
    [ART + ':7', alice.address], [ART + ':8', bob.address]
  ]);
  uris = new Map([[ART + ':7', metadata(svg)], [ART + ':8', metadata('ipfs://bafkreiexample/art.png')],
    [AVATAR + ':5', metadata(BARE)]]);
  owners.set(AVATAR + ':5', alice.address);
  dressedUris = new Map([[AVATAR + ':5', metadata(dressedSvg('hat'))]]);
  logs = [];
  logRequests = [];
  explorerItems = [];
  explorerRequests = [];
  explorerDown = false;
  await db.exec('DROP TABLE IF EXISTS profiles');
  await db.exec('DROP TABLE IF EXISTS media');
  await db.exec('DROP TABLE IF EXISTS blocks');
  await db.exec('DROP TABLE IF EXISTS pins');
  await db.exec('DROP TABLE IF EXISTS media_requests');
  for (const statement of schema.split(';').map((s) => s.replace(/--[^\n]*/g, '').trim()).filter(Boolean)) {
    await db.prepare(statement).run();
  }
});

async function signed(wallet, { account = ref(1), name = 'Belle', bio = 'こんにちは', avatar = null, header = null, updatedAt, owner } = {}) {
  const fields = normalizeProfile({
    account, owner: owner ?? wallet.address, name, bio, avatar, header,
    updatedAt: updatedAt ?? Math.floor(Date.now() / 1000)
  });
  const { domain, types, message } = profileTypedData(fields);
  return profileRequestBody(fields, await wallet.signTypedData(domain, types, message));
}
const put = (body, headers = {}) => mf.dispatchFetch('https://profiles.test/v1/profiles', {
  method: 'PUT', headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body)
});
const get = (accounts, headers = { origin: ORIGIN }) =>
  mf.dispatchFetch('https://profiles.test/v1/profiles?accounts=' + accounts.join(','), { headers });
async function profiles(...accounts) {
  const response = await get(accounts);
  assert.equal(response.status, 200);
  return (await response.json()).profiles;
}

test('the owner signs a profile with an NFT avatar; anyone can read it', async () => {
  const response = await put(await signed(alice, { avatar: { contract: ART, tokenId: '7' } }));
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN);
  const read = await profiles(ref(1), ref(2));
  assert.deepEqual(Object.keys(read), [ref(1)]);
  assert.equal(read[ref(1)].name, 'Belle');
  assert.equal(read[ref(1)].bio, 'こんにちは');
  assert.equal(read[ref(1)].owner, alice.address);
  assert.deepEqual(read[ref(1)].avatar, { kind: 'nft', contract: getAddress(ART), tokenId: '7', image: svg });
  const anonymous = await get([ref(1)], {});
  assert.equal(anonymous.status, 200, 'server-to-server reads need no Origin');
});

test('a dressed avatar (42gAvatarMaker) keeps no copy: its picture is read from dressedTokenURI each time', async () => {
  const response = await put(await signed(alice, { avatar: { contract: AVATAR, tokenId: '5' } }));
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual((await response.json()).profile.avatar, { kind: 'nft', contract: getAddress(AVATAR), tokenId: '5', image: null, dressed: true });
  const row = await db.prepare('SELECT avatar_contract, avatar_token_id, avatar_image FROM profiles WHERE account_ref=?').bind(ref(1)).first();
  assert.deepEqual(row, { avatar_contract: AVATAR, avatar_token_id: '5', avatar_image: null }, 'only the contract and token ID');
  assert.deepEqual((await profiles(ref(1)))[ref(1)].avatar, { kind: 'nft', contract: getAddress(AVATAR), tokenId: '5', image: null, dressed: true });
  // The picture: the dressed SVG (with the item), not tokenURI's bare one.
  let image = await mf.dispatchFetch('https://profiles.test/v1/nft-image/' + AVATAR + '/5', { headers: { origin: ORIGIN } });
  assert.equal(image.status, 200, await image.clone().text());
  assert.equal(image.headers.get('content-type'), 'image/svg+xml');
  assert.match(image.headers.get('cache-control'), /max-age=60\b/);
  assert.match(image.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
  assert.match(await image.text(), /id="hat"/);
  // Another item later: a token not cached yet reads the new one.
  owners.set(AVATAR + ':6', alice.address);
  dressedUris.set(AVATAR + ':6', metadata(dressedSvg('cape')));
  image = await mf.dispatchFetch('https://profiles.test/v1/nft-image/' + AVATAR + '/6');
  assert.match(await image.text(), /id="cape"/);
  // Still only while the owner holds it, as for any NFT icon.
  owners.set(AVATAR + ':5', bob.address);
  assert.equal((await profiles(ref(1)))[ref(1)].avatar, null);
  // A dressed picture that cannot be read is refused when saving.
  dressedUris.delete(AVATAR + ':6');
  const refused = await put(await signed(alice, { avatar: { contract: AVATAR, tokenId: '6' }, updatedAt: Math.floor(Date.now() / 1000) + 1 }));
  assert.deepEqual([refused.status, (await refused.json()).error], [422, 'AVATAR_IMAGE_UNAVAILABLE']);
});

test('dressed avatars in the icon picker are listed for the relay, not with a copied picture', async () => {
  logs = [transfer(AVATAR, alice.address, 5, 3)];
  const body = await (await nfts(alice.address)).json();
  assert.deepEqual(body.nfts.find((nft) => nft.contract === getAddress(AVATAR)),
    { contract: getAddress(AVATAR), tokenId: '5', name: '#5', image: null, dressed: true, account: false });
});

test('an avatar the signer does not own, or without a safe image, is refused', async () => {
  let response = await put(await signed(alice, { avatar: { contract: ART, tokenId: '8' } }));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'NOT_AVATAR_OWNER');
  owners.set(ART + ':8', alice.address); // its metadata image is on IPFS, which this test cannot reach
  uris.set(ART + ':8', metadata('javascript:alert(1)'));
  response = await put(await signed(alice, { avatar: { contract: ART, tokenId: '8' } }));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error, 'AVATAR_IMAGE_UNAVAILABLE');
  assert.deepEqual(await profiles(ref(1)), {});
});

test('only the current owner of the account NFT can write', async () => {
  let response = await put(await signed(bob, { account: ref(1) }));
  assert.equal((await response.json()).error, 'NOT_ACCOUNT_OWNER');
  const forged = await signed(bob, { account: ref(1) });
  forged.owner = alice.address; // claims to be Alice but Bob signed
  response = await put(forged);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'INVALID_SIGNATURE');
  const tampered = await signed(alice);
  tampered.name = 'Mallory';
  assert.equal((await put(tampered)).status, 401);
});

test('replays, older updates, rapid rewrites and stale timestamps are rejected', async () => {
  const now = Math.floor(Date.now() / 1000);
  const first = await signed(alice, { updatedAt: now - 30 });
  assert.equal((await put(first)).status, 200);
  let response = await put(first);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'STALE_UPDATE');
  response = await put(await signed(alice, { updatedAt: now - 20, name: 'again' }));
  assert.equal(response.status, 429, 'at most one write per 10 seconds');
  await db.prepare('UPDATE profiles SET stored_at = stored_at - 60').run();
  assert.equal((await put(await signed(alice, { updatedAt: now - 20, name: 'later' }))).status, 200);
  assert.equal((await profiles(ref(1)))[ref(1)].name, 'later');
  response = await put(await signed(alice, { updatedAt: now - 3600 }));
  assert.equal((await response.json()).error, 'STALE_TIMESTAMP');
  response = await put(await signed(alice, { updatedAt: now + 3600 }));
  assert.equal((await response.json()).error, 'STALE_TIMESTAMP');
});

test('selling the avatar hides it; selling the account hides the profile until the new owner writes', async () => {
  assert.equal((await put(await signed(alice, { avatar: { contract: ART, tokenId: '7' } }))).status, 200);
  owners.set(ART + ':7', bob.address);
  let read = await profiles(ref(1));
  assert.equal(read[ref(1)].name, 'Belle');
  assert.equal(read[ref(1)].avatar, null);
  owners.set(NAMES + ':1', bob.address);
  assert.deepEqual(await profiles(ref(1)), {});
  // The new owner may write at once; an old signature from Alice cannot come back.
  assert.equal((await put(await signed(bob, { account: ref(1), name: 'Bob' }))).status, 200);
  read = await profiles(ref(1));
  assert.equal(read[ref(1)].name, 'Bob');
  assert.equal(read[ref(1)].owner, bob.address);
  const response = await put(await signed(alice, { account: ref(1), name: 'Alice again' }));
  assert.equal((await response.json()).error, 'NOT_ACCOUNT_OWNER');
});

test('wrong chain, other collections, bad input and unknown keys are refused', async () => {
  const cases = [
    [await signed(alice, { account: ref(1, NAMES, 766) }), 'WRONG_CHAIN'],
    [await signed(alice, { account: ref(1, ART) }), 'COLLECTION_NOT_ALLOWED'],
    [{ ...(await signed(alice)), extra: 1 }, 'INVALID_BODY'],
    [{ ...(await signed(alice)), name: 'x'.repeat(51) }, 'INVALID_PROFILE_TEXT'],
    [{ ...(await signed(alice)), name: 'a\nb' }, 'INVALID_PROFILE_TEXT'],
    [{ ...(await signed(alice)), account: 'cawdbp:eip155:421018:' + NAMES.toUpperCase() + ':1' }, 'INVALID_ACCOUNT'],
    [{ ...(await signed(alice)), avatar: { contract: ART, tokenId: '-1' } }, 'INVALID_AVATAR'],
    ['{not json', 'INVALID_JSON']
  ];
  for (const [body, code] of cases) {
    const response = await put(body);
    assert.equal((await response.json()).error, code, code);
    assert.ok(response.status >= 400);
  }
  let response = await put(await signed(alice), { 'content-type': 'text/plain' });
  assert.equal(response.status, 415);
  response = await put('{"pad":"' + 'x'.repeat(5000) + '"}');
  assert.equal(response.status, 413);
  response = await get(Array.from({ length: 26 }, (_, i) => ref(i + 1)));
  assert.equal(response.status, 400);
  assert.deepEqual(await db.prepare('SELECT COUNT(*) AS n FROM profiles').first(), { n: 0 });
});

test('CORS: only allowed origins; preflight for PUT', async () => {
  let response = await get([ref(1)], { origin: 'https://evil.example' });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  response = await put(await signed(alice), { origin: 'https://evil.example' });
  assert.equal(response.status, 403);
  response = await mf.dispatchFetch('https://profiles.test/v1/profiles', { method: 'OPTIONS', headers: { origin: ORIGIN } });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-methods'), 'GET, PUT');
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN);
});

test('fails closed when the chain cannot be checked', async () => {
  assert.equal((await put(await signed(alice))).status, 200);
  rpcDown = true;
  let response = await get([ref(1)]);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'RPC_UNAVAILABLE');
  await db.prepare('UPDATE profiles SET stored_at = stored_at - 60').run();
  response = await put(await signed(alice, { name: 'x', updatedAt: Math.floor(Date.now() / 1000) + 1 }));
  assert.equal(response.status, 503);
});

test('safe image URLs only', () => {
  assert.equal(safeImageUrl(svg), svg);
  assert.equal(safeImageUrl('ipfs://bafkrei/art.png'), 'https://ipfs.io/ipfs/bafkrei/art.png');
  assert.equal(safeImageUrl('ipfs://ipfs/bafkrei'), 'https://ipfs.io/ipfs/bafkrei');
  assert.equal(safeImageUrl('https://example.com/a.png'), 'https://example.com/a.png');
  for (const bad of ['http://example.com/a.png', 'javascript:alert(1)', 'data:text/html;base64,PHA+', 'ipfs://../x',
    'https://user:pw@example.com/a.png', 'data:image/svg+xml,<svg onload=alert(1)>', null, 42]) {
    assert.equal(safeImageUrl(bad), null, String(bad));
  }
});

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const word = (value) => '0x' + BigInt(value).toString(16).padStart(64, '0');
const transfer = (contract, to, tokenId, block, index = 0) => ({ address: contract, blockNumber: '0x' + block.toString(16),
  logIndex: '0x' + index.toString(16), topics: [TRANSFER, word(0), word(to), word(tokenId)], data: '0x' });
const nfts = (owner, headers = { origin: ORIGIN }) =>
  mf.dispatchFetch('https://profiles.test/v1/nfts?owner=' + owner, { headers });

test('owned NFTs for the icon picker: newest first, still owned, with a safe image', async () => {
  const named = (name, image) => 'data:application/json;base64,' + Buffer.from(JSON.stringify({ name, image })).toString('base64');
  owners.set(ART + ':9', bob.address);          // sent to alice once, sold since
  owners.set(ART + ':10', alice.address);       // unsafe image
  owners.set(ART + ':12', alice.address);
  owners.set(NAMES + ':3', alice.address);
  uris.set(ART + ':9', metadata(svg));
  uris.set(ART + ':10', named('bad', 'javascript:alert(1)'));
  uris.set(ART + ':12', named('Night\u0007 owl', svg));
  uris.set(NAMES + ':3', named('@belle@ID', svg));
  logs = [
    transfer(ART, alice.address, 7, 3), transfer(ART, alice.address, 7, 5), transfer(ART, alice.address, 9, 6),
    transfer(ART, alice.address, 10, 7), transfer(ART, alice.address, 12, 8, 2), transfer(NAMES, alice.address, 1, 2),
    transfer(NAMES, alice.address, 3, 8, 1), transfer(ART, bob.address, 8, 4),
    // An ERC-20 Transfer (3 topics) is not an NFT.
    { ...transfer('0x' + '33'.repeat(20), alice.address, 0, 9), topics: [TRANSFER, word(0), word(alice.address)] }
  ];
  const response = await nfts(alice.address.toLowerCase());
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN);
  const body = await response.json();
  assert.equal(body.owner, alice.address);
  assert.deepEqual(body.nfts.map((n) => [n.contract, n.tokenId, n.name, n.account]), [
    [getAddress(NAMES), '3', '@belle@ID', true],   // name NFTs first
    [getAddress(ART), '12', 'Night  owl', false],
    [getAddress(ART), '7', 'art', false]
  ]);
  assert.ok(body.nfts.every((n) => n.image === svg));
  assert.equal(body.more, false);
  assert.deepEqual(logRequests[0], { fromBlock: '0x0', toBlock: 'latest', topics: [TRANSFER, null, word(alice.address)] });
  // What the picker offers is accepted when saving the profile.
  const saved = await put(await signed(alice, { avatar: { contract: ART, tokenId: '12' } }));
  assert.equal(saved.status, 200, await saved.clone().text());
});

test('owned NFTs: bad address, RPC that cannot scan, and a wallet with none', async () => {
  assert.equal((await nfts('0x1234')).status, 400);
  logs = null;
  const refused = await nfts(alice.address);
  assert.deepEqual([refused.status, (await refused.json()).error], [503, 'NFT_SCAN_UNAVAILABLE']);
  logs = [];
  assert.deepEqual((await (await nfts(bob.address)).json()).nfts, []);
});

const ICON = 'bafkreih32aunsdivcz6yvgrxzdkyvqgayipfc65u65uiniow3idpuostzi';
const storeIcon = (cid = ICON) => db.prepare(`INSERT INTO media (cid, content_hash, mime, size, storage, storage_id, stored_at)
  VALUES (?,?,?,?,?,?,?)`).bind(cid, cid, 'image/webp', 1234, 'bucket', cid, 1).run();

test('an uploaded image as the icon: stored here, signed by its CID, shown without an NFT check', async () => {
  let response = await put(await signed(alice, { avatar: { cid: ICON } }));
  assert.deepEqual([response.status, (await response.json()).error], [422, 'AVATAR_IMAGE_NOT_FOUND'],
    'only an image uploaded to this service');
  await storeIcon();
  response = await put(await signed(alice, { avatar: { cid: ICON } }));
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual((await response.json()).profile.avatar, { kind: 'image', cid: ICON });
  let read = await profiles(ref(1));
  assert.deepEqual(read[ref(1)].avatar, { kind: 'image', cid: ICON });
  const row = await db.prepare('SELECT avatar_contract, avatar_token_id, avatar_image, avatar_cid FROM profiles').first();
  assert.deepEqual(row, { avatar_contract: null, avatar_token_id: null, avatar_image: null, avatar_cid: ICON });
  // Switching to an NFT icon clears the image, and back again.
  await db.prepare('UPDATE profiles SET stored_at = stored_at - 60').run();
  assert.equal((await put(await signed(alice, { avatar: { contract: ART, tokenId: '7' }, updatedAt: Math.floor(Date.now() / 1000) + 1 }))).status, 200);
  read = await profiles(ref(1));
  assert.equal(read[ref(1)].avatar.kind, 'nft');
  assert.equal((await db.prepare('SELECT avatar_cid FROM profiles').first()).avatar_cid, null);
  // Selling the account still hides the whole profile, icon included.
  owners.set(NAMES + ':1', bob.address);
  assert.deepEqual(await profiles(ref(1)), {});
});

test('an uploaded image that a release is checking cannot become the icon (round 2, new 6)', async () => {
  await storeIcon();
  const now = Math.floor(Date.now() / 1000);
  await db.prepare('UPDATE media SET releasing_at=? WHERE cid=?').bind(now, ICON).run();
  let response = await put(await signed(alice, { avatar: { cid: ICON } }));
  assert.deepEqual([response.status, (await response.json()).error], [422, 'AVATAR_IMAGE_NOT_FOUND']);
  assert.equal(await db.prepare('SELECT 1 FROM profiles').first(), null);
  // A mark older than RELEASE_HOLD_SECONDS (a release that stopped) holds nothing.
  await db.prepare('UPDATE media SET releasing_at=? WHERE cid=?').bind(now - RELEASE_HOLD_SECONDS - 1, ICON).run();
  response = await put(await signed(alice, { avatar: { cid: ICON } }));
  assert.equal(response.status, 200, await response.clone().text());
  // Without an uploaded icon, a held photo elsewhere changes nothing.
  await db.prepare('UPDATE media SET releasing_at=? WHERE cid=?').bind(now, ICON).run();
  await db.prepare('UPDATE profiles SET stored_at = stored_at - 60').run();
  response = await put(await signed(alice, { name: 'Belle 2', updatedAt: now + 1 }));
  assert.equal(response.status, 200, await response.clone().text());
});

const HEADER = 'bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq';
test('a header photo: stored here, signed by its CID, read with the profile, and held from a release', async () => {
  let response = await put(await signed(alice, { header: { cid: HEADER } }));
  assert.deepEqual([response.status, (await response.json()).error], [422, 'HEADER_IMAGE_NOT_FOUND'],
    'only an image uploaded to this service');
  await storeIcon(HEADER);
  const now = Math.floor(Date.now() / 1000);
  // A release is checking it: not taken.
  await db.prepare('UPDATE media SET releasing_at=? WHERE cid=?').bind(now, HEADER).run();
  response = await put(await signed(alice, { header: { cid: HEADER } }));
  assert.deepEqual([response.status, (await response.json()).error], [422, 'HEADER_IMAGE_NOT_FOUND']);
  await db.prepare('UPDATE media SET releasing_at=NULL WHERE cid=?').bind(HEADER).run();
  // With an NFT icon at the same time.
  response = await put(await signed(alice, { avatar: { contract: ART, tokenId: '7' }, header: { cid: HEADER } }));
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual((await response.json()).profile.header, { cid: HEADER });
  let read = await profiles(ref(1));
  assert.deepEqual(read[ref(1)].header, { cid: HEADER });
  assert.equal(read[ref(1)].avatar.kind, 'nft');
  assert.equal((await db.prepare('SELECT header_cid FROM profiles').first()).header_cid, HEADER);
  // The signature covers it: swapped for another photo afterwards, refused.
  await storeIcon();
  const swapped = { ...(await signed(alice, { header: { cid: HEADER }, updatedAt: now + 1 })), header: { cid: ICON } };
  assert.equal((await put(swapped)).status, 401);
  for (const header of [{ cid: 'Qm' + 'x'.repeat(44) }, { cid: HEADER, x: 1 }, [HEADER], 'x']) {
    assert.equal((await (await put({ ...(await signed(alice)), header })).json()).error, 'INVALID_HEADER', JSON.stringify(header));
  }
  // Taken away again.
  await db.prepare('UPDATE profiles SET stored_at = stored_at - 60').run();
  assert.equal((await put(await signed(alice, { updatedAt: now + 2 }))).status, 200);
  read = await profiles(ref(1));
  assert.equal(read[ref(1)].header, null);
});

test('the icon is an image or an NFT, never both, and the signature covers which one', async () => {
  await storeIcon();
  const both = { ...(await signed(alice, { avatar: { cid: ICON } })), avatar: { cid: ICON, contract: ART, tokenId: '7' } };
  assert.equal((await (await put(both)).json()).error, 'INVALID_AVATAR');
  for (const avatar of [{ cid: 'Qm' + 'x'.repeat(44) }, { cid: ICON.toUpperCase() }, { cid: 5 }, [ICON], 'x']) {
    const response = await put({ ...(await signed(alice)), avatar });
    assert.equal((await response.json()).error, 'INVALID_AVATAR', JSON.stringify(avatar));
  }
  // An image signed for one profile cannot be swapped for another one afterwards.
  await storeIcon('bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq');
  const swapped = { ...(await signed(alice, { avatar: { cid: ICON } })), avatar: { cid: 'bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq' } };
  assert.equal((await put(swapped)).status, 401);
  // A version 1 signature (before uploaded icons) is no longer accepted.
  const fields = normalizeProfile({ account: ref(1), owner: alice.address, name: 'old', bio: '', avatar: null,
    updatedAt: Math.floor(Date.now() / 1000) });
  const { domain, types, message } = profileTypedData(fields);
  const oldTypes = { Profile: types.Profile.filter((field) => field.name !== 'avatarImage') };
  const { avatarImage, ...oldMessage } = message;
  const oldSignature = await alice.signTypedData({ ...domain, version: '1' }, oldTypes, oldMessage);
  assert.equal((await put(profileRequestBody(fields, oldSignature))).status, 401);
});

function explorerItem(owner, contract, id, metadata = null) {
  return { owner, id: String(id), token: { address_hash: contract, type: 'ERC-721', name: 'x' }, metadata, image_url: null };
}
let explorerMf = null;
async function withExplorer() {
  explorerMf ??= new Miniflare({
    modules: true, scriptPath: await buildWorker(), compatibilityDate: '2025-01-01', cf: false,
    d1Databases: { DB: '00000000-0000-0000-0000-0000000000a2' },
    bindings: {
      CHAIN_ID: String(CHAIN), ACCOUNT_COLLECTIONS: NAMES, ALLOWED_ORIGINS: ORIGIN,
      RPC_URL: `http://127.0.0.1:${rpc.address().port}`, NFT_EXPLORER_API: `http://127.0.0.1:${rpc.address().port}/`,
      IPFS_EXTRA_GATEWAYS: ''
    },
    // A metadata host that refuses servers (as some IPFS gateways refuse Cloudflare Workers).
    outboundService: async (request) => {
      if (new URL(request.url).hostname === 'refuse.example') return new MfResponse('forbidden', { status: 403 });
      return mfFetch(request);
    }
  });
  const explorerDb = await explorerMf.getD1Database('DB');
  for (const statement of schema.split(';').map((s) => s.replace(/--[^\n]*/g, '').trim()).filter(Boolean)) {
    await explorerDb.prepare(statement).run();
  }
  return explorerMf;
}
after(async () => { await explorerMf?.dispose(); });

test('owned NFTs from the explorer: still owned on chain, explorer metadata or tokenURI, pages followed', async () => {
  const worker = await withExplorer();
  owners.set(ART + ':9', bob.address);  // the explorer is behind: alice sold it
  owners.set(ART + ':12', alice.address);
  uris.set(ART + ':12', metadata(svg));
  explorerItems = [
    explorerItem(alice.address, 'not-an-address', 1, { image: svg }),
    explorerItem(alice.address, getAddress(ART), '-4', { image: svg }),
    explorerItem(alice.address, getAddress(ART), 7, { name: 'From explorer', image: 'ipfs://bafkreiexample/7.png' }),
    explorerItem(alice.address, getAddress(ART), 9, { name: 'sold', image: svg }),
    explorerItem(alice.address, getAddress(ART), 12, null),              // no metadata: read through tokenURI
    explorerItem(alice.address, getAddress(ART), 13, { image: 'javascript:alert(1)' })
  ];
  owners.set(ART + ':13', alice.address);
  const response = await worker.dispatchFetch('https://profiles.test/v1/nfts?owner=' + alice.address, { headers: { origin: ORIGIN } });
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.deepEqual(body.nfts.map((n) => [n.tokenId, n.name, n.image]), [
    ['7', 'From explorer', 'https://ipfs.io/ipfs/bafkreiexample/7.png'],
    ['12', 'art', svg]
  ]);
  assert.equal(body.more, false);
  assert.equal(explorerRequests.length, 2, 'every page of the explorer list (two here)');
  assert.match(explorerRequests[0], /\/api\/v2\/addresses\/0x[0-9a-fA-F]{40}\/nft\?type=ERC-721$/);
  assert.match(explorerRequests[1], /items_count=3/);
  // More than four pages: the rest is not read, and the answer says so.
  for (let id = 14; id <= 20; id++) {
    explorerItems.push(explorerItem(alice.address, getAddress(ART), id, { image: svg }));
    owners.set(ART + ':' + id, alice.address);
  }
  const capped = await (await worker.dispatchFetch('https://profiles.test/v1/nfts?owner=' + alice.address,
    { headers: { origin: ORIGIN } })).json();
  assert.deepEqual([capped.nfts.length, capped.more], [8, true], '12 read: 7, 12 and 14–19');
  assert.deepEqual(logRequests, [], 'no eth_getLogs scan when the explorer answers');
  // The explorer cannot be read: the Transfer-event scan is used instead.
  explorerDown = true;
  logs = [transfer(ART, alice.address, 12, 5)];
  const fallback = await (await worker.dispatchFetch('https://profiles.test/v1/nfts?owner=' + alice.address,
    { headers: { origin: ORIGIN } })).json();
  assert.deepEqual(fallback.nfts.map((n) => n.tokenId), ['12']);
  assert.equal(logRequests.length, 1);
});

// The NFT image relay: an image host stands in through Miniflare's outbound hook.
const META_CID = 'QmXEZXjA9tNyQ23Y3ixUWxhZSqHV8nNma5j2B5qtwpB8TG';
const IMAGE_CID = 'QmZ1TNVLp5KaVQZKQdqHdUNnbEasUe3bnUwPjk3MwhxXLd';
const REFUSED_CID = 'bafybeigbigvrxdj7lofx3krhp4ab3w6lgiaqqos7fz6lmgjrxmklcaanju';
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const GIF = Uint8Array.from(Buffer.from('GIF89a....'));
let hostRequests = [];
let relayMf = null;
async function relayWorker() {
  if (relayMf) return relayMf;
  relayMf = new Miniflare({
    modules: true, scriptPath: await buildWorker(), compatibilityDate: '2025-01-01', cf: false,
    d1Databases: { DB: '00000000-0000-0000-0000-0000000000a3' },
    bindings: {
      CHAIN_ID: String(CHAIN), ACCOUNT_COLLECTIONS: NAMES, ALLOWED_ORIGINS: ORIGIN,
      RPC_URL: `http://127.0.0.1:${rpc.address().port}`, IPFS_GATEWAY: 'https://img.example/ipfs/', NFT_IMAGES_PER_HOUR: '3',
      IPFS_EXTRA_GATEWAYS: 'https://gw2.example/ipfs/'
    },
    outboundService: async (request) => {
      const url = new URL(request.url);
      // The second gateway: has what the first one refuses.
      if (url.hostname === 'gw2.example') {
        hostRequests.push('gw2:' + url.pathname);
        if (url.pathname === '/ipfs/' + REFUSED_CID + '/meta.json') {
          return new MfResponse(JSON.stringify({ name: 'guppy', image: 'ipfs://' + REFUSED_CID + '/2.png' }), { headers: { 'content-type': 'application/json' } });
        }
        if (url.pathname === '/ipfs/' + REFUSED_CID + '/2.png') return new MfResponse(PNG, { headers: { 'content-type': 'image/png' } });
        return new MfResponse('missing', { status: 404 });
      }
      if (url.hostname !== 'img.example') return mfFetch(request);
      hostRequests.push(url.pathname);
      if (url.pathname.startsWith('/ipfs/' + REFUSED_CID)) return new MfResponse('forbidden', { status: 403 });
      if (url.pathname === '/art.png' || url.pathname === '/ipfs/bafkreiexample/art.png') return new MfResponse(PNG, { headers: { 'content-type': 'image/png' } });
      if (url.pathname === '/anim.gif') return new MfResponse(GIF, { headers: { 'content-type': 'image/gif' } });
      // A collection whose own gateway has closed: the same files through our gateway.
      if (url.pathname === '/ipfs/' + META_CID + '/1') {
        return new MfResponse(JSON.stringify({ name: 'punk', image: 'https://closed.invalid/ipfs/' + IMAGE_CID + '/1.png' }),
          { headers: { 'content-type': 'application/json' } });
      }
      if (url.pathname === '/ipfs/' + IMAGE_CID + '/1.png') return new MfResponse(PNG, { headers: { 'content-type': 'image/png' } });
      if (url.pathname === '/page.html') return new MfResponse('<script>alert(1)</script>', { headers: { 'content-type': 'image/png' } });
      if (url.pathname === '/huge.png') return new MfResponse(new Uint8Array(5242881).fill(0x89), { headers: { 'content-type': 'image/png' } });
      return new MfResponse('missing', { status: 404 });
    }
  });
  const relayDb = await relayMf.getD1Database('DB');
  for (const statement of schema.split(';').map((s) => s.replace(/--[^\n]*/g, '').trim()).filter(Boolean)) {
    await relayDb.prepare(statement).run();
  }
  return relayMf;
}
after(async () => { await relayMf?.dispose(); });
const nftImage = (worker, contract, token, init) => worker.dispatchFetch(`https://profiles.test/v1/nft-image/${contract.toLowerCase()}/${token}`, init);

test('NFT images are relayed from their own host: safe kinds only, no data: or http, small enough', async () => {
  const worker = await relayWorker();
  hostRequests = [];
  uris.set(ART + ':20', metadata('https://img.example/art.png'));
  uris.set(ART + ':21', metadata('ipfs://bafkreiexample/art.png'));
  uris.set(ART + ':22', metadata('https://img.example/anim.gif'));
  uris.set(ART + ':23', metadata('https://img.example/page.html'));
  uris.set(ART + ':24', metadata(svg));
  uris.set(ART + ':25', metadata('https://img.example/huge.png'));
  let response = await nftImage(worker, ART, 20, { headers: { origin: ORIGIN } });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN, 'an allowed page may also fetch() it');
  assert.equal(response.headers.get('content-security-policy'), "default-src 'none'");
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), PNG);
  assert.equal((await nftImage(worker, ART, 21)).headers.get('content-type'), 'image/png', 'IPFS through the gateway');
  assert.equal((await nftImage(worker, ART, 22)).headers.get('content-type'), 'image/gif');
  assert.deepEqual(hostRequests, ['/art.png', '/ipfs/bafkreiexample/art.png', '/anim.gif']);
  // Three lookups through tokenURI this hour (NFT_IMAGES_PER_HOUR = 3): the next one waits.
  response = await nftImage(worker, ART, 23, { headers: { 'cf-connecting-ip': '198.51.100.23' } });
  assert.deepEqual([response.status, (await response.json()).error], [502, 'IMAGE_UNAVAILABLE'], 'not an image');
  response = await nftImage(worker, ART, 24, { headers: { 'cf-connecting-ip': '198.51.100.23' } });
  assert.equal(response.status, 404, 'a data: image is shown by the page itself');
  response = await nftImage(worker, ART, 25, { headers: { 'cf-connecting-ip': '198.51.100.23' } });
  assert.deepEqual([response.status, (await response.json()).error], [502, 'IMAGE_UNAVAILABLE'], 'over 5 MB');
  response = await nftImage(worker, ART, 26);
  assert.deepEqual([response.status, (await response.json()).error], [429, 'TOO_MANY_REQUESTS']);
  for (const path of ['/v1/nft-image/0x' + 'AB'.repeat(20) + '/20', '/v1/nft-image/' + ART + '/020',
    '/v1/nft-image/' + ART + '/-1', '/v1/nft-image/' + ART + '/1/2', '/v1/nft-image/0x12/1']) {
    assert.equal((await worker.dispatchFetch('https://profiles.test' + path)).status, 404, path);
  }
});

test('the image of a saved NFT icon is relayed from what the profile stored, without a chain lookup', async () => {
  const worker = await relayWorker();
  const relayDb = await worker.getD1Database('DB');
  await relayDb.prepare(`INSERT INTO profiles (account_ref, owner, name, bio, avatar_contract, avatar_token_id, avatar_image,
    updated_at, stored_at, signature) VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(ref(9), alice.address.toLowerCase(), '', '',
    ART, '30', 'https://img.example/art.png', 1, 1, '0x').run();
  hostRequests = [];
  rpcDown = true; // the chain is not asked, and the per-client limit does not apply
  for (let i = 0; i < 4; i++) {
    const response = await nftImage(worker, ART, 30, { method: i === 3 ? 'HEAD' : 'GET' });
    assert.equal(response.status, 200);
  }
  assert.deepEqual(hostRequests.length >= 1, true);
});

test('an NFT that names a closed IPFS gateway is read through ours', async () => {
  const { throughGateway } = await import('../src/worker.mjs');
  const gateway = 'https://gw.example/ipfs/';
  assert.equal(throughGateway('https://old.example/ipfs/' + META_CID + '/1', gateway), gateway + META_CID + '/1');
  assert.equal(throughGateway('https://old.example/ipfs/' + META_CID, gateway), gateway + META_CID);
  const v1 = 'bafybeigbigvrxdj7lofx3krhp4ab3w6lgiaqqos7fz6lmgjrxmklcaanju';
  assert.equal(throughGateway('https://' + v1 + '.ipfs.old.example/a.png', gateway), gateway + v1 + '/a.png');
  for (const same of ['https://example.com/ipfs/not-a-cid/1', 'https://example.com/art.png', gateway + META_CID + '/1', 'http://old.example/ipfs/' + META_CID]) {
    assert.equal(throughGateway(same, gateway), same);
  }
  const worker = await relayWorker();
  hostRequests = [];
  uris.set(ART + ':40', 'https://closed.invalid/ipfs/' + META_CID + '/1');
  const response = await nftImage(worker, ART, 40, { headers: { 'cf-connecting-ip': '198.51.100.40' } });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.deepEqual(hostRequests, ['/ipfs/' + META_CID + '/1', '/ipfs/' + IMAGE_CID + '/1.png']);
});

test("an account's own name NFT picture comes with every read, for the icon of anyone who chose none", async () => {
  uris.set(NAMES + ':1', metadata(svg));
  uris.set(NAMES + ':2', 'https://example.com/meta/2.json'); // not read from outside on every read
  let response = await get([ref(1), ref(2), ref(5)]);
  let body = await response.json();
  assert.deepEqual(body.profiles, {});
  assert.deepEqual(body.cards, { [ref(1)]: { contract: getAddress(NAMES), tokenId: '1', image: svg } });
  assert.equal((await put(await signed(alice, { name: 'Belle' }))).status, 200);
  body = await (await get([ref(1)])).json();
  assert.equal(body.profiles[ref(1)].avatar, null);
  assert.deepEqual(body.cards[ref(1)].image, svg, 'still there next to a profile without an icon');
  // Another chain's or collection's account: nothing.
  body = await (await get([ref(1, ART)])).json();
  assert.deepEqual(body.cards, {});
});

test('owned NFTs: more than one JSON-RPC batch of ownerOf calls', async () => {
  logs = [];
  for (let id = 100; id < 250; id++) {
    logs.push(transfer(ART, bob.address, id, id));
    if (id % 2 === 0) { owners.set(ART + ':' + id, bob.address); uris.set(ART + ':' + id, metadata(svg)); }
  }
  batchSizes = [];
  const body = await (await nfts(bob.address)).json();
  assert.equal(body.nfts.length, 75, 'every other one is still owned');
  assert.equal(body.nfts[0].tokenId, '248', 'newest first');
  assert.deepEqual(batchSizes.slice(0, 3), [1, 100, 50], 'the Transfer scan, then 150 ownerOf calls in two batches');
});

// ---- Block lists (42GRAM screen feature): signed by the account's owner, applied while they own it.
async function signedBlocks(wallet, { account = ref(1), blocked = [ref(2)], updatedAt, owner } = {}) {
  const fields = normalizeBlockList({ account, owner: owner ?? wallet.address, blocked, updatedAt: updatedAt ?? Math.floor(Date.now() / 1000) });
  const { domain, types, message } = blockListTypedData(fields);
  return blockListRequestBody(fields, await wallet.signTypedData(domain, types, message));
}
const putBlocks = (body) => mf.dispatchFetch('https://profiles.test/v1/blocks', {
  method: 'PUT', headers: { 'content-type': 'application/json', origin: ORIGIN },
  body: typeof body === 'string' ? body : JSON.stringify(body)
});
async function blockLists() {
  const response = await mf.dispatchFetch('https://profiles.test/v1/blocks', { headers: { origin: ORIGIN } });
  assert.equal(response.status, 200);
  return (await response.json()).lists;
}

test('block lists: the owner signs a list; everyone reads it while the signer owns the account', async () => {
  assert.deepEqual(await blockLists(), {});
  const response = await putBlocks(await signedBlocks(alice, { blocked: [ref(2)] }));
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN);
  assert.deepEqual((await response.json()).blocked, [ref(2)]);
  assert.deepEqual(await blockLists(), { [ref(1)]: [ref(2)] });
  // The whole list is replaced by a newer one; an empty list leaves nothing to show.
  await db.prepare('UPDATE blocks SET stored_at = stored_at - 60').run();
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await putBlocks(await signedBlocks(alice, { blocked: [], updatedAt: now + 1 }))).status, 200);
  assert.deepEqual(await blockLists(), {});
  // Sold: the new owner starts with no blocks, the old owner's list is not applied.
  await db.prepare('UPDATE blocks SET stored_at = stored_at - 60').run();
  assert.equal((await putBlocks(await signedBlocks(alice, { blocked: [ref(2)], updatedAt: now + 2 }))).status, 200);
  owners.set(NAMES + ':1', bob.address);
  assert.deepEqual(await blockLists(), {});
});

test('block lists: only the owner, only accounts of this SNS on this chain, fresh, not too often', async () => {
  const now = Math.floor(Date.now() / 1000);
  const refused = async (body, status, code) => {
    const response = await putBlocks(body);
    assert.equal(response.status, status, await response.clone().text());
    assert.equal((await response.json()).error, code);
  };
  await refused(await signedBlocks(bob, { account: ref(1) }), 403, 'NOT_ACCOUNT_OWNER');
  const forged = await signedBlocks(bob, { account: ref(1) });
  await refused({ ...forged, owner: alice.address }, 401, 'INVALID_SIGNATURE');
  await refused(await signedBlocks(alice, { blocked: [ref(5, ART)] }), 400, 'INVALID_BLOCKS');
  await refused(await signedBlocks(alice, { account: ref(1, ART), blocked: [] }), 400, 'COLLECTION_NOT_ALLOWED');
  await refused({ ...(await signedBlocks(alice)), blocked: [ref(1)] }, 400, 'INVALID_BLOCKS');
  await refused(await signedBlocks(alice, { updatedAt: now - 3600 }), 400, 'STALE_TIMESTAMP');
  await refused({ ...(await signedBlocks(alice)), extra: 1 }, 400, 'INVALID_BODY');
  await refused('{', 400, 'INVALID_JSON');
  assert.equal((await putBlocks(await signedBlocks(alice, { updatedAt: now }))).status, 200);
  await refused(await signedBlocks(alice, { updatedAt: now }), 409, 'STALE_UPDATE');
  await refused(await signedBlocks(alice, { updatedAt: now + 1 }), 429, 'TOO_FREQUENT');
  const big = await mf.dispatchFetch('https://profiles.test/v1/blocks', {
    method: 'PUT', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: 'x'.repeat(49153) });
  assert.equal(big.status, 413);
  const preflight = await mf.dispatchFetch('https://profiles.test/v1/blocks', { method: 'OPTIONS', headers: { origin: ORIGIN } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-methods'), /PUT/);
});

// ---- Pinned posts (42GRAM screen feature): up to 2, signed by the account's owner, applied while they own it.
const POST_A = '0x' + 'a'.repeat(64), POST_B = '0x' + 'b'.repeat(64), POST_C = '0x' + 'c'.repeat(64);
async function signedPins(wallet, { account = ref(1), pinned = [POST_A], updatedAt, owner } = {}) {
  const fields = normalizePinList({ account, owner: owner ?? wallet.address, pinned, updatedAt: updatedAt ?? Math.floor(Date.now() / 1000) });
  const { domain, types, message } = pinListTypedData(fields);
  return pinListRequestBody(fields, await wallet.signTypedData(domain, types, message));
}
const putPins = (body) => mf.dispatchFetch('https://profiles.test/v1/pins', {
  method: 'PUT', headers: { 'content-type': 'application/json', origin: ORIGIN },
  body: typeof body === 'string' ? body : JSON.stringify(body)
});
async function pinLists() {
  const response = await mf.dispatchFetch('https://profiles.test/v1/pins', { headers: { origin: ORIGIN } });
  assert.equal(response.status, 200);
  return (await response.json()).lists;
}

test('pins: the owner pins up to two posts (order kept); everyone reads them while the signer owns the account', async () => {
  assert.deepEqual(await pinLists(), {});
  const response = await putPins(await signedPins(alice, { pinned: [POST_B, POST_A] }));
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN);
  assert.deepEqual((await response.json()).pinned, [POST_B, POST_A]);
  assert.deepEqual(await pinLists(), { [ref(1)]: [POST_B, POST_A] });
  // Replaced by a newer list; an empty list leaves nothing pinned.
  await db.prepare('UPDATE pins SET stored_at = stored_at - 60').run();
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await putPins(await signedPins(alice, { pinned: [], updatedAt: now + 1 }))).status, 200);
  assert.deepEqual(await pinLists(), {});
  // Sold: the new owner starts with nothing pinned.
  await db.prepare('UPDATE pins SET stored_at = stored_at - 60').run();
  assert.equal((await putPins(await signedPins(alice, { pinned: [POST_C], updatedAt: now + 2 }))).status, 200);
  owners.set(NAMES + ':1', bob.address);
  assert.deepEqual(await pinLists(), {});
});

test('pins: only the owner, at most two, fresh, not too often', async () => {
  const now = Math.floor(Date.now() / 1000);
  const refused = async (body, status, code) => {
    const response = await putPins(body);
    assert.equal(response.status, status, await response.clone().text());
    assert.equal((await response.json()).error, code);
  };
  await refused(await signedPins(bob, { account: ref(1) }), 403, 'NOT_ACCOUNT_OWNER');
  const forged = await signedPins(bob, { account: ref(1) });
  await refused({ ...forged, owner: alice.address }, 401, 'INVALID_SIGNATURE');
  await refused({ ...(await signedPins(alice)), pinned: [POST_A, POST_B, POST_C] }, 400, 'INVALID_PINS');
  await refused({ ...(await signedPins(alice)), pinned: ['0x1234'] }, 400, 'INVALID_PINS');
  await refused(await signedPins(alice, { account: ref(1, ART), pinned: [] }), 400, 'COLLECTION_NOT_ALLOWED');
  await refused(await signedPins(alice, { updatedAt: now - 3600 }), 400, 'STALE_TIMESTAMP');
  await refused({ ...(await signedPins(alice)), extra: 1 }, 400, 'INVALID_BODY');
  await refused('{', 400, 'INVALID_JSON');
  assert.equal((await putPins(await signedPins(alice, { updatedAt: now }))).status, 200);
  await refused(await signedPins(alice, { updatedAt: now }), 409, 'STALE_UPDATE');
  await refused(await signedPins(alice, { updatedAt: now + 1 }), 429, 'TOO_FREQUENT');
  const big = await mf.dispatchFetch('https://profiles.test/v1/pins', {
    method: 'PUT', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: 'x'.repeat(4097) });
  assert.equal(big.status, 413);
  const preflight = await mf.dispatchFetch('https://profiles.test/v1/pins', { method: 'OPTIONS', headers: { origin: ORIGIN } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-methods'), /PUT/);
});

test('an IPFS gateway that refuses: the next gateway is tried, for the metadata and the image', async () => {
  const worker = await relayWorker();
  hostRequests = [];
  uris.set(ART + ':60', 'ipfs://' + REFUSED_CID + '/meta.json');
  const response = await nftImage(worker, ART, 60, { headers: { 'cf-connecting-ip': '198.51.100.60' } });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.deepEqual(hostRequests, ['/ipfs/' + REFUSED_CID + '/meta.json', 'gw2:/ipfs/' + REFUSED_CID + '/meta.json',
    '/ipfs/' + REFUSED_CID + '/2.png', 'gw2:/ipfs/' + REFUSED_CID + '/2.png']);
});

test("metadata whose host refuses servers: the explorer's copy names the icon's image (the one the picker showed)", async () => {
  const worker = await withExplorer();
  owners.set(ART + ':50', alice.address);
  uris.set(ART + ':50', 'https://refuse.example/meta/50.json');
  explorerItems = [explorerItem(alice.address, getAddress(ART), 50, { name: 'Punk', image: 'ipfs://bafkreiexample/50.png' })];
  const body = await signed(alice, { avatar: { contract: ART, tokenId: '50' } });
  let response = await worker.dispatchFetch('https://profiles.test/v1/profiles', {
    method: 'PUT', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) });
  assert.equal(response.status, 200, await response.clone().text());
  const read = (await (await worker.dispatchFetch('https://profiles.test/v1/profiles?accounts=' + ref(1),
    { headers: { origin: ORIGIN } })).json()).profiles;
  assert.deepEqual(read[ref(1)].avatar, { kind: 'nft', contract: getAddress(ART), tokenId: '50', image: 'https://ipfs.io/ipfs/bafkreiexample/50.png' });
  assert.ok(explorerRequests.some((url) => /\/api\/v2\/tokens\/0x[0-9a-fA-F]{40}\/instances\/50$/.test(url)));
  // No copy at the explorer either: still refused.
  explorerItems = [];
  owners.set(ART + ':51', bob.address);
  uris.set(ART + ':51', 'https://refuse.example/meta/51.json');
  response = await worker.dispatchFetch('https://profiles.test/v1/profiles', {
    method: 'PUT', headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify(await signed(bob, { account: ref(2), avatar: { contract: ART, tokenId: '51' } })) });
  assert.deepEqual([response.status, (await response.json()).error], [422, 'AVATAR_IMAGE_UNAVAILABLE']);
});

test('profile, pin and block writes: at most PROFILE_WRITES_PER_HOUR per client, counted before the chain is read', async () => {
  const limited = new Miniflare({
    modules: true, scriptPath: await buildWorker(), compatibilityDate: '2025-01-01', cf: false,
    d1Databases: { DB: '00000000-0000-0000-0000-0000000000a3' },
    bindings: {
      CHAIN_ID: String(CHAIN), ACCOUNT_COLLECTIONS: NAMES, ALLOWED_ORIGINS: ORIGIN,
      RPC_URL: `http://127.0.0.1:${rpc.address().port}`, PROFILE_WRITES_PER_HOUR: '3'
    }
  });
  try {
    const limitedDb = await limited.getD1Database('DB');
    for (const statement of schema.split(';').map((s) => s.replace(/--[^\n]*/g, '').trim()).filter(Boolean)) {
      await limitedDb.prepare(statement).run();
    }
    const send = (path, body, ip) => limited.dispatchFetch('https://profiles.test' + path, {
      method: 'PUT', headers: { 'content-type': 'application/json', origin: ORIGIN, 'cf-connecting-ip': ip },
      body: JSON.stringify(body)
    });
    const ip = '198.51.100.90';
    // Three writes of any kind from one client this hour.
    assert.equal((await send('/v1/profiles', await signed(alice), ip)).status, 200);
    assert.equal((await send('/v1/pins', await signedPins(alice), ip)).status, 200);
    assert.equal((await send('/v1/blocks', await signedBlocks(bob, { account: ref(2), blocked: [ref(1)] }), ip)).status, 200);
    // The fourth is refused before the chain is read.
    const reads = batchSizes.length;
    let response = await send('/v1/profiles', await signed(bob, { account: ref(2) }), ip);
    assert.deepEqual([response.status, (await response.json()).error], [429, 'TOO_MANY_WRITES']);
    assert.equal(batchSizes.length, reads, 'no chain read for a refused write');
    response = await send('/v1/pins', await signedPins(bob, { account: ref(2) }), ip);
    assert.deepEqual([response.status, (await response.json()).error], [429, 'TOO_MANY_WRITES']);
    // Malformed requests are refused before they are counted.
    assert.equal((await send('/v1/profiles', { nope: true }, '198.51.100.92')).status, 400);
    // Another client is not affected.
    assert.equal((await send('/v1/profiles', await signed(bob, { account: ref(2) }), '198.51.100.91')).status, 200);
    // An hour later the first client may write again.
    await limitedDb.prepare("UPDATE media_requests SET at = at - 3601 WHERE kind = 'write'").run();
    assert.equal((await send('/v1/blocks', await signedBlocks(alice), ip)).status, 200);
  } finally {
    await limited.dispose();
  }
});
