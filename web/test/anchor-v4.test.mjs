// SPDX-License-Identifier: AGPL-3.0-or-later
// The IDGRAM screen for Anchor V4: the signed caw.is payment and the CAW 預け箱.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Wallet, getBytes, keccak256, toBeHex } from 'ethers';
import * as core from '../../indexer/src/core.mjs';
import { anchorV4BoundInterface, anchorV4Interface, itemOf, keptItem, validatorWords, SKIP_REASONS } from '../src/anchor-v3.mjs';
import { ACTION_OF_KIND, costLines, paymentFor, priceOf } from '../src/caw-payments.mjs';
import { parseWholeCaw } from '../src/caw-deposit.mjs';
import { signMainnetEvent } from '../src/mainnet-trial-signature.mjs';
import { accountRef, deriveWriteContext } from '../src/protocol.mjs';
import { MODES, modeOf } from '../src/view-mode.mjs';
import { NAMES_TRIAL, NAMES_V3, NAMES_V4 } from '../src/names-trial-contracts.mjs';
import { expectedRuntime } from '../src/names-trial-core.mjs';

const ANCHOR = '0x2222222222222222222222222222222222222222';
const ZERO = '0x' + '00'.repeat(32);
const wallet = new Wallet('0x' + '01'.padStart(64, '0'));
const CHAIN = 421018;
const ref = (token) => accountRef(CHAIN, NAMES_TRIAL.nft, token);

async function signed(body, payment) {
  return signMainnetEvent({ signer: wallet, nft: NAMES_TRIAL.nft, anchor: ANCHOR, kinds: Object.keys(ACTION_OF_KIND), owner: wallet.address,
    token: 1n, ctx: { revision: 0n, sequence: 3n, previousEventDigest: toBeHex(9, 32) },
    block: { number: 5, hash: toBeHex(77, 32), timestamp: 1_000_000 }, body, nonce: new Uint8Array(32).fill(3), payment });
}

test('the screen prices events exactly as the contract and the Indexer', () => {
  assert.deepEqual(ACTION_OF_KIND, { ...core.ACTION_OF_KIND });
  for (let action = 0; action < 10; action++) {
    for (const tip of [0n, 1n, 10_500n]) assert.deepEqual(priceOf(action, tip), core.priceOf(action, tip), action + '/' + tip);
  }
  const like = costLines(1, 10_500n);
  assert.equal(like.total, 12_500n);
  assert.deepEqual(like.lines, ['いいね：2,000 CAW（いいねした相手に 1,600、残り 400 はあなた以外の Deposit している人全員で分け合います）', '送り役（バリデーター）へのチップ：10,500 CAW',
    '合計：12,500 CAW（あなたの CAW NAME に Deposit した分から引かれます）']);
  assert.equal(costLines(0, 10_500n).lines[0], '投稿：5,000 CAW（あなた以外の Deposit している人全員で分け合います）');
  assert.equal(costLines(3, 10_500n).lines[0], 'ReCAW：4,000 CAW（ReCAWした相手に 2,000、残り 2,000 はあなた以外の Deposit している人全員で分け合います）');
  assert.equal(costLines(4, 10_500n).lines[0], 'フォロー：30,000 CAW（フォローした相手に 24,000、残り 6,000 はあなた以外の Deposit している人全員で分け合います）');
  assert.equal(costLines(2, 10_500n).lines[0], 'いいねの取り消し：0 CAW');
});

test('who is paid: the post\'s author, the followed account, nobody', () => {
  const snapshot = { posts: [{ postId: toBeHex(5, 32), accountRef: ref(7n) }] };
  const target = getBytes(toBeHex(5, 32));
  assert.deepEqual(paymentFor({ kind: 'post.like', target }, { snapshot }),
    { action: 1, receiverContract: NAMES_TRIAL.nft, receiverTokenId: 7n });
  assert.equal(paymentFor({ kind: 'post.recaw', target }, { snapshot }).action, 3);
  assert.deepEqual(paymentFor({ kind: 'account.follow', targetContract: getBytes(NAMES_TRIAL.nft), targetTokenId: getBytes(toBeHex(9, 32)) }, { snapshot }),
    { action: 4, receiverContract: NAMES_TRIAL.nft, receiverTokenId: 9n });
  for (const kind of ['post.create', 'post.unlike', 'post.unrecaw', 'post.update', 'post.delete', 'account.unfollow', 'post.bad', 'post.unbad']) {
    const p = paymentFor({ kind, target }, { snapshot });
    assert.equal(p.action, ACTION_OF_KIND[kind]);
    assert.equal(p.receiverTokenId, 0n);
  }
  assert.throws(() => paymentFor({ kind: 'post.like', target: getBytes(toBeHex(6, 32)) }, { snapshot }), /見つかりません/);
});

test('a V4 signature from the screen is what the Indexer and the contract read', async () => {
  const snapshot = { posts: [{ postId: toBeHex(5, 32), accountRef: ref(7n) }] };
  const body = { kind: 'post.like', createdAt: 1_000_000, target: getBytes(toBeHex(5, 32)) };
  const payment = { ...paymentFor(body, { snapshot }), tip: 10_500n };
  const s = await signed(body, payment);
  const decoded = core.decodeSignedEnvelope(getBytes(s.bytes), { chainId: CHAIN, anchorAddress: ANCHOR, nftContract: NAMES_TRIAL.nft, tokenId: 1n, anchorVersion: 4 });
  assert.equal(decoded.auth.action, 1n);
  assert.equal(decoded.auth.receiverTokenId, 7n);
  assert.equal(decoded.auth.tip, 10_500n);
  // Bound v2: signed for the author's own name by default, window [issuedAt, expiresAt] of 900 s.
  assert.equal(decoded.auth.validatorContract, NAMES_TRIAL.nft);
  assert.equal(decoded.auth.validatorTokenId, 1n);
  assert.equal(decoded.auth.issuedAt, 1_000_000n);
  assert.equal(decoded.auth.expiresAt, 1_000_900n);
  assert.equal(decoded.envelope.v, 2);
  // Read as an older anchor, it is not a valid event.
  assert.throws(() => core.decodeSignedEnvelope(getBytes(s.bytes), { chainId: CHAIN, anchorAddress: ANCHOR, nftContract: NAMES_TRIAL.nft, tokenId: 1n }),
    (error) => error.code === 'UNSUPPORTED_PROTOCOL_VERSION');
  // Kept in localStorage and sent by the owner: the same call as the signed fields.
  const kept = JSON.parse(JSON.stringify(keptItem(s)));
  const call = (item) => anchorV4Interface.encodeFunctionData('publishEvents', [NAMES_TRIAL.nft, 1n, [item]]);
  assert.equal(call(itemOf(kept)), call({ auth: s.fields, signature: s.signature, envelope: s.bytes }));
  // The Bound call carries the same auth, plus the envelope seal argument.
  const boundCall = (item) => anchorV4BoundInterface.encodeFunctionData('publishEvents',
    [NAMES_TRIAL.nft, 1n, [{ ...item, envelopeSeal: '0x' + '00'.repeat(65) }]]);
  assert.equal(boundCall(itemOf(kept)), boundCall({ auth: s.fields, signature: s.signature, envelope: s.bytes }));
  // Without a payment the screen still signs the V2/V3 form.
  const old = await signed({ kind: 'post.create', createdAt: 1_000_000, text: 'V3', media: [], replyTo: null });
  assert.equal(core.decodeSignedEnvelope(getBytes(old.bytes), { chainId: CHAIN, anchorAddress: ANCHOR, nftContract: NAMES_TRIAL.nft, tokenId: 1n }).envelope.v, 1);
  await assert.rejects(signed(body, { ...payment, action: 300 }), /INVALID_PAYMENT/);
});

test('V4 numbers each event after the last anchored one, valid or not', () => {
  const key = ref(1n);
  const snapshot = {
    trustLevel: 'UNVERIFIED_RPC', finality: 'FINALITY_UNKNOWN', chainId: String(CHAIN), asOfBlockNumber: 50,
    transfers: [{ accountRef: key, to: wallet.address, revision: '0' }],
    anchors: [
      { accountRef: key, admission: 'VALID_PENDING_FINALITY', sequence: '0', eventCommitment: toBeHex(1, 32) },
      { accountRef: key, admission: 'INVALID', reason: 'DUPLICATE_ACTION', eventCommitment: toBeHex(2, 32) }
    ]
  };
  const args = { snapshot, chainId: CHAIN, nftContract: NAMES_TRIAL.nft, tokenId: 1n, owner: wallet.address, chainHead: 50 };
  const v4 = deriveWriteContext({ ...args, anchorVersion: 4 });
  assert.equal(v4.sequence, 2n);
  assert.equal(v4.previousEventDigest, toBeHex(2, 32));
  const v3 = deriveWriteContext(args);
  assert.equal(v3.sequence, 1n);
  assert.equal(v3.previousEventDigest, toBeHex(1, 32));
});

test('the V4 page, its contracts and the build agree', () => {
  const v4 = MODES['names-v4'];
  assert.equal(modeOf('names-v4'), v4);
  assert.equal(v4.contracts, NAMES_V4);
  assert.equal(NAMES_V4.anchorVersion, 4);
  assert.equal(NAMES_V4.nft, NAMES_TRIAL.nft);
  assert.equal(NAMES_V4.token, NAMES_TRIAL.token);
  assert.notEqual(v4.pendingKey, MODES['names-v3'].pendingKey);
  assert.equal(v4.validatorUrl, '/validator-v4-api');
  assert.equal(v4.stateUrl, '/api/names-v4/idgram-state');
  // What the owner placed on Infinite Drive (the /v4/ record) is what the screen and the Indexer use.
  const profile = JSON.parse(readFileSync(new URL('../../indexer/real-post-trial/names-v4-profile.json', import.meta.url), 'utf8'));
  assert.equal(profile.anchorVersion, 4);
  assert.equal(profile.anchorAddress, NAMES_V4.anchor);
  assert.equal(profile.anchorRuntimeCodeHash, NAMES_V4.anchorCodeHash);
  assert.equal(BigInt(profile.chainId), NAMES_V4.chainId);
  assert.equal(profile.genesisBlockHash, NAMES_V4.genesis);
  assert.equal(profile.tokenAddress, NAMES_V4.token);
  assert.deepEqual(profile.collections.map((c) => [c.address, c.runtimeCodeHash]), [[NAMES_V4.nft, NAMES_V4.nftCodeHash]]);
  assert.notEqual(NAMES_V4.anchor, NAMES_V3.anchor);
  // The code it must have once placed: the Foundry runtime with this testCAW in its immutable.
  const artifacts = JSON.parse(readFileSync(new URL('../src/names-trial-artifacts.json', import.meta.url), 'utf8'));
  assert.equal(keccak256(expectedRuntime(artifacts.anchorV4, NAMES_V4.token)), NAMES_V4.anchorCodeHash);
  // The page asks for this mode and has the 預け箱.
  const html = readFileSync(new URL('../mainnet-names-v4.html', import.meta.url), 'utf8');
  assert.match(html, /data-mode="names-v4"/);
  for (const id of ['deposit-box', 'deposit-name', 'deposit-wallet', 'deposit-amount', 'deposit-btn', 'withdraw-btn', 'deposit-status']) assert.match(html, new RegExp('id="' + id + '"'));
});

test('amounts typed into the 預け箱, and the new refusals in plain words', () => {
  assert.equal(parseWholeCaw('100000'), 100_000n);
  assert.equal(parseWholeCaw(' 12,500 '), 12_500n);
  for (const bad of ['', '0', '-5', '1.5', 'abc', '1e9', '1234567890123456']) assert.throws(() => parseWholeCaw(bad), /整数/);
  for (const code of ['TIP_TOO_LOW', 'LOW_CAW_BALANCE', 'SEQUENCE_MISMATCH', 'BAD_PAYMENT', 'PAYMENT_MISMATCH']) {
    assert.doesNotMatch(validatorWords(code), /受け付けませんでした（/, code);
  }
  // Bound v2 skip reasons 13/14/15, in contract order, with plain words.
  assert.deepEqual(SKIP_REASONS.slice(13), ['VALIDATOR_MISMATCH', 'INVALID_TTL', 'NOT_YET_VALID', 'DELEGATE_NOT_ALLOWED', 'DELEGATE_DAILY_LIMIT']);
  for (const code of SKIP_REASONS.slice(13)) assert.doesNotMatch(validatorWords(code), /受け付けませんでした（/, code);
  assert.equal(ZERO.length, 66);
});
