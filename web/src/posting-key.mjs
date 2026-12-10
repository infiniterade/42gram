// SPDX-License-Identifier: AGPL-3.0-or-later
// Posting keys (投稿用の鍵, docs/DELEGATION.md; anchor bound-v3).
//
// A key made in this browser and kept only here (IndexedDB). The CAW NAME's
// holder lets it sign the name's records once, with setDelegate in MetaMask:
// which kinds (scope), how much CAW a UTC day (dailyCap) and until when
// (expiresAt). After that this browser signs records itself and hands them to
// the validator (送り役); MetaMask is not opened. The key can never withdraw,
// move the name or set keys (the contract does not let it). The holder can take
// it back at any time (revokeDelegate, or revokeAllDelegates for every key).
//
// This file holds the parts with no screen: the scope bits, a key's state on
// the chain, the permit link, the key store and the transactions' data.
import { Interface, Wallet, getAddress } from 'ethers';
import { PROFILE_KEY_BIT } from './profile-schema.mjs';
import { ACTION_OF_KIND } from './caw-payments.mjs';
import { anchorV4BoundInterface } from './anchor-v3.mjs';
import { T } from './i18n/index.mjs';

/** The contract's longest permission (MAX_DELEGATION, 365 days) and the suggested one. */
export const MAX_DAYS = 365;
export const DEFAULT_DAYS = 90;
/**
 * The daily cap: whole CAW a UTC day (cost plus tip). Chosen by about how many records a day
 * (2026-12-06, the owner): one post is about 30,000 CAW (5,000 and the sender's tip of 25,200; a ❤ a
 * little less, a follow more). Suggested: 50 a day. 上限なし is the largest cap the contract keeps
 * (it refuses 0), so it is never reached: a stolen key could then spend the whole Deposit.
 */
export const RECORD_CAW = 30000n;
export const MAX_CAP = (1n << 64n) - 1n;
export const NO_CAP = MAX_CAP;
export const isNoCap = (cap) => { try { return BigInt(cap) >= NO_CAP; } catch { return false; } };
export const CAP_CHOICES = Object.freeze([
  { id: 'day10', records: 10, cap: 10n * RECORD_CAW },
  { id: 'day50', records: 50, cap: 50n * RECORD_CAW },
  { id: 'none', cap: NO_CAP },
  { id: 'custom', cap: null }
]);
export const DEFAULT_CAP_CHOICE = 'day50';
export const DEFAULT_CAP = 50n * RECORD_CAW;
const DAY = 86400;

/**
 * Bits 0-7: the caw.is action (checked by the contract). Bits 8-11: the kinds
 * inside OTHER (7), which only the Indexer reads (the same numbers as
 * indexer/src/core.mjs DELEGATE_BODY_BITS).
 */
export const BODY_BITS = Object.freeze({ 'post.update': 8, 'post.delete': 9, 'post.unrecaw': 10, 'post.bad': 11, 'post.unbad': 11 });
/** Bits 0-7 the contract accepts (DELEGATE_ACTION_BITS, 0xBF: 6 is not an event). */
export const ACTION_BITS = 0xBF;

/** What the holder can choose to give a key, in the order shown. */
export const SCOPE_CHOICES = Object.freeze([
  { id: 'post', kinds: ['post.create'] },
  { id: 'like', kinds: ['post.like', 'post.unlike'] },
  { id: 'recaw', kinds: ['post.recaw', 'post.unrecaw'] },
  { id: 'follow', kinds: ['account.follow', 'account.unfollow'] },
  { id: 'bad', kinds: ['post.bad', 'post.unbad'] },
  { id: 'edit', kinds: ['post.update'] },
  { id: 'delete', kinds: ['post.delete'] },
  // Not on the chain: the photo server takes the key's signature for these (profile-schema.mjs, 2026-12-06).
  { id: 'profile', kinds: [], bits: (1 << PROFILE_KEY_BIT) >>> 0 }
]);
/** Suggested: everything but editing and deleting (a deletion cannot be undone). */
export const DEFAULT_CHOICES = Object.freeze(['post', 'like', 'recaw', 'follow', 'bad', 'profile']);
export const choiceLabel = (id) => ({
  post: T('投稿・返信'), like: T('❤ とその取り消し'), recaw: T('ReCAW とその取り消し'),
  follow: T('フォローとその取り消し'), bad: T('👎 とその取り消し'), edit: T('編集'), delete: T('削除'),
  profile: T('プロフィール・固定・ブロック')
})[id] || id;

/** The bits one kind needs: its action, and the kind inside OTHER when it has one. */
export function bitsOf(kind) {
  const action = ACTION_OF_KIND[kind];
  if (action === undefined) return null;
  const bits = 1 << action;
  return BODY_BITS[kind] === undefined ? bits : bits | (1 << BODY_BITS[kind]);
}
/** True when a key with `scope` may sign a record of `kind`. */
export function covers(scope, kind) {
  const bits = bitsOf(kind);
  return bits !== null && (Number(scope) & bits) === bits;
}
/** The scope for these choices (ids of SCOPE_CHOICES). */
export function scopeOf(ids) {
  let scope = 0;
  for (const choice of SCOPE_CHOICES) {
    if (!ids.includes(choice.id)) continue;
    for (const kind of choice.kinds) scope |= bitsOf(kind);
    if (choice.bits) scope |= choice.bits;
  }
  return scope >>> 0;
}
/** The choices a scope gives in full. */
export const choicesOf = (scope) => SCOPE_CHOICES.filter((c) => (c.bits ? ((Number(scope) & c.bits) >>> 0) === c.bits
  : c.kinds.every((kind) => covers(scope, kind)))).map((c) => c.id);
export const DEFAULT_SCOPE = scopeOf(DEFAULT_CHOICES);

/** setDelegate's own checks, before MetaMask is opened: null, or what is wrong in plain words. */
export function permitProblem({ days, cap, scope }) {
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return T('期限は 1〜{max} 日で選んでください。', { max: MAX_DAYS });
  if (typeof cap !== 'bigint' || cap < 1n || cap > MAX_CAP) return T('1 日の上限は 1 CAW 以上にしてください。');
  const actions = Number(scope) & 0xFF;
  if (!actions || (actions & ~ACTION_BITS) !== 0) return T('任せるものを 1 つ以上選んでください。');
  return null;
}

/**
 * The key's permission as the chain has it now. `d`: delegationOf; `revision`:
 * the name's transferRevision now; `epoch`: delegateEpoch now; `now`: the
 * chain's time (seconds); `revoked`: keyRevoked (RC3; false on an older anchor). state:
 *   'revoked'  taken back (one by one, or with every key): it can never be permitted again,
 *              so this device needs a new key (RC3, review 2026-12-07 L-2)
 *   'none'     never set (or, on an anchor before RC3, taken back one by one)
 *   'old'      the name was moved after it was set
 *   'expired'  past its expiresAt
 *   'live'     the key can sign (within its scope and its cap)
 */
export function delegationStatus(d, { revision, epoch, now, revoked = false }) {
  const expiresAt = BigInt(d?.expiresAt ?? 0);
  if (revoked) return { state: 'revoked' };
  if (!d || expiresAt === 0n) return { state: 'none' };
  const out = {
    expiresAt, dailyCap: BigInt(d.dailyCap), scope: Number(d.scope),
    spentToday: BigInt(d.day ?? -1) === BigInt(Math.floor(Number(now) / DAY)) ? BigInt(d.spent) : 0n
  };
  // Every key was taken back after it was set: the contract will not set it again either.
  if (BigInt(d.epoch) !== BigInt(epoch)) return { state: 'revoked', ...out };
  if (BigInt(d.transferRevision) !== BigInt(revision)) return { state: 'old', ...out };
  if (BigInt(now) > expiresAt) return { state: 'expired', ...out };
  return { state: 'live', ...out, left: out.dailyCap > out.spentToday ? out.dailyCap - out.spentToday : 0n };
}

/** In plain words, why a key that is not live cannot sign (for the screens). */
export function notLiveWords(state) {
  if (state === 'revoked') return T('この端末の鍵は取り消されました。取り消した鍵は、もう許可できません。');
  if (state === 'old') return T('この端末の鍵は使えなくなりました（CAW NAME が移されました）。');
  if (state === 'expired') return T('この端末の鍵の期限が切れました。');
  return T('この端末の鍵は、まだ許可されていないか、取り消されています。');
}

/**
 * The Indexer's view of one key (snapshot.delegations of a bound-v3 Indexer),
 * the same states as delegationStatus. `now`: seconds.
 */
export function indexedStatus(entry, now) {
  if (!entry) return { state: 'none' };
  const out = {
    expiresAt: BigInt(entry.expiresAt), dailyCap: BigInt(entry.dailyCap), scope: Number(entry.scope),
    spentToday: entry.day !== null && entry.day !== undefined && BigInt(entry.day) === BigInt(Math.floor(Number(now) / DAY)) ? BigInt(entry.spent) : 0n
  };
  if (!entry.current) return { state: 'old', ...out };
  if (BigInt(now) > out.expiresAt) return { state: 'expired', ...out };
  return { state: 'live', ...out, left: out.dailyCap > out.spentToday ? out.dailyCap - out.spentToday : 0n };
}
/** The keys the Indexer knows for one name (its accountRef), newest first. */
export function keysOfName(snapshot, accountRef) {
  return (snapshot?.delegations || []).filter((d) => d.accountRef === accountRef)
    .sort((a, b) => (b.setAt?.[0] ?? 0) - (a.setAt?.[0] ?? 0) || (b.setAt?.[2] ?? 0) - (a.setAt?.[2] ?? 0));
}

// ---- the permit link ---------------------------------------------------------
// The device that made the key shows it; the holder opens it where MetaMask is.
// It carries only the CAW NAME's number and the key's address (nothing secret).

/** The address part of the permit link: #/key/permit/<tokenId>/<key>. */
export function permitHash({ tokenId, key }) {
  return '#/key/permit/' + String(BigInt(tokenId)) + '/' + getAddress(key);
}
/** { tokenId, key } from a permit link's hash, or null. */
export function parsePermit(hash) {
  const match = /^#\/key\/permit\/(\d{1,78})\/(0x[0-9a-fA-F]{40})$/.exec(String(hash || ''));
  if (!match) return null;
  try { return { tokenId: String(BigInt(match[1])), key: getAddress(match[2]) }; } catch { return null; }
}

// ---- the transactions (sent by the holder's MetaMask) -------------------------

const iface = anchorV4BoundInterface;
/**
 * setDelegate's data. `now`: the chain's newest block time; expiresAt = now + days (it lands in a
 * later block, so it stays within the contract's 365 days from then).
 */
export function permitData({ nft, tokenId, key, days, cap, scope, now }) {
  const expiresAt = BigInt(now) + BigInt(days) * BigInt(DAY);
  return { expiresAt, data: iface.encodeFunctionData('setDelegate', [getAddress(nft), BigInt(tokenId), getAddress(key), expiresAt, BigInt(cap), Number(scope) >>> 0]) };
}
export const revokeData = ({ nft, tokenId, key }) => iface.encodeFunctionData('revokeDelegate', [getAddress(nft), BigInt(tokenId), getAddress(key)]);
export const revokeAllData = ({ nft, tokenId }) => iface.encodeFunctionData('revokeAllDelegates', [getAddress(nft), BigInt(tokenId)]);

const nftIface = new Interface(['function transferRevision(uint256) view returns (uint64)']);
/**
 * Reads one key's permission from the chain (through `reader`, a JSON-RPC
 * provider) and its state now: delegationStatus plus { d, revision, epoch, now }.
 */
export async function readDelegation({ reader, contracts: C, tokenId, key }) {
  const call = (to, abi, name, args) => reader.call({ to, data: abi.encodeFunctionData(name, args) })
    .then((result) => abi.decodeFunctionResult(name, result));
  const [d, [epoch], [revision], block, revoked] = await Promise.all([
    call(C.anchor, iface, 'delegationOf', [C.nft, BigInt(tokenId), getAddress(key)]),
    call(C.anchor, iface, 'delegateEpoch', [C.nft, BigInt(tokenId)]),
    call(C.nft, nftIface, 'transferRevision', [BigInt(tokenId)]),
    reader.getBlock('latest'),
    // RC3; an anchor before it has no keyRevoked (the call fails): read as not revoked.
    call(C.anchor, iface, 'keyRevoked', [C.nft, BigInt(tokenId), getAddress(key)]).then(([value]) => Boolean(value), () => false)
  ]);
  const raw = { transferRevision: d[0], expiresAt: d[1], dailyCap: d[2], epoch: d[3], scope: d[4], day: d[5], spent: d[6] };
  const now = BigInt(block.timestamp);
  return { ...delegationStatus(raw, { revision, epoch, now, revoked }), d: raw, revision: BigInt(revision), epoch: BigInt(epoch), now, revoked };
}

// ---- the key store (this browser only) -------------------------------------------

/** One key per CAW NAME per anchor in this browser. */
export const keyIdOf = ({ chainId, anchor, nft, tokenId }) =>
  [String(chainId), String(anchor).toLowerCase(), String(nft).toLowerCase(), String(BigInt(tokenId))].join(':');

/** A new key for one CAW NAME: { id, address, privateKey, chainId, anchor, nft, tokenId, createdAt }. */
export function makeKey({ chainId, anchor, nft, tokenId }, now = Date.now()) {
  const wallet = Wallet.createRandom();
  return { id: keyIdOf({ chainId, anchor, nft, tokenId }), address: wallet.address, privateKey: wallet.privateKey,
    chainId: String(chainId), anchor: getAddress(anchor), nft: getAddress(nft), tokenId: String(BigInt(tokenId)), createdAt: now };
}
/** The signer of a kept key. */
export function signerOf(record) {
  const wallet = new Wallet(record.privateKey);
  if (getAddress(wallet.address) !== getAddress(record.address)) throw new Error(T('この端末の鍵を読み取れません。'));
  return wallet;
}

const DB = '42gram-posting-keys', STORE = 'keys';
/**
 * The keys this browser keeps. IndexedDB when there is one; else (tests, or a
 * browser that keeps nothing) only in memory, and `lasting` is false.
 */
export function openKeyStore({ indexedDB = globalThis.indexedDB } = {}) {
  if (!indexedDB) {
    const memory = new Map();
    return {
      lasting: false,
      all: async () => [...memory.values()].map((r) => ({ ...r })),
      get: async (id) => (memory.has(id) ? { ...memory.get(id) } : null),
      put: async (record) => { memory.set(record.id, { ...record }); },
      remove: async (id) => { memory.delete(id); }
    };
  }
  let opened = null;
  const db = () => (opened ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opened = null; reject(request.error || new Error('INDEXEDDB')); };
  }));
  const run = async (mode, work) => {
    const base = await db();
    return new Promise((resolve, reject) => {
      const tx = base.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request?.result);
      tx.onerror = () => reject(tx.error || new Error('INDEXEDDB'));
      tx.onabort = () => reject(tx.error || new Error('INDEXEDDB'));
    });
  };
  return {
    lasting: true,
    all: async () => (await run('readonly', (s) => s.getAll())) || [],
    get: async (id) => (await run('readonly', (s) => s.get(id))) || null,
    put: (record) => run('readwrite', (s) => s.put(record)).then(() => undefined),
    remove: (id) => run('readwrite', (s) => s.delete(id)).then(() => undefined)
  };
}
