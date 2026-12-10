// SPDX-License-Identifier: AGPL-3.0-or-later
// Additional disposable-Anvil checks after local-names.mjs, never for real chains.
import assert from 'node:assert/strict';
import { Contract, HDNodeWallet, JsonRpcProvider, NonceManager } from 'ethers';
import { createBody, deriveWriteContext, signEnvelope } from '../../web/src/protocol.mjs';
const provider = new JsonRpcProvider('http://127.0.0.1:8545', 31337, { staticNetwork: true, cacheTimeout: -1 });
assert.equal((await provider.getNetwork()).chainId, 31337n);
const wallet = HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', undefined, "m/44'/60'/0'/0/2").connect(provider);
const signer = new NonceManager(wallet);
async function state() { const r = await fetch('http://127.0.0.1:8787/v1/local/state'); assert.equal(r.status, 200); const data = await r.json(); assert.equal(data.mode, 'LOCAL_ONLY'); return data; }
async function send(kind, options) {
  const { profile, snapshot } = await state();
  const head = Number(BigInt(await provider.send('eth_blockNumber', [])));
  assert.equal(head, snapshot.asOfBlockNumber);
  const block = await provider.getBlock(head);
  const ctx = deriveWriteContext({ snapshot, chainId: 31337, nftContract: profile.nftContract, tokenId: '2', owner: wallet.address, chainHead: head });
  const signed = await signEnvelope({ signer: wallet, chainId: 31337, nftContract: profile.nftContract, tokenId: 2n, anchorAddress: profile.anchorAddress, owner: wallet.address, revision: ctx.revision, sequence: ctx.sequence, previousEventDigest: ctx.previousEventDigest, ownershipBlock: head, ownershipBlockHash: block.hash, blockTimestamp: block.timestamp, body: createBody(kind, { ...options, createdAt: block.timestamp }), nonceBytes: crypto.getRandomValues(new Uint8Array(32)) });
  const anchor = new Contract(profile.anchorAddress, ['function publishEvent(address,uint256,uint64,bytes32,bytes)', 'function nextCommitIndex(address,uint256) view returns(uint64)'], signer);
  const index = await anchor.nextCommitIndex(profile.nftContract, 2n);
  assert.equal((await (await anchor.publishEvent(profile.nftContract, 2n, index, signed.commitment, signed.envelopeBytes)).wait()).status, 1);
  const after = await state();
  assert.equal(after.snapshot.anchors.find(x => x.eventCommitment === signed.commitment)?.admission, 'VALID_PENDING_FINALITY');
  return { id: signed.commitment, snapshot: after.snapshot };
}
const first = await state();
assert.equal(first.snapshot.recaws.length, 1);
const target = first.snapshot.recaws[0].postId;
let result = await send('post.unrecaw', { target });
assert.equal(result.snapshot.recaws.length, 0);
result = await send('post.recaw', { target });
assert.equal(result.snapshot.recaws.length, 1);
result = await send('post.create', { text: 'local reply', replyTo: target });
const reply = result.snapshot.posts.find(x => x.postId === result.id);
assert.ok(reply, 'reply must be indexed');
assert.equal(reply.replyTo.toLowerCase(), target.toLowerCase());
const names = new Contract(first.profile.nftContract, ['function tokenURI(uint256) view returns(string)', 'function mark() view returns(string)'], provider);
const mark = await names.mark();
assert.ok(mark.startsWith('data:image/png;base64,'));
const uri = await names.tokenURI(1n);
const metadata = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());
const svg = Buffer.from(metadata.image.split(',')[1], 'base64').toString();
assert.ok(svg.includes(mark) && svg.includes('@idgramtest') && svg.includes('CAW NAME #1'));
console.log(JSON.stringify({ result: 'PASS', chainId: 31337, checks: ['ReCAW cancellation and repeat after NFT transfer', 'reply and target indexed', 'CAW logo, name and number in on-chain NFT image'] }, null, 2));
