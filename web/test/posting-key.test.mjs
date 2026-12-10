// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import { PROFILE_KEY_BIT, coversProfile } from '../src/profile-schema.mjs';
import assert from 'node:assert/strict';
import { AbiCoder, Interface, Wallet, getAddress, getBytes } from 'ethers';
import {
  ACTION_BITS, BODY_BITS, CAP_CHOICES, DEFAULT_CAP, DEFAULT_CAP_CHOICE, MAX_CAP, NO_CAP, RECORD_CAW, isNoCap, DEFAULT_CHOICES, DEFAULT_DAYS, DEFAULT_SCOPE, MAX_DAYS, SCOPE_CHOICES,
  bitsOf, choicesOf, covers, delegationStatus, indexedStatus, keyIdOf, keysOfName, makeKey, openKeyStore, parsePermit,
  permitData, permitHash, permitProblem, readDelegation, revokeAllData, revokeData, scopeOf, signerOf
} from '../src/posting-key.mjs';
import { ACTION_OF_KIND } from '../src/caw-payments.mjs';
import { SKIP_REASONS, anchorV4BoundInterface, validatorWords } from '../src/anchor-v3.mjs';
import { createBody, EVENT_TYPES_V4_BOUND } from '../src/protocol.mjs';
import { signMainnetEvent } from '../src/mainnet-trial-signature.mjs';
import { verifyEnvelopeSeal } from '../../shared/bound-envelope.mjs';
import { DELEGATE_BODY_BITS, decodeSignedEnvelope, SKIP_REASONS as INDEXER_SKIP_REASONS } from '../../indexer/src/core.mjs';

const NFT = '0x2B8878725CC7906FADb40D315A97B68C4AF95040';
const ANCHOR = getAddress('0x6ae18c4ed1672c52d3c3140a4288dbc752c0bf4d');

test('scope: the same bits as the contract (0xBF) and the Indexer (8-11); edit and delete are not given by default', () => {
  assert.deepEqual({ ...BODY_BITS }, { ...DELEGATE_BODY_BITS });
  assert.equal(ACTION_BITS, 0xBF);
  // Every kind a page signs has bits, and a scope of all choices covers every one of them.
  const all = scopeOf(SCOPE_CHOICES.map((c) => c.id));
  for (const kind of Object.keys(ACTION_OF_KIND)) {
    assert.ok(bitsOf(kind) !== null, kind);
    assert.equal(covers(all, kind), true, kind);
  }
  assert.equal(bitsOf('profile.update'), null);
  assert.equal(covers(all, 'profile.update'), false);
  // The suggested scope: post, ❤, ReCAW, follow and 👎 with their withdrawals, and the profile,
  // pins and blocks at the photo server (bit 12, 2026-12-06); not edit, not delete.
  assert.deepEqual(DEFAULT_CHOICES, ['post', 'like', 'recaw', 'follow', 'bad', 'profile']);
  assert.equal(DEFAULT_SCOPE, 0b1_1100_1011_1111); // 0-5, 7 (OTHER), 10 (unrecaw), 11 (👎), 12 (profile)
  for (const kind of ['post.create', 'post.like', 'post.unlike', 'post.recaw', 'post.unrecaw', 'account.follow', 'account.unfollow', 'post.bad', 'post.unbad']) {
    assert.equal(covers(DEFAULT_SCOPE, kind), true, kind);
  }
  assert.equal(covers(DEFAULT_SCOPE, 'post.update'), false);
  assert.equal(covers(DEFAULT_SCOPE, 'post.delete'), false);
  assert.deepEqual(choicesOf(DEFAULT_SCOPE), DEFAULT_CHOICES);
  // Only posting: no OTHER at all.
  assert.equal(scopeOf(['post']), 1);
  assert.equal(covers(scopeOf(['post']), 'post.like'), false);
  // Only deleting: OTHER (7) and its kind (9), and nothing else inside OTHER.
  assert.equal(scopeOf(['delete']), (1 << 7) | (1 << 9));
  assert.equal(covers(scopeOf(['delete']), 'post.update'), false);
  // The contract takes bits 0-7 that are a subset of 0xBF and not empty (「プロフィール・固定・
  // ブロック」 is off the chain: it adds none, so it is given together with something on the chain).
  for (const choice of SCOPE_CHOICES.filter((c) => c.id !== 'profile')) {
    const actions = scopeOf([choice.id]) & 0xFF;
    assert.ok(actions && (actions & ~ACTION_BITS) === 0, choice.id);
  }
  assert.equal(DEFAULT_DAYS, 90);
  assert.equal(MAX_DAYS, 365);
  // 1 日 50 回ぶん (2026-12-06, the owner): a post is about 30,000 CAW with the sender's tip.
  assert.equal(DEFAULT_CAP, 1500000n);
});

test('permitProblem: setDelegate\'s own checks, before MetaMask is opened', () => {
  assert.equal(permitProblem({ days: 90, cap: 200000n, scope: DEFAULT_SCOPE }), null);
  assert.equal(permitProblem({ days: 365, cap: 1n, scope: 1 }), null);
  assert.match(permitProblem({ days: 0, cap: 1n, scope: 1 }), /期限/);
  assert.match(permitProblem({ days: 366, cap: 1n, scope: 1 }), /期限/);
  assert.match(permitProblem({ days: 1.5, cap: 1n, scope: 1 }), /期限/);
  assert.match(permitProblem({ days: 1, cap: 0n, scope: 1 }), /上限/);
  assert.match(permitProblem({ days: 1, cap: 5, scope: 1 }), /上限/);
  assert.match(permitProblem({ days: 1, cap: 1n, scope: 0 }), /任せるもの/);
  assert.match(permitProblem({ days: 1, cap: 1n, scope: 1 << 8 }), /任せるもの/); // only an Indexer bit
  assert.match(permitProblem({ days: 1, cap: 1n, scope: 1 << 6 }), /任せるもの/); // 6 is not an event
});

test('delegationStatus: none, moved or all taken back, expired, live with today\'s CAW', () => {
  const now = 1_800_000_000n, today = now / 86400n;
  const d = { transferRevision: 2n, expiresAt: now + 100n, dailyCap: 200000n, epoch: 1n, scope: DEFAULT_SCOPE, day: today, spent: 15500n };
  const at = { revision: 2n, epoch: 1n, now };
  assert.equal(delegationStatus(null, at).state, 'none');
  assert.equal(delegationStatus({ ...d, expiresAt: 0n }, at).state, 'none');
  assert.equal(delegationStatus(d, { ...at, revision: 3n }).state, 'old');
  // RC3 (review 2026-12-07 L-2): every key taken back, or this key taken back one by one: never again.
  assert.equal(delegationStatus(d, { ...at, epoch: 2n }).state, 'revoked');
  assert.equal(delegationStatus(null, { ...at, revoked: true }).state, 'revoked');
  assert.equal(delegationStatus({ ...d, expiresAt: 0n }, { ...at, revoked: true }).state, 'revoked');
  assert.equal(delegationStatus(d, { ...at, revision: 3n, epoch: 2n }).state, 'revoked');
  assert.equal(delegationStatus(d, { ...at, now: now + 101n }).state, 'expired');
  const live = delegationStatus(d, at);
  assert.equal(live.state, 'live');
  assert.equal(live.spentToday, 15500n);
  assert.equal(live.left, 184500n);
  // Another UTC day: today's count starts again.
  const next = delegationStatus({ ...d, expiresAt: now + 200000n }, { ...at, now: now + 86400n });
  assert.equal(next.spentToday, 0n);
  assert.equal(next.left, 200000n);
  // Over the cap (set lower after use): nothing left, never negative.
  assert.equal(delegationStatus({ ...d, dailyCap: 100n }, at).left, 0n);

  // The Indexer's view (snapshot.delegations): `current` stands for revision and epoch.
  const entry = { accountRef: 'r', key: '0x1', expiresAt: String(now + 100n), dailyCap: '200000', scope: DEFAULT_SCOPE, day: String(today), spent: '5000', current: true };
  assert.equal(indexedStatus(entry, now).left, 195000n);
  assert.equal(indexedStatus({ ...entry, current: false }, now).state, 'old');
  assert.equal(indexedStatus({ ...entry, day: null }, now).spentToday, 0n);
  assert.equal(indexedStatus(entry, now + 101n).state, 'expired');
  assert.equal(indexedStatus(null, now).state, 'none');
  const list = keysOfName({ delegations: [{ ...entry, setAt: [5, 0, 1] }, { ...entry, key: '0x2', setAt: [9, 0, 0] }, { ...entry, accountRef: 'x' }] }, 'r');
  assert.deepEqual(list.map((e) => e.key), ['0x2', '0x1']);
});

test('the permit link carries only the name\'s number and the key\'s address', () => {
  const key = Wallet.createRandom().address;
  const hash = permitHash({ tokenId: 42n, key: key.toLowerCase() });
  assert.equal(hash, '#/key/permit/42/' + key);
  assert.deepEqual(parsePermit(hash), { tokenId: '42', key });
  assert.equal(parsePermit('#/key/permit/42/0x123'), null);
  assert.equal(parsePermit('#/key/permit//' + key), null);
  assert.equal(parsePermit('#/key/permit/42/' + key + '/x'), null);
  assert.equal(parsePermit(null), null);
});

test('the transactions\' data: setDelegate, revokeDelegate, revokeAllDelegates', () => {
  const key = Wallet.createRandom().address;
  const { data, expiresAt } = permitData({ nft: NFT, tokenId: 7n, key, days: 90, cap: 200000n, scope: DEFAULT_SCOPE, now: 1_800_000_000n });
  assert.equal(expiresAt, 1_800_000_000n + 90n * 86400n);
  const call = anchorV4BoundInterface.parseTransaction({ data });
  assert.equal(call.name, 'setDelegate');
  assert.deepEqual([...call.args].map(String), [NFT, '7', key, String(expiresAt), '200000', String(DEFAULT_SCOPE)]);
  assert.equal(anchorV4BoundInterface.parseTransaction({ data: revokeData({ nft: NFT, tokenId: 7n, key }) }).name, 'revokeDelegate');
  const all = anchorV4BoundInterface.parseTransaction({ data: revokeAllData({ nft: NFT, tokenId: 7n }) });
  assert.equal(all.name, 'revokeAllDelegates');
  assert.equal(all.args[1], 7n);
});

test('readDelegation reads the key, the epoch, the name\'s revision and the time from the chain', async () => {
  const key = Wallet.createRandom().address, now = 1_800_000_000n;
  const coder = AbiCoder.defaultAbiCoder();
  const nftIface = new Interface(['function transferRevision(uint256) view returns (uint64)']);
  const seen = [];
  const reader = {
    async call({ to, data }) {
      const selector = data.slice(0, 10);
      seen.push([getAddress(to), selector]);
      if (selector === anchorV4BoundInterface.getFunction('delegationOf').selector) {
        const args = anchorV4BoundInterface.decodeFunctionData('delegationOf', data);
        assert.deepEqual([args[0], args[1], args[2]], [NFT, 7n, key]);
        return coder.encode(['uint64', 'uint64', 'uint64', 'uint32', 'uint32', 'uint64', 'uint64'], [1n, now + 50n, 200000n, 0, DEFAULT_SCOPE, now / 86400n, 10500n]);
      }
      if (selector === anchorV4BoundInterface.getFunction('delegateEpoch').selector) return coder.encode(['uint32'], [0]);
      if (selector === nftIface.getFunction('transferRevision').selector) return coder.encode(['uint64'], [1n]);
      if (selector === anchorV4BoundInterface.getFunction('keyRevoked').selector) {
        if (reader.oldAnchor) throw new Error('execution reverted');
        return coder.encode(['bool'], [reader.revoked]);
      }
      throw new Error('unexpected call');
    },
    getBlock: async () => ({ timestamp: Number(now) }),
    revoked: false
  };
  const read = await readDelegation({ reader, contracts: { nft: NFT, anchor: ANCHOR }, tokenId: 7n, key });
  assert.equal(read.state, 'live');
  assert.equal(read.left, 189500n);
  assert.equal(read.revision, 1n);
  assert.equal(read.revoked, false);
  assert.deepEqual(seen.map(([to]) => to).sort(), [ANCHOR, ANCHOR, ANCHOR, NFT].sort());
  // RC3: a key the holder revoked (keyRevoked) is 'revoked', whatever delegationOf says.
  reader.revoked = true;
  assert.equal((await readDelegation({ reader, contracts: { nft: NFT, anchor: ANCHOR }, tokenId: 7n, key })).state, 'revoked');
  // An anchor before RC3 has no keyRevoked: the read still works, as before.
  reader.oldAnchor = true;
  const old = await readDelegation({ reader, contracts: { nft: NFT, anchor: ANCHOR }, tokenId: 7n, key });
  assert.equal(old.state, 'live');
  assert.equal(old.revoked, false);
});

test('the key store: one key per name and anchor; kept keys sign as their address', async () => {
  const store = openKeyStore({ indexedDB: null });
  assert.equal(store.lasting, false);
  const place = { chainId: 421018, anchor: ANCHOR, nft: NFT, tokenId: 5n };
  const record = makeKey(place, 1000);
  assert.equal(record.id, keyIdOf(place));
  assert.equal(record.id, '421018:' + ANCHOR.toLowerCase() + ':' + NFT.toLowerCase() + ':5');
  assert.equal(record.tokenId, '5');
  await store.put(record);
  assert.equal((await store.get(record.id)).address, record.address);
  assert.equal((await store.all()).length, 1);
  assert.equal(signerOf(record).address, record.address);
  assert.throws(() => signerOf({ ...record, address: Wallet.createRandom().address }), /読み取れません/);
  await store.remove(record.id);
  assert.equal(await store.get(record.id), null);
});

test('a record signed by a posting key: the holder is the owner, the key signs and seals; the Indexer reads the key as its signer', async () => {
  const holder = Wallet.createRandom(), key = Wallet.createRandom();
  const ctx = { revision: 1n, sequence: 3n, previousEventDigest: '0x' + '11'.repeat(32) };
  const block = { number: 4_500_000, timestamp: 1_800_000_000, hash: '0x' + '44'.repeat(32) };
  const body = createBody('post.create', { text: 'from a phone', createdAt: block.timestamp });
  const payment = { action: 0, receiverContract: '0x' + '00'.repeat(20), receiverTokenId: 0n, tip: 10500n };
  const base = { signer: key, nft: NFT, anchor: ANCHOR, kinds: ['post.create'], owner: holder.address, token: 5n, ctx, block, body,
    nonce: new Uint8Array(32).fill(3), payment, anchorFormat: 'bound-v3', validatorName: { contract: NFT, tokenId: 9n } };
  const signed = await signMainnetEvent({ ...base, signerAddress: key.address });
  assert.equal(signed.fields.owner, holder.address);
  assert.equal(verifyEnvelopeSeal(signed.fields, getBytes(signed.bytes), signed.envelopeSeal, ANCHOR, EVENT_TYPES_V4_BOUND, key.address), true);
  assert.equal(verifyEnvelopeSeal(signed.fields, getBytes(signed.bytes), signed.envelopeSeal, ANCHOR, EVENT_TYPES_V4_BOUND), false);
  const context = { chainId: 421018, nftContract: NFT, tokenId: 5n, anchorAddress: ANCHOR, anchorVersion: 4 };
  assert.equal(decodeSignedEnvelope(getBytes(signed.bytes), { ...context, allowDelegates: true }).signer, key.address);
  assert.throws(() => decodeSignedEnvelope(getBytes(signed.bytes), context), /INVALID_SIGNATURE/);
  // The key must be the one named; a bound-v1 page never signs with a key.
  await assert.rejects(signMainnetEvent({ ...base, signerAddress: Wallet.createRandom().address }), /SIGNER_MISMATCH/);
  await assert.rejects(signMainnetEvent({ ...base, signerAddress: key.address, anchorFormat: 'bound-v1' }), /NO_POSTING_KEYS/);
  // Without signerAddress, a key's signature is not the owner's.
  await assert.rejects(signMainnetEvent(base), /SIGNER_MISMATCH/);
});

test('skip reasons 16 and 17 have words, as the validator names them', () => {
  assert.equal(SKIP_REASONS[16], 'DELEGATE_NOT_ALLOWED');
  assert.equal(SKIP_REASONS[17], 'DELEGATE_DAILY_LIMIT');
  // The same numbers as the contract's (the Indexer's names start with SKIP_).
  assert.ok(INDEXER_SKIP_REASONS[16] && INDEXER_SKIP_REASONS[17] && !INDEXER_SKIP_REASONS[18]);
  for (const code of ['DELEGATE_NOT_ALLOWED', 'DELEGATE_DAILY_LIMIT', 'DELEGATE_UNKNOWN', 'DELEGATE_NOT_LIVE', 'DELEGATE_SCOPE', 'DELEGATE_LIMIT']) {
    assert.doesNotMatch(validatorWords(code), /受け付けませんでした/, code);
  }
});

test('the key page offers 「このブラウザーの MetaMask で許可する」 when this browser has a wallet (2026-12-06)', async () => {
  const { readFileSync } = await import('node:fs');
  const view = readFileSync(new URL('../src/posting-key-view.mjs', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../src/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /walletHere: \(\) => Boolean\(window\.ethereum\),/);
  assert.match(view, /const here = Boolean\(adapter\.walletHere\?\.\(\)\);/);
  assert.match(view, /const go = el\('a', 'post-button', T\('このブラウザーの MetaMask で許可する'\)\);\n      go\.href = url;/);
  // with it, the copy button steps back to an outline one, and the steps start with this way
  assert.match(view, /button\(here \? 'outline-chip' : 'post-button', T\('許可のリンクをコピー'\)/);
  assert.match(view, /\.\.\.\(here \? \[T\('このブラウザーに持ち主の MetaMask があるとき/);
});

test('the daily cap is chosen by records a day: 10, 50 (suggested) or none, or a number (2026-12-06, the owner)', () => {
  assert.equal(RECORD_CAW, 30000n);
  assert.deepEqual(CAP_CHOICES.map((c) => [c.id, c.cap]), [['day10', 300000n], ['day50', 1500000n], ['none', MAX_CAP], ['custom', null]]);
  assert.equal(DEFAULT_CAP_CHOICE, 'day50');
  assert.equal(CAP_CHOICES.find((c) => c.id === DEFAULT_CAP_CHOICE).cap, DEFAULT_CAP);
  // 上限なし: the largest cap the contract keeps (a uint64; it refuses 0), so setDelegate takes it.
  assert.equal(NO_CAP, 2n ** 64n - 1n);
  assert.equal(permitProblem({ days: 90, cap: NO_CAP, scope: DEFAULT_SCOPE }), null);
  assert.match(permitProblem({ days: 90, cap: NO_CAP + 1n, scope: DEFAULT_SCOPE }), /上限/);
  assert.equal(isNoCap(NO_CAP), true);
  assert.equal(isNoCap(String(NO_CAP)), true);
  assert.equal(isNoCap(DEFAULT_CAP), false);
  assert.equal(isNoCap('x'), false);
  const { data } = permitData({ nft: NFT, tokenId: 7n, key: '0x' + '11'.repeat(20), days: 90, cap: NO_CAP, scope: DEFAULT_SCOPE, now: 1_800_000_000n });
  assert.ok(data.toLowerCase().includes('ffffffffffffffff'));
});

test('「プロフィール・固定・ブロック」: bit 12, never read by the contract, given by default (2026-12-06)', () => {
  assert.equal(PROFILE_KEY_BIT, 12);
  assert.equal(coversProfile(DEFAULT_SCOPE), true);
  assert.equal(coversProfile(4031), false); // a key permitted before: everything on the chain, not the profile
  assert.deepEqual(choicesOf(scopeOf(['post', 'profile'])), ['post', 'profile']);
  assert.equal(scopeOf(['profile']) & 0xFF, 0);
  // The contract needs something on the chain too.
  assert.match(permitProblem({ days: 90, cap: DEFAULT_CAP, scope: scopeOf(['profile']) }), /1 つ以上/);
  assert.equal(permitProblem({ days: 90, cap: DEFAULT_CAP, scope: DEFAULT_SCOPE }), null);
});
