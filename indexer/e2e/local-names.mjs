// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Real Anvil flow with caw.is usernames as accounts (CawNames, mock CAW):
 * names minted by burning CAW -> browser signing SDK -> Anchor V2 -> Indexer.
 * Run after a fresh `anvil`, `npm run deploy:local:names` and `npm run serve:local`.
 */
import assert from 'node:assert/strict';
import { Contract, HDNodeWallet, JsonRpcProvider, NonceManager } from 'ethers';
import { createBody, deriveWriteContext, signEnvelope } from '../../web/src/protocol.mjs';

const RPC = 'http://127.0.0.1:8545';
const API = 'http://127.0.0.1:8787/v1/local/state';
const DEAD = '0x000000000000000000000000000000000000dEaD';
// No 250 ms request cache: back-to-back transactions from one account need fresh nonces.
const provider = new JsonRpcProvider(RPC, 31337, { staticNetwork: true, cacheTimeout: -1 });
const dev = (index) => HDNodeWallet.fromPhrase(
  'test test test test test test test test test test test junk', undefined, "m/44'/60'/0'/0/" + index
).connect(provider);
const [alice, friend, newOwner] = [dev(0), dev(1), dev(2)];
const signers = new Map([alice, friend, newOwner].map((w) => [w.address, new NonceManager(w)]));
const anchorABI = [
  'function publishEvent(address nftContract,uint256 tokenId,uint64 expectedCommitIndex,bytes32 eventCommitment,bytes envelopeBytes)',
  'function nextCommitIndex(address nftContract,uint256 tokenId) view returns(uint64)'
];
const namesABI = [
  'function caw() view returns (address)', 'function idOf(string) view returns (uint256)',
  'function nameOf(uint256) view returns (string)', 'function tokenURI(uint256) view returns (string)',
  'function mint(string) returns (uint256)', 'function transferFrom(address,address,uint256)',
  'function ownerOf(uint256) view returns (address)'
];

async function state() {
  const response = await fetch(API);
  assert.equal(response.status, 200, 'Local Indexer bridge should be running');
  const result = await response.json();
  assert.equal(result.mode, 'LOCAL_ONLY');
  return result;
}
async function send(wallet, tokenId, kind, { target = null, text = '' } = {}) {
  const { profile, snapshot } = await state();
  const head = Number(BigInt(await provider.send('eth_blockNumber', [])));
  assert.equal(head, snapshot.asOfBlockNumber);
  const checkpoint = await provider.getBlock(snapshot.asOfBlockNumber);
  const ctx = deriveWriteContext({
    snapshot, chainId: profile.chainId, nftContract: profile.nftContract, tokenId,
    owner: wallet.address, chainHead: head
  });
  const signed = await signEnvelope({
    signer: wallet, chainId: profile.chainId, nftContract: profile.nftContract, tokenId: BigInt(tokenId),
    anchorAddress: profile.anchorAddress, owner: wallet.address, revision: ctx.revision,
    sequence: ctx.sequence, previousEventDigest: ctx.previousEventDigest,
    ownershipBlock: snapshot.asOfBlockNumber, ownershipBlockHash: checkpoint.hash,
    blockTimestamp: checkpoint.timestamp,
    body: createBody(kind, { text, target, createdAt: checkpoint.timestamp }),
    nonceBytes: crypto.getRandomValues(new Uint8Array(32))
  });
  const anchor = new Contract(profile.anchorAddress, anchorABI, signers.get(wallet.address));
  const index = await anchor.nextCommitIndex(profile.nftContract, BigInt(tokenId));
  const receipt = await (await anchor.publishEvent(
    profile.nftContract, BigInt(tokenId), index, signed.commitment, signed.envelopeBytes
  )).wait();
  assert.equal(receipt.status, 1);
  const after = await state();
  const entry = after.snapshot.anchors.find((a) => a.eventCommitment === signed.commitment);
  assert.equal(entry?.admission, 'VALID_PENDING_FINALITY', kind + ' should pass Indexer verification');
  return { id: signed.commitment, after };
}

const initial = await state();
const { profile } = initial;
assert.equal(profile.testTokenId, '1', 'the local UI writes as the first minted name');
assert.equal(profile.handleLabel, 'ID', 'local names stand in for Infinite Drive handles');
const names = new Contract(profile.nftContract, namesABI, provider);
const ref = (token) => 'cawdbp:eip155:31337:' + profile.nftContract.toLowerCase() + ':' + token;
assert.deepEqual(initial.names, { [ref(1)]: 'idgramtest', [ref(2)]: 'cawfriend' });
assert.equal(await names.idOf('cawfriend'), 2n);

// Minting burned the manifesto price (8+ characters: 1,000,000 CAW) per name.
const caw = new Contract(await names.caw(), ['function balanceOf(address) view returns (uint256)'], provider);
assert.equal(await caw.balanceOf(DEAD), 2_000_000n * 10n ** 18n);
assert.equal(await caw.balanceOf(profile.nftContract), 0n);
const uri = await names.tokenURI(1);
const meta = JSON.parse(Buffer.from(uri.slice('data:application/json;base64,'.length), 'base64').toString());
assert.equal(meta.name, 'idgramtest');
assert.equal(meta.description, 'caw.is username. Minted by burning CAW.');
assert.deepEqual(meta.attributes, [{ trait_type: 'length', value: 10 }]);
const svg = Buffer.from(meta.image.split(',')[1], 'base64').toString();
assert.match(svg, /@idgramtest/);
assert.match(svg, /CAW NAME #1</);
assert.doesNotMatch(JSON.stringify({ ...meta, image: '' }) + svg, /31337|chain/i, 'no chain name or chain ID in the metadata');
// staticCall: a failed send through NonceManager would still consume a local nonce.
await assert.rejects(names.connect(alice).mint.staticCall('cawfriend'), /NameTaken|revert/);

// @idgramtest posts; @cawfriend likes, reCAWs and follows; @idgramtest follows back.
const post = await send(alice, '1', 'post.create', { text: '@idgramtest からの最初の投稿です' });
await send(friend, '2', 'post.like', { target: post.id });
await send(friend, '2', 'post.recaw', { target: post.id });
await send(friend, '2', 'account.follow', { target: ref(1) });
const mutual = await send(alice, '1', 'account.follow', { target: ref(2) });
const snap = mutual.after.snapshot;
assert.deepEqual(snap.likes.map((x) => [x.accountRef, x.postId]), [[ref(2), post.id]]);
assert.deepEqual(snap.recaws.map((x) => x.accountRef), [ref(2)]);
assert.deepEqual(snap.follows.map((x) => [x.accountRef, x.target]), [[ref(2), ref(1)], [ref(1), ref(2)]]);

// Selling the name moves the account: the old holder can no longer write as
// @cawfriend, the new holder can (its follow of @idgramtest stays with the name).
await (await names.connect(signers.get(friend.address)).transferFrom(friend.address, newOwner.address, 2n)).wait();
await assert.rejects(send(friend, '2', 'post.unlike', { target: post.id }), /所有者|owner|NotTokenOwner/i);
await (await signers.get(alice.address).sendTransaction({ to: newOwner.address, value: 10n ** 18n })).wait();
const moved = await send(newOwner, '2', 'post.unlike', { target: post.id });
assert.deepEqual(moved.after.snapshot.likes, []);
assert.equal(moved.after.snapshot.follows.length, 2);
assert.equal(moved.after.names[ref(2)], 'cawfriend');

console.log(JSON.stringify({
  result: 'PASS', mode: 'LOCAL_ONLY', chainId: 31337, accounts: 'CawNames (mock CAW burned to 0xdEaD)',
  names: Object.values(moved.after.names), burnedCaw: '2000000',
  checked: ['mint burns manifesto price', 'on-chain tokenURI', 'duplicate name rejected',
    'post / like / reCAW / follow by name', 'name transfer moves the account'],
  finality: moved.after.snapshot.finality, trustLevel: moved.after.snapshot.trustLevel
}, null, 2));
