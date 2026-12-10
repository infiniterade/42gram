// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { Wallet, getBytes, keccak256, verifyTypedData } from 'ethers';
import { createBody } from '../src/protocol.mjs';
import { signMainnetEvent, signTrialEvent, TRIAL_CHAIN, TRIAL_NFT, TRIAL_ANCHOR } from '../src/mainnet-trial-signature.mjs';
import { NAMES_TRIAL } from '../src/names-trial-contracts.mjs';
import { EVENT_TYPES_V4_BOUND } from '../src/protocol.mjs';
import { verifyEnvelopeSeal } from '../../shared/bound-envelope.mjs';
import { decodeSignedEnvelope } from '../../indexer/src/core.mjs';

test('isolated trial signatures for ReCAW and its undo validate in the shared Indexer', async () => {
  const wallet = Wallet.createRandom(), target = '0x' + 'ab'.repeat(32);
  const ctx = {revision:0n,sequence:2n,previousEventDigest:'0x' + '22'.repeat(32)};
  const block = {number:4200000,timestamp:1700000000,hash:'0x'+'33'.repeat(32)};
  for (const kind of ['post.recaw','post.unrecaw']) {
    const body = createBody(kind,{target,createdAt:block.timestamp});
    const signed = await signTrialEvent({signer:wallet,owner:wallet.address,token:2n,ctx,block,body,nonce:new Uint8Array(32).fill(7)});
    const decoded = decodeSignedEnvelope(getBytes(signed.bytes),{chainId:Number(TRIAL_CHAIN),nftContract:TRIAL_NFT,tokenId:2n,anchorAddress:TRIAL_ANCHOR});
    assert.equal(decoded.commitment,signed.commitment);
    assert.equal(decoded.body.kind,kind);
    assert.deepEqual(decoded.body.target,getBytes(target));
    assert.equal(decoded.auth.owner,wallet.address);
    assert.equal(decoded.auth.sequence,2n);
    assert.throws(() => decodeSignedEnvelope(getBytes(signed.bytes),{chainId:31337,nftContract:TRIAL_NFT,tokenId:2n,anchorAddress:TRIAL_ANCHOR}));
  }
});

test('bound v2: validator name and validity window are signed, the seal verifies, TTL clamps to 7 days', async () => {
  const wallet = Wallet.createRandom();
  const ctx = {revision:0n,sequence:0n,previousEventDigest:'0x' + '00'.repeat(32)};
  const block = {number:4390000,timestamp:1794400000,hash:'0x'+'44'.repeat(32)};
  const body = createBody('post.create',{text:'Bound',createdAt:block.timestamp});
  const payment = {action:0,receiverContract:'0x0000000000000000000000000000000000000000',receiverTokenId:0n,tip:3n};
  const base = {signer:wallet,nft:NAMES_TRIAL.nft,anchor:NAMES_TRIAL.anchor,kinds:['post.create'],owner:wallet.address,token:1n,ctx,block,body,nonce:new Uint8Array(32).fill(5),payment,anchorFormat:'bound-v1'};
  // An explicit validator name (the validator service's name) is what gets signed.
  const validator = {contract:NAMES_TRIAL.nft,tokenId:9n};
  const s = await signMainnetEvent({...base,validatorName:validator,ttlSeconds:10 * 24 * 3600});
  assert.equal(s.fields.validatorContract,NAMES_TRIAL.nft);
  assert.equal(s.fields.validatorTokenId,9n);
  assert.equal(s.fields.issuedAt,BigInt(block.timestamp));
  assert.equal(s.fields.expiresAt - s.fields.issuedAt,604800n); // clamped to MAX_EVENT_TTL
  assert.ok(s.envelopeSeal);
  assert.equal(verifyEnvelopeSeal(s.fields,getBytes(s.bytes),s.envelopeSeal,NAMES_TRIAL.anchor,EVENT_TYPES_V4_BOUND),true);
  // The signature itself recovers under the version '3' domain and the bound type.
  const domain = {name:'CAWDBProtocol',version:'3',chainId:421018n,verifyingContract:NAMES_TRIAL.anchor};
  assert.equal(verifyTypedData(domain,EVENT_TYPES_V4_BOUND,s.fields,s.signature),wallet.address);
  // Without an explicit validator, the author's own name is the default.
  const own = await signMainnetEvent(base);
  assert.equal(own.fields.validatorTokenId,1n);
  assert.equal(own.fields.expiresAt - own.fields.issuedAt,900n);
});

test('trial signer rejects unrelated actions and a mismatched owner', async () => {
  const wallet = Wallet.createRandom(), other = Wallet.createRandom();
  const args = {signer:wallet,owner:wallet.address,token:2n,ctx:{revision:0n,sequence:0n,previousEventDigest:'0x'+'00'.repeat(32)},
    block:{number:1,timestamp:1700000000,hash:'0x'+'33'.repeat(32)},nonce:new Uint8Array(32)};
  await assert.rejects(signTrialEvent({...args,body:createBody('post.create',{text:'x',createdAt:1700000000})}), /INVALID_TRIAL_EVENT/);
  await assert.rejects(signTrialEvent({...args,owner:other.address,body:createBody('post.recaw',{target:'0x'+'ab'.repeat(32),createdAt:1700000000})}), /SIGNER_MISMATCH/);
});

test('names trial: a post signed for CAW NAME TEST validates in the shared Indexer, and only for that anchor', async () => {
  const wallet = Wallet.createRandom();
  const ctx = {revision:0n,sequence:0n,previousEventDigest:'0x' + '00'.repeat(32)};
  const block = {number:4390000,timestamp:1794400000,hash:'0x'+'44'.repeat(32)};
  const body = createBody('post.create',{text:'CAW Test',createdAt:block.timestamp});
  const args = {signer:wallet,nft:NAMES_TRIAL.nft,anchor:NAMES_TRIAL.anchor,kinds:['post.create'],owner:wallet.address,token:1n,ctx,block,body,nonce:new Uint8Array(32).fill(9)};
  const signed = await signMainnetEvent(args);
  const decoded = decodeSignedEnvelope(getBytes(signed.bytes),{chainId:421018,nftContract:NAMES_TRIAL.nft,tokenId:1n,anchorAddress:NAMES_TRIAL.anchor});
  assert.equal(decoded.commitment,signed.commitment);
  assert.equal(decoded.body.kind,'post.create');
  assert.equal(decoded.body.text,'CAW Test');
  assert.equal(decoded.auth.sequence,0n);
  assert.equal(signed.fields.expiresAt,BigInt(block.timestamp)+900n);
  // Not valid for the first trial's anchor or NFT.
  assert.throws(() => decodeSignedEnvelope(getBytes(signed.bytes),{chainId:421018,nftContract:NAMES_TRIAL.nft,tokenId:1n,anchorAddress:TRIAL_ANCHOR}));
  assert.throws(() => decodeSignedEnvelope(getBytes(signed.bytes),{chainId:421018,nftContract:TRIAL_NFT,tokenId:1n,anchorAddress:NAMES_TRIAL.anchor}));
  // Only the listed kinds are signed.
  await assert.rejects(signMainnetEvent({...args,kinds:['post.recaw']}), /INVALID_TRIAL_EVENT/);
  await assert.rejects(signMainnetEvent({...args,kinds:undefined}), /INVALID_TRIAL_EVENT/);
});

test('自分で送る (bound v2): the body read back from a kept envelope signs again to the same body digest', async () => {
  const { bodyOfEnvelope } = await import('../src/trial-writer.mjs');
  const { keptItem } = await import('../src/anchor-v3.mjs');
  const wallet = Wallet.createRandom();
  const ctx = {revision:0n,sequence:3n,previousEventDigest:'0x' + '12'.repeat(32)};
  const block = {number:4390100,timestamp:1794400500,hash:'0x'+'45'.repeat(32)};
  const payment = {action:0,receiverContract:'0x0000000000000000000000000000000000000000',receiverTokenId:0n,tip:3n};
  const base = {signer:wallet,nft:NAMES_TRIAL.nft,anchor:NAMES_TRIAL.anchor,kinds:['post.create','post.like'],owner:wallet.address,token:1n,ctx,block,payment,anchorFormat:'bound-v1'};
  for (const body of [
    createBody('post.create',{text:'写真つきの投稿 #42GRAM',createdAt:block.timestamp,
      media:[{cid:'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy',mime:'image/jpeg',sizeBytes:12345}]}),
    createBody('post.create',{text:'返信です',createdAt:block.timestamp,replyTo:'0x' + '9a'.repeat(32)}),
    createBody('post.like',{target:'0x' + '7b'.repeat(32),createdAt:block.timestamp})
  ]) {
    // Signed for the validator's name (#9) and handed over; the page keeps the item.
    const waiting = keptItem(await signMainnetEvent({...base,body,validatorName:{contract:NAMES_TRIAL.nft,tokenId:9n},nonce:new Uint8Array(32).fill(1)}));
    const again = bodyOfEnvelope(waiting.envelope, waiting.auth.bodyDigest);
    assert.deepEqual(again, body);
    // Signed again with the owner's own name: same body digest, own name as the validator, a new commitment.
    const own = await signMainnetEvent({...base,body:again,payment:{...payment,tip:0n},nonce:new Uint8Array(32).fill(2)});
    assert.equal(own.fields.bodyDigest, waiting.auth.bodyDigest);
    assert.equal(own.fields.validatorTokenId, 1n);
    assert.notEqual(own.commitment, keccak256(waiting.envelope));
    // A digest that does not match (or bytes that are not an envelope) is refused.
    assert.throws(() => bodyOfEnvelope(waiting.envelope, '0x' + '00'.repeat(32)), /読み取れません/);
    assert.throws(() => bodyOfEnvelope('0x1234', waiting.auth.bodyDigest), /読み取れません/);
  }
});
