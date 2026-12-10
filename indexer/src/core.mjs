// SPDX-License-Identifier: AGPL-3.0-or-later
import { hasDelegation, isBoundFormat, verifyEnvelopeSeal } from '../../shared/bound-envelope.mjs';
import { createHash } from 'node:crypto';
import { decode, encode } from '@ipld/dag-cbor';
import {
  Interface, getAddress, hexlify, keccak256, verifyTypedData
} from 'ethers';

// STRICT-DA / CAWDBP-AWP-0001; never mix the V1 hash-only registry into this feed.
export const ANCHOR_ABI = [
  'function publishEvent(address nftContract,uint256 tokenId,uint64 expectedCommitIndex,bytes32 eventCommitment,bytes envelopeBytes)',
  'event EventCommitted(address indexed nftContract,uint256 indexed tokenId,uint64 indexed commitIndex,bytes32 eventCommitment)'
];
export const TRANSFER_ABI = [
  'event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)'
];
export const anchorInterface = new Interface(ANCHOR_ABI);
// Anchor V3 (src/CAWDBPAnchorV3.sol): signed events in batches, published by
// anyone. The contract checks the owner's signature, the current owner and the
// deadline; everything else is checked here as for V2. Each batch item emits
// exactly one log, in item order: EventCommitted (anchored) or EventSkipped.
export const AUTH_TUPLE = '(uint256 chainId,address nftContract,uint256 tokenId,uint64 transferRevision,uint64 ownershipBlock,' +
  'bytes32 ownershipBlockHash,address owner,uint64 sequence,bytes32 previousEventDigest,bytes32 nonce,uint64 expiresAt,bytes32 bodyDigest)';
export const ANCHOR_V3_ABI = [
  'function publishEvents((' + AUTH_TUPLE + ' auth,bytes signature,bytes envelope)[] items) returns (uint256 published)',
  'event EventCommitted(address indexed nftContract,uint256 indexed tokenId,uint64 indexed commitIndex,bytes32 eventCommitment)',
  'event EventSkipped(uint256 indexed itemIndex,bytes32 eventCommitment,uint8 reason)'
];
export const anchorV3Interface = new Interface(ANCHOR_V3_ABI);
// Anchor V4 (src/CAWDBPAnchorV4.sol): V3 plus caw.is payments. The owner also
// signs four payment fields (EIP-712 domain version '3', envelope v 2). The
// Bound contract (src/CAWDBPAnchorV4Bound.sol, envelope version 2) appends
// three more signed fields after the tip: the validator name the tip may be
// paid to and the signed validity-window start (issuedAt). The
// contract fixes each account's order: an event is anchored only with sequence
// = events anchored so far and previousEventDigest = the last one's commitment.
// So in V4 the sequence counts anchored events, valid or not, as caw.is uses up
// a cawonce for every applied action; body rules stay here.
export const AUTH_V4_TUPLE = AUTH_TUPLE.slice(0, -1) +
  ',uint8 action,address receiverContract,uint256 receiverTokenId,uint64 tip,' +
  'address validatorContract,uint256 validatorTokenId,uint64 issuedAt)';
const SIGNED_ITEM_V4 = '(' + AUTH_V4_TUPLE + ' auth,bytes signature,bytes envelope)';
export const ANCHOR_V4_ABI = [
  'function publishEvents(address validatorContract,uint256 validatorTokenId,' + SIGNED_ITEM_V4 + '[] items) returns (uint8[] reasons)',
  'function checkEvent(' + SIGNED_ITEM_V4 + ' item) view returns (uint8)',
  'function balanceOf(address collection,uint256 tokenId) view returns (uint256)',
  'function nextCommitIndex(address collection,uint256 tokenId) view returns (uint64)',
  'function lastCommitment(address collection,uint256 tokenId) view returns (bytes32)',
  'function deposit(address collection,uint256 tokenId,uint256 amount)',
  'function withdraw(address collection,uint256 tokenId,uint256 amount)',
  'function token() view returns (address)',
  'function totalCaw() view returns (uint256)',
  'event EventCommitted(address indexed nftContract,uint256 indexed tokenId,uint64 indexed commitIndex,bytes32 eventCommitment)',
  'event EventSkipped(uint256 indexed itemIndex,bytes32 eventCommitment,uint8 reason)',
  'event Paid(address indexed nftContract,uint256 indexed tokenId,uint64 indexed commitIndex,uint8 action,address receiverContract,uint256 receiverTokenId,uint256 cost,uint256 toValidator)',
  'event BatchPublished(address indexed validatorContract,uint256 indexed validatorTokenId,address indexed sender,uint256 published)',
  'event Deposited(address indexed collection,uint256 indexed tokenId,address indexed from,uint256 amount)',
  'event Withdrawn(address indexed collection,uint256 indexed tokenId,address indexed to,uint256 amount)'
];
export const anchorV4Interface = new Interface(ANCHOR_V4_ABI);
export const ANCHOR_V4_BOUND_ABI = ANCHOR_V4_ABI.map(x => x.replaceAll('bytes envelope)', 'bytes envelope,bytes envelopeSeal)')).concat([
  'function withdrawAll(address collection,uint256 tokenId) returns (uint256)',
  'function balanceRawOf(address collection,uint256 tokenId) view returns (uint256)',
  'function BOUND_VERSION() view returns (uint256)',
  // Posting keys (bound-v3, BOUND_VERSION 3, docs/DELEGATION.md). Not in a bound-v1 contract.
  'function setDelegate(address collection,uint256 tokenId,address key,uint64 expiresAt,uint64 dailyCap,uint32 scope)',
  'function revokeDelegate(address collection,uint256 tokenId,address key)',
  'function revokeAllDelegates(address collection,uint256 tokenId)',
  'function delegationOf(address collection,uint256 tokenId,address key) view returns (uint64 transferRevision,uint64 expiresAt,uint64 dailyCap,uint32 epoch,uint32 scope,uint64 day,uint64 spent)',
  'function delegateEpoch(address collection,uint256 tokenId) view returns (uint32)',
  'event DelegateSet(address indexed collection,uint256 indexed tokenId,address indexed key,uint64 transferRevision,uint32 epoch,uint64 expiresAt,uint64 dailyCap,uint32 scope)',
  'event DelegateRevoked(address indexed collection,uint256 indexed tokenId,address indexed key)',
  'event DelegatesRevokedAll(address indexed collection,uint256 indexed tokenId,uint32 epoch)'
]);
export const anchorV4BoundInterface = new Interface(ANCHOR_V4_BOUND_ABI);
/** The seal is `signer`'s: the holder's, or (bound-v3) the posting key that signed the event. */
export const verifyBoundSeal = (auth,envelope,seal,anchorAddress,signer=auth.owner) =>
  verifyEnvelopeSeal(auth,envelope,seal,anchorAddress,EIP712_TYPES_V4,signer);
/** Who signed a V4 event's auth (the holder, or in bound-v3 a posting key), as the contract recovers it. */
export function recoverEventSigner(auth, signature, anchorAddress) {
  const domain = { name: 'CAWDBProtocol', version: '3', chainId: BigInt(auth.chainId), verifyingContract: getAddress(anchorAddress) };
  return getAddress(verifyTypedData(domain, EIP712_TYPES_V4, auth, signature));
}
/** The logs that set and revoke posting keys (bound-v3). */
export const DELEGATION_TOPICS = Object.freeze(['DelegateSet', 'DelegateRevoked', 'DelegatesRevokedAll']
  .map((name) => anchorV4BoundInterface.getEvent(name).topicHash));
/**
 * What a posting key may sign (docs/DELEGATION.md): bits 0-7 are the payment actions, checked
 * by the contract; bits 8-11 are kinds inside OTHER, which the contract cannot see, checked here.
 */
// Bit 12 of a key's scope is the photo server's (「プロフィール・固定・ブロック」, web/src/profile-schema.mjs
// PROFILE_KEY_BIT): a new kind here takes bit 13 or above.
export const DELEGATE_BODY_BITS = Object.freeze({
  'post.update': 8, 'post.delete': 9, 'post.unrecaw': 10, 'post.bad': 11, 'post.unbad': 11
});

/** caw.is ActionType numbers (6 = WITHDRAW is not an event in V4). */
export const ACTIONS = Object.freeze({ CAW: 0, LIKE: 1, UNLIKE: 2, RECAW: 3, FOLLOW: 4, UNFOLLOW: 5, OTHER: 7 });
/** The payment kind each IDGRAM event must sign. IDGRAM-only kinds are OTHER. */
export const ACTION_OF_KIND = Object.freeze({
  'post.create': 0, 'post.like': 1, 'post.unlike': 2, 'post.recaw': 3,
  'account.follow': 4, 'account.unfollow': 5,
  'post.unrecaw': 7, 'post.update': 7, 'post.delete': 7,
  // 42GRAM BBS (docs/BBS.md): 👎 Bad and its withdrawal. caw.is has no such action.
  'post.bad': 7, 'post.unbad': 7
});
/** Kinds whose cost partly goes to a receiver name (the post's author, the followed account). */
export const PAID_TO_RECEIVER = Object.freeze([1, 3, 4]);
/**
 * What one event moves, in whole CAW (BigInt), as CAWDBPAnchorV4.priceOf:
 * the caw.is baselines. toValidator is paid on top of cost. null for an unknown kind.
 */
export function priceOf(action, tip = 0n) {
  const t = BigInt(tip);
  const p = { cost: 0n, toDepositors: 0n, toReceiver: 0n, toValidator: t };
  switch (Number(action)) {
    case 0: p.cost = 5000n; p.toDepositors = 5000n; break;
    case 1: p.cost = 2000n; p.toDepositors = 400n; p.toReceiver = 1600n; break;
    case 3: p.cost = 4000n; p.toDepositors = 2000n; p.toReceiver = 2000n; break;
    case 4: p.cost = 30000n; p.toDepositors = 6000n; p.toReceiver = 24000n; break;
    case 2: case 5: break;
    case 7: if (t === 0n) p.toValidator = 1000n; break;
    default: return null;
  }
  return p;
}
export const SKIP_TOPIC = anchorV3Interface.getEvent('EventSkipped').topicHash;
/**
 * EventSkipped reason codes, as in the anchor contracts (0 = anchored).
 * The Indexer itself does not decode or surface skip reasons — skipped items
 * never reach replay — but the names are kept here, next to SKIP_TOPIC, for
 * any consumer that reads the raw logs. 13-15 are Bound v2 additions.
 */
export const SKIP_REASONS = Object.freeze({
  0: 'OK', 1: 'SKIP_COLLECTION', 2: 'SKIP_CHAIN', 3: 'SKIP_EXPIRED',
  4: 'SKIP_ENVELOPE', 5: 'SKIP_SIGNATURE', 6: 'SKIP_NOT_OWNER',
  7: 'SKIP_INDEX_FULL', 8: 'SKIP_SEQUENCE', 9: 'SKIP_PAYMENT',
  10: 'SKIP_LOW_BALANCE', 11: 'SKIP_ENVELOPE_SEAL', 12: 'SKIP_TRANSFER_REVISION',
  13: 'SKIP_VALIDATOR', 14: 'SKIP_TTL', 15: 'SKIP_NOT_YET_VALID',
  // Bound v3 (posting keys): a key the holder set but not live / out of scope, and its daily cap.
  16: 'SKIP_DELEGATE', 17: 'SKIP_DELEGATE_LIMIT'
});
export const transferInterface = new Interface(TRANSFER_ABI);
export const ANCHOR_TOPIC = anchorInterface.getEvent('EventCommitted').topicHash;
export const TRANSFER_TOPIC = transferInterface.getEvent('Transfer').topicHash;
export const ZERO = '0x' + '00'.repeat(32);
export const ZERO_ADDRESS = '0x' + '00'.repeat(20);
const UINT64_MAX = (1n << 64n) - 1n;
const SECP256K1_HALF_N = BigInt('0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0');
const SIGNED_FIELDS = [
  { name: 'chainId', type: 'uint256' },
  { name: 'nftContract', type: 'address' },
  { name: 'tokenId', type: 'uint256' },
  { name: 'transferRevision', type: 'uint64' },
  { name: 'ownershipBlock', type: 'uint64' },
  { name: 'ownershipBlockHash', type: 'bytes32' },
  { name: 'owner', type: 'address' },
  { name: 'sequence', type: 'uint64' },
  { name: 'previousEventDigest', type: 'bytes32' },
  { name: 'nonce', type: 'bytes32' },
  { name: 'expiresAt', type: 'uint64' },
  { name: 'bodyDigest', type: 'bytes32' }
];
export const EIP712_TYPES = { CAWDBEvent: SIGNED_FIELDS };
const SIG_FIELDS = SIGNED_FIELDS.map((x) => x.name);
const SIGNED_FIELDS_V4 = [
  ...SIGNED_FIELDS,
  { name: 'action', type: 'uint8' },
  { name: 'receiverContract', type: 'address' },
  { name: 'receiverTokenId', type: 'uint256' },
  { name: 'tip', type: 'uint64' },
  { name: 'validatorContract', type: 'address' },
  { name: 'validatorTokenId', type: 'uint256' },
  { name: 'issuedAt', type: 'uint64' }
];
/** V4 Bound v2 (domain version '3'): the V3 fields plus the payment, the
 *  signed validator name and the signed validity-window start. */
export const EIP712_TYPES_V4 = { CAWDBEvent: SIGNED_FIELDS_V4 };
const SIG_FIELDS_V4 = SIGNED_FIELDS_V4.map((x) => x.name);

export class VerificationError extends Error {
  constructor(code, details = '') {
    super(code + (details ? ': ' + details : ''));
    this.code = code;
  }
}
function fail(code, message) { throw new VerificationError(code, message); }
const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const ordered = (a, b) => a.blockNumber - b.blockNumber ||
  a.transactionIndex - b.transactionIndex || a.logIndex - b.logIndex;
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  !(v instanceof Uint8Array);
function exactKeys(obj, keys) {
  if (!isRecord(obj) || Object.keys(obj).length !== keys.length ||
      !keys.every((key) => Object.hasOwn(obj, key))) fail('INVALID_SCHEMA', 'Unknown or missing key');
}
function bytes(v, length, name) {
  if (!(v instanceof Uint8Array) || (length !== null && v.length !== length)) {
    fail('INVALID_SCHEMA', name + ' must have correct CBOR byte-string length');
  }
  return hexlify(v);
}
function u64(v, name) {
  if ((typeof v !== 'number' && typeof v !== 'bigint') ||
      (typeof v === 'number' && !Number.isSafeInteger(v))) fail('INVALID_SCHEMA', name);
  const n = BigInt(v);
  if (n < 0n || n > UINT64_MAX) fail('INVALID_SCHEMA', name);
  return n;
}
function assertDagValue(v) {
  if (typeof v === 'number' && (!Number.isSafeInteger(v) || v < 0)) fail('INVALID_DAG_CBOR');
  if (typeof v === 'bigint' && v < 0n) fail('INVALID_DAG_CBOR');
  if (Array.isArray(v)) v.forEach(assertDagValue);
  if (isRecord(v)) {
    for (const [k, inner] of Object.entries(v)) {
      if (typeof k !== 'string') fail('INVALID_DAG_CBOR');
      assertDagValue(inner);
    }
  }
}
function bodyText(v) {
  if (typeof v !== 'string') fail('INVALID_BODY_SCHEMA', 'text');
  if ([...v].length > 420 || Buffer.byteLength(v, 'utf8') > 2048 ||
      /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(v)) fail('INVALID_BODY_SCHEMA', 'text limits');
}
function bodyMedia(media) {
  if (!Array.isArray(media) || media.length > 4) fail('INVALID_BODY_SCHEMA', 'media');
  for (const entry of media) {
    exactKeys(entry, ['cidBytes', 'mime', 'sizeBytes']);
    const cid = bytes(entry.cidBytes, 36, 'cidBytes');
    // CIDv1 with a sha2-256 multihash: raw (0x55, content hashed as one block)
    // or dag-pb (0x70, UnixFS as returned by IPFS pinning services such as Pinata).
    if (!cid.startsWith('0x01551220') && !cid.startsWith('0x01701220')) {
      fail('INVALID_BODY_SCHEMA', 'media must be a sha2-256 CIDv1 (raw or dag-pb)');
    }
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(entry.mime)) fail('INVALID_BODY_SCHEMA');
    if (u64(entry.sizeBytes, 'sizeBytes') > 10485760n) fail('INVALID_BODY_SCHEMA');
  }
}
// caw.is social actions (LIKE / UNLIKE / RECAW / FOLLOW / UNFOLLOW). They carry
// no text or payment: the Anchor has no fees, so only the social graph is kept.
// UNRECAW is an IDGRAM extension: the reference contracts have no way to undo a
// reCAW. It only withdraws the reCAW from the graph; once reCAWs cost CAW, the
// payment is not refunded.
// BAD / UNBAD are 42GRAM BBS extensions (docs/BBS.md): a 👎 next to the ❤, kept
// apart from likes (an account may hold both; the BBS screen offers one at a time).
// They pay as OTHER (no receiver), so a Bad sends nothing to the post's author.
export const POST_ACTION_KINDS = ['post.like', 'post.unlike', 'post.recaw', 'post.unrecaw', 'post.bad', 'post.unbad'];
/** The table each post action writes to, and whether it withdraws an earlier one. */
const POST_ACTION_TABLE = Object.freeze({
  'post.like': ['likes', false], 'post.unlike': ['likes', true],
  'post.recaw': ['recaws', false], 'post.unrecaw': ['recaws', true],
  'post.bad': ['bads', false], 'post.unbad': ['bads', true]
});
export const ACCOUNT_ACTION_KINDS = ['account.follow', 'account.unfollow'];
const TEXT_KINDS = ['post.create', 'post.update'];
/**
 * The place a post belongs to (docs/CAWDBP-EXTENSIONS.md 「space」): a short fixed name such as
 * "42gram.bbs" (42Channel, the board of 42GRAM). Optional: a post without it belongs to the
 * common timeline, as every post did before. Lower-case letters and digits, words joined by
 * "." "_" "-", parts by "/"; 64 characters at most. The Indexer only checks the form and keeps
 * it; which places a screen shows is the screen's choice. It is set when the post is made
 * (post.update has no space), so a post cannot be moved to another place later.
 */
export const SPACE_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/;
export const SPACE_MAX = 64;
export const isSpace = (value) => typeof value === 'string' && value.length <= SPACE_MAX && SPACE_PATTERN.test(value);
/**
 * The app that wrote a record (docs/CAWDBP-EXTENSIONS.md 「client」, 2026-12-02): a short fixed name
 * such as "42gram" or "42channel", in the same form as space. Optional, on every kind of record.
 * An app names itself, so it proves nothing: it is for showing ("via 42Channel") and counting,
 * never for deciding what is shown (that would split the timeline by app). The Indexer only checks
 * the form; a post keeps it in the snapshot (the other kinds keep it in their records on the chain).
 */
export const isClient = isSpace;
function validateBody(body) {
  if (!isRecord(body)) fail('INVALID_BODY_SCHEMA');
  const kind = body.kind;
  // The fields of each kind, and client when the record has one.
  const withClient = Object.hasOwn(body, 'client');
  const fields = (...names) => exactKeys(body, [...names, ...(withClient ? ['client'] : [])]);
  if (kind === 'post.create') {
    const withSpace = Object.hasOwn(body, 'space');
    fields('kind', 'createdAt', 'text', 'media', 'replyTo', ...(withSpace ? ['space'] : []));
    if (body.replyTo !== null) bytes(body.replyTo, 32, 'replyTo');
    if (withSpace && !isSpace(body.space)) fail('INVALID_BODY_SCHEMA', 'space');
  } else if (kind === 'post.update') {
    fields('kind', 'createdAt', 'target', 'text', 'media');
    bytes(body.target, 32, 'target');
  } else if (kind === 'post.delete' || POST_ACTION_KINDS.includes(kind)) {
    fields('kind', 'createdAt', 'target');
    bytes(body.target, 32, 'target');
  } else if (ACCOUNT_ACTION_KINDS.includes(kind)) {
    fields('kind', 'createdAt', 'targetContract', 'targetTokenId');
    bytes(body.targetContract, 20, 'targetContract');
    bytes(body.targetTokenId, 32, 'targetTokenId');
  } else fail('UNSUPPORTED_BODY_KIND');
  if (withClient && !isClient(body.client)) fail('INVALID_BODY_SCHEMA', 'client');
  u64(body.createdAt, 'createdAt');
  if (TEXT_KINDS.includes(kind)) {
    bodyText(body.text);
    bodyMedia(body.media);
    if (body.kind === 'post.create' && body.text === '' && body.media.length === 0) {
      fail('INVALID_BODY_SCHEMA', 'empty post');
    }
  }
}
function cidOf(data) {
  const digest = createHash('sha256').update(data).digest();
  const buf = Buffer.concat([Buffer.from([1, 0x71, 0x12, 32]), digest]);
  const abc = 'abcdefghijklmnopqrstuvwxyz234567';
  let output = 'b', bits = 0, value = 0;
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { bits -= 5; output += abc[(value >>> bits) & 31]; }
    value &= (1 << bits) - 1;
  }
  if (bits) output += abc[(value << (5 - bits)) & 31];
  return output;
}

export function decodeSignedEnvelope(raw, context) {
  if (!(raw instanceof Uint8Array) || raw.length < 1 || raw.length > 8192) {
    fail('INVALID_ENVELOPE_LENGTH');
  }
  let envelope;
  try {
    envelope = decode(raw);
    assertDagValue(envelope);
    if (!Buffer.from(encode(envelope)).equals(Buffer.from(raw))) fail('INVALID_DAG_CBOR');
  } catch (error) {
    if (error instanceof VerificationError) throw error;
    fail('INVALID_DAG_CBOR', error.message);
  }
  // Envelope v 1 for anchors V2/V3; v 2 (with the payment fields) for V4.
  const v4 = context.anchorVersion === 4;
  const version = v4 ? 2 : 1;
  exactKeys(envelope, ['v', 'body', 'auth', 'sig']);
  if (envelope.v !== version && envelope.v !== BigInt(version)) fail('UNSUPPORTED_PROTOCOL_VERSION');
  exactKeys(envelope.auth, v4 ? SIG_FIELDS_V4 : SIG_FIELDS);
  validateBody(envelope.body);
  const a = envelope.auth;
  const normalized = {
    chainId: u64(a.chainId, 'chainId'),
    nftContract: getAddress(bytes(a.nftContract, 20, 'nftContract')),
    tokenId: BigInt(bytes(a.tokenId, 32, 'tokenId')),
    transferRevision: u64(a.transferRevision, 'transferRevision'),
    ownershipBlock: u64(a.ownershipBlock, 'ownershipBlock'),
    ownershipBlockHash: bytes(a.ownershipBlockHash, 32, 'ownershipBlockHash'),
    owner: getAddress(bytes(a.owner, 20, 'owner')),
    sequence: u64(a.sequence, 'sequence'),
    previousEventDigest: bytes(a.previousEventDigest, 32, 'previousEventDigest'),
    nonce: bytes(a.nonce, 32, 'nonce'),
    expiresAt: u64(a.expiresAt, 'expiresAt'),
    bodyDigest: bytes(a.bodyDigest, 32, 'bodyDigest')
  };
  if (v4) {
    normalized.action = u64(a.action, 'action');
    if (normalized.action > 255n) fail('INVALID_SCHEMA', 'action');
    normalized.receiverContract = getAddress(bytes(a.receiverContract, 20, 'receiverContract'));
    normalized.receiverTokenId = BigInt(bytes(a.receiverTokenId, 32, 'receiverTokenId'));
    normalized.tip = u64(a.tip, 'tip');
    normalized.validatorContract = getAddress(bytes(a.validatorContract, 20, 'validatorContract'));
    normalized.validatorTokenId = BigInt(bytes(a.validatorTokenId, 32, 'validatorTokenId'));
    normalized.issuedAt = u64(a.issuedAt, 'issuedAt');
  }
  if (normalized.chainId !== BigInt(context.chainId) ||
      !eq(normalized.nftContract, context.nftContract) ||
      normalized.tokenId !== BigInt(context.tokenId)) fail('INVALID_ACCOUNT_REF');
  const bodyBytes = encode(envelope.body);
  if (!eq(keccak256(bodyBytes), normalized.bodyDigest)) fail('INVALID_BODY_DIGEST');
  const sig = envelope.sig;
  bytes(sig, 65, 'sig');
  const s = BigInt(hexlify(sig.slice(32, 64)));
  if ((sig[64] !== 27 && sig[64] !== 28) || s === 0n || s > SECP256K1_HALF_N) {
    fail('UNSUPPORTED_SIGNER_TYPE', 'Non-canonical secp256k1 signature');
  }
  let recovered;
  try {
    const domain = {
      name: 'CAWDBProtocol', version: v4 ? '3' : '1', chainId: normalized.chainId,
      verifyingContract: getAddress(context.anchorAddress)
    };
    recovered = verifyTypedData(domain, v4 ? EIP712_TYPES_V4 : EIP712_TYPES, normalized, hexlify(sig));
  } catch {
    fail('INVALID_SIGNATURE');
  }
  // A posting key (bound-v3) may sign for the holder; whether it may is for the caller to check
  // (replay: a key the holder set and that is live). Everyone else: only the holder.
  if (!eq(recovered, normalized.owner) && !context.allowDelegates) fail('INVALID_SIGNATURE');
  return {
    signer: getAddress(recovered),
    envelope, auth: normalized, body: envelope.body,
    commitment: keccak256(raw),
    bodyCID: cidOf(bodyBytes), envelopeCID: cidOf(raw)
  };
}

export function verifyAnchorEvidence({ log, tx, receipt, anchorAddress }) {
  if (!eq(log.address, anchorAddress) || !Array.isArray(log.topics) ||
      log.topics.length !== 4 || !eq(log.topics[0], ANCHOR_TOPIC) ||
      !/^0x[0-9a-fA-F]{64}$/.test(log.data)) fail('INVALID_ANCHOR_LOG');
  if (!tx || !receipt) fail('DATA_UNAVAILABLE');
  if (!eq(tx.to, anchorAddress) || !eq(tx.hash, log.transactionHash) ||
      !eq(receipt.transactionHash, tx.hash) || Number(BigInt(receipt.status)) !== 1 ||
      !eq(tx.blockHash, log.blockHash) || !eq(receipt.blockHash, log.blockHash) ||
      Number(BigInt(tx.transactionIndex)) !== Number(BigInt(log.transactionIndex))) {
    fail('INVALID_ANCHOR_PROVENANCE');
  }
  const hits = (receipt.logs || []).filter(
    (entry) => eq(entry.address, anchorAddress) && eq(entry.topics?.[0], ANCHOR_TOPIC)
  );
  if (hits.length !== 1 || !eq(hits[0].data, log.data) ||
      Number(BigInt(hits[0].logIndex)) !== Number(BigInt(log.logIndex)) ||
      hits[0].topics.length !== 4 ||
      hits[0].topics.some((topic, i) => !eq(topic, log.topics[i]))) {
    fail('INVALID_ANCHOR_RECEIPT');
  }
  let parsed, args;
  try {
    parsed = anchorInterface.parseTransaction({ data: tx.input || tx.data, value: 0 });
    if (parsed?.name !== 'publishEvent') fail('INVALID_CALLDATA');
    args = parsed.args;
    const encoded = anchorInterface.encodeFunctionData('publishEvent', args);
    if (!eq(encoded, tx.input || tx.data)) fail('INVALID_CALLDATA', 'Noncanonical ABI');
  } catch { fail('INVALID_CALLDATA'); }
  const logArgs = anchorInterface.parseLog({ topics: log.topics, data: log.data })?.args;
  if (!logArgs ||
      !eq(args[0], logArgs[0]) || BigInt(args[1]) !== BigInt(logArgs[1]) ||
      BigInt(args[2]) !== BigInt(logArgs[2]) || !eq(args[3], logArgs[3])) {
    fail('INVALID_ANCHOR_LOG_MISMATCH');
  }
  const envelope = Buffer.from(args[4].slice(2), 'hex');
  if (!envelope.length || envelope.length > 8192 || !eq(keccak256(envelope), args[3])) {
    fail('INVALID_COMMITMENT');
  }
  return {
    nftContract: getAddress(args[0]),
    tokenId: BigInt(args[1]),
    commitIndex: BigInt(args[2]),
    commitment: args[3],
    envelope,
    caller: getAddress(tx.from)
  };
}

/**
 * Anchor V3 and V4: the batch item behind one EventCommitted log, with the same
 * provenance checks as V2. The k-th anchor log of the receipt (committed or
 * skipped) belongs to the k-th item of the call. V4 calls also name the
 * validator's name, and V4 receipts carry Paid / BatchPublished logs, which
 * are not item outcomes.
 */
export function verifyBatchAnchorEvidence({ log, tx, receipt, anchorAddress, anchorVersion = 3, anchorFormat = null }) {
  const v4 = anchorVersion === 4;
  const bound = isBoundFormat(anchorVersion, anchorFormat);
  const iface = bound ? anchorV4BoundInterface : v4 ? anchorV4Interface : anchorV3Interface;
  if (!eq(log.address, anchorAddress) || !Array.isArray(log.topics) ||
      log.topics.length !== 4 || !eq(log.topics[0], ANCHOR_TOPIC) ||
      !/^0x[0-9a-fA-F]{64}$/.test(log.data)) fail('INVALID_ANCHOR_LOG');
  if (!tx || !receipt) fail('DATA_UNAVAILABLE');
  if (!eq(tx.to, anchorAddress) || !eq(tx.hash, log.transactionHash) ||
      !eq(receipt.transactionHash, tx.hash) || Number(BigInt(receipt.status)) !== 1 ||
      !eq(tx.blockHash, log.blockHash) || !eq(receipt.blockHash, log.blockHash) ||
      Number(BigInt(tx.transactionIndex)) !== Number(BigInt(log.transactionIndex))) {
    fail('INVALID_ANCHOR_PROVENANCE');
  }
  let items, validator = null;
  try {
    const parsed = iface.parseTransaction({ data: tx.input || tx.data, value: 0 });
    if (parsed?.name !== 'publishEvents') fail('INVALID_CALLDATA');
    const args = v4 ? [parsed.args[0], parsed.args[1], parsed.args[2]] : [parsed.args[0]];
    items = v4 ? parsed.args[2] : parsed.args[0];
    if (v4) validator = { contract: getAddress(parsed.args[0]), tokenId: BigInt(parsed.args[1]) };
    const encoded = iface.encodeFunctionData('publishEvents', args);
    if (!eq(encoded, tx.input || tx.data)) fail('INVALID_CALLDATA', 'Noncanonical ABI');
  } catch { fail('INVALID_CALLDATA'); }
  const outcomes = (receipt.logs || []).filter((entry) => eq(entry.address, anchorAddress) &&
    (eq(entry.topics?.[0], ANCHOR_TOPIC) || eq(entry.topics?.[0], SKIP_TOPIC)))
    .sort((a, b) => Number(BigInt(a.logIndex)) - Number(BigInt(b.logIndex)));
  if (outcomes.length !== items.length) fail('INVALID_ANCHOR_RECEIPT');
  const k = outcomes.findIndex((entry) => Number(BigInt(entry.logIndex)) === Number(BigInt(log.logIndex)));
  if (k < 0 || !eq(outcomes[k].data, log.data) || outcomes[k].topics.length !== 4 ||
      outcomes[k].topics.some((topic, i) => !eq(topic, log.topics[i]))) fail('INVALID_ANCHOR_RECEIPT');
  outcomes.forEach((entry, i) => {
    if (eq(entry.topics[0], SKIP_TOPIC) && BigInt(entry.topics[1]) !== BigInt(i)) fail('INVALID_ANCHOR_RECEIPT');
  });
  const item = items[k];
  const logArgs = anchorInterface.parseLog({ topics: log.topics, data: log.data })?.args;
  const envelope = Buffer.from(item.envelope.slice(2), 'hex');
  if (!logArgs || !eq(item.auth.nftContract, logArgs[0]) || BigInt(item.auth.tokenId) !== BigInt(logArgs[1]) ||
      !eq(keccak256(envelope), logArgs[3])) fail('INVALID_ANCHOR_LOG_MISMATCH');
  if (!envelope.length || envelope.length > 8192) fail('INVALID_COMMITMENT');
  const a = item.auth;
  // Who signed the calldata, as the contract recovered it: the holder, or (bound-v3) a posting key.
  let signer = null;
  if (v4) {
    try {
      const domain = { name: 'CAWDBProtocol', version: '3', chainId: BigInt(a.chainId), verifyingContract: getAddress(anchorAddress) };
      signer = getAddress(verifyTypedData(domain, EIP712_TYPES_V4, a, item.signature));
    } catch { fail('INVALID_SIGNATURE'); }
  }
  if (bound && !verifyBoundSeal(a,item.envelope,item.envelopeSeal,anchorAddress,signer)) fail("INVALID_ENVELOPE_SEAL");
  return {
    signer,
    nftContract: getAddress(a.nftContract),
    tokenId: BigInt(a.tokenId),
    commitIndex: BigInt(logArgs[2]),
    commitment: logArgs[3],
    envelope,
    caller: getAddress(tx.from),
    validator,
    // What the contract checked, compared below with the envelope's own auth and signature.
    signed: {
      auth: Object.fromEntries((v4 ? SIG_FIELDS_V4 : SIG_FIELDS).map((name) => [name, a[name]])),
      signature: item.signature
    }
  };
}
/** V3/V4: the calldata the contract checked must be exactly the envelope's auth and signature. */
function sameSigned(decoded, signed) {
  const a = decoded.auth;
  const typed = (name, value) => (typeof value === 'bigint' ? BigInt(signed.auth[name]) === value : eq(signed.auth[name], value));
  return Object.keys(a).length === Object.keys(signed.auth).length &&
    Object.keys(signed.auth).every((name) => typed(name, a[name])) &&
    eq(signed.signature, hexlify(decoded.envelope.sig));
}

function ownerKey(chainId, contract, tokenId) {
  return 'cawdbp:eip155:' + chainId + ':' + contract.toLowerCase() + ':' + BigInt(tokenId);
}
/**
 * The block headers replay() can look up for these records: each record's own
 * block and, for anchored events, the ownership checkpoint block they signed.
 * An Indexer that stores every scanned header (Cloudflare D1) loads only these
 * for a replay instead of all of them; the replay result is the same, because
 * replay() reads headers for nothing else. A superset is harmless.
 */
export function replayHeaderNumbers({ chainId, anchorAddress, records, anchorVersion = 2, anchorFormat = null }) {
  if (![2, 3, 4].includes(anchorVersion)) fail('UNSUPPORTED_ANCHOR_VERSION');
  isBoundFormat(anchorVersion, anchorFormat);
  const delegating = hasDelegation(anchorVersion, anchorFormat); // posting keys' events need their checkpoints too
  const evidence = anchorVersion >= 3
    ? (args) => verifyBatchAnchorEvidence({ ...args, anchorVersion, anchorFormat })
    : verifyAnchorEvidence;
  const numbers = new Set();
  for (const record of records) {
    numbers.add(record.blockNumber);
    if (record.kind !== 'anchor') continue;
    try {
      const raw = evidence({ log: record.log, tx: record.tx, receipt: record.receipt, anchorAddress });
      const decoded = decodeSignedEnvelope(raw.envelope, {
        chainId, anchorAddress, nftContract: raw.nftContract, tokenId: raw.tokenId, anchorVersion, allowDelegates: delegating
      });
      const ownershipBlock = Number(decoded.auth.ownershipBlock);
      if (Number.isSafeInteger(ownershipBlock) && ownershipBlock >= 0) numbers.add(ownershipBlock);
    } catch { /* replay() marks it invalid before it needs any header */ }
  }
  return [...numbers].sort((a, b) => a - b);
}
export function replay({ chainId, anchorAddress, headers, records, trustedOrigins = [], anchorVersion = 2, anchorFormat = null }) {
  if (![2, 3, 4].includes(anchorVersion)) fail('UNSUPPORTED_ANCHOR_VERSION');
  isBoundFormat(anchorVersion, anchorFormat);
  // bound-v3: posting keys (docs/DELEGATION.md), set and revoked by the anchor's own logs.
  const delegating = hasDelegation(anchorVersion, anchorFormat);
  const delegations = new Map(); // account|key (lower case) -> the key as last set
  const delegateEpochs = new Map(); // account -> times all its keys were revoked
  const batched = anchorVersion >= 3;
  const evidence = batched
    ? (args) => verifyBatchAnchorEvidence({ ...args, anchorVersion, anchorFormat })
    : verifyAnchorEvidence;
  const lastAnchored = new Map(); // V4: commitment of each account's last anchored event
  const headerMap = new Map(headers.map((h) => [h.number, h]));
  const sorted = [...records].sort(ordered);
  const ledger = new Map();
  const ownership = new Map();
  const counters = new Map();
  const accepted = new Map();
  const posts = new Map();
  const postsById = new Map();
  const likes = new Map(), recaws = new Map(), follows = new Map(), bads = new Map();
  const tables = { likes, recaws, bads };
  const anchors = [], transfers = [];
  const sourceAddresses = new Set(trustedOrigins.map((x) => x.toLowerCase()));
  const snapshot = { chainId: String(chainId), anchorAddress, trustLevel: 'UNVERIFIED_RPC',
    finality: 'FINALITY_UNKNOWN', anchors, transfers, posts: [], likes: [], recaws: [],
    follows: [], bads: [], scannedBlocks: headers.length };
  if (delegating) snapshot.delegations = [];
  function checkpoint(key, height) {
    const list = ownership.get(key) || [];
    let item = null;
    for (const record of list) {
      if (record.blockNumber > height) break;
      item = record;
    }
    return item;
  }
  for (const record of sorted) {
    if (record.kind === 'transfer') {
      const l = record.log;
      const nftContract = getAddress(l.address);
      const args = transferInterface.parseLog({ topics: l.topics, data: l.data })?.args;
      if (!args || l.topics.length !== 4 || l.data !== '0x' ||
          !sourceAddresses.has(nftContract.toLowerCase())) fail('INVALID_TRANSFER_LOG');
      const key = ownerKey(chainId, nftContract, args.tokenId);
      const current = ledger.get(key);
      const mint = eq(args.from, ZERO_ADDRESS);
      const burn = eq(args.to, ZERO_ADDRESS);
      let revised;
      if (!current) {
        if (!mint) fail('UNVERIFIABLE_OWNERSHIP_HISTORY', key);
        revised = { owner: getAddress(args.to), revision: 0n, burned: false };
      } else {
        if (current.burned || mint || !eq(current.owner, args.from)) {
          fail('UNVERIFIABLE_OWNERSHIP_HISTORY', key);
        }
        revised = { owner: getAddress(args.to), revision: current.revision + 1n, burned: burn };
      }
      ledger.set(key, revised);
      if (!ownership.has(key)) ownership.set(key, []);
      ownership.get(key).push({ blockNumber: record.blockNumber, ...revised });
      transfers.push({
        accountRef: key, blockNumber: record.blockNumber,
        transactionIndex: record.transactionIndex, logIndex: record.logIndex,
        from: args.from, to: args.to, revision: revised.revision.toString(),
        txHash: l.transactionHash
      });
      continue;
    }
    if (record.kind === 'delegation') {
      if (!delegating) fail('UNKNOWN_SOURCE_RECORD');
      const l = record.log;
      let parsed = null;
      try {
        parsed = eq(l.address, anchorAddress) && DELEGATION_TOPICS.some((t) => eq(t, l.topics?.[0]))
          ? anchorV4BoundInterface.parseLog({ topics: l.topics, data: l.data }) : null;
      } catch { parsed = null; }
      if (!parsed) fail('INVALID_DELEGATION_LOG');
      const account = ownerKey(chainId, parsed.args.collection, parsed.args.tokenId);
      if (parsed.name === 'DelegatesRevokedAll') {
        delegateEpochs.set(account, BigInt(parsed.args.epoch));
        continue;
      }
      const id = account + '|' + getAddress(parsed.args.key).toLowerCase();
      if (parsed.name === 'DelegateRevoked') { delegations.delete(id); continue; }
      delegations.set(id, {
        accountRef: account, key: getAddress(parsed.args.key),
        transferRevision: BigInt(parsed.args.transferRevision), epoch: BigInt(parsed.args.epoch),
        expiresAt: BigInt(parsed.args.expiresAt), dailyCap: BigInt(parsed.args.dailyCap),
        scope: Number(parsed.args.scope), day: -1n, spent: 0n,
        setAt: [record.blockNumber, record.transactionIndex, record.logIndex]
      });
      continue;
    }
    if (record.kind !== 'anchor') fail('UNKNOWN_SOURCE_RECORD');
    const l = record.log;
    let delegateIssue = null; // bound-v3: what is wrong with a posting key's event, found before its body
    let raw;
    let status = 'INVALID', code = null;
    try {
      raw = evidence({ log: l, tx: record.tx, receipt: record.receipt, anchorAddress });
    } catch (error) {
      if (error.code === 'DATA_UNAVAILABLE') fail('SOURCE_UNAVAILABLE', error.message);
      code = error.code || 'INVALID_ANCHOR';
    }
    const event = {
      position: [record.blockNumber, record.transactionIndex, record.logIndex],
      txHash: l.transactionHash, blockHash: l.blockHash,
      accountRef: raw ? ownerKey(chainId, raw.nftContract, raw.tokenId) : null,
      commitIndex: raw ? raw.commitIndex.toString() : null,
      eventCommitment: raw?.commitment || null,
      envelopeHex: raw ? hexlify(raw.envelope) : null,
      admission: status, reason: code
    };
    anchors.push(event);
    if (!raw) continue;
    const key = event.accountRef;
    const expected = counters.get(key) || 0n;
    if (raw.commitIndex !== expected) {
      event.admission = 'PENDING_DEPENDENCY';
      event.reason = 'COMMIT_INDEX_GAP';
      continue;
    }
    counters.set(key, expected + 1n); // Even invalid payloads consume successful on-chain indices.
    // V4: the contract chained this event to the last anchored one and has
    // already paid for it, whatever the checks below decide about its body.
    const previousAnchored = lastAnchored.get(key) || ZERO;
    if (anchorVersion === 4) {
      lastAnchored.set(key, raw.commitment);
      const s = raw.signed.auth;
      const hasReceiver = !eq(s.receiverContract, ZERO_ADDRESS) || BigInt(s.receiverTokenId) !== 0n;
      event.payment = {
        action: Number(s.action),
        receiver: hasReceiver ? ownerKey(chainId, s.receiverContract, s.receiverTokenId) : null,
        tip: BigInt(s.tip).toString()
      };
      event.validator = ownerKey(chainId, raw.validator.contract, raw.validator.tokenId);
      // When the validator sent it (the block's time), for the screen's list of senders.
      const sentIn = headerMap.get(record.blockNumber);
      if (sentIn) event.anchoredAt = String(sentIn.timestamp);
      // bound-v3: signed by a posting key. The contract counted its cost and tip against the key's
      // day before anything below looks at the body, so it is counted here at the same point.
      if (delegating && raw.signer && !eq(raw.signer, s.owner)) {
        event.signer = raw.signer;
        const d = delegations.get(key + '|' + raw.signer.toLowerCase());
        const price = priceOf(s.action, s.tip);
        if (!d || !sentIn || !price) delegateIssue = 'DELEGATE_UNKNOWN';
        else {
          const day = BigInt(sentIn.timestamp) / 86400n;
          const spent = (d.day === day ? d.spent : 0n) + price.cost + price.toValidator;
          d.day = day;
          d.spent = spent;
          if (spent > d.dailyCap) delegateIssue = 'DELEGATE_LIMIT';
        }
      }
    }
    const current = ledger.get(key);
    if (!current || current.burned) {
      event.admission = 'PENDING_DEPENDENCY';
      event.reason = 'UNVERIFIABLE_OWNERSHIP_HISTORY';
      continue;
    }
    // V2: the owner sends it. V3: anyone sends it; the signature is the owner's.
    if (anchorVersion === 2 && !eq(current.owner, raw.caller)) {
      event.reason = 'OWNER_MISMATCH'; continue;
    }
    try {
      const decoded = decodeSignedEnvelope(raw.envelope, {
        chainId, anchorAddress, nftContract: raw.nftContract, tokenId: raw.tokenId, anchorVersion, allowDelegates: delegating
      });
      const a = decoded.auth;
      if (batched && !sameSigned(decoded, raw.signed)) fail('INVALID_CALLDATA', 'Calldata differs from the envelope');
      if (batched) event.publisher = raw.caller;
      const header = headerMap.get(record.blockNumber);
      const ckNumber = Number(a.ownershipBlock);
      const ckHeader = headerMap.get(ckNumber);
      if (!header || !ckHeader) fail('PENDING_DEPENDENCY', 'Missing header');
      if (ckNumber >= record.blockNumber || !eq(ckHeader.hash, a.ownershipBlockHash)) {
        fail('INVALID_CHECKPOINT');
      }
      const prior = checkpoint(key, ckNumber);
      if (!prior || prior.burned) fail('PENDING_DEPENDENCY', 'Missing checkpoint ownership');
      if (!eq(prior.owner, a.owner) || prior.revision !== a.transferRevision ||
          !eq(current.owner, a.owner) || current.revision !== a.transferRevision) {
        fail('STALE_TRANSFER_REVISION');
      }
      if (BigInt(header.timestamp) > a.expiresAt) fail('SIGNATURE_EXPIRED');
      // bound-v3: a posting key's event. The contract checked that the key was live and the action
      // in its scope; checked again here (a replay of the chain), with the kinds inside OTHER, which
      // the contract cannot see (edit, delete, ReCAW withdrawn, 👎).
      if (!eq(decoded.signer, a.owner)) {
        if (!delegating || !eq(decoded.signer, raw.signer)) fail('INVALID_SIGNATURE');
        if (delegateIssue) fail(delegateIssue);
        const d = delegations.get(key + '|' + decoded.signer.toLowerCase());
        if (!d) fail('DELEGATE_UNKNOWN');
        const action = Number(a.action);
        if (d.transferRevision !== a.transferRevision || d.epoch !== (delegateEpochs.get(key) || 0n) ||
            BigInt(header.timestamp) > d.expiresAt || action >= 8 || ((d.scope >> action) & 1) !== 1) {
          fail('DELEGATE_NOT_LIVE');
        }
        const bit = DELEGATE_BODY_BITS[decoded.body?.kind];
        if (bit !== undefined && ((d.scope >> bit) & 1) !== 1) fail('DELEGATE_SCOPE');
      }
      const valid = accepted.get(key) || { sequence: 0n, digest: ZERO, nonces: new Set() };
      const nonceKey = a.transferRevision.toString() + ':' + a.nonce;
      if (valid.nonces.has(nonceKey)) fail('NONCE_REUSED');
      if (anchorVersion === 4) {
        // Counted over anchored events (the contract already enforced this).
        if (a.sequence !== raw.commitIndex || !eq(a.previousEventDigest, previousAnchored)) {
          fail('SEQUENCE_CONFLICT');
        }
      } else if (a.sequence !== valid.sequence || !eq(a.previousEventDigest, valid.digest)) {
        fail('SEQUENCE_CONFLICT');
      }
      const body = decoded.body;
      // V4: the signed payment must match the body (kind, and who was paid).
      // The CAW has moved already; a mismatch only keeps the body out.
      const paid = (receiverRef = null) => {
        if (anchorVersion !== 4) return;
        if (Number(a.action) !== ACTION_OF_KIND[body.kind]) fail('PAYMENT_MISMATCH', 'action');
        const signedReceiver = !eq(a.receiverContract, ZERO_ADDRESS) || a.receiverTokenId !== 0n
          ? ownerKey(chainId, a.receiverContract, a.receiverTokenId) : null;
        if (signedReceiver !== receiverRef) fail('PAYMENT_MISMATCH', 'receiver');
      };
      const target = body.target ? bytes(body.target, 32, 'target') : null;
      const postKey = key + ':' + target;
      if (body.kind === 'post.create') {
        const newKey = key + ':' + decoded.commitment;
        if (posts.has(newKey) || postsById.has(decoded.commitment)) fail('SEQUENCE_CONFLICT');
        paid();
        // Times, in Unix seconds as strings: createdAt is what the author signed
        // (their claim); anchoredAt is the time of the block that recorded it.
        const post = {
          accountRef: key, postId: decoded.commitment, text: body.text,
          createdAt: String(body.createdAt), anchoredAt: String(header.timestamp), blockNumber: record.blockNumber,
          media: body.media.map((m) => ({
            cidBytes: bytes(m.cidBytes, 36, 'cidBytes'), mime: m.mime,
            sizeBytes: String(m.sizeBytes)
          })), deleted: false,
          replyTo: body.replyTo === null ? null : bytes(body.replyTo, 32, 'replyTo'),
          // Only when the post has one: the posts before space (and client) look as they did.
          ...(Object.hasOwn(body, 'space') ? { space: body.space } : {}),
          ...(Object.hasOwn(body, 'client') ? { client: body.client } : {})
        };
        posts.set(newKey, post);
        postsById.set(decoded.commitment, post);
      } else if (POST_ACTION_KINDS.includes(body.kind)) {
        // Any account may like / reCAW any live post, including its own, as
        // the reference CAW contracts allow; one active like / reCAW per post.
        const targetPost = postsById.get(target);
        const actionKey = key + '|' + target;
        const [table, withdraw] = POST_ACTION_TABLE[body.kind];
        const map = tables[table];
        if (withdraw) {
          // Withdrawing stays possible after the post is deleted, like UNLIKE.
          if (!map.has(actionKey)) fail('ACTION_NOT_ACTIVE');
          paid();
          map.delete(actionKey);
        } else {
          if (!targetPost || targetPost.deleted) fail('INVALID_POST_TARGET');
          if (map.has(actionKey)) fail('DUPLICATE_ACTION');
          // Likes and reCAWs pay the post's author; a Bad pays no one but the validator.
          paid(body.kind === 'post.bad' ? null : targetPost.accountRef);
          map.set(actionKey, {
            accountRef: key, postId: target, eventCommitment: decoded.commitment,
            position: event.position
          });
        }
      } else if (ACCOUNT_ACTION_KINDS.includes(body.kind)) {
        const targetContract = getAddress(bytes(body.targetContract, 20, 'targetContract'));
        const targetRef = ownerKey(chainId, targetContract,
          BigInt(bytes(body.targetTokenId, 32, 'targetTokenId')));
        const actionKey = key + '|' + targetRef;
        if (body.kind === 'account.unfollow') {
          if (!follows.has(actionKey)) fail('ACTION_NOT_ACTIVE');
          paid();
          follows.delete(actionKey);
        } else {
          if (targetRef === key) fail('SELF_FOLLOW');
          const followed = ledger.get(targetRef);
          if (!sourceAddresses.has(targetContract.toLowerCase()) || !followed ||
              followed.burned) fail('INVALID_FOLLOW_TARGET');
          if (follows.has(actionKey)) fail('DUPLICATE_ACTION');
          paid(targetRef);
          follows.set(actionKey, {
            accountRef: key, target: targetRef, eventCommitment: decoded.commitment,
            position: event.position
          });
        }
      } else {
        const existing = posts.get(postKey);
        if (!existing || existing.deleted) fail('INVALID_POST_TARGET');
        paid();
        if (body.kind === 'post.delete') existing.deleted = true;
        else {
          existing.editedAt = String(header.timestamp);
          existing.text = body.text;
          existing.media = body.media.map((m) => ({
            cidBytes: bytes(m.cidBytes, 36, 'cidBytes'), mime: m.mime, sizeBytes: String(m.sizeBytes)
          }));
        }
      }
      valid.sequence += 1n;
      valid.digest = decoded.commitment;
      valid.nonces.add(nonceKey);
      accepted.set(key, valid);
      event.admission = 'VALID_PENDING_FINALITY';
      event.reason = null;
      event.sequence = a.sequence.toString();
      event.transferRevision = a.transferRevision.toString();
      event.bodyCID = decoded.bodyCID;
      event.envelopeCID = decoded.envelopeCID;
      event.kind = body.kind;
    } catch (error) {
      event.admission = error.code === 'PENDING_DEPENDENCY' ? 'PENDING_DEPENDENCY' : 'INVALID';
      event.reason = error.code || 'INVALID_ENVELOPE';
    }
  }
  snapshot.posts = [...posts.values()].sort((a, b) => a.accountRef.localeCompare(b.accountRef) ||
    a.postId.localeCompare(b.postId));
  const byPosition = (a, b) => a.position[0] - b.position[0] ||
    a.position[1] - b.position[1] || a.position[2] - b.position[2];
  snapshot.likes = [...likes.values()].sort(byPosition);
  snapshot.recaws = [...recaws.values()].sort(byPosition);
  snapshot.follows = [...follows.values()].sort(byPosition);
  snapshot.bads = [...bads.values()].sort(byPosition);
  // bound-v3: every posting key set and not revoked one by one, with what makes it live now
  // (the screen also compares expiresAt with the time) and its last counted day.
  if (delegating) {
    snapshot.delegations = [...delegations.values()].map((d) => {
      const owner = ledger.get(d.accountRef);
      return {
        accountRef: d.accountRef, key: d.key, transferRevision: d.transferRevision.toString(),
        epoch: d.epoch.toString(), expiresAt: d.expiresAt.toString(), dailyCap: d.dailyCap.toString(),
        scope: d.scope, day: d.day < 0n ? null : d.day.toString(), spent: d.spent.toString(), setAt: d.setAt,
        current: Boolean(owner && !owner.burned && owner.revision === d.transferRevision &&
          d.epoch === (delegateEpochs.get(d.accountRef) || 0n))
      };
    }).sort((a, b) => a.accountRef.localeCompare(b.accountRef) || a.key.localeCompare(b.key));
  }
  return snapshot;
}
