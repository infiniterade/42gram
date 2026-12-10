// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { encode } from '@ipld/dag-cbor';
import { Wallet, getBytes, hexlify, keccak256, parseEther, toBeHex, zeroPadValue } from 'ethers';
import { EIP712_TYPES } from '../../indexer/src/core.mjs';
import { createValidator, accountKey } from '../src/validator.mjs';
import { nodeSqlite, sqlStore } from '../src/sql-store.mjs';
import { handle } from '../src/http.mjs';

const chainId = 31337;
const nft = '0x1111111111111111111111111111111111111111';
const anchor = '0x2222222222222222222222222222222222222222';
const ZERO = '0x' + '00'.repeat(32);
const alice = new Wallet('0x' + '01'.padStart(64, '0'));
const bob = new Wallet('0x' + '02'.padStart(64, '0'));
const T0 = 1_800_000_000;

async function sign({ wallet = alice, tokenId = 1n, sequence = 0, previous = ZERO, nonce = sequence + 1,
  text = 'hello', expiresAt = T0 + 3600, nftContract = nft } = {}) {
  const body = { kind: 'post.create', createdAt: T0, text, media: [], replyTo: null };
  const auth = {
    chainId, nftContract, tokenId, transferRevision: 0, ownershipBlock: 1, ownershipBlockHash: toBeHex(7, 32),
    owner: wallet.address, sequence, previousEventDigest: previous, nonce: toBeHex(nonce, 32), expiresAt,
    bodyDigest: keccak256(encode(body))
  };
  const signature = await wallet.signTypedData(
    { name: 'CAWDBProtocol', version: '1', chainId, verifyingContract: anchor }, EIP712_TYPES, auth);
  const envelope = hexlify(encode({
    v: 1, body, sig: getBytes(signature),
    auth: {
      chainId, nftContract: getBytes(nftContract), tokenId: getBytes(zeroPadValue(toBeHex(tokenId), 32)),
      transferRevision: 0, ownershipBlock: 1, ownershipBlockHash: getBytes(toBeHex(7, 32)), owner: getBytes(wallet.address),
      sequence, previousEventDigest: getBytes(previous), nonce: getBytes(auth.nonce), expiresAt, bodyDigest: getBytes(auth.bodyDigest)
    }
  }));
  return { envelope, commitment: keccak256(envelope) };
}

/** A small in-memory CAWDBPAnchorV3: same skip rules and one log per item. */
function fakeChain(clock) {
  const s = {
    block: 100, nonce: 0, balance: parseEther('10'), owners: new Map([[1n, alice.address], [2n, bob.address]]),
    pending: [], receipts: new Map(), commits: new Map(), next: new Map(), sent: [], failSend: null, revert: false
  };
  const check = (item) => {
    if (BigInt(item.auth.expiresAt) < BigInt(clock.t)) return 3;
    if (s.owners.get(BigInt(item.auth.tokenId)) !== item.auth.owner) return 6;
    return 0;
  };
  return {
    s, address: '0x00000000000000000000000000000000000000Aa',
    blockNumber: async () => s.block,
    checkEvent: async (item) => BigInt(check(item)),
    balance: async () => s.balance,
    confirmedNonce: async () => s.nonce,
    async estimateBatch(items) {
      const gasLimit = 60000n * BigInt(items.length), gasPrice = 5_000_000_000n;
      return { gasLimit, gasPrice, costWei: gasLimit * gasPrice };
    },
    async sendBatch(items, { nonce }) {
      const hash = toBeHex(5000 + s.sent.length, 32);
      s.sent.push({ hash, items, nonce });
      if (s.failSend) { s.pending.push({ hash, items, nonce }); throw new Error(s.failSend); }
      s.pending.push({ hash, items, nonce });
      return { txHash: hash };
    },
    async receipt(hash) { return s.receipts.get(hash) || null; },
    async findCommitted(rows) {
      return new Map(rows.filter((r) => s.commits.has(r.commitment)).map((r) => [r.commitment, s.commits.get(r.commitment)]));
    },
    /** Mine the waiting transaction with the current nonce. */
    mine() {
      const tx = s.pending.find((p) => p.nonce === s.nonce);
      s.pending = [];
      if (!tx) return;
      s.nonce++; s.block++;
      const outcomes = s.revert ? [] : tx.items.map((item) => {
        const reason = check(item);
        if (reason) return { kind: 'skipped', reason };
        const key = accountKey(item.auth.nftContract, item.auth.tokenId);
        const commitIndex = s.next.get(key) || 0n;
        s.next.set(key, commitIndex + 1n);
        s.commits.set(keccak256(item.envelope), { txHash: tx.hash, commitIndex });
        return { kind: 'committed', commitIndex };
      });
      s.receipts.set(tx.hash, { hash: tx.hash, status: s.revert ? 0 : 1, blockNumber: s.block, outcomes,
        gasUsed: 40000n * BigInt(tx.items.length), effectiveGasPrice: 5_000_000_000n });
    }
  };
}

function setup(overrides = {}) {
  const clock = { t: T0 };
  const chain = fakeChain(clock);
  const db = new DatabaseSync(':memory:');
  let n = 0;
  const validator = createValidator({
    config: { chainId, anchorAddress: anchor, collections: [nft], dailyLimitWei: parseEther('1'), ...overrides },
    store: sqlStore(nodeSqlite(db)), chain, now: () => clock.t, id: () => 'id' + (++n)
  });
  return { validator, chain, clock, db };
}
const code = (c) => (error) => error.code === c;

test('accept, batch, mine, settle: the owner signs, the validator pays', async () => {
  const { validator, chain } = setup();
  const a = await sign();
  const b = await sign({ wallet: bob, tokenId: 2n, text: 'bob' });
  assert.equal((await validator.accept({ envelope: a.envelope })).event.status, 'queued');
  assert.equal((await validator.accept({ envelope: b.envelope })).created, true);
  assert.equal((await validator.accept({ envelope: a.envelope })).created, false, 'the same event twice is one event');
  const sent = await validator.flush();
  assert.equal(sent.state, 'SENT');
  assert.equal(sent.count, 2);
  // What is sent is the item checked at acceptance, numbers as bigints again.
  const item = chain.s.sent[0].items[0];
  assert.equal(item.envelope, a.envelope);
  assert.equal(item.auth.tokenId, 1n);
  assert.equal(item.auth.expiresAt, BigInt(T0 + 3600));
  assert.equal((await validator.status(a.commitment)).status, 'sending');
  assert.equal((await validator.flush()).state, 'WAITING_FOR_BLOCK');
  chain.mine();
  assert.equal((await validator.flush()).state, 'IDLE');
  const done = await validator.status(a.commitment);
  assert.equal(done.status, 'committed');
  assert.equal(done.commitIndex, '0');
  assert.equal(done.txHash, sent.txHash);
  const health = await validator.health();
  assert.equal(health.waiting, 0);
  assert.equal(health.spentTodayWei, String(80000n * 5_000_000_000n));
});

test('events of one name wait as a chain', async () => {
  const { validator, chain } = setup({ maxOpenPerAccount: 2 });
  const first = await sign();
  await validator.accept({ envelope: first.envelope });
  const unrelated = await sign({ sequence: 5, previous: toBeHex(9, 32), nonce: 50 });
  await assert.rejects(validator.accept({ envelope: unrelated.envelope }), (error) =>
    error.code === 'NOT_AFTER_WAITING' && Object.keys(error.extra).length === 0);
  // Not even to someone who does not hold the name (audit 2026-12-09): the waiting event's commitment is
  // what 「自分で送る」 takes as the permission, so the answer never names it.
  const stranger = await sign({ wallet: bob, tokenId: 1n, sequence: 9, previous: toBeHex(9, 32), nonce: 99 });
  const said = await handle(new Request('http://v/v1/events', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ envelope: stranger.envelope }) }), validator);
  assert.equal(said.status, 409);
  const text = await said.text();
  assert.deepEqual(JSON.parse(text), { error: 'NOT_AFTER_WAITING' });
  assert.ok(!text.includes(first.commitment.slice(2)));
  assert.equal((await validator.status(first.commitment)).status, 'queued');
  const second = await sign({ sequence: 1, previous: first.commitment });
  await validator.accept({ envelope: second.envelope });
  const third = await sign({ sequence: 2, previous: second.commitment });
  await assert.rejects(validator.accept({ envelope: third.envelope }), code('TOO_MANY_WAITING'));
  await validator.flush();
  assert.deepEqual(chain.s.sent[0].items.map((i) => keccak256(i.envelope)), [first.commitment, second.commitment]);
  chain.mine();
  await validator.flush();
  assert.equal((await validator.status(second.commitment)).commitIndex, '1');
  // Both recorded: the next one is accepted on its own again.
  await validator.accept({ envelope: third.envelope });
});

test('refuses what cannot be recorded, before paying anything', async () => {
  const { validator, chain } = setup({ accountDailyLimit: 2 });
  await assert.rejects(validator.accept({ envelope: 'zz' }), code('BAD_REQUEST'));
  await assert.rejects(validator.accept({ envelope: '0x' + 'ab'.repeat(8193) }), code('ENVELOPE_TOO_LARGE'));
  await assert.rejects(validator.accept({ envelope: '0x00ff' }), code('INVALID_DAG_CBOR'));
  const other = await sign({ nftContract: '0x3333333333333333333333333333333333333333' });
  await assert.rejects(validator.accept({ envelope: other.envelope }), code('COLLECTION_NOT_ALLOWED'));
  const stranger = await sign({ wallet: bob }); // Bob signs for Alice's name
  await assert.rejects(validator.accept({ envelope: stranger.envelope }), code('NOT_OWNER'));
  const soon = await sign({ expiresAt: T0 + 60 });
  await assert.rejects(validator.accept({ envelope: soon.envelope }), code('EXPIRES_TOO_SOON'));
  const good = await sign();
  const tampered = good.envelope.replace(Buffer.from('hello').toString('hex'), Buffer.from('HELLO').toString('hex'));
  await assert.rejects(validator.accept({ envelope: tampered }), code('INVALID_BODY_DIGEST'));
  // Two a day per name in this setup.
  await validator.accept({ envelope: good.envelope });
  await validator.flush(); chain.mine(); await validator.flush();
  const next = await sign({ sequence: 1, previous: good.commitment, text: 'two' });
  await validator.accept({ envelope: next.envelope });
  await validator.flush(); chain.mine(); await validator.flush();
  const third = await sign({ sequence: 2, previous: next.commitment, text: 'three' });
  await assert.rejects(validator.accept({ envelope: third.envelope }), code('ACCOUNT_DAILY_LIMIT'));
  assert.equal(chain.s.sent.length, 2);
});

test('daily 42 limit and wallet balance stop sending', async () => {
  const { validator, chain } = setup({ dailyLimitWei: 100n });
  await validator.accept({ envelope: (await sign()).envelope });
  assert.equal((await validator.flush()).state, 'DAILY_LIMIT');
  assert.equal(chain.s.sent.length, 0);
  const rich = setup();
  rich.chain.s.balance = 1n;
  await rich.validator.accept({ envelope: (await sign()).envelope });
  assert.equal((await rich.validator.flush()).state, 'LOW_BALANCE');
  assert.equal(rich.chain.s.sent.length, 0);
});

test('a name sold while waiting: skipped by the contract, later events not sent', async () => {
  const { validator, chain } = setup();
  const first = await sign();
  const second = await sign({ sequence: 1, previous: first.commitment });
  await validator.accept({ envelope: first.envelope });
  await validator.flush();
  await validator.accept({ envelope: second.envelope }); // waits behind the first
  chain.s.owners.set(1n, bob.address); // sold before the block
  chain.mine();
  assert.equal((await validator.flush()).state, 'IDLE');
  const skipped = await validator.status(first.commitment);
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.reason, 'NOT_OWNER');
  assert.equal((await validator.status(second.commitment)).reason, 'PARENT_FAILED');
  assert.equal(chain.s.sent.length, 1);
});

test('child of a failed event is not sent', async () => {
  const { validator, chain, clock } = setup();
  const first = await sign({ expiresAt: T0 + 200 });
  const second = await sign({ sequence: 1, previous: first.commitment });
  await validator.accept({ envelope: first.envelope });
  await validator.accept({ envelope: second.envelope });
  clock.t += 180; // first is now too close to its deadline
  assert.equal((await validator.flush()).state, 'IDLE');
  assert.equal((await validator.status(first.commitment)).status, 'expired');
  assert.equal((await validator.status(second.commitment)).reason, 'PARENT_FAILED');
  assert.equal(chain.s.sent.length, 0);
});

test('already sent by the owner: not sent again', async () => {
  const { validator, chain } = setup();
  const own = await sign();
  await validator.accept({ envelope: own.envelope });
  chain.s.commits.set(own.commitment, { txHash: toBeHex(77, 32), commitIndex: 0n });
  assert.equal((await validator.flush()).state, 'IDLE');
  const row = await validator.status(own.commitment);
  assert.equal(row.status, 'committed');
  assert.equal(row.txHash, toBeHex(77, 32));
  assert.equal(chain.s.sent.length, 0);
});

test('a dropped transaction is sent again with the same nonce', async () => {
  const { validator, chain, clock } = setup();
  const one = await sign();
  await validator.accept({ envelope: one.envelope });
  const first = await validator.flush();
  chain.s.pending = []; // the RPC lost it
  clock.t += 100;
  assert.equal((await validator.flush()).state, 'WAITING_FOR_BLOCK');
  clock.t += 300;
  const again = await validator.flush();
  assert.equal(again.state, 'SENT');
  assert.notEqual(again.txHash, first.txHash);
  assert.deepEqual(chain.s.sent.map((x) => x.nonce), [0, 0]);
  chain.mine();
  await validator.flush();
  assert.equal((await validator.status(one.commitment)).status, 'committed');
});

test('a sent transaction replaced by another one with its nonce: the line moves on (round 2, new 4)', async () => {
  const { validator, chain, clock } = setup();
  const one = await sign();
  const two = await sign({ tokenId: 2n, wallet: bob, nonce: 2 });
  await validator.accept({ envelope: one.envelope });
  const first = await validator.flush();
  assert.equal(first.state, 'SENT');
  // Another transaction took nonce 0 (sped up or cancelled elsewhere): no receipt for this hash, ever.
  chain.s.pending = [];
  chain.s.nonce = 1;
  await validator.accept({ envelope: two.envelope });
  clock.t += 100;
  assert.equal((await validator.flush()).state, 'WAITING_FOR_RECEIPT', 'a late receipt gets some time');
  clock.t += 300;
  const next = await validator.flush();
  assert.equal(next.state, 'SENT', 'then the batch is settled as replaced and the next one goes out');
  assert.deepEqual(chain.s.sent.map((x) => x.nonce), [0, 1]);
  assert.equal(next.txHash, chain.s.sent[1].hash);
  chain.mine();
  await validator.flush();
  assert.equal((await validator.status(one.commitment)).status, 'committed');
  assert.equal((await validator.status(two.commitment)).status, 'committed');
});

test('replaced, but the replacing transaction carried the events: they are committed, not sent again', async () => {
  const { validator, chain, clock } = setup();
  const one = await sign();
  await validator.accept({ envelope: one.envelope });
  await validator.flush();
  // The same items were mined by a different transaction (another hash) with nonce 0.
  const [sent] = chain.s.pending;
  chain.s.pending = [{ ...sent, hash: toBeHex(9999, 32) }];
  chain.mine();
  clock.t += 400;
  assert.equal((await validator.flush()).state, 'IDLE');
  assert.equal((await validator.status(one.commitment)).status, 'committed');
  assert.equal(chain.s.sent.length, 1);
});

test('send error after the transaction left: noticed by nonce, not sent twice', async () => {
  const { validator, chain } = setup();
  const one = await sign();
  await validator.accept({ envelope: one.envelope });
  chain.s.failSend = 'timeout';
  assert.equal((await validator.flush()).state, 'SEND_UNCERTAIN');
  chain.s.failSend = null;
  chain.mine(); // it was mined after all
  assert.equal((await validator.flush()).state, 'IDLE');
  assert.equal((await validator.status(one.commitment)).status, 'committed');
  assert.equal(chain.s.sent.length, 1);
});

test('reverted batch: retried, then given up', async () => {
  const { validator, chain } = setup({ maxAttempts: 2 });
  const one = await sign();
  await validator.accept({ envelope: one.envelope });
  chain.s.revert = true;
  await validator.flush(); chain.mine();
  await validator.flush(); // settles the revert, sends again
  assert.equal((await validator.status(one.commitment)).status, 'sending');
  chain.mine();
  await validator.flush();
  const row = await validator.status(one.commitment);
  assert.equal(row.status, 'failed');
  assert.equal(row.reason, 'BATCH_REVERTED');
});

test('only one flush at a time', async () => {
  const { validator } = setup();
  await validator.accept({ envelope: (await sign()).envelope });
  const results = await Promise.all([validator.flush(), validator.flush()]);
  assert.deepEqual(results.map((r) => r.state).sort(), ['BUSY', 'SENT']);
});

test('HTTP: origins, content type, status and errors', async () => {
  const { validator } = setup();
  const allowedOrigins = ['https://idgram.example'];
  const post = (body, headers = {}) => handle(new Request('https://v.example/v1/events', {
    method: 'POST', body, headers: { 'content-type': 'application/json', ...headers }
  }), validator, { allowedOrigins });
  const one = await sign();
  const ok = await post(JSON.stringify({ envelope: one.envelope }), { origin: 'https://idgram.example' });
  assert.equal(ok.status, 202);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://idgram.example');
  assert.equal((await ok.json()).commitment, one.commitment);
  assert.equal((await post(JSON.stringify({ envelope: one.envelope }))).status, 200);
  assert.equal((await post('{}', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('{', {})).status, 400);
  assert.equal((await handle(new Request('https://v.example/v1/events', { method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' } }), validator)).status, 415);
  const status = await handle(new Request('https://v.example/v1/events/' + one.commitment), validator);
  assert.equal((await status.json()).status, 'queued');
  const missing = await handle(new Request('https://v.example/v1/events/0x' + 'ab'.repeat(32)), validator);
  assert.equal(missing.status, 404);
  const refused = await post(JSON.stringify({ envelope: (await sign({ wallet: bob, tokenId: 3n })).envelope }));
  assert.equal(refused.status, 400);
  assert.deepEqual(await refused.json(), { error: 'NOT_OWNER' });
  const health = await (await handle(new Request('https://v.example/v1/health'), validator)).json();
  assert.equal(health.waiting, 1);
  const preflight = await handle(new Request('https://v.example/v1/events', { method: 'OPTIONS', headers: { origin: 'https://idgram.example' } }), validator, { allowedOrigins });
  assert.equal(preflight.status, 204);
});

test('settings: the daily 42 limit must be written out', async () => {
  const { readConfig } = await import('../src/http.mjs');
  const env = { CHAIN_ID: '421018', ANCHOR_ADDRESS: anchor, COLLECTIONS: nft, DAILY_LIMIT_42: '0.5' };
  assert.equal(readConfig(env, parseEther).config.dailyLimitWei, parseEther('0.5'));
  for (const bad of [undefined, '', 'lots', '-1']) assert.throws(() => readConfig({ ...env, DAILY_LIMIT_42: bad }, parseEther), /DAILY_LIMIT_42/);
  assert.throws(() => readConfig({ ...env, MAX_BATCH: '300' }, parseEther), /MAX_BATCH/);
  // The batch count is used as an integer (a SQL LIMIT downstream): a
  // fraction inside the range must be refused at startup, not passed on.
  assert.equal(readConfig({ ...env, MAX_BATCH: '1' }, parseEther).config.maxBatch, 1);
  assert.equal(readConfig({ ...env, MAX_BATCH: '50' }, parseEther).config.maxBatch, 50);
  assert.equal(readConfig(env, parseEther).config.maxBatch, 50, 'unset MAX_BATCH defaults to 50');
  for (const bad of ['0', '51', '1.25', '0.5', 'lots']) {
    assert.throws(() => readConfig({ ...env, MAX_BATCH: bad }, parseEther), /MAX_BATCH/, 'MAX_BATCH=' + bad);
  }
});

test('「自分で送る」: withdrawn while waiting, never sent by the validator; handed again, back in line', async () => {
  const { validator, chain } = setup();
  const one = await sign();
  await validator.accept({ envelope: one.envelope });
  assert.equal((await validator.withdraw(one.commitment)).status, 'withdrawn');
  assert.equal((await validator.flush()).state, 'IDLE');
  assert.equal(chain.s.sent.length, 0);
  // The owner's own send was refused in the wallet: the page hands it again.
  const again = await validator.accept({ envelope: one.envelope });
  assert.equal(again.event.status, 'queued');
  assert.equal((await validator.flush()).state, 'SENT');
  // Once it is being sent, it can no longer be withdrawn.
  assert.equal((await validator.withdraw(one.commitment)).status, 'sending');
  await assert.rejects(validator.withdraw('0x' + 'ab'.repeat(32)), code('NOT_FOUND'));
  // A child of a withdrawn event is still sent (its owner is sending the parent).
  const s2 = setup();
  const parent = await sign();
  const child = await sign({ sequence: 1, previous: parent.commitment, text: 'child' });
  await s2.validator.accept({ envelope: parent.envelope });
  await s2.validator.accept({ envelope: child.envelope });
  await s2.validator.withdraw(parent.commitment);
  await s2.validator.flush();
  assert.deepEqual(s2.chain.s.sent[0].items.map((i) => keccak256(i.envelope)), [child.commitment]);
});

test('why waiting events are not sent is shown with them', async () => {
  const { validator, chain } = setup();
  chain.s.balance = 1n;
  const one = await sign();
  await validator.accept({ envelope: one.envelope });
  assert.equal((await validator.status(one.commitment)).held, null);
  await validator.flush();
  assert.equal((await validator.status(one.commitment)).held, 'LOW_BALANCE');
  chain.s.balance = parseEther('1');
  await validator.flush();
  const row = await validator.status(one.commitment);
  assert.equal(row.status, 'sending');
  assert.equal(row.held, null);
  const http = await handle(new Request('https://v.example/v1/events/' + one.commitment + '/withdraw', { method: 'POST' }), validator);
  assert.equal((await http.json()).status, 'sending');
});
