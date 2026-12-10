// SPDX-License-Identifier: AGPL-3.0-or-later
import { hasDelegation, isBoundFormat } from '../../shared/bound-envelope.mjs';
// IDGRAM validator: receives events the owner signed, checks them, and sends
// them to CAWDBPAnchorV3 / V4 in batches with its own wallet (it pays the gas).
// With V4 each event also pays caw.is CAW from the owner's name and a tip to
// the validator's name; the validator only takes events whose tip reaches its
// floor (set in 42 and turned into CAW with its own rate), and simulates every
// batch first so it never pays gas for an event the contract would skip.
// Platform-neutral: the same code runs on a PC (server.mjs) and on Cloudflare
// (worker.mjs). Storage and chain access come in as adapters.
import { decode, encode } from '@ipld/dag-cbor';
import { sizeTipCaw } from '../../shared/tip-size.mjs';
import { getAddress, getBytes, hexlify } from 'ethers';
import { decodeSignedEnvelope, priceOf, recoverEventSigner, verifyBoundSeal } from '../../indexer/src/core.mjs';

// CAWDBPAnchorV3 skip reasons (EventSkipped.reason / checkEvent); 8-10 are V4 only.
// 13-15 are Bound v2 additions (src/CAWDBPAnchorV4Bound.sol): the signed
// validator name, the signed validity window, and its start.
export const SKIP_REASONS = ['OK', 'COLLECTION_NOT_ALLOWED', 'WRONG_CHAIN', 'EXPIRED', 'BAD_ENVELOPE',
  'BAD_SIGNATURE', 'NOT_OWNER', 'INDEX_FULL', 'SEQUENCE_MISMATCH', 'BAD_PAYMENT', 'LOW_CAW_BALANCE', 'BAD_ENVELOPE_SEAL', 'TRANSFER_REVISION_MISMATCH',
  'SKIP_VALIDATOR', 'SKIP_TTL', 'SKIP_NOT_YET_VALID',
  // Bound v3 (posting keys, docs/DELEGATION.md): the key is not live / the action is outside its
  // scope, and its daily cap.
  'DELEGATE_NOT_ALLOWED', 'DELEGATE_DAILY_LIMIT'];
const SKIP_SEQUENCE = 8;
export const SKIP_VALIDATOR = 13;
export const SKIP_TTL = 14;
export const SKIP_NOT_YET_VALID = 15;
const SKIP_LOW_CAW_BALANCE = 10;
// How long to wait before reading a low Deposit again (a node a block or two behind).
const LOW_BALANCE_RETRY_MS = 4000;
// A window that starts at most this far ahead of this validator's clock is read once more (the page signs
// with a block's time, which a node a block or two behind has not reached yet); anything later is refused.
const NOT_YET_VALID_SLACK_SECONDS = 60n;
// Default safety target for one publishEvents batch, in gas. Chain 421018's
// block gas limit is 10,000,000; a full 50-event batch of paying posts was
// measured well above it, so batches are estimated and split to stay under
// this target (see splitByGas). Config `batchGasTarget` overrides it; when
// the chain adapter reports a block gas limit, 90% of that limit is used
// instead if it is lower.
export const DEFAULT_GAS_TARGET = 9_000_000n;
/** Body bytes covered by the base minimum tip (beyond this, TIP_PER_KB_42 per started KB). */
export const DEFAULT_TIP_FREE_BODY_BYTES = 2048;
const ONE_42 = 10n ** 18n;
/** The least whole CAW tip that covers `minTipWei` (42 wei per event) at `cawPer42`. */
export const minTipCaw = (minTipWei, cawPer42) => (minTipWei * cawPer42 + ONE_42 - 1n) / ONE_42;
export const OPEN = ['queued', 'sending'];
// Why waiting events are not being sent right now (shown to the owner).
const HOLDS = ['LOW_BALANCE', 'DAILY_LIMIT'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ZERO = '0x' + '00'.repeat(32);

export const DEFAULTS = Object.freeze({
  maxBatch: 50, // The Bound anchor caps a batch at 50 on-chain. Count alone does not bound gas: batches are also estimated and split (batchGasTarget).
  batchGasTarget: DEFAULT_GAS_TARGET, // safety target in gas for one publishEvents batch (see DEFAULT_GAS_TARGET)
  maxBatchBytes: 96 * 1024,
  maxOpenPerAccount: 5,
  accountDailyLimit: 300,
  maxQueue: 2000,
  minExpirySeconds: 120,
  sendMarginSeconds: 30,
  stuckAfterSeconds: 300,
  maxAttempts: 3,
  lockSeconds: 120
});

export class ValidatorError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
const refuse = (status, code, extra) => { throw new ValidatorError(status, code, extra); };

export function accountKey(nftContract, tokenId) {
  return nftContract.toLowerCase() + ':' + BigInt(tokenId).toString();
}
export function utcDay(seconds) {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

/** The publishEvents item for a decoded envelope: the envelope's own auth and signature. */
export function batchItem(decoded, envelopeHex, envelopeSeal = null) {
  const a = decoded.auth;
  const auth = {
    chainId: a.chainId, nftContract: a.nftContract, tokenId: a.tokenId, transferRevision: a.transferRevision,
    ownershipBlock: a.ownershipBlock, ownershipBlockHash: a.ownershipBlockHash, owner: a.owner,
    sequence: a.sequence, previousEventDigest: a.previousEventDigest, nonce: a.nonce,
    expiresAt: a.expiresAt, bodyDigest: a.bodyDigest
  };
  if (a.action !== undefined) {
    // V4: the signed payment.
    Object.assign(auth, { action: a.action, receiverContract: a.receiverContract, receiverTokenId: a.receiverTokenId, tip: a.tip });
  }
  if (a.validatorContract !== undefined) {
    // Bound v2: the signed validator name (the only name the tip may be paid
    // to) and the signed start of the validity window [issuedAt, expiresAt].
    Object.assign(auth, { validatorContract: a.validatorContract, validatorTokenId: a.validatorTokenId, issuedAt: a.issuedAt });
  }
  return { auth, signature: hexlify(decoded.envelope.sig), envelope: envelopeHex, ...(envelopeSeal ? { envelopeSeal } : {}) };
}

/** The validator name an event was signed for, or null for pre-v2 envelopes. */
export function signedValidatorOf(auth) {
  if (!auth || auth.validatorContract === undefined || auth.validatorContract === null) return null;
  return { contract: getAddress(auth.validatorContract), tokenId: BigInt(auth.validatorTokenId) };
}
/** True when the event carries no signed validator name, or names `own`. */
export function isForValidator(auth, own) {
  const signed = signedValidatorOf(auth);
  if (!signed || !own) return true;
  return signed.contract.toLowerCase() === getAddress(own.contract).toLowerCase() && signed.tokenId === BigInt(own.tokenId);
}

/** The checked item as stored (JSON, bigints as strings), so sending needs no second signature check. */
const ITEM_NUMBERS = ['chainId', 'tokenId', 'transferRevision', 'ownershipBlock', 'sequence', 'expiresAt',
  'action', 'receiverTokenId', 'tip', 'validatorTokenId', 'issuedAt'];
export const storedItem = (item) => JSON.stringify(item, (_, value) => (typeof value === 'bigint' ? value.toString() : value));
export function itemFromStore(text) {
  const item = JSON.parse(text);
  for (const name of ITEM_NUMBERS) if (item.auth[name] !== undefined) item.auth[name] = BigInt(item.auth[name]);
  return item;
}

/**
 * config: { chainId, anchorAddress, collections, dailyLimitWei, ...DEFAULTS }
 *   V4 also: anchorVersion: 4, validatorName: { contract, tokenId } (a name the
 *   wallet holds; tips go there), minTipWei (42 wei per event), cawPer42 (bigint).
 * store:  sql-store.mjs
 * chain:  chain.mjs (or a test double)
 */
export function createValidator({ config, store, chain, now = () => Math.floor(Date.now() / 1000), id = randomId,
  wait = (ms) => new Promise((done) => setTimeout(done, ms)) }) {
  const c = { ...DEFAULTS, ...config };
  const collections = new Set(c.collections.map((x) => getAddress(x).toLowerCase()));
  const anchorAddress = getAddress(c.anchorAddress);
  if (typeof c.dailyLimitWei !== 'bigint' || c.dailyLimitWei < 0n) throw new Error('dailyLimitWei must be a bigint');
  const anchorVersion = c.anchorVersion ?? 3;
  if (anchorVersion !== 3 && anchorVersion !== 4) throw new Error('anchorVersion must be 3 or 4');
  const v4 = anchorVersion === 4;
  const bound = isBoundFormat(anchorVersion, c.anchorFormat);
  // bound-v3: an event may be signed by a posting key the holder set. Whether the key is live, the
  // action in its scope and its day under the cap is the contract's to say: every event is checked
  // with checkEvent / a simulated batch before it is queued and again before it is sent.
  const delegating = hasDelegation(anchorVersion, c.anchorFormat);
  let tipFloor = 0n;
  let tipPerKbCaw = 0n;
  let tipFreeBodyBytes = 0;
  if (v4) {
    if (!c.validatorName || !collections.has(getAddress(c.validatorName.contract).toLowerCase())) {
      throw new Error('validatorName must be a name of an allowed collection');
    }
    if (typeof c.minTipWei !== 'bigint' || c.minTipWei < 0n || typeof c.cawPer42 !== 'bigint' || c.cawPer42 <= 0n) {
      throw new Error('minTipWei and cawPer42 must be bigints');
    }
    tipFloor = minTipCaw(c.minTipWei, c.cawPer42);
    const perKb = c.tipPerKbWei ?? 0n;
    const free = c.tipFreeBodyBytes ?? DEFAULT_TIP_FREE_BODY_BYTES;
    if (typeof perKb !== 'bigint' || perKb < 0n || !Number.isSafeInteger(free) || free < 0) {
      throw new Error('tipPerKbWei must be a bigint and tipFreeBodyBytes a whole number');
    }
    tipPerKbCaw = minTipCaw(perKb, c.cawPer42);
    tipFreeBodyBytes = free;
  }

  function decodeEnvelope(envelopeHex) {
    if (typeof envelopeHex !== 'string' || !/^0x(?:[0-9a-fA-F]{2})+$/.test(envelopeHex)) refuse(400, 'BAD_REQUEST');
    if ((envelopeHex.length - 2) / 2 > 8192) refuse(413, 'ENVELOPE_TOO_LARGE');
    const bytes = getBytes(envelopeHex);
    let peek;
    try { peek = decode(bytes); } catch { refuse(400, 'INVALID_DAG_CBOR'); }
    const nft = peek?.auth?.nftContract, token = peek?.auth?.tokenId;
    if (!(nft instanceof Uint8Array) || nft.length !== 20 || !(token instanceof Uint8Array) || token.length !== 32) {
      refuse(400, 'INVALID_SCHEMA');
    }
    const nftContract = getAddress(hexlify(nft));
    if (!collections.has(nftContract.toLowerCase())) refuse(403, 'COLLECTION_NOT_ALLOWED');
    try {
      return decodeSignedEnvelope(bytes, {
        chainId: c.chainId, anchorAddress, nftContract, tokenId: BigInt(hexlify(token)), anchorVersion, allowDelegates: delegating
      });
    } catch (error) {
      refuse(400, error.code || 'INVALID_EVENT');
    }
  }

  const view = async (row) => {
    if (!row) return row;
    const last = row.status === 'queued' ? await store.getMeta('flush') : null;
    return {
      commitment: row.commitment, status: row.status, reason: row.reason || null,
      txHash: row.tx_hash || null, commitIndex: row.commit_index ?? null, account: row.account,
      held: last && HOLDS.includes(last.state) ? last.state : null
    };
  };

  /** POST /v1/events: { envelope: '0x…' } signed by the name's owner. */
  async function accept(input) {
    await store.init();
    const envelopeHex = String(input?.envelope || '').toLowerCase();
    const decoded = decodeEnvelope(envelopeHex);
    if (bound && !verifyBoundSeal(decoded.auth,envelopeHex,input?.envelopeSeal,anchorAddress,decoded.signer)) refuse(400,"BAD_ENVELOPE_SEAL");
    if (v4 && !isForValidator(decoded.auth, c.validatorName)) {
      // Bound v2: the tip may only be paid to the validator name the owner
      // signed for. This event belongs to another validator: it is not an
      // error and must not be queued or submitted here — drop it with a log
      // line (the flush log style) and report it as not created.
      const signed = signedValidatorOf(decoded.auth);
      console.log('validator: dropping event ' + decoded.commitment + ' signed for validator ' +
        signed.contract + ':' + signed.tokenId + ' (this validator is ' +
        getAddress(c.validatorName.contract) + ':' + BigInt(c.validatorName.tokenId) + ')');
      return { created: false, dropped: true, reason: 'SKIP_VALIDATOR', event: {
        commitment: decoded.commitment, status: 'dropped', reason: 'SKIP_VALIDATOR',
        txHash: null, commitIndex: null, account: accountKey(decoded.auth.nftContract, decoded.auth.tokenId), held: null } };
    }
    const existing = await store.event(decoded.commitment);
    const a = decoded.auth;
    const t = now();
    if (existing?.status === 'withdrawn') {
      // Handed again after 「自分で送る」 did not send it: back in line.
      if (a.expiresAt < BigInt(t + c.minExpirySeconds)) refuse(400, 'EXPIRES_TOO_SOON');
      await store.updateEvent(existing.commitment, { status: 'queued', reason: null });
      return { created: false, event: await view(await store.event(existing.commitment)) };
    }
    if (existing) return { created: false, event: await view(existing) };
    if (a.expiresAt < BigInt(t + c.minExpirySeconds)) refuse(400, 'EXPIRES_TOO_SOON');
    const account = accountKey(a.nftContract, a.tokenId);
    const open = await store.openForAccount(account);
    if (open.length >= c.maxOpenPerAccount) refuse(429, 'TOO_MANY_WAITING');
    const last = open.at(-1);
    // Waiting events of one name form a chain; a new one must follow the last. The answer does not
    // name the waiting one: nobody has been checked against the chain yet here, and its commitment is
    // what 「自分で送る」 (withdraw) takes as the permission (audit 2026-12-09: a stranger could learn it
    // from this answer and take the owner's event out of line).
    if (last && (a.sequence !== BigInt(last.sequence) + 1n || a.previousEventDigest.toLowerCase() !== last.commitment)) {
      refuse(409, 'NOT_AFTER_WAITING');
    }
    const dayStart = Math.floor(t / 86400) * 86400;
    if (await store.countForAccountSince(account, dayStart) >= c.accountDailyLimit) refuse(429, 'ACCOUNT_DAILY_LIMIT');
    if (await store.countOpen() >= c.maxQueue) refuse(503, 'QUEUE_FULL');
    const item = batchItem(decoded, envelopeHex, bound ? input.envelopeSeal : null);
    let reason;
    if (v4) {
      const price = priceOf(a.action, a.tip);
      if (!price) refuse(400, 'BAD_PAYMENT');
      // What this validator receives: the signed tip (or OTHER's 1,000 CAW floor).
      // The floor grows with the body's size (see shared/tip-size.mjs).
      const floor = tipFloor + sizeTipCaw(encode(decoded.body).length, tipPerKbCaw, tipFreeBodyBytes);
      if (price.toValidator < floor) refuse(400, 'TIP_TOO_LOW', { minTipCaw: String(floor) });
      // The contract decides with the waiting events of this name before it
      // (their order and their CAW), so simulate them together.
      const together = [...open.map((row) => itemFromStore(row.item)), item];
      reason = Number((await chain.simulate(together)).at(-1));
      // Bound v2 windows: not yet valid (15). The contract says 15 before it checks the owner, the
      // signature or the Deposit, so such an event has not been checked at all: it is never queued
      // (audit 2026-12-09: anyone could queue an event with a far-off start for any name, which then
      // blocked that name's real events here and, fifty of them, every batch). A window that starts
      // within a minute is read once more (this node a block behind the page's); otherwise refused.
      if (reason === SKIP_NOT_YET_VALID && a.issuedAt !== undefined && a.issuedAt <= BigInt(t) + NOT_YET_VALID_SLACK_SECONDS) {
        await wait(LOW_BALANCE_RETRY_MS);
        reason = Number((await chain.simulate(together)).at(-1));
      }
      // A Deposit made a moment ago may not have reached the node this validator reads yet
      // (2026-12-09: a post right after a Deposit was refused). Read once more after a short wait.
      if (reason === SKIP_LOW_CAW_BALANCE) {
        await wait(LOW_BALANCE_RETRY_MS);
        reason = Number((await chain.simulate(together)).at(-1));
      }
      // A validator mismatch (13) cannot occur here (foreign events are dropped above), but if the
      // contract reports one, drop the event the same way instead of treating it as an error.
      if (reason === SKIP_VALIDATOR) {
        console.log('validator: dropping event ' + decoded.commitment + ' the contract names for another validator (SKIP_VALIDATOR)');
        return { created: false, dropped: true, reason: 'SKIP_VALIDATOR', event: {
          commitment: decoded.commitment, status: 'dropped', reason: 'SKIP_VALIDATOR',
          txHash: null, commitIndex: null, account, held: null } };
      }
    } else {
      reason = Number(await chain.checkEvent(item));
    }
    if (reason !== 0) refuse(400, SKIP_REASONS[reason] || 'REJECTED_BY_ANCHOR');
    const row = {
      commitment: decoded.commitment, account, envelope: envelopeHex, item: storedItem(item),
      sequence: Number(a.sequence), previous: a.previousEventDigest.toLowerCase(),
      expires_at: Number(a.expiresAt), received_at: t, received_block: await chain.blockNumber()
    };
    if (!await store.insertEvent(row)) {
      // Another request for the same name got in first.
      const again = await store.event(decoded.commitment);
      if (again) return { created: false, event: await view(again) };
      refuse(409, 'NOT_AFTER_WAITING');
    }
    return { created: true, event: await view(await store.event(decoded.commitment)) };
  }

  /**
   * 「自分で送る」: the owner will send this event from their own wallet, so the
   * validator takes it out of line, but only while it has not started sending
   * it. Taken under the sending lock, so no batch can pick it up meanwhile.
   * Knowing the commitment is the permission: before it is on chain, only the
   * page that handed it over has it.
   */
  async function withdraw(commitment) {
    if (!/^0x[0-9a-f]{64}$/.test(String(commitment))) refuse(400, 'BAD_REQUEST');
    await store.init();
    const holder = id();
    let locked = false;
    for (let i = 0; i < 40 && !(locked = await store.lock('flush', holder, now(), now() + c.lockSeconds)); i++) await sleep(250);
    if (!locked) refuse(503, 'BUSY');
    try {
      const row = await store.event(commitment);
      if (!row) refuse(404, 'NOT_FOUND');
      if (row.status === 'queued') await store.updateEvent(commitment, { status: 'withdrawn', reason: 'OWNER_SENDS' });
      return await view(await store.event(commitment));
    } finally {
      await store.unlock('flush', holder);
    }
  }

  async function status(commitment) {
    if (!/^0x[0-9a-f]{64}$/.test(String(commitment))) refuse(400, 'BAD_REQUEST');
    await store.init();
    const row = await store.event(commitment);
    if (!row) refuse(404, 'NOT_FOUND');
    return view(row);
  }

  async function health() {
    await store.init();
    const t = now();
    const out = {
      ok: true, address: chain.address, chainId: c.chainId, anchorAddress, anchorVersion,
      waiting: await store.countOpen(), spentTodayWei: String(await store.spent(utcDay(t))),
      dailyLimitWei: String(c.dailyLimitWei), maxBatch: c.maxBatch
    };
    if (v4) {
      // What the screen puts in the signature: the tip floor and where tips go.
      out.validatorName = { contract: getAddress(c.validatorName.contract), tokenId: String(BigInt(c.validatorName.tokenId)) };
      out.minTipCaw = String(tipFloor);
      // Added for each started 1,024 bytes of body beyond tipFreeBodyBytes.
      out.tipPerKbCaw = String(tipPerKbCaw);
      out.tipFreeBodyBytes = tipFreeBodyBytes;
      out.minTipWei = String(c.minTipWei);
      out.cawPer42 = String(c.cawPer42);
    }
    if (bound) out.anchorFormat = c.anchorFormat;
    return out;
  }

  // ---- sending ---------------------------------------------------------
  const committedFields = (found) => ({ status: 'committed', tx_hash: found.txHash, commit_index: String(found.commitIndex) });

  async function settle(batch, receipt) {
    const rows = await store.batchEvents(batch);
    const cost = BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice);
    if (Number(receipt.status) !== 1) {
      const updates = rows.map((row) => {
        const attempts = row.attempts + 1;
        return [row.commitment, attempts >= c.maxAttempts
          ? { status: 'failed', reason: 'BATCH_REVERTED', attempts, batch_id: null }
          : { status: 'queued', attempts, batch_id: null }];
      });
      await store.settleBatch(batch.id, utcDay(now()), cost, updates,
        { state: 'reverted', cost_wei: String(cost), block_number: receipt.blockNumber });
      return;
    }
    // CAWDBPAnchorV3 emits exactly one log per item, in item order.
    if (!Array.isArray(receipt.outcomes) || receipt.outcomes.length !== rows.length) {
      await store.recordBatchSpend(batch.id, utcDay(now()), cost);
      throw new Error('Receipt does not match the batch');
    }
    const updates = rows.map((row, i) => {
      const out = receipt.outcomes[i];
      if (out.kind === 'committed') {
        return [row.commitment, { status: 'committed', tx_hash: receipt.hash, commit_index: String(out.commitIndex) }];
      }
      // Bound v2 skip reasons 13-15 (should be rare: the queue is filtered by
      // signed validator and batches are simulated before sending).
      if (Number(out.reason) === SKIP_NOT_YET_VALID) {
        // 15: its signed window has not started yet — not an error and not
        // dropped: back in line, eligible for a later batch.
        console.log('validator: event ' + row.commitment + ' not yet valid (SKIP_NOT_YET_VALID); keeping it queued for a later batch');
        return [row.commitment, { status: 'queued', reason: 'SKIP_NOT_YET_VALID', batch_id: null }];
      }
      if (Number(out.reason) === SKIP_VALIDATOR) {
        // 13: the event belongs to another validator and stays eligible
        // elsewhere — not an error; it is not retried here.
        console.log('validator: event ' + row.commitment + ' skipped for another validator (SKIP_VALIDATOR); not an error, leaving it to that validator');
        return [row.commitment, { status: 'skipped', tx_hash: receipt.hash, reason: 'SKIP_VALIDATOR' }];
      }
      if (Number(out.reason) === SKIP_TTL) {
        // 14: the signed window is invalid / longer than MAX_EVENT_TTL —
        // permanently undeliverable, drop it.
        console.log('validator: event ' + row.commitment + ' has an invalid or too-long signed window (SKIP_TTL); dropping it permanently');
        return [row.commitment, { status: 'skipped', tx_hash: receipt.hash, reason: 'SKIP_TTL' }];
      }
      return [row.commitment, { status: 'skipped', tx_hash: receipt.hash, reason: SKIP_REASONS[out.reason] || 'SKIPPED' }];
    });
    await store.settleBatch(batch.id, utcDay(now()), cost, updates,
      { state: 'mined', cost_wei: String(cost), block_number: receipt.blockNumber });
  }

  async function requeue(batch, state) {
    const rows = await store.batchEvents(batch);
    const found = await chain.findCommitted(rows);
    await store.updateEvents(rows.map((row) => [row.commitment, found.has(row.commitment)
      ? committedFields(found.get(row.commitment))
      : { status: 'queued', batch_id: null }]));
    await store.updateBatch(batch.id, { state });
  }

  /** The batch sent earlier: 'DONE' when it is settled, otherwise why to wait. */
  async function resolve(batch) {
    if (batch.tx_hash) {
      const receipt = await chain.receipt(batch.tx_hash);
      if (receipt) { await settle(batch, receipt); return 'DONE'; }
    }
    // No receipt. Only one batch is ever unsettled, so its nonce tells what happened.
    const confirmed = await chain.confirmedNonce();
    if (confirmed > batch.nonce) {
      if (!batch.tx_hash) {
        await requeue(batch, 'mined_unknown'); // Sent, but the hash was never stored.
        return 'DONE';
      }
      // The nonce is used, yet this hash has no receipt: a late receipt, or another
      // transaction took the nonce (replaced, e.g. sped up or cancelled elsewhere).
      // Wait a while for the receipt, then settle it as replaced: events found on
      // chain are committed, the rest go back in line. Waiting forever would stop
      // every later batch (audit, round 2, new 4).
      if (now() - batch.sent_at < c.stuckAfterSeconds) return 'WAITING_FOR_RECEIPT';
      await requeue(batch, 'replaced');
      return 'DONE';
    }
    if (now() - batch.sent_at < c.stuckAfterSeconds) return 'WAITING_FOR_BLOCK';
    await requeue(batch, 'dropped'); // The next batch reuses this nonce, so at most one is mined.
    return 'DONE';
  }

  /** Pick what goes into the next batch; mark what can no longer be sent. */
  async function pick() {
    const rows = await store.queued(c.maxBatch * 2);
    if (!rows.length) return [];
    const parents = new Map((await store.events([...new Set(rows.map((r) => r.previous).filter((p) => p !== ZERO))]))
      .map((row) => [row.commitment, row.status]));
    // Already anchored by someone else (e.g. the owner used 「自分で送る」)?
    const found = await chain.findCommitted(rows);
    const failed = new Set(), updates = [], ready = [];
    let bytes = 0;
    const t = now();
    for (const row of rows) {
      const parent = parents.get(row.previous);
      let problem = null;
      // A withdrawn parent is being sent by its owner; the chain decides.
      if (failed.has(row.previous) || (parent && !['queued', 'sending', 'committed', 'withdrawn'].includes(parent))) problem = 'PARENT_FAILED';
      else if (row.expires_at < t + c.sendMarginSeconds) problem = 'EXPIRED';
      if (problem) {
        updates.push([row.commitment, { status: problem === 'EXPIRED' ? 'expired' : 'rejected', reason: problem }]);
        failed.add(row.commitment);
        continue;
      }
      if (found.has(row.commitment)) { updates.push([row.commitment, committedFields(found.get(row.commitment))]); continue; }
      let item;
      // Checked when it was accepted; the stored copy is the one sent (the contract checks it again).
      try { item = row.item ? itemFromStore(row.item) : batchItem(decodeEnvelope(row.envelope), row.envelope);
        if (bound && !verifyBoundSeal(item.auth,item.envelope,item.envelopeSeal,anchorAddress,
          delegating ? recoverEventSigner(item.auth, item.signature, anchorAddress) : item.auth.owner)) refuse(400,"BAD_ENVELOPE_SEAL");
      } catch (error) {
        updates.push([row.commitment, { status: 'rejected', reason: error.code || 'INVALID_EVENT' }]);
        failed.add(row.commitment);
        continue;
      }
      if (v4 && !isForValidator(item.auth, c.validatorName)) {
        // Signed for a different validator: never submit it here and do not
        // treat it as an error — leave it queued (it stays eligible for its
        // own validator) and log why it is not in this batch. Batches are
        // therefore always grouped by signed validator: only this
        // validator's own-name events are ever built into one.
        const signed = signedValidatorOf(item.auth);
        console.log('validator: leaving event ' + row.commitment + ' out of the batch: signed for validator ' +
          signed.contract + ':' + signed.tokenId + ', not this validator');
        continue;
      }
      const size = (row.envelope.length - 2) / 2;
      if (ready.length >= c.maxBatch || bytes + size > c.maxBatchBytes) break;
      bytes += size;
      ready.push({ row, item });
    }
    await store.updateEvents(updates);
    return ready;
  }

  /**
   * Settle the last batch, then send the next one. Run by a timer (PC) or a
   * Cron Trigger (Cloudflare). Ownership is checked again by the contract
   * itself: an item whose name changed hands is skipped, not sent by mistake.
   */
  async function flush() {
    await store.init();
    const holder = id();
    if (!await store.lock('flush', holder, now(), now() + c.lockSeconds)) return { state: 'BUSY' };
    try {
      const result = await sendRound();
      await store.setMeta('flush', { state: result.state, at: now() });
      return result;
    } finally {
      await store.unlock('flush', holder);
    }
  }

  async function sendRound() {
    const open = await store.openBatch();
    if (open) {
      const outcome = await resolve(open);
      if (outcome !== 'DONE') return { state: outcome, batchId: open.id, txHash: open.tx_hash || null };
    }
    let ready = await pick();
    if (v4 && ready.length) ready = await keepWhatTheContractTakes(ready);
    if (!ready.length) return { state: 'IDLE' };
    // Gas-estimated splitting: one batch is sent per round, so close the
    // batch at the last event that still fits the safety target; the rest
    // stay queued for the next round. A single event that alone exceeds the
    // target is marked failed inside splitByGas and the rest still go.
    const split = await splitByGas(ready);
    ready = split.ready;
    if (!ready.length) return { state: 'IDLE' };
    const items = ready.map((x) => x.item);
    const estimate = split.estimate || await chain.estimateBatch(items);
    if (await store.spent(utcDay(now())) + estimate.costWei > c.dailyLimitWei) return { state: 'DAILY_LIMIT', waiting: ready.length };
    if (await chain.balance() < estimate.costWei) return { state: 'LOW_BALANCE', waiting: ready.length };
    const nonce = await chain.confirmedNonce();
    const batch = { id: id(), nonce, sent_at: now(), state: 'sending' };
    // Record the batch before sending, so a crash in between is noticed by nonce.
    await store.createBatch(batch, ready.map((x) => x.row.commitment));
    let txHash;
    try {
      ({ txHash } = await chain.sendBatch(items, { nonce, gasLimit: estimate.gasLimit, gasPrice: estimate.gasPrice }));
    } catch (error) {
      // Not known to be sent: keep the batch; resolve() decides by nonce next time.
      return { state: 'SEND_UNCERTAIN', batchId: batch.id, error: error.shortMessage || error.message };
    }
    await store.updateBatch(batch.id, { tx_hash: txHash });
    return { state: 'SENT', batchId: batch.id, txHash, count: items.length };
  }

  /**
   * V4: simulate the batch and drop what the contract would skip, so no gas is
   * paid for it. Dropped events go back to the owner (status rejected, with the
   * contract's reason). One exception: an event whose earlier event is being
   * sent by its owner (「自分で送る」) waits, because that one is not anchored yet.
   */
  async function keepWhatTheContractTakes(ready) {
    const reasons = (await chain.simulate(ready.map((x) => x.item))).map(Number);
    const parents = new Map((await store.events([...new Set(ready.map((x) => x.row.previous).filter((p) => p !== ZERO))]))
      .map((row) => [row.commitment, row.status]));
    const keep = [], updates = [];
    ready.forEach((x, i) => {
      if (reasons[i] === 0) { keep.push(x); return; }
      if (reasons[i] === SKIP_SEQUENCE && parents.get(x.row.previous) === 'withdrawn') return;
      if (reasons[i] === SKIP_NOT_YET_VALID) {
        // 15: signed window not started — keep eligible for a later batch:
        // not in this batch, not dropped, no status change.
        console.log('validator: event ' + x.row.commitment + ' not yet valid (SKIP_NOT_YET_VALID); keeping it queued for a later batch');
        return;
      }
      if (reasons[i] === SKIP_VALIDATOR) {
        // 13: belongs to another validator — not an error, do not drop it as
        // rejected; leave it queued (the queue filter normally prevents this).
        console.log('validator: event ' + x.row.commitment + ' is for another validator (SKIP_VALIDATOR); leaving it queued, not submitting it');
        return;
      }
      // 14 (SKIP_TTL) and every other reason: permanently undeliverable as
      // signed — for 14 the window itself is invalid/too long, so waiting
      // can never fix it. Drop it back to the owner as rejected, with a log
      // line for 14 so an operator can see the permanent drop.
      if (reasons[i] === SKIP_TTL) {
        console.log('validator: event ' + x.row.commitment + ' has an invalid or too-long signed window (SKIP_TTL); dropping it permanently');
      }
      updates.push([x.row.commitment, { status: 'rejected', reason: SKIP_REASONS[reasons[i]] || 'REJECTED_BY_ANCHOR' }]);
    });
    await store.updateEvents(updates);
    // Nothing left: done (the contract refuses an empty batch, even in a simulation; audit 2026-12-09).
    if (!keep.length || keep.length === ready.length) return keep;
    // Without the dropped ones the rest may change (e.g. a later event of the
    // same name); check once more and send only what is still taken. The
    // same 13/14/15 handling applies to the second pass.
    const again = (await chain.simulate(keep.map((x) => x.item))).map(Number);
    const keep2 = [], updates2 = [];
    keep.forEach((x, i) => {
      if (again[i] === 0) { keep2.push(x); return; }
      if (again[i] === SKIP_TTL) {
        console.log('validator: event ' + x.row.commitment + ' has an invalid or too-long signed window (SKIP_TTL); dropping it permanently');
        updates2.push([x.row.commitment, { status: 'rejected', reason: 'SKIP_TTL' }]);
      }
      // Any other second-pass skip (including 13/15): leave it queued for a
      // later round rather than sending or dropping it now.
    });
    await store.updateEvents(updates2);
    return keep2;
  }

  /** The gas safety target for one batch: config, else 90% of a chain-reported block limit, else the default. */
  async function gasTarget() {
    let target = c.batchGasTarget === undefined || c.batchGasTarget === null ? DEFAULT_GAS_TARGET : BigInt(c.batchGasTarget);
    if (typeof chain.blockGasLimit === 'function') {
      try {
        const limit = BigInt(await chain.blockGasLimit());
        if (limit > 0n) {
          const ninety = limit * 90n / 100n;
          if (ninety < target) target = ninety;
        }
      } catch { /* no usable limit from the chain: keep the configured/default target */ }
    }
    return target;
  }

  /**
   * Greedy gas-estimated batch building (Part B). Walk `ready` in queue
   * order; tentatively add each event and re-estimate the candidate batch
   * with the exact items (chain.estimateBatch, i.e. eth_estimateGas of
   * publishEvents from this validator's own account, via chain.mjs). If the
   * candidate would exceed the safety target, close the current batch (the
   * remaining events stay queued for the next round). A single event that
   * alone exceeds the target never loops: it is marked failed
   * (EVENT_TOO_LARGE, visible via the status API) with a log line, and the
   * rest of the queue is still considered. Returns the closed batch and the
   * estimate for exactly those items, so sendRound need not estimate twice.
   * The configured max batch size was already applied by pick().
   */
  async function splitByGas(ready) {
    if (typeof chain.estimateBatch !== 'function') return { ready, estimate: null };
    const target = await gasTarget();
    const current = [];
    let estimate = null;
    const failed = [];
    for (const x of ready) {
      const candidate = [...current, x];
      const est = await chain.estimateBatch(candidate.map((y) => y.item));
      const gas = BigInt(est.gasLimit ?? est.gas ?? est.gasUsed ?? 0n);
      if (gas <= target) { current.push(x); estimate = est; continue; }
      if (current.length) break; // close this batch; x and the rest wait for the next round
      console.log('validator: event ' + x.row.commitment + ' alone estimates ' + gas +
        ' gas, above the safety target ' + target + '; marking it failed (EVENT_TOO_LARGE)');
      failed.push([x.row.commitment, { status: 'failed', reason: 'EVENT_TOO_LARGE' }]);
    }
    if (failed.length) await store.updateEvents(failed);
    return { ready: current, estimate };
  }

  return { accept, status, health, flush, withdraw, config: c };
}

function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
}
