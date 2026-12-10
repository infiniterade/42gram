// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Wallet, keccak256, toBeHex } from 'ethers';
import { anchorV3Interface, handedVerdict, itemOf, keptItem, skippedIn, validatorClient, validatorWords } from '../src/anchor-v3.mjs';
import { signMainnetEvent } from '../src/mainnet-trial-signature.mjs';
import { MODES, modeOf } from '../src/view-mode.mjs';
import { pendingMessage } from '../src/trial-writer.mjs';
import { NAMES_TRIAL, NAMES_V3 } from '../src/names-trial-contracts.mjs';

const ANCHOR = '0x2222222222222222222222222222222222222222';
const wallet = new Wallet('0x' + '01'.padStart(64, '0'));

async function signed() {
  return signMainnetEvent({ signer: wallet, nft: NAMES_TRIAL.nft, anchor: ANCHOR, kinds: ['post.create'], owner: wallet.address, token: 1n,
    ctx: { revision: 0n, sequence: 0n, previousEventDigest: '0x' + '00'.repeat(32) },
    block: { number: 5, hash: toBeHex(77, 32), timestamp: 1_000_000 },
    body: { kind: 'post.create', createdAt: 1_000_000, text: 'V3', media: [], replyTo: null }, nonce: new Uint8Array(32).fill(3) });
}

test('the kept item survives localStorage and encodes to the same call', async () => {
  const s = await signed();
  const kept = JSON.parse(JSON.stringify(keptItem(s)));
  const item = itemOf(kept);
  const direct = { auth: s.fields, signature: s.signature, envelope: s.bytes };
  assert.equal(anchorV3Interface.encodeFunctionData('publishEvents', [[item]]), anchorV3Interface.encodeFunctionData('publishEvents', [[direct]]));
  assert.equal(kept.envelope, s.bytes);
});

test('a receipt that skipped this event says why', async () => {
  const s = await signed();
  const skipped = anchorV3Interface.encodeEventLog(anchorV3Interface.getEvent('EventSkipped'), [0, s.commitment, 6]);
  assert.equal(skippedIn({ logs: [{ address: ANCHOR, ...skipped }] }, ANCHOR, s.commitment), 'NOT_OWNER');
  assert.equal(skippedIn({ logs: [{ address: ANCHOR, ...skipped }] }, ANCHOR, '0x' + 'ab'.repeat(32)), null);
  assert.equal(skippedIn({ logs: [{ address: NAMES_TRIAL.nft, ...skipped }] }, ANCHOR, s.commitment), null);
  const committed = anchorV3Interface.encodeEventLog(anchorV3Interface.getEvent('EventCommitted'), [NAMES_TRIAL.nft, 1n, 0n, s.commitment]);
  assert.equal(skippedIn({ logs: [{ address: ANCHOR, ...committed }] }, ANCHOR, s.commitment), null);
});

test('what a handed event means', () => {
  const v = (status, body = {}) => ({ reached: true, status: 200, body: { status, ...body } });
  const base = { chainTime: 100n, expiresAt: '200' };
  assert.equal(handedVerdict({ ...base, indexed: { admission: 'VALID_PENDING_FINALITY' }, validator: v('queued') }).verdict, 'recorded');
  assert.equal(handedVerdict({ ...base, validator: v('queued') }).verdict, 'wait');
  assert.equal(handedVerdict({ ...base, validator: v('sending') }).verdict, 'wait');
  assert.equal(handedVerdict({ ...base, validator: v('committed') }).verdict, 'wait');
  assert.deepEqual(handedVerdict({ ...base, validator: v('skipped', { reason: 'NOT_OWNER' }) }), { verdict: 'failed', reason: 'NOT_OWNER' });
  assert.deepEqual(handedVerdict({ ...base, validator: v('expired') }), { verdict: 'failed', reason: 'EXPIRED' });
  // Validator gone: wait until the deadline has passed on the chain, then it is certain.
  assert.equal(handedVerdict({ ...base, validator: { reached: false } }).verdict, 'unknown');
  assert.equal(handedVerdict({ ...base, validator: { reached: true, status: 404, body: { error: 'NOT_FOUND' } } }).verdict, 'unknown');
  assert.deepEqual(handedVerdict({ chainTime: 201n, expiresAt: '200', validator: { reached: false } }), { verdict: 'failed', reason: 'EXPIRED' });
  assert.deepEqual(handedVerdict({ chainTime: 201n, expiresAt: '200', validator: v('sending') }), { verdict: 'failed', reason: 'EXPIRED' });
  // …but what the chain already committed is never called failed.
  assert.equal(handedVerdict({ chainTime: 201n, expiresAt: '200', validator: v('committed') }).verdict, 'wait');
});

test('validator client: answers, refusals and no answer', async () => {
  const calls = [];
  const client = validatorClient('/validator-api', { fetcher: async (url, init) => {
    calls.push([url, init.method || 'GET']);
    if (url.endsWith('/v1/events')) return new Response(JSON.stringify({ error: 'NOT_OWNER' }), { status: 400 });
    if (url.endsWith('/withdraw')) return new Response(JSON.stringify({ ok: true }));
    if (url.includes('/v1/events/')) throw new TypeError('network');
    return new Response(JSON.stringify({ ok: true }));
  } });
  assert.deepEqual(await client.hand('0x00'), { reached: true, status: 400, body: { error: 'NOT_OWNER' } });
  assert.equal((await client.withdraw('0x' + '22'.repeat(32))).body.ok, true);
  assert.deepEqual(await client.status('0x' + '11'.repeat(32)), { reached: false });
  assert.equal((await client.health()).body.ok, true);
  assert.deepEqual(calls.map((c) => c[1]), ['POST', 'POST', 'GET', 'GET']);
  assert.equal(calls[1][0], '/validator-api/v1/events/0x' + '22'.repeat(32) + '/withdraw');
  // Why it waits, in plain words.
  const waiting = pendingMessage({ via: 'validator', verdict: 'wait', validatorState: 'queued', held: 'LOW_BALANCE' });
  assert.match(waiting.text, /42 が足りない/);
  assert.equal(waiting.waiting, true);
  // The ways out of 送信待ち are named: send it yourself, or stop it.
  assert.match(waiting.text, /「自分で送る」/);
  assert.match(waiting.text, /「送るのをやめる」/);
  const unknown = pendingMessage({ via: 'validator', verdict: 'unknown', reached: false });
  assert.match(unknown.text, /期限が過ぎれば、送られずに終わります/);
  assert.match(unknown.text, /「送るのをやめる」/);
  const cancelled = pendingMessage({ via: 'validator', verdict: 'cancelled' });
  assert.equal(cancelled.ok, true);
  assert.match(cancelled.text, /送るのをやめました/);
  assert.match(cancelled.text, /CAW も引かれません/);
  // 「送るのをやめる」 pressed after the validator had already sent it: said as it is, not as a failure.
  const sentFirst = pendingMessage({ via: 'validator', verdict: 'recorded', sentBeforeCancel: true,
    indexed: { admission: 'VALID_PENDING_FINALITY' } });
  assert.equal(sentFirst.ok, true);
  assert.equal(sentFirst.recorded, true);
  assert.match(sentFirst.text, /^この記録は、送り役（バリデーター）がすでに送っていました。/);
  assert.match(sentFirst.text, /チップが引かれています/);
  assert.match(sentFirst.text, /「削除」/);
  assert.doesNotMatch(sentFirst.text, /間に合/);
  const sentNotRead = pendingMessage({ via: 'validator', verdict: 'wait', validatorState: 'committed', sentBeforeCancel: true });
  assert.equal(sentNotRead.waiting, true);
  assert.match(sentNotRead.text, /すでに送っていました/);
  assert.match(sentNotRead.text, /「前の送信結果を確認」/);
  // Not a valid record at the Indexer: the plain message, not "recorded".
  const sentInvalid = pendingMessage({ via: 'validator', verdict: 'recorded', sentBeforeCancel: true, indexed: { admission: 'INVALID' } });
  assert.doesNotMatch(sentInvalid.text, /すでに送っていました/);
  assert.match(validatorWords('NOT_OWNER'), /持ち物ではありません/);
  assert.match(validatorWords('SOMETHING_NEW'), /SOMETHING_NEW/);
});

test('the V3 screen mode: same names, its own anchor, Indexer and pending record', () => {
  const v3 = MODES['names-v3'];
  assert.equal(modeOf('names-v3'), v3);
  assert.equal(modeOf('NAMES-V3'), MODES.local);
  assert.equal(v3.canWrite, true);
  assert.equal(v3.contracts, NAMES_V3);
  assert.equal(NAMES_V3.anchorVersion, 3);
  assert.equal(NAMES_V3.nft, NAMES_TRIAL.nft);
  // Placed on Infinite Drive (2026-11-13): the page, the Indexer profile and the build agree.
  const profile = JSON.parse(readFileSync(new URL('../../indexer/real-post-trial/names-v3-profile.json', import.meta.url), 'utf8'));
  const artifacts = JSON.parse(readFileSync(new URL('../src/names-trial-artifacts.json', import.meta.url), 'utf8'));
  assert.equal(profile.anchorVersion, 3);
  assert.equal(profile.anchorAddress, NAMES_V3.anchor);
  assert.equal(profile.anchorRuntimeCodeHash, NAMES_V3.anchorCodeHash);
  assert.equal(keccak256(artifacts.anchorV3.runtime), NAMES_V3.anchorCodeHash);
  assert.equal(BigInt(profile.chainId), NAMES_V3.chainId);
  assert.equal(profile.genesisBlockHash, NAMES_V3.genesis);
  assert.deepEqual(profile.collections.map((c) => [c.address, c.runtimeCodeHash]), [[NAMES_V3.nft, NAMES_V3.nftCodeHash]]);
  assert.notEqual(NAMES_V3.anchor, NAMES_TRIAL.anchor);
  assert.notEqual(v3.pendingKey, MODES['names-trial'].pendingKey);
  assert.equal(v3.mintPendingKey, MODES['names-trial'].mintPendingKey);
  assert.equal(v3.stateUrl, '/api/names-v3/idgram-state');
  assert.equal(v3.syncUrl, '/api/names-v3/sync');
  assert.equal(v3.chainUrl, '/api/names-v3/chain');
  assert.equal(v3.validatorUrl, '/validator-api');
});
