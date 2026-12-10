// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { Wallet } from 'ethers';
import { fetchProfiles, profileErrorMessage, sanitizeProfile, saveProfile } from '../src/profile-client.mjs';
import { normalizeProfile, parseProfileAccount, verifyProfileSignature } from '../src/profile-schema.mjs';

const owner = new Wallet('0x' + '03'.padStart(64, '0'));
const NAMES = '0x' + '11'.repeat(20);
const ref = (token) => `cawdbp:eip155:421018:${NAMES}:${token}`;
const CID = 'bafkreih32aunsdivcz6yvgrxzdkyvqgayipfc65u65uiniow3idpuostzi';

test('saveProfile signs exactly what the Worker verifies', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ ok: true, profile: { owner: owner.address, name: 'Belle', bio: '', avatar: null } }));
  };
  const saved = await saveProfile('/profiles-api', owner, {
    account: ref(1), owner: owner.address, name: 'Belle', bio: '', avatar: { contract: NAMES, tokenId: '5' }
  }, fetchImpl);
  assert.equal(saved.name, 'Belle');
  assert.equal(sent.url, '/profiles-api/v1/profiles');
  assert.equal(sent.init.method, 'PUT');
  assert.deepEqual(Object.keys(sent.body).sort(), ['account', 'avatar', 'bio', 'header', 'name', 'owner', 'signature', 'updatedAt']);
  assert.equal(sent.body.header, null);
  const fields = normalizeProfile(sent.body);
  assert.equal(verifyProfileSignature(fields, sent.body.signature), owner.address);
  assert.equal(sent.body.avatar.tokenId, '5');
});

test('server errors become readable messages; bad input never reaches the wallet', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ error: 'NOT_AVATAR_OWNER' }), { status: 403 });
  await assert.rejects(saveProfile('', owner, { account: ref(1), owner: owner.address, name: 'x', bio: '', avatar: null }, fetchImpl),
    (error) => error.code === 'NOT_AVATAR_OWNER' && /持っていません/.test(error.message));
  let signed = false;
  const watcher = { signTypedData: async () => { signed = true; return '0x'; } };
  await assert.rejects(saveProfile('', watcher, { account: ref(1), owner: owner.address, name: 'x'.repeat(51), bio: '', avatar: null }),
    (error) => error.code === 'INVALID_PROFILE_TEXT');
  assert.equal(signed, false);
  assert.match(profileErrorMessage('SOMETHING_NEW'), /SOMETHING_NEW/);
});

test('fetchProfiles batches requests and keeps only safe fields', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    const accounts = new URL(url, 'http://x').searchParams.get('accounts').split(',');
    const profiles = {};
    for (const account of accounts) {
      profiles[account] = { owner: owner.address, name: 'n' + account.split(':').pop(), bio: '',
        avatar: { kind: 'nft', contract: NAMES, tokenId: '1', image: account.endsWith(':2') ? 'javascript:alert(1)' : 'https://img.example/a.png' } };
      if (account.endsWith(':3')) profiles[account].avatar = { kind: 'image', cid: CID };
      if (account.endsWith(':4')) profiles[account].avatar = { kind: 'image', cid: '../../x' };
    }
    profiles['cawdbp:eip155:421018:' + NAMES + ':999'] = { name: 'not requested' };
    delete profiles[ref(30)]; // no profile: only its name card
    const cards = { [ref(30)]: { contract: NAMES, tokenId: '30', image: 'data:image/svg+xml;base64,PHN2Zy8+' },
      [ref(1)]: { contract: NAMES, tokenId: '1', image: 'javascript:alert(1)' } };
    return new Response(JSON.stringify({ profiles, cards }));
  };
  const refs = Array.from({ length: 30 }, (_, i) => ref(i + 1));
  const result = await fetchProfiles('/p', [...refs, ref(1)], fetchImpl);
  assert.equal(urls.length, 2, '25 per request');
  assert.equal(Object.keys(result).length, 30);
  assert.equal(result[ref(2)].avatar, null, 'unsafe image dropped');
  assert.deepEqual(result[ref(1)].avatar, { kind: 'nft', contract: NAMES, tokenId: '1', image: '/p/v1/nft-image/' + NAMES + '/1' },
    'an NFT image on the web is loaded through the profile service');
  assert.deepEqual(result[ref(3)].avatar, { kind: 'image', cid: CID, image: '/p/v1/media/' + CID },
    'an uploaded icon is read from the same service');
  assert.equal(result[ref(4)].avatar, null, 'only a well-formed CID');
  assert.deepEqual(result[ref(30)], { name: '', bio: '', owner: null, avatar: null, header: null,
    card: { contract: NAMES, tokenId: '30', image: 'data:image/svg+xml;base64,PHN2Zy8+' } }, 'the name card when no profile');
  assert.equal(result[ref(1)].card, null, 'an unsafe card is dropped');
  assert.equal(result[ref(999)], undefined);
  assert.equal(sanitizeProfile({ name: 'x'.repeat(60), bio: 1 }).name, '');
  await assert.rejects(fetchProfiles('/p', [ref(1)], async () => new Response('{"error":"RPC_UNAVAILABLE"}', { status: 503 })),
    (error) => error.code === 'RPC_UNAVAILABLE');
});

test('account references must be canonical', () => {
  assert.deepEqual(parseProfileAccount(ref(7)), { chainId: 421018n, collection: NAMES, tokenId: 7n });
  for (const bad of [ref('07'), ref(7).toUpperCase(), 'cawdbp:eip155:0421018:' + NAMES + ':7', 'x']) {
    assert.throws(() => parseProfileAccount(bad));
  }
});

test('owned NFTs for the icon picker: only well-formed entries with a safe image', async () => {
  const { fetchOwnedNfts } = await import('../src/profile-client.mjs');
  const svg = 'data:image/svg+xml;base64,PHN2Zy8+';
  const reply = (status, body) => async (url) => {
    reply.url = url;
    return new Response(JSON.stringify(body), { status });
  };
  const list = await fetchOwnedNfts('/p', '0xAbC', reply(200, { nfts: [
    { contract: '0x' + '22'.repeat(20), tokenId: '7', name: 'art', image: svg, account: false },
    { contract: '0x' + '11'.repeat(20), tokenId: '1', name: '', image: svg, account: true },
    { contract: '0x' + '22'.repeat(20), tokenId: '8', name: 'bad', image: 'javascript:alert(1)' },
    { contract: 'nope', tokenId: '9', image: svg },
    { contract: '0x' + '22'.repeat(20), tokenId: '-1', image: svg },
    { contract: '0x' + '33'.repeat(20).toUpperCase().replace('0X', '0x'), tokenId: '5', name: 'web', image: 'ipfs://bafkreiexample/5.png' }
  ] }));
  assert.equal(reply.url, '/p/v1/nfts?owner=0xAbC');
  assert.deepEqual(list, [
    { contract: '0x' + '22'.repeat(20), tokenId: '7', name: 'art', image: svg, account: false },
    { contract: '0x' + '11'.repeat(20), tokenId: '1', name: '#1', image: svg, account: true },
    { contract: '0x' + '33'.repeat(20), tokenId: '5', name: 'web', image: '/p/v1/nft-image/0x' + '33'.repeat(20) + '/5', account: false }
  ]);
  await assert.rejects(fetchOwnedNfts('/p', '0xabc', reply(503, { error: 'NFT_SCAN_UNAVAILABLE' })), /番号を直接入れる/);
  await assert.rejects(fetchOwnedNfts('/p', '0xabc', async () => { throw new TypeError('offline'); }), /読み込めませんでした/);
});

test('an uploaded image as the icon: signed by its CID, shown from the same service', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ ok: true, profile: { owner: owner.address, name: 'Belle', bio: '',
      avatar: { kind: 'image', cid: CID } } }));
  };
  const saved = await saveProfile('/profiles-api', owner, {
    account: ref(1), owner: owner.address, name: 'Belle', bio: '', avatar: { cid: CID }
  }, fetchImpl);
  assert.deepEqual(sent.avatar, { cid: CID });
  const fields = normalizeProfile(sent);
  assert.equal(fields.avatarImage, CID);
  assert.equal(verifyProfileSignature(fields, sent.signature), owner.address);
  assert.deepEqual(saved.avatar, { kind: 'image', cid: CID, image: '/profiles-api/v1/media/' + CID });
  let signed = false;
  const watcher = { signTypedData: async () => { signed = true; return '0x'; } };
  await assert.rejects(saveProfile('', watcher, { account: ref(1), owner: owner.address, name: 'x', bio: '',
    avatar: { cid: CID, contract: NAMES, tokenId: '1' } }), (error) => error.code === 'INVALID_AVATAR');
  assert.equal(signed, false, 'an image and an NFT together never reach the wallet');
});

test('a header photo: signed by its CID, shown from the same service; anything malformed is dropped', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ ok: true, profile: { owner: owner.address, name: 'Belle', bio: '', avatar: null,
      header: { cid: CID } } }));
  };
  const saved = await saveProfile('/profiles-api', owner, {
    account: ref(1), owner: owner.address, name: 'Belle', bio: '', avatar: null, header: { cid: CID }
  }, fetchImpl);
  assert.deepEqual(sent.header, { cid: CID });
  const fields = normalizeProfile(sent);
  assert.equal(fields.headerImage, CID);
  assert.equal(verifyProfileSignature(fields, sent.signature), owner.address);
  assert.deepEqual(saved.header, { cid: CID, image: '/profiles-api/v1/media/' + CID });
  assert.equal(sanitizeProfile({ name: '', bio: '', header: { cid: '../x' } }).header, null);
  assert.equal(sanitizeProfile({ name: '', bio: '', header: 'x' }).header, null);
  await assert.rejects(saveProfile('', owner, { account: ref(1), owner: owner.address, name: 'x', bio: '', avatar: null,
    header: { cid: 'nope' } }), (error) => error.code === 'INVALID_HEADER');
});

test('a dressed avatar (42gAvatarMaker) is always loaded fresh through the profile service', async () => {
  const { fetchOwnedNfts } = await import('../src/profile-client.mjs');
  const contract = '0xe69f42ac0a57ae8244481c5dDc26b8c55c947187';
  assert.deepEqual(sanitizeProfile({ name: '', bio: '', avatar: { kind: 'nft', contract, tokenId: '3', image: null, dressed: true } }, '/p').avatar,
    { kind: 'nft', contract, tokenId: '3', image: '/p/v1/nft-image/' + contract.toLowerCase() + '/3', dressed: true });
  assert.equal(sanitizeProfile({ name: '', bio: '', avatar: { kind: 'nft', contract: 'x', tokenId: '3', dressed: true } }, '/p').avatar, null);
  const reply = { ok: true, json: async () => ({ nfts: [{ contract, tokenId: '3', name: 'Avatar', image: null, dressed: true }] }) };
  const [nft] = await fetchOwnedNfts('/p', '0xabc', async () => reply);
  assert.deepEqual(nft, { contract, tokenId: '3', name: 'Avatar', image: '/p/v1/nft-image/' + contract.toLowerCase() + '/3', account: false, dressed: true });
});
