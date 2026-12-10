// SPDX-License-Identifier: AGPL-3.0-or-later
// Anchor V3 on the IDGRAM screen: hand a signed event to the validator, ask
// how it is doing, and decide what an unfinished one means. No wallet here.
import { Interface } from 'ethers';
import { T } from './i18n/index.mjs';

const AUTH = '(uint256 chainId,address nftContract,uint256 tokenId,uint64 transferRevision,uint64 ownershipBlock,' +
  'bytes32 ownershipBlockHash,address owner,uint64 sequence,bytes32 previousEventDigest,bytes32 nonce,uint64 expiresAt,bytes32 bodyDigest)';
export const anchorV3Interface = new Interface([
  'function publishEvents((' + AUTH + ' auth,bytes signature,bytes envelope)[] items) returns (uint256 published)',
  'function checkEvent((' + AUTH + ' auth,bytes signature,bytes envelope) item) view returns (uint8)',
  'function nextCommitIndex(address,uint256) view returns (uint64)',
  'event EventCommitted(address indexed nftContract,uint256 indexed tokenId,uint64 indexed commitIndex,bytes32 eventCommitment)',
  'event EventSkipped(uint256 indexed itemIndex,bytes32 eventCommitment,uint8 reason)'
]);
// Anchor V4: the same plus the signed caw.is payment, and the validator's name
// first in publishEvents (an owner sending their own events names their own name).
const AUTH_V4 = AUTH.slice(0, -1) + ',uint8 action,address receiverContract,uint256 receiverTokenId,uint64 tip)';
export const anchorV4Interface = new Interface([
  'function publishEvents(address validatorContract,uint256 validatorTokenId,(' + AUTH_V4 + ' auth,bytes signature,bytes envelope)[] items) returns (uint8[] reasons)',
  'function checkEvent((' + AUTH_V4 + ' auth,bytes signature,bytes envelope) item) view returns (uint8)',
  'function nextCommitIndex(address,uint256) view returns (uint64)',
  'function lastCommitment(address,uint256) view returns (bytes32)',
  'function balanceOf(address collection,uint256 tokenId) view returns (uint256)',
  'function deposit(address collection,uint256 tokenId,uint256 amount)',
  'function withdraw(address collection,uint256 tokenId,uint256 amount)',
  'function token() view returns (address)',
  'event EventCommitted(address indexed nftContract,uint256 indexed tokenId,uint64 indexed commitIndex,bytes32 eventCommitment)',
  'event EventSkipped(uint256 indexed itemIndex,bytes32 eventCommitment,uint8 reason)'
]);
// Bound v2: the auth also signs the validator name and issuedAt (after tip).
const AUTH_V4_BOUND = AUTH_V4.slice(0, -1) + ',address validatorContract,uint256 validatorTokenId,uint64 issuedAt)';
export const anchorV4BoundInterface = new Interface([
  ...anchorV4Interface.fragments.filter(f=>!['publishEvents','checkEvent'].includes(f.name)),
  'function publishEvents(address validatorContract,uint256 validatorTokenId,(' + AUTH_V4_BOUND + ' auth,bytes signature,bytes envelope,bytes envelopeSeal)[] items) returns (uint8[] reasons)',
  'function checkEvent((' + AUTH_V4_BOUND + ' auth,bytes signature,bytes envelope,bytes envelopeSeal) item) view returns (uint8)',
  'function withdrawAll(address collection,uint256 tokenId) returns (uint256)',
  // Posting keys (bound-v3, BOUND_VERSION 3, docs/DELEGATION.md). Not in a bound-v1 contract.
  'function setDelegate(address collection,uint256 tokenId,address key,uint64 expiresAt,uint64 dailyCap,uint32 scope)',
  'function revokeDelegate(address collection,uint256 tokenId,address key)',
  'function revokeAllDelegates(address collection,uint256 tokenId)',
  'function delegationOf(address collection,uint256 tokenId,address key) view returns (uint64 transferRevision,uint64 expiresAt,uint64 dailyCap,uint32 epoch,uint32 scope,uint64 day,uint64 spent)',
  'function delegateEpoch(address collection,uint256 tokenId) view returns (uint32)',
  // RC3 (2026-12-07): a revoked key is never set again (setDelegate fails with KeyWasRevoked).
  'function keyRevoked(address collection,uint256 tokenId,address key) view returns (bool)',
  'error KeyWasRevoked()'
]);
const SKIPPED = anchorV3Interface.getEvent('EventSkipped').topicHash;
export const SKIP_REASONS = ['OK', 'COLLECTION_NOT_ALLOWED', 'WRONG_CHAIN', 'EXPIRED', 'BAD_ENVELOPE', 'BAD_SIGNATURE', 'NOT_OWNER', 'INDEX_FULL',
  'SEQUENCE_MISMATCH', 'BAD_PAYMENT', 'LOW_CAW_BALANCE', 'BAD_ENVELOPE_SEAL', 'TRANSFER_REVISION_MISMATCH',
  // Bound v2 (contract SKIP_VALIDATOR / SKIP_TTL / SKIP_NOT_YET_VALID).
  'VALIDATOR_MISMATCH', 'INVALID_TTL', 'NOT_YET_VALID',
  // Bound v3 (posting keys): the key is not live or the action is outside its scope (16), its daily cap (17).
  'DELEGATE_NOT_ALLOWED', 'DELEGATE_DAILY_LIMIT'];
const FIELDS = ['chainId', 'nftContract', 'tokenId', 'transferRevision', 'ownershipBlock', 'ownershipBlockHash', 'owner',
  'sequence', 'previousEventDigest', 'nonce', 'expiresAt', 'bodyDigest'];
const PAYMENT_FIELDS = ['action', 'receiverContract', 'receiverTokenId', 'tip'];
const BOUND_FIELDS = ['validatorContract', 'validatorTokenId', 'issuedAt'];
const NUMBERS = ['chainId', 'tokenId', 'transferRevision', 'ownershipBlock', 'sequence', 'expiresAt', 'receiverTokenId', 'tip', 'validatorTokenId', 'issuedAt'];

/** What the pending record keeps of a signed event (strings only, for localStorage). */
export function keptItem(signed) {
  const names = [...FIELDS,
    ...(signed.fields.action === undefined ? [] : PAYMENT_FIELDS),
    ...(signed.fields.validatorContract === undefined ? [] : BOUND_FIELDS)];
  return {
    auth: Object.fromEntries(names.map((name) => [name, String(signed.fields[name])])),
    signature: signed.signature, envelope: signed.bytes, ...(signed.envelopeSeal ? { envelopeSeal: signed.envelopeSeal } : {})
  };
}
/** The publishEvents item back from keptItem. */
export function itemOf(kept) {
  const auth = { ...kept.auth };
  for (const name of NUMBERS) if (auth[name] !== undefined) auth[name] = BigInt(auth[name]);
  if (auth.action !== undefined) auth.action = Number(auth.action);
  return { auth, signature: kept.signature, envelope: kept.envelope, ...(kept.envelopeSeal ? { envelopeSeal: kept.envelopeSeal } : {}) };
}

/** The reason in a receipt's EventSkipped for this event, or null. */
export function skippedIn(receipt, anchor, commitment) {
  for (const log of receipt?.logs || []) {
    if (String(log.address).toLowerCase() !== String(anchor).toLowerCase() || log.topics?.[0] !== SKIPPED) continue;
    const parsed = anchorV3Interface.parseLog(log);
    if (String(parsed.args.eventCommitment).toLowerCase() === String(commitment).toLowerCase()) {
      return SKIP_REASONS[Number(parsed.args.reason)] || 'SKIPPED';
    }
  }
  return null;
}

/** The validator, through this PC's server (same origin). */
export function validatorClient(baseUrl, { fetcher = (...args) => fetch(...args) } = {}) {
  async function call(path, init) {
    let response;
    try { response = await fetcher(baseUrl + path, { cache: 'no-store', ...init }); }
    catch { return { reached: false }; }
    let body = null;
    try { body = await response.json(); } catch { /* empty */ }
    return { reached: true, status: response.status, body };
  }
  return {
    hand: (envelope, envelopeSeal) => call('/v1/events', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ envelope, ...(envelopeSeal ? { envelopeSeal } : {}) })
    }),
    status: (commitment) => call('/v1/events/' + commitment),
    // 「自分で送る」: out of the validator's line first, so it is not sent twice.
    withdraw: (commitment) => call('/v1/events/' + commitment + '/withdraw', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
    }),
    health: () => call('/v1/health')
  };
}

const VALIDATOR_WORDS = {
  NOT_OWNER: T('この CAW NAME は、署名したウォレットの持ち物ではありません。'),
  EXPIRES_TOO_SOON: T('署名の期限が近すぎます。もう一度やり直してください。'),
  EXPIRED: T('署名の期限が切れました。もう一度やり直してください。'),
  SIGNATURE_EXPIRED: T('署名の期限が切れました。もう一度やり直してください。'),
  NOT_AFTER_WAITING: T('同じ CAW NAME の前の記録が、まだバリデーターで待っています。記録されてから、もう一度お試しください。'),
  TOO_MANY_WAITING: T('同じ CAW NAME で待っている記録が多すぎます。記録されてから、もう一度お試しください。'),
  ACCOUNT_DAILY_LIMIT: T('今日この CAW NAME で記録できる回数の上限に達しました。明日もう一度お試しください。'),
  QUEUE_FULL: T('バリデーターが混み合っています。少し待ってから、もう一度お試しください。'),
  ORIGIN_NOT_ALLOWED: T('このページからはバリデーターに渡せません（バリデーターの設定を確認してください）。'),
  UPSTREAM_ERROR: T('バリデーターがチェーンを読めませんでした。少し待ってから、もう一度お試しください。'),
  PARENT_FAILED: T('同じ CAW NAME の前の記録が失敗したため、この記録は送られませんでした。もう一度やり直してください。'),
  BATCH_REVERTED: T('バリデーターの取引が失敗し、記録されませんでした。もう一度やり直してください。'),
  LOW_BALANCE: T('送り役のウォレットの 42 が足りないため、送れずに待っています。送り役に 42 を入れると、自動で送られます。'),
  DAILY_LIMIT: T('送り役が今日使ってよい 42 の上限に達したため、送れずに待っています（UTC の日付が変わると再開します）。'),
  // Anchor V4 (CAW payments).
  TIP_TOO_LOW: T('送り役へのチップが、送り役の決めた最低額より少ないため受け付けられませんでした。画面を更新して、もう一度お試しください。'),
  LOW_CAW_BALANCE: T('この CAW NAME に Deposit した CAW が足りません。「CAW Deposit」で Deposit してから、もう一度お試しください。'),
  SEQUENCE_MISMATCH: T('記録の順番が合いません（前の記録がまだ届いていないか、ほかの記録が先に入りました）。画面を更新して、もう一度やり直してください。'),
  BAD_PAYMENT: T('支払いの情報が正しくありません。画面を更新して、もう一度やり直してください。'),
  PAYMENT_MISMATCH: T('支払いの情報と記録の中身が合いません。CAW は引かれましたが、記録は表示されません。'),
  // Bound v2 skip reasons 13/14/15.
  VALIDATOR_MISMATCH: T('この記録は、別の送り役の名前あてに署名されています。送り役が自分の名前で送ることはできません。署名した相手の送り役に渡すか、自分の名前あてに署名し直してください。'),
  INVALID_TTL: T('署名の有効期間が長すぎるか、正しくありません（上限は7日間です）。もう一度署名し直してください。'),
  NOT_YET_VALID: T('署名の有効期間がまだ始まっていません。期間が始まってから、もう一度お試しください。'),
  // Bound v3 (posting keys, docs/DELEGATION.md): skip reasons 16/17, and the Indexer's reasons.
  DELEGATE_NOT_ALLOWED: T('この端末の鍵は、いまこの記録を任されていません（取り消された・期限が切れた・任せる範囲の外）。設定の「この端末で投稿する」で確かめてください。'),
  DELEGATE_DAILY_LIMIT: T('この端末の鍵で今日使える CAW の上限に達しました。UTC の日付が変わる（日本時間の 9 時）と戻ります。'),
  DELEGATE_UNKNOWN: T('この端末の鍵は、この CAW NAME に許可されていません。'),
  DELEGATE_NOT_LIVE: T('この端末の鍵は、いまこの記録を任されていません（取り消された・期限が切れた・任せる範囲の外）。設定の「この端末で投稿する」で確かめてください。'),
  DELEGATE_SCOPE: T('この端末の鍵には、この種類の記録を任せていません。'),
  DELEGATE_LIMIT: T('この端末の鍵で今日使える CAW の上限に達しました。UTC の日付が変わる（日本時間の 9 時）と戻ります。')
};
/** Plain words for a validator's error or skip code. */
export function validatorWords(code) {
  return VALIDATOR_WORDS[code] || T('バリデーターが受け付けませんでした（{code}）。', { code: String(code || T('不明')) });
}

/**
 * An event handed to the validator, after reading the Indexer (brought to the
 * head), the validator and the chain's time. Returns:
 *   'recorded'     the Indexer shows it
 *   'wait'         on its way (validator has it, or on chain but not yet indexed)
 *   'failed'       will not be recorded (reason in `reason`); the stop can be lifted
 *   'unknown'      validator not reachable and the deadline not passed yet
 */
export function handedVerdict({ indexed, validator, chainTime, expiresAt }) {
  if (indexed) return { verdict: 'recorded' };
  const state = validator?.reached && validator.status === 200 ? validator.body?.status : null;
  if (state === 'committed') return { verdict: 'wait' };
  if (['skipped', 'rejected', 'expired', 'failed'].includes(state)) return { verdict: 'failed', reason: validator.body.reason || state.toUpperCase() };
  // Past its deadline (by the chain's own clock) nothing can record it any more,
  // and the Indexer has read up to the head: it was not recorded.
  if (chainTime != null && BigInt(chainTime) > BigInt(expiresAt)) return { verdict: 'failed', reason: 'EXPIRED' };
  if (state === 'queued' || state === 'sending') return { verdict: 'wait' };
  return { verdict: 'unknown' };
}
