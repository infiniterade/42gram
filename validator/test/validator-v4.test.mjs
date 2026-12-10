// SPDX-License-Identifier: AGPL-3.0-or-later
// The validator with Anchor V4: tips, CAW balances and batch simulation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { encode } from '@ipld/dag-cbor';
import { Wallet, getBytes, hexlify, keccak256, parseEther, toBeHex, zeroPadValue } from 'ethers';
import { EIP712_TYPES_V4, priceOf } from '../../indexer/src/core.mjs';
import { createValidator, accountKey, minTipCaw, storedItem } from '../src/validator.mjs';
import { sizeTipCaw } from '../../shared/tip-size.mjs';
import { readConfig } from '../src/http.mjs';
import { nodeSqlite, sqlStore } from '../src/sql-store.mjs';

const chainId = 31337;
const nft = '0x1111111111111111111111111111111111111111';
const anchor = '0x2222222222222222222222222222222222222222';
const ZERO = '0x' + '00'.repeat(32);
const ZERO_ADDRESS = '0x' + '00'.repeat(20);
const alice = new Wallet('0x' + '01'.padStart(64, '0'));
const bob = new Wallet('0x' + '02'.padStart(64, '0'));
const T0 = 1_800_000_000;
const VALIDATOR_NAME = { contract: nft, tokenId: 900n };
const FLOOR = 10_500n; // 0.0005 42 at 21,000,000 CAW per 42
const b32 = (n) => getBytes(zeroPadValue(toBeHex(n), 32));

async function sign({ wallet = alice, tokenId = 1n, sequence = 0, previous = ZERO, nonce = sequence + 1,
  text = 'hello', kind = 'post.create', action = 0, receiver = null, tip = FLOOR, expiresAt = T0 + 3600,
  validatorContract = nft, validatorTokenId = VALIDATOR_NAME.tokenId, issuedAt = T0 } = {}) {
  const body = kind === 'post.create'
    ? { kind, createdAt: T0, text, media: [], replyTo: null }
    : { kind, createdAt: T0, target: getBytes(toBeHex(77, 32)) };
  const receiverContract = receiver === null ? ZERO_ADDRESS : nft;
  const receiverTokenId = receiver ?? 0n;
  // Bound v2: EIP-712 domain version '3'; auth gains the signed validator
  // name and issuedAt after the tip (EIP712_TYPES_V4 from the indexer).
  const auth = {
    chainId, nftContract: nft, tokenId, transferRevision: 0, ownershipBlock: 1, ownershipBlockHash: toBeHex(7, 32),
    owner: wallet.address, sequence, previousEventDigest: previous, nonce: toBeHex(nonce, 32), expiresAt,
    bodyDigest: keccak256(encode(body)), action, receiverContract, receiverTokenId, tip,
    validatorContract, validatorTokenId, issuedAt
  };
  const signature = await wallet.signTypedData(
    { name: 'CAWDBProtocol', version: '3', chainId, verifyingContract: anchor }, EIP712_TYPES_V4, auth);
  const envelope = hexlify(encode({
    v: 2, body, sig: getBytes(signature),
    auth: {
      chainId, nftContract: getBytes(nft), tokenId: b32(tokenId), transferRevision: 0, ownershipBlock: 1,
      ownershipBlockHash: getBytes(toBeHex(7, 32)), owner: getBytes(wallet.address), sequence,
      previousEventDigest: getBytes(previous), nonce: getBytes(auth.nonce), expiresAt, bodyDigest: getBytes(auth.bodyDigest),
      action, receiverContract: getBytes(receiverContract), receiverTokenId: b32(receiverTokenId), tip,
      validatorContract: getBytes(validatorContract), validatorTokenId: b32(validatorTokenId), issuedAt
    }
  }));
  return { envelope, commitment: keccak256(envelope) };
}

/** A small in-memory CAWDBPAnchorV4: order, payment and CAW balances (whole CAW, no spreading). */
function fakeChain(clock) {
  const s = {
    block: 100, nonce: 0, balance: parseEther('10'), owners: new Map([[1n, alice.address], [2n, bob.address]]),
    caw: new Map([[1n, 0n], [2n, 0n]]), next: new Map(), last: new Map(),
    pending: [], receipts: new Map(), commits: new Map(), sent: [], simulated: 0,
    gasByEnvelope: new Map(), // test override: envelope hex → gas for estimateBatch
    forceReason: new Map() // test override: envelope hex → skip reason for simulate/mine
  };
  const run = (state, items) => items.map((item) => {
    const a = item.auth;
    if (s.forceReason.has(item.envelope)) return s.forceReason.get(item.envelope);
    if (BigInt(a.expiresAt) < BigInt(clock.t)) return 3;
    // Bound v2 window checks, in the contract's order (validator last).
    if (a.issuedAt !== undefined && BigInt(a.issuedAt) > BigInt(clock.t)) return 15; // SKIP_NOT_YET_VALID
    if (a.issuedAt !== undefined && (BigInt(a.expiresAt) < BigInt(a.issuedAt) || BigInt(a.expiresAt) - BigInt(a.issuedAt) > 604800n)) return 14; // SKIP_TTL
    if (s.owners.get(BigInt(a.tokenId)) !== a.owner) return 6;
    const key = accountKey(a.nftContract, a.tokenId);
    if (BigInt(a.sequence) !== (state.next.get(key) || 0n) || a.previousEventDigest !== (state.last.get(key) || ZERO)) return 8;
    const price = priceOf(a.action, a.tip);
    if (!price) return 9;
    const need = price.cost + price.toValidator;
    if ((state.caw.get(BigInt(a.tokenId)) || 0n) < need) return 10;
    if (a.validatorContract !== undefined &&
        (String(a.validatorContract).toLowerCase() !== VALIDATOR_NAME.contract.toLowerCase() || BigInt(a.validatorTokenId) !== VALIDATOR_NAME.tokenId)) return 13; // SKIP_VALIDATOR
    state.caw.set(BigInt(a.tokenId), state.caw.get(BigInt(a.tokenId)) - need);
    state.next.set(key, (state.next.get(key) || 0n) + 1n);
    state.last.set(key, keccak256(item.envelope));
    return 0;
  });
  const copy = () => ({ caw: new Map(s.caw), next: new Map(s.next), last: new Map(s.last) });
  return {
    s, address: '0x00000000000000000000000000000000000000Aa',
    blockNumber: async () => s.block,
    checkEvent: async () => { throw new Error('V4 simulates instead'); },
    // As the contract: an empty batch is refused (EmptyBatch), even in a simulation.
    async simulate(items) { s.simulated++; if (!items.length) throw new Error('EmptyBatch'); return run(copy(), items); },
    balance: async () => s.balance,
    confirmedNonce: async () => s.nonce,
    async estimateBatch(items) {
      // Mocked eth_estimateGas (the way existing tests mock chain calls):
      // 60,000 gas per event unless a test overrides one envelope's gas.
      const gasLimit = items.reduce((sum, item) => sum + (s.gasByEnvelope.get(item.envelope) ?? 60000n), 0n);
      const gasPrice = 5_000_000_000n;
      return { gasLimit, gasPrice, costWei: gasLimit * gasPrice };
    },
    async sendBatch(items, { nonce }) {
      const hash = toBeHex(5000 + s.sent.length, 32);
      s.sent.push({ hash, items, nonce });
      s.pending.push({ hash, items, nonce });
      return { txHash: hash };
    },
    async receipt(hash) { return s.receipts.get(hash) || null; },
    async findCommitted(rows) {
      return new Map(rows.filter((r) => s.commits.has(r.commitment)).map((r) => [r.commitment, s.commits.get(r.commitment)]));
    },
    mine() {
      const tx = s.pending.find((p) => p.nonce === s.nonce);
      s.pending = [];
      if (!tx) return;
      s.nonce++; s.block++;
      const state = { caw: s.caw, next: s.next, last: s.last };
      const outcomes = tx.items.map((item) => {
        const key = accountKey(item.auth.nftContract, item.auth.tokenId);
        const index = s.next.get(key) || 0n;
        const [reason] = run(state, [item]);
        if (reason) return { kind: 'skipped', reason };
        s.commits.set(keccak256(item.envelope), { txHash: tx.hash, commitIndex: index });
        return { kind: 'committed', commitIndex: index };
      });
      s.receipts.set(tx.hash, { hash: tx.hash, status: 1, blockNumber: s.block, outcomes,
        gasUsed: 50000n * BigInt(tx.items.length), effectiveGasPrice: 5_000_000_000n });
    }
  };
}

function setup(overrides = {}, { onWait = null } = {}) {
  const clock = { t: T0 };
  const waits = [];
  const chain = fakeChain(clock);
  const store = sqlStore(nodeSqlite(new DatabaseSync(':memory:')));
  let n = 0;
  const validator = createValidator({
    config: {
      chainId, anchorAddress: anchor, collections: [nft], dailyLimitWei: parseEther('1'),
      anchorVersion: 4, validatorName: VALIDATOR_NAME, minTipWei: parseEther('0.0005'), cawPer42: 21_000_000n,
      ...overrides
    },
    store, chain, now: () => clock.t, id: () => 'id' + (++n),
    wait: async (ms) => { waits.push(ms); if (onWait) onWait(chain, clock); }
  });
  return { validator, chain, clock, store, waits };
}
const code = (c) => (error) => error.code === c;

test('the tip floor is set in 42 and paid in CAW', async () => {
  assert.equal(minTipCaw(parseEther('0.0005'), 21_000_000n), FLOOR);
  assert.equal(minTipCaw(1n, 3n), 1n, 'rounded up, never below');
  const { validator, chain } = setup();
  chain.s.caw.set(1n, 100_000n);
  const health = await validator.health();
  assert.equal(health.anchorVersion, 4);
  assert.equal(health.minTipCaw, String(FLOOR));
  assert.deepEqual(health.validatorName, { contract: nft, tokenId: '900' });

  await assert.rejects(validator.accept({ envelope: (await sign({ tip: FLOOR - 1n })).envelope }),
    (error) => error.code === 'TIP_TOO_LOW' && error.extra.minTipCaw === String(FLOOR));
  // OTHER without a tip pays the validator 1,000 CAW: below this floor too.
  await assert.rejects(validator.accept({ envelope: (await sign({ kind: 'post.delete', action: 7, tip: 0n })).envelope }), code('TIP_TOO_LOW'));
  await assert.rejects(validator.accept({ envelope: (await sign({ action: 6 })).envelope }), code('BAD_PAYMENT'));
  const ok = await validator.accept({ envelope: (await sign()).envelope });
  assert.equal(ok.event.status, 'queued');
});

test('a Deposit that reaches the node a moment late: the low balance is read once more before refusing', async () => {
  const { validator, waits } = setup({}, { onWait: (chain) => chain.s.caw.set(1n, 100_000n) });
  // The name looks empty on the first read (the Deposit is in a block this node has not seen yet).
  const post = await sign();
  assert.equal((await validator.accept({ envelope: post.envelope })).event.status, 'queued');
  assert.equal(waits.length, 1, 'waited once, then read again');
  // Still too little after the wait: refused, after one wait only.
  const { validator: v2, chain: c2, waits: w2 } = setup();
  c2.s.caw.set(1n, 1_000n);
  await assert.rejects(v2.accept({ envelope: (await sign()).envelope }), code('LOW_CAW_BALANCE'));
  assert.equal(w2.length, 1);
});

test('accepting asks the contract together with the waiting events of the name', async () => {
  const { validator, chain } = setup();
  chain.s.caw.set(1n, 20_000n); // one post with its tip is 15,500
  const first = await sign();
  await validator.accept({ envelope: first.envelope });
  const second = await sign({ sequence: 1, previous: first.commitment, nonce: 2, text: 'second' });
  await assert.rejects(validator.accept({ envelope: second.envelope }), code('LOW_CAW_BALANCE'));
  chain.s.caw.set(1n, 31_000n);
  assert.equal((await validator.accept({ envelope: second.envelope })).event.status, 'queued');
  // Out of order for the contract (not chained to anything anchored or waiting).
  const stranger = await sign({ wallet: bob, tokenId: 2n, sequence: 3, nonce: 9 });
  chain.s.caw.set(2n, 100_000n);
  await assert.rejects(validator.accept({ envelope: stranger.envelope }), code('SEQUENCE_MISMATCH'));
});

test('sent items carry the signed payment; the batch is anchored', async () => {
  const { validator, chain } = setup();
  chain.s.caw.set(1n, 100_000n);
  const like = await sign({ kind: 'post.like', action: 1, receiver: 2n, tip: 20_000n });
  await validator.accept({ envelope: like.envelope });
  const sent = await validator.flush();
  assert.equal(sent.state, 'SENT');
  const item = chain.s.sent[0].items[0];
  assert.equal(item.auth.action, 1n);
  assert.equal(item.auth.receiverTokenId, 2n);
  assert.equal(item.auth.tip, 20_000n);
  assert.equal(item.auth.receiverContract.toLowerCase(), nft);
  // Bound v2: the signed validator name and issuedAt are carried into the item.
  assert.equal(item.auth.validatorContract.toLowerCase(), nft);
  assert.equal(item.auth.validatorTokenId, 900n);
  assert.equal(item.auth.issuedAt, BigInt(T0));
  chain.mine();
  await validator.flush();
  assert.equal((await validator.status(like.commitment)).status, 'committed');
  assert.equal(chain.s.caw.get(1n), 100_000n - 2_000n - 20_000n);
});

test('what the contract would skip is handed back before any gas is paid', async () => {
  const { validator, chain } = setup();
  chain.s.caw.set(1n, 40_000n);
  const first = await sign();
  const second = await sign({ sequence: 1, previous: first.commitment, nonce: 2, text: 'second' });
  await validator.accept({ envelope: first.envelope });
  await validator.accept({ envelope: second.envelope });
  // Meanwhile the owner took CAW out: now only one post fits.
  chain.s.caw.set(1n, 16_000n);
  const sent = await validator.flush();
  assert.equal(sent.state, 'SENT');
  assert.equal(sent.count, 1);
  assert.equal((await validator.status(second.commitment)).status, 'rejected');
  assert.equal((await validator.status(second.commitment)).reason, 'LOW_CAW_BALANCE');

  // Nothing left that the contract takes: nothing is sent at all.
  chain.mine();
  await validator.flush();
  chain.s.caw.set(2n, 0n);
  const broke = await sign({ wallet: bob, tokenId: 2n });
  chain.s.caw.set(2n, 20_000n);
  await validator.accept({ envelope: broke.envelope });
  chain.s.caw.set(2n, 0n);
  const before = chain.s.sent.length;
  assert.equal((await validator.flush()).state, 'IDLE');
  assert.equal(chain.s.sent.length, before);
  assert.equal((await validator.status(broke.commitment)).reason, 'LOW_CAW_BALANCE');
});

test('a later event waits while its earlier one is sent by the owner (「自分で送る」)', async () => {
  const { validator, chain } = setup();
  chain.s.caw.set(1n, 100_000n);
  const first = await sign();
  const second = await sign({ sequence: 1, previous: first.commitment, nonce: 2, text: 'second' });
  await validator.accept({ envelope: first.envelope });
  await validator.accept({ envelope: second.envelope });
  await validator.withdraw(first.commitment);
  // The owner has not sent the first one yet: the second is not taken, and not handed back.
  assert.equal((await validator.flush()).state, 'IDLE');
  assert.equal((await validator.status(second.commitment)).status, 'queued');
  // Once the owner's transaction is in, the second goes.
  chain.s.next.set(accountKey(nft, 1n), 1n);
  chain.s.last.set(accountKey(nft, 1n), first.commitment);
  const sent = await validator.flush();
  assert.equal(sent.state, 'SENT');
  assert.equal(chain.s.sent.at(-1).items[0].envelope, second.envelope);
});

test('settings for V4: the validator name, the tip in 42 and the rate', () => {
  const env = {
    CHAIN_ID: '421018', ANCHOR_ADDRESS: anchor, COLLECTIONS: nft, DAILY_LIMIT_42: '0.1', ANCHOR_VERSION: '4'
  };
  assert.throws(() => readConfig(env, parseEther), /VALIDATOR_TOKEN_ID/);
  assert.throws(() => readConfig({ ...env, VALIDATOR_TOKEN_ID: '900' }, parseEther), /MIN_TIP_42/);
  assert.throws(() => readConfig({ ...env, VALIDATOR_TOKEN_ID: '900', MIN_TIP_42: '0.0005' }, parseEther), /CAW_PER_42/);
  const { config } = readConfig({ ...env, VALIDATOR_TOKEN_ID: '900', MIN_TIP_42: '0.0005', CAW_PER_42: '21000000' }, parseEther);
  assert.equal(config.anchorVersion, 4);
  assert.deepEqual(config.validatorName, { contract: nft, tokenId: 900n });
  assert.equal(config.minTipWei, parseEther('0.0005'));
  assert.equal(config.cawPer42, 21_000_000n);
  assert.equal(readConfig({ ...env, ANCHOR_VERSION: undefined }, parseEther).config.anchorVersion, 3);
  assert.throws(() => readConfig({ ...env, ANCHOR_VERSION: '5' }, parseEther), /ANCHOR_VERSION/);
});

// ---- Bound v2: signed-validator filtering/grouping -------------------------

test('v2 grouping/filtering: an event signed for another validator is dropped at accept, not an error, never queued', async () => {
  const { validator, chain } = setup();
  chain.s.caw.set(1n, 100_000n);
  const foreign = await sign({ validatorTokenId: 901n });
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  let result;
  try { result = await validator.accept({ envelope: foreign.envelope }); } finally { console.log = originalLog; }
  assert.equal(result.created, false);
  assert.equal(result.dropped, true);
  assert.equal(result.reason, 'SKIP_VALIDATOR');
  assert.equal(result.event.status, 'dropped');
  assert.ok(logs.some((line) => line.includes('signed for validator') && line.includes('901')), 'a clear log line names the other validator');
  assert.equal((await validator.health()).waiting, 0, 'nothing was queued');
  await assert.rejects(validator.status(foreign.commitment), code('NOT_FOUND'));
  assert.equal((await validator.flush()).state, 'IDLE');
  assert.equal(chain.s.sent.length, 0, 'nothing was submitted');
  // This validator's own-name event is queued and sent as usual.
  const own = await sign({ text: 'own' });
  assert.equal((await validator.accept({ envelope: own.envelope })).event.status, 'queued');
  assert.equal((await validator.flush()).state, 'SENT');
  assert.equal(chain.s.sent[0].items[0].auth.validatorTokenId, 900n);
});

test('v2 grouping/filtering: a stored event for another validator is left queued by pick, never submitted, not an error', async () => {
  const { validator, chain, store } = setup();
  chain.s.caw.set(1n, 100_000n);
  await store.init();
  // Seed the queue directly (e.g. queued before the v2 filter existed): the
  // stored item is signed for validator token 901, not this validator (900).
  const own = await sign();
  const foreignItem = {
    auth: {
      chainId: BigInt(chainId), nftContract: nft, tokenId: 1n, transferRevision: 0n, ownershipBlock: 1n,
      ownershipBlockHash: toBeHex(7, 32), owner: alice.address, sequence: 0n, previousEventDigest: ZERO,
      nonce: toBeHex(99, 32), expiresAt: BigInt(T0 + 3600), bodyDigest: toBeHex(8, 32),
      action: 0n, receiverContract: ZERO_ADDRESS, receiverTokenId: 0n, tip: FLOOR,
      validatorContract: nft, validatorTokenId: 901n, issuedAt: BigInt(T0)
    },
    signature: '0x' + '11'.repeat(65), envelope: own.envelope
  };
  const commitment = '0x' + 'ab'.repeat(32);
  assert.equal(await store.insertEvent({
    commitment, account: accountKey(nft, 1n), envelope: own.envelope, item: storedItem(foreignItem),
    sequence: 0, previous: ZERO, expires_at: T0 + 3600, received_at: T0, received_block: 100
  }), true);
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  let flushed;
  try { flushed = await validator.flush(); } finally { console.log = originalLog; }
  assert.equal(flushed.state, 'IDLE');
  assert.equal(chain.s.sent.length, 0);
  assert.ok(logs.some((line) => line.includes('leaving event') && line.includes('901')));
  const row = await validator.status(commitment);
  assert.equal(row.status, 'queued', 'left eligible, not rejected/failed/skipped');
  assert.equal(row.reason, null);
});

// ---- Bound v2: skip reasons 13 / 14 / 15 ----------------------------------

test('v2 reason 15 at accept: never queued (the contract says 15 before it checks the owner); a window starting within a minute is read once more', async () => {
  // Audit 2026-12-09: bob holds nothing, yet signs for alice's name #1 with a window that starts later.
  // The contract answers 15 before NOT_OWNER, so queuing on 15 let anyone block #1's real posts here.
  const { validator, chain, waits } = setup();
  chain.s.caw.set(1n, 100_000n);
  const stranger = await sign({ wallet: bob, tokenId: 1n, issuedAt: T0 + 30 * 86400, expiresAt: T0 + 30 * 86400 + 3600 });
  await assert.rejects(validator.accept({ envelope: stranger.envelope }), code('SKIP_NOT_YET_VALID'));
  const later = await sign({ issuedAt: T0 + 600, expiresAt: T0 + 600 + 3600 });
  await assert.rejects(validator.accept({ envelope: later.envelope }), code('SKIP_NOT_YET_VALID'));
  assert.deepEqual(waits, [], 'a far-off start is refused at once (no waiting on it)');
  assert.equal((await validator.health()).waiting, 0);
  // alice's own post still goes in: nothing was left in line for #1.
  const real = await sign();
  assert.equal((await validator.accept({ envelope: real.envelope })).event.status, 'queued');
  // A window a few seconds ahead (this node a block behind the page's): read again after a short wait.
  const near = setup({}, { onWait: (_, clock) => { clock.t += 5; } });
  near.chain.s.caw.set(1n, 100_000n);
  const soon = await sign({ issuedAt: T0 + 3, expiresAt: T0 + 3 + 3600 });
  assert.equal((await near.validator.accept({ envelope: soon.envelope })).event.status, 'queued');
  assert.equal(near.waits.length, 1);
  // Still not started after that one wait: refused, not queued.
  const stuck = setup();
  stuck.chain.s.caw.set(1n, 100_000n);
  const notYet = await sign({ issuedAt: T0 + 30, expiresAt: T0 + 30 + 3600 });
  await assert.rejects(stuck.validator.accept({ envelope: notYet.envelope }), code('SKIP_NOT_YET_VALID'));
  assert.equal(stuck.waits.length, 1);
  assert.equal((await stuck.validator.health()).waiting, 0);
});

test('v2 reason 15 at flush (a node behind): held without an error, sent once its window starts', async () => {
  const { validator, chain, clock } = setup();
  chain.s.caw.set(1n, 100_000n);
  const ev = await sign();
  await validator.accept({ envelope: ev.envelope });
  chain.s.forceReason.set(ev.envelope, 15); // the node read at send time says the window has not started
  assert.equal((await validator.flush()).state, 'IDLE', 'nothing to send, and no empty simulation');
  assert.equal(chain.s.sent.length, 0);
  const held = await validator.status(ev.commitment);
  assert.equal(held.status, 'queued', 'kept eligible, not dropped');
  chain.s.forceReason.delete(ev.envelope);
  clock.t += 5;
  assert.equal((await validator.flush()).state, 'SENT');
  chain.mine();
  await validator.flush();
  assert.equal((await validator.status(ev.commitment)).status, 'committed');
});

test('v2 reason 14 (TTL): an over-long signed window is refused at accept with SKIP_TTL', async () => {
  const { validator, chain } = setup();
  chain.s.caw.set(1n, 100_000n);
  const tooLong = await sign({ issuedAt: T0, expiresAt: T0 + 8 * 86400 }); // > MAX_EVENT_TTL (7 days)
  await assert.rejects(validator.accept({ envelope: tooLong.envelope }), code('SKIP_TTL'));
  assert.equal((await validator.health()).waiting, 0);
});

test('v2 reason 14 at flush: permanently dropped as rejected/SKIP_TTL, never sent', async () => {
  const { validator, chain } = setup();
  chain.s.caw.set(1n, 100_000n);
  const ev = await sign();
  await validator.accept({ envelope: ev.envelope });
  chain.s.forceReason.set(ev.envelope, 14); // the contract now reports SKIP_TTL for it
  assert.equal((await validator.flush()).state, 'IDLE');
  assert.equal(chain.s.sent.length, 0);
  const row = await validator.status(ev.commitment);
  assert.equal(row.status, 'rejected');
  assert.equal(row.reason, 'SKIP_TTL');
});

test('v2 reasons 13/15 in a mined receipt: 13 is skipped (not an error), 15 goes back in line', async () => {
  const { validator, chain } = setup();
  chain.s.caw.set(1n, 100_000n);
  chain.s.caw.set(2n, 100_000n);
  const a = await sign();
  const b = await sign({ wallet: bob, tokenId: 2n, text: 'bob' });
  await validator.accept({ envelope: a.envelope });
  await validator.accept({ envelope: b.envelope });
  assert.equal((await validator.flush()).state, 'SENT');
  // By mining time the contract reports 13 for a (another validator's) and
  // 15 for b (window not started): neither is a failure.
  chain.s.forceReason.set(a.envelope, 13);
  chain.s.forceReason.set(b.envelope, 15);
  chain.mine();
  await validator.flush();
  const ra = await validator.status(a.commitment);
  assert.equal(ra.status, 'skipped');
  assert.equal(ra.reason, 'SKIP_VALIDATOR');
  const rb = await validator.status(b.commitment);
  assert.equal(rb.status, 'queued', 'not yet valid stays eligible for a later batch');
  assert.equal(rb.reason, 'SKIP_NOT_YET_VALID');
  // And b really is delivered by a later batch once the reason clears.
  chain.s.forceReason.delete(b.envelope);
  assert.equal((await validator.flush()).state, 'SENT');
  chain.mine();
  await validator.flush();
  assert.equal((await validator.status(b.commitment)).status, 'committed');
});

// ---- Gas-estimated batch splitting -----------------------------------------

test('gas splitting: the batch is closed at the safety target and the rest go in the next batch', async () => {
  // Mocked estimate: 60,000 gas per event; target 150,000 fits exactly two.
  const { validator, chain } = setup({ batchGasTarget: 150_000n });
  chain.s.caw.set(1n, 1_000_000n);
  const first = await sign();
  const second = await sign({ sequence: 1, previous: first.commitment, nonce: 2, text: 'second' });
  const third = await sign({ sequence: 2, previous: second.commitment, nonce: 3, text: 'third' });
  for (const ev of [first, second, third]) await validator.accept({ envelope: ev.envelope });
  const sent1 = await validator.flush();
  assert.equal(sent1.state, 'SENT');
  assert.equal(sent1.count, 2, 'a third event would estimate 180,000 > 150,000 target');
  assert.deepEqual(chain.s.sent[0].items.map((i) => i.envelope), [first.envelope, second.envelope]);
  assert.equal((await validator.status(third.commitment)).status, 'queued');
  chain.mine();
  const sent2 = await validator.flush();
  assert.equal(sent2.state, 'SENT');
  assert.equal(sent2.count, 1);
  assert.equal(chain.s.sent[1].items[0].envelope, third.envelope);
  chain.mine();
  await validator.flush();
  for (const ev of [first, second, third]) {
    assert.equal((await validator.status(ev.commitment)).status, 'committed');
  }
});

test('gas splitting: a single oversized event is marked failed and the rest of the queue still goes', async () => {
  const { validator, chain } = setup({ batchGasTarget: 150_000n });
  chain.s.caw.set(1n, 100_000n);
  chain.s.caw.set(2n, 100_000n);
  const big = await sign();
  const small = await sign({ wallet: bob, tokenId: 2n, text: 'small' });
  await validator.accept({ envelope: big.envelope });
  await validator.accept({ envelope: small.envelope });
  chain.s.gasByEnvelope.set(big.envelope, 200_000n); // alone above the 150,000 target
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  let sent;
  try { sent = await validator.flush(); } finally { console.log = originalLog; }
  assert.equal(sent.state, 'SENT', 'the flush does not loop or stall on the oversized event');
  assert.equal(sent.count, 1);
  assert.equal(chain.s.sent[0].items[0].envelope, small.envelope);
  const bigRow = await validator.status(big.commitment);
  assert.equal(bigRow.status, 'failed');
  assert.equal(bigRow.reason, 'EVENT_TOO_LARGE');
  assert.ok(logs.some((line) => line.includes('EVENT_TOO_LARGE') && line.includes(big.commitment)), 'operator-visible log line');
  chain.mine();
  await validator.flush();
  assert.equal((await validator.status(small.commitment)).status, 'committed');
  assert.equal((await validator.flush()).state, 'IDLE', 'the failed event is not retried forever');
});

test('gas splitting: the configured max batch size still caps a batch when gas would fit more', async () => {
  const { validator, chain } = setup({ maxBatch: 2, batchGasTarget: 9_000_000n });
  chain.s.caw.set(1n, 1_000_000n);
  chain.s.caw.set(2n, 1_000_000n);
  const a = await sign();
  const b = await sign({ wallet: bob, tokenId: 2n, text: 'bob' });
  const c = await sign({ sequence: 1, previous: a.commitment, nonce: 2, text: 'a2' });
  for (const ev of [a, b, c]) await validator.accept({ envelope: ev.envelope });
  const sent = await validator.flush();
  assert.equal(sent.state, 'SENT');
  assert.equal(sent.count, 2, 'maxBatch=2 caps the batch regardless of the gas target');
});

test('the tip floor grows with the size of the body (per started KB beyond the free bytes)', async () => {
  assert.equal(sizeTipCaw(2048, 2_100n, 2048), 0n, 'up to the free bytes: nothing more');
  assert.equal(sizeTipCaw(2049, 2_100n, 2048), 2_100n, 'one byte over starts a KB');
  assert.equal(sizeTipCaw(2048 + 1024, 2_100n, 2048), 2_100n);
  assert.equal(sizeTipCaw(2048 + 1025, 2_100n, 2048), 4_200n);
  assert.equal(sizeTipCaw(8000, 0n, 0), 0n, 'a validator without it asks nothing more');
  // 0.0001 42 per KB at 21,000,000 CAW per 42 = 2,100 CAW; no free bytes, so any body pays.
  const { validator, chain } = setup({ tipPerKbWei: parseEther('0.0001'), tipFreeBodyBytes: 0 });
  chain.s.caw.set(1n, 100_000n);
  const health = await validator.health();
  assert.equal(health.minTipCaw, String(FLOOR));
  assert.equal(health.tipPerKbCaw, '2100');
  assert.equal(health.tipFreeBodyBytes, 0);
  const text = 'x'.repeat(400); // a body of about 450 bytes: one started KB
  await assert.rejects(validator.accept({ envelope: (await sign({ text, tip: FLOOR })).envelope }),
    (error) => error.code === 'TIP_TOO_LOW' && error.extra.minTipCaw === String(FLOOR + 2_100n));
  const ok = await validator.accept({ envelope: (await sign({ text, tip: FLOOR + 2_100n })).envelope });
  assert.equal(ok.event.status, 'queued');
});

test('TIP_PER_KB_42 and TIP_FREE_BODY_BYTES are optional settings', () => {
  const env = { CHAIN_ID: '421018', ANCHOR_VERSION: '4', ANCHOR_ADDRESS: anchor, COLLECTIONS: nft,
    VALIDATOR_TOKEN_ID: '900', MIN_TIP_42: '0.0012', CAW_PER_42: '21000000', DAILY_LIMIT_42: '0.1' };
  let { config } = readConfig(env, parseEther);
  assert.equal(config.tipPerKbWei, 0n);
  assert.equal(config.tipFreeBodyBytes, undefined);
  ({ config } = readConfig({ ...env, TIP_PER_KB_42: '0.0001', TIP_FREE_BODY_BYTES: '2048' }, parseEther));
  assert.equal(config.tipPerKbWei, parseEther('0.0001'));
  assert.equal(config.tipFreeBodyBytes, 2048);
  assert.throws(() => readConfig({ ...env, TIP_PER_KB_42: 'x' }, parseEther), /TIP_PER_KB_42/);
  assert.throws(() => readConfig({ ...env, TIP_FREE_BODY_BYTES: '-1' }, parseEther), /TIP_FREE_BODY_BYTES/);
});

// Posting keys (anchor bound-v3, docs/DELEGATION.md): an event of alice's name signed and sealed by
// a key she set. The 送り役 takes it (whether the key is live is the contract's to say: checked with
// the simulation, reasons 16 / 17); with a bound-v1 anchor only the holder signs.
test('bound-v3: an event signed by a posting key is taken, sealed by that key, and sent', async () => {
  const { ENVELOPE_SEAL_TYPES, envelopeSealData } = await import('../../shared/bound-envelope.mjs');
  const phone = new Wallet('0x' + '04'.padStart(64, '0'));
  // Signed by `signer` for alice's name (owner alice), sealed by `sealer`.
  async function keySigned({ signer = phone, sealer = signer, text = 'from the phone' } = {}) {
    const body = { kind: 'post.create', createdAt: T0, text, media: [], replyTo: null };
    const auth = {
      chainId, nftContract: nft, tokenId: 1n, transferRevision: 0, ownershipBlock: 1, ownershipBlockHash: toBeHex(7, 32),
      owner: alice.address, sequence: 0, previousEventDigest: ZERO, nonce: toBeHex(1, 32), expiresAt: T0 + 3600,
      bodyDigest: keccak256(encode(body)), action: 0, receiverContract: ZERO_ADDRESS, receiverTokenId: 0n, tip: FLOOR,
      validatorContract: nft, validatorTokenId: VALIDATOR_NAME.tokenId, issuedAt: T0
    };
    const signature = await signer.signTypedData({ name: 'CAWDBProtocol', version: '3', chainId, verifyingContract: anchor }, EIP712_TYPES_V4, auth);
    const envelope = hexlify(encode({
      v: 2, body, sig: getBytes(signature),
      auth: {
        chainId, nftContract: getBytes(nft), tokenId: b32(1n), transferRevision: 0, ownershipBlock: 1,
        ownershipBlockHash: getBytes(toBeHex(7, 32)), owner: getBytes(alice.address), sequence: 0,
        previousEventDigest: getBytes(ZERO), nonce: getBytes(auth.nonce), expiresAt: T0 + 3600, bodyDigest: getBytes(auth.bodyDigest),
        action: 0, receiverContract: getBytes(ZERO_ADDRESS), receiverTokenId: b32(0n), tip: FLOOR,
        validatorContract: getBytes(nft), validatorTokenId: b32(VALIDATOR_NAME.tokenId), issuedAt: T0
      }
    }));
    const sealData = envelopeSealData(auth, envelope, anchor, EIP712_TYPES_V4);
    const envelopeSeal = await sealer.signTypedData(sealData.domain, ENVELOPE_SEAL_TYPES, sealData.value);
    return { envelope, envelopeSeal, commitment: keccak256(envelope) };
  }
  const event = await keySigned();
  // bound-v1: only the holder signs.
  const old = setup({ anchorFormat: 'bound-v1' });
  old.chain.s.caw.set(1n, 100_000n);
  await assert.rejects(old.validator.accept(event), code('INVALID_SIGNATURE'));
  // bound-v3: taken and queued.
  const { validator, chain, clock } = setup({ anchorFormat: 'bound-v3' });
  chain.s.caw.set(1n, 100_000n);
  // A seal from someone other than the event's signer (here the holder) is refused.
  await assert.rejects(validator.accept(await keySigned({ sealer: alice })), code('BAD_ENVELOPE_SEAL'));
  // The contract says the key is not live (16) or over its day (17): refused with those reasons.
  chain.s.forceReason.set(event.envelope, 16);
  await assert.rejects(validator.accept(event), code('DELEGATE_NOT_ALLOWED'));
  chain.s.forceReason.set(event.envelope, 17);
  await assert.rejects(validator.accept(event), code('DELEGATE_DAILY_LIMIT'));
  chain.s.forceReason.delete(event.envelope);
  const taken = await validator.accept(event);
  assert.equal(taken.event.status, 'queued');
  // Sent as signed, with the key's seal.
  clock.t += 60;
  await validator.flush();
  assert.equal(chain.s.sent.length, 1);
  assert.equal(chain.s.sent[0].items[0].envelopeSeal, event.envelopeSeal);
  assert.equal(chain.s.sent[0].items[0].auth.owner, alice.address);
});
