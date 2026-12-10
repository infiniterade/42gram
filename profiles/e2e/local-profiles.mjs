// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Real Anvil + local profile Worker: signed profiles with NFT icons, re-checked
 * against the chain on every read, and an uploaded image as an icon. Run after a fresh `anvil`,
 * `cd indexer && npm run deploy:local:names` and `cd profiles && npm run dev:local`.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Contract, HDNodeWallet, JsonRpcProvider, NonceManager } from 'ethers';
import { fetchProfiles, saveProfile } from '../../web/src/profile-client.mjs';

const BASE = process.env.PROFILES_URL || 'http://127.0.0.1:8788';
const provider = new JsonRpcProvider('http://127.0.0.1:8545', 31337, { staticNetwork: true, cacheTimeout: -1 });
const dev = (index) => HDNodeWallet.fromPhrase(
  'test test test test test test test test test test test junk', undefined, "m/44'/60'/0'/0/" + index
).connect(provider);
const [alice, friend, buyer] = [dev(0), dev(1), dev(2)];
const network = JSON.parse(await readFile(new URL('../../indexer/dev/network-profile.json', import.meta.url), 'utf8'));
const names = network.collections[0].address;
const art = network.localAvatarContract;
assert.ok(art, 'deploy:local:names should deploy the mock art NFT');
const ref = (token) => 'cawdbp:eip155:31337:' + names.toLowerCase() + ':' + token;
const nft = (address, wallet) => new Contract(address, ['function transferFrom(address,address,uint256)'], new NonceManager(wallet));
const expectError = (promise, code) => assert.rejects(promise, (error) => error.code === code, code);

// @idgramtest (#1) signs a profile with mock art #1 as its icon.
await saveProfile(BASE, alice, {
  account: ref(1), owner: alice.address, name: 'ベル', bio: 'IDGRAMを作っています', avatar: { contract: art, tokenId: '1' }
});
let read = await fetchProfiles(BASE, [ref(1), ref(2)]);
assert.deepEqual(Object.keys(read), [ref(1), ref(2)]);
// #2 has no profile yet: only the picture of its own name NFT, the icon until it chooses one.
assert.deepEqual([read[ref(2)].name, read[ref(2)].avatar], ['', null]);
assert.match(read[ref(2)].card.image, /^data:image\/svg\+xml;base64,/);
assert.equal(read[ref(1)].name, 'ベル');
assert.match(read[ref(1)].avatar.image, /^data:image\/svg\+xml;base64,/);
assert.match(Buffer.from(read[ref(1)].avatar.image.split(',')[1], 'base64').toString(), /#1/);

// The holder of @cawfriend (#2) uploads an image and makes it its icon (the same storage as post photos).
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x1c, 0x0d, 0x0e, 0x5]);
const upload = await fetch(BASE + '/v1/media', { method: 'POST', body: png,
  headers: { 'content-type': 'application/octet-stream', origin: 'http://127.0.0.1:5173' } });
assert.equal(upload.status, 200, await upload.clone().text());
const { cid } = await upload.json();
// Whoever holds #2 now (indexer/e2e/local-names.mjs may have moved it to another dev account).
const holder2 = (await new Contract(names, ['function ownerOf(uint256) view returns (address)'], provider).ownerOf(2n)).toLowerCase();
const second = Array.from({ length: 10 }, (_, i) => dev(i)).find((w) => w.address.toLowerCase() === holder2);
assert.ok(second, '#2 belongs to a dev account');
await saveProfile(BASE, second, { account: ref(2), owner: second.address, name: '友だち', bio: '', avatar: { cid } });
read = await fetchProfiles(BASE, [ref(2)]);
assert.deepEqual(read[ref(2)].avatar, { kind: 'image', cid, image: BASE + '/v1/media/' + cid });
const served = await fetch(read[ref(2)].avatar.image);
assert.equal(served.status, 200);
assert.deepEqual(new Uint8Array(await served.arrayBuffer()), png);
// An image that was never uploaded here cannot be an icon.
await expectError(saveProfile(BASE, alice, {
  account: ref(1), owner: alice.address, name: 'x', bio: '',
  avatar: { cid: 'bafkreih32aunsdivcz6yvgrxzdkyvqgayipfc65u65uiniow3idpuostzi' }
}), 'AVATAR_IMAGE_NOT_FOUND');

// Someone else's NFT as an icon, or someone else's account, is refused.
await expectError(saveProfile(BASE, alice, {
  account: ref(1), owner: alice.address, name: 'x', bio: '', avatar: { contract: art, tokenId: '2' }
}), 'NOT_AVATAR_OWNER');
await expectError(saveProfile(BASE, friend, {
  account: ref(1), owner: friend.address, name: 'なりすまし', bio: '', avatar: null
}), 'NOT_ACCOUNT_OWNER');

// Selling the icon NFT hides the icon; the profile stays.
await (await provider.getSigner(0)).sendTransaction({ to: buyer.address, value: 10n ** 18n }).then((tx) => tx.wait());
await (await nft(art, alice).transferFrom(alice.address, buyer.address, 1n)).wait();
read = await fetchProfiles(BASE, [ref(1)]);
assert.equal(read[ref(1)].name, 'ベル');
assert.equal(read[ref(1)].avatar, null);

// Selling the name hides the whole profile; the new owner starts fresh at once.
await (await nft(names, alice).transferFrom(alice.address, buyer.address, 1n)).wait();
read = await fetchProfiles(BASE, [ref(1)]);
assert.deepEqual([read[ref(1)].name, read[ref(1)].owner, read[ref(1)].avatar], ['', null, null], 'only the name card is left');
await saveProfile(BASE, buyer, {
  account: ref(1), owner: buyer.address, name: '新しい持ち主', bio: '', avatar: { contract: art, tokenId: '1' }
});
read = await fetchProfiles(BASE, [ref(1)]);
assert.equal(read[ref(1)].name, '新しい持ち主');
assert.equal(read[ref(1)].owner, buyer.address);
assert.ok(read[ref(1)].avatar, 'the buyer now owns art #1 too');

console.log(JSON.stringify({
  result: 'PASS', mode: 'LOCAL_ONLY', chainId: 31337, service: BASE,
  checked: ['signed profile with NFT icon', 'name card when no icon', 'uploaded image icon', 'unknown image refused', 'foreign icon refused', 'foreign account refused',
    'sold icon hidden', 'sold name hides profile', 'new owner writes at once']
}, null, 2));
