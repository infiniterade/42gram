// SPDX-License-Identifier: AGPL-3.0-or-later
// Experimental STRICT-DA browser client for disposable Anvil only.
// Never derive auth revision from ownerOf() alone; require a full Indexer replay.
import { encode } from '@ipld/dag-cbor';
import {
  getAddress, getBytes, hexlify, keccak256, toBeHex, zeroPadValue
} from 'ethers';
import { T } from './i18n/index.mjs';

export const ZERO_DIGEST = '0x' + '00'.repeat(32);
export const EVENT_TYPES = {
  CAWDBEvent: [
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
  ]
};
/** Anchor V4: the same fields plus the caw.is payment. */
export const EVENT_TYPES_V4 = {
  CAWDBEvent: [
    ...EVENT_TYPES.CAWDBEvent,
    { name: 'action', type: 'uint8' },
    { name: 'receiverContract', type: 'address' },
    { name: 'receiverTokenId', type: 'uint256' },
    { name: 'tip', type: 'uint64' }
  ]
};
/**
 * Anchor V4 Bound v2 (EIP-712 domain version '3'): the V4 fields plus, appended
 * after tip in the contract's order, the validator name the tip may be paid to
 * and the signed start of the validity window [issuedAt, expiresAt] (span at
 * most MAX_EVENT_TTL_SECONDS, 7 days). This is now the V4 signing type: every
 * V4 event is signed in this form (see indexer/src/core.mjs, which verifies
 * anchorVersion 4 events only in this form).
 */
export const MAX_EVENT_TTL_SECONDS = 604800;
export const EVENT_TYPES_V4_BOUND = {
  CAWDBEvent: [
    ...EVENT_TYPES_V4.CAWDBEvent,
    { name: 'validatorContract', type: 'address' },
    { name: 'validatorTokenId', type: 'uint256' },
    { name: 'issuedAt', type: 'uint64' }
  ]
};
export const EVENT_TYPES_V4_WITH_VALIDATOR = EVENT_TYPES_V4_BOUND;
const check = (condition, message) => {
  if (!condition) throw new Error(message);
};
const equal = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
export function accountRef(chainId, nftContract, tokenId) {
  return 'cawdbp:eip155:' + BigInt(chainId) + ':' +
    getAddress(nftContract).toLowerCase() + ':' + BigInt(tokenId);
}
/** Inverse of accountRef(); rejects anything that is not a canonical reference. */
export function parseAccountRef(ref) {
  const match = /^cawdbp:eip155:(\d{1,20}):(0x[0-9a-f]{40}):(\d{1,78})$/.exec(String(ref));
  check(match, T('アカウントの指定が正しくありません。'));
  const chainId = BigInt(match[1]), tokenId = BigInt(match[3]);
  check(tokenId < (1n << 256n), T('アカウントの指定が正しくありません。'));
  const parsed = { chainId, nftContract: getAddress(match[2]), tokenId };
  check(accountRef(chainId, parsed.nftContract, tokenId) === ref, T('アカウントの指定が正しくありません。'));
  return parsed;
}
// caw.is social actions. They carry no text and no payment (the Anchor has no fees).
// post.unrecaw is an IDGRAM extension (caw.is has no undo for a reCAW).
// post.bad / post.unbad are 42GRAM BBS extensions (👎, docs/BBS.md).
export const POST_ACTION_KINDS = ['post.like', 'post.unlike', 'post.recaw', 'post.unrecaw', 'post.bad', 'post.unbad'];
export const ACCOUNT_ACTION_KINDS = ['account.follow', 'account.unfollow'];
export function validateText(text) {
  check(typeof text === 'string', T('本文が正しくありません。'));
  check([...text].length <= 420, T('投稿は420文字以内にしてください。'));
  check(new TextEncoder().encode(text).length <= 2048, T('本文はUTF-8で2,048バイト以内にしてください。'));
  check(!/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text), T('利用できない制御文字があります。'));
  return text;
}
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
function base32Decode(text) {
  let bits = 0, value = 0;
  const out = [];
  for (const char of text) {
    const index = BASE32_ALPHABET.indexOf(char);
    check(index >= 0, T('メディアCIDが不正です。'));
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return new Uint8Array(out);
}
function base32Encode(bytes) {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
/**
 * CIDv1 (base32 multibase) with a sha2-256 multihash, as required by the
 * Indexer: raw (0x55) or dag-pb (0x70, UnixFS from IPFS pinning services).
 */
export function parseMediaCid(cid) {
  check(typeof cid === 'string' && cid.startsWith('b'), T('メディアCIDが不正です。'));
  const bytes = base32Decode(cid.slice(1));
  check(bytes.length === 36 && bytes[0] === 0x01 && (bytes[1] === 0x55 || bytes[1] === 0x70) &&
    bytes[2] === 0x12 && bytes[3] === 0x20,
    T('メディアは CIDv1（sha2-256、raw か dag-pb）で指定してください。'));
  return bytes;
}
export function formatMediaCid(cidBytes) {
  const bytes = typeof cidBytes === 'string' ? getBytes(cidBytes) : cidBytes;
  check(bytes instanceof Uint8Array && bytes.length === 36, T('メディアCIDが不正です。'));
  return 'b' + base32Encode(bytes);
}
export const MEDIA_MIMES = ['image/png', 'image/jpeg', 'image/webp'];
export const MAX_MEDIA_SIZE = 10485760;
function validateMedia(media) {
  check(Array.isArray(media) && media.length <= 4, T('メディアは最大4件までです。'));
  return media.map((entry) => {
    check(entry && typeof entry === 'object', T('メディアの指定が不正です。'));
    check(MEDIA_MIMES.includes(entry.mime), T('メディアはPNG / JPEG / WebPのみ対応しています。'));
    check(Number.isSafeInteger(entry.sizeBytes) && entry.sizeBytes >= 0 &&
      entry.sizeBytes <= MAX_MEDIA_SIZE, T('メディアのサイズが不正です（最大10MiB）。'));
    return { cidBytes: parseMediaCid(entry.cid), mime: entry.mime, sizeBytes: entry.sizeBytes };
  });
}
/**
 * The place a post belongs to (docs/CAWDBP-EXTENSIONS.md 「space」), as the Indexer checks it
 * (indexer/src/core.mjs isSpace): "42gram.bbs" is 42Channel. No space: the common timeline.
 */
export const SPACE_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/;
export const isSpace = (value) => typeof value === 'string' && value.length <= 64 && SPACE_PATTERN.test(value);
/**
 * The app that wrote a record (docs/CAWDBP-EXTENSIONS.md 「client」, 2026-12-02), as the Indexer checks it
 * (indexer/src/core.mjs isClient: the same form as space). Optional, on every kind. An app names itself,
 * so it proves nothing: for showing and counting only, never for deciding what is shown.
 */
export const isClient = isSpace;
/** The names 42GRAM and its board write (kept for good: they are recorded). */
export const CLIENT_42GRAM = '42gram';
export const CLIENT_42CHANNEL = '42channel';
/** A record (from createBody) with the app that writes it. */
export function withClient(body, client) {
  check(isClient(client), T('アプリの名前（client）が正しくありません。'));
  return { ...body, client };
}
export function createBody(kind, { text = '', target = null, replyTo = null, media = [], createdAt, space = null } = {}) {
  check(Number.isSafeInteger(createdAt) && createdAt >= 0, T('投稿日付が正しくありません。'));
  if (kind === 'post.create') {
    validateText(text);
    const checkedMedia = validateMedia(media);
    check(text.length > 0 || checkedMedia.length > 0, T('空の投稿はできません。'));
    if (replyTo !== null) {
      check(/^0x[0-9a-fA-F]{64}$/.test(replyTo || ''), T('返信先の投稿IDが不正です。'));
      replyTo = getBytes(replyTo);
    }
    // Written only when there is one: a post of the common timeline is recorded as before.
    if (space === null) return { kind, createdAt, text, media: checkedMedia, replyTo };
    check(isSpace(space), T('投稿の場所（space）が正しくありません。'));
    return { kind, createdAt, text, media: checkedMedia, replyTo, space };
  }
  if (kind === 'post.update') {
    validateText(text);
    check(/^0x[0-9a-fA-F]{64}$/.test(target || ''), T('編集対象の投稿IDが不正です。'));
    return { kind, createdAt, target: getBytes(target), text, media: validateMedia(media) };
  }
  if (kind === 'post.delete') {
    check(/^0x[0-9a-fA-F]{64}$/.test(target || ''), T('削除対象の投稿IDが不正です。'));
    return { kind, createdAt, target: getBytes(target) };
  }
  if (POST_ACTION_KINDS.includes(kind)) {
    check(/^0x[0-9a-fA-F]{64}$/.test(target || ''), T('対象の投稿IDが不正です。'));
    return { kind, createdAt, target: getBytes(target) };
  }
  if (ACCOUNT_ACTION_KINDS.includes(kind)) {
    // `target` is the followed account's reference; its chain must be the signing chain.
    const account = parseAccountRef(target);
    return {
      kind, createdAt, targetContract: getBytes(account.nftContract),
      targetTokenId: getBytes(zeroPadValue(toBeHex(account.tokenId), 32))
    };
  }
  throw new Error(T('未対応の投稿イベントです。'));
}

/**
 * Historical revision and valid sequence come ONLY from a complete indexed
 * chain history. Refuse an indexer behind the current chain, unknown history,
 * unresolved commitments or current-owner mismatch.
 */
export function deriveWriteContext({ snapshot, chainId, nftContract, tokenId, owner, chainHead, anchorVersion = 2 }) {
  check(snapshot?.trustLevel === 'UNVERIFIED_RPC' &&
    snapshot?.finality === 'FINALITY_UNKNOWN', T('このローカルMVPで未対応のIndexer状態です。'));
  check(BigInt(snapshot.chainId) === BigInt(chainId), T('IndexerとチェーンIDが異なります。'));
  check(Number(snapshot.asOfBlockNumber) === Number(chainHead), T('Indexerが最新ブロックに追いついていません。'));
  const key = accountRef(chainId, nftContract, tokenId);
  const transfers = (snapshot.transfers || []).filter((t) => equal(t.accountRef, key));
  check(transfers.length > 0, T('NFTの発行履歴がありません。'));
  const last = transfers.at(-1);
  check(equal(last.to, owner) && !equal(last.to, '0x' + '00'.repeat(20)),
    T('接続したウォレットが現在のNFT所有者ではありません。'));
  check(transfers.length === Number(BigInt(last.revision)) + 1,
    T('NFTの所有権履歴が不完全です。'));
  const history = accountHistory(snapshot, key);
  check(!history.unresolved, T('未解決の履歴があるため署名を停止しました。'));
  if (anchorVersion === 4) {
    // V4: the contract numbers every anchored event (valid or not) and chains
    // each to the last anchored one, so the next event follows the last anchor.
    return {
      accountRef: key, revision: BigInt(last.revision),
      sequence: BigInt(history.events),
      previousEventDigest: history.last || ZERO_DIGEST
    };
  }
  check(history.validInOrder, T('有効イベントの連番が不整合です。'));
  return {
    accountRef: key, revision: BigInt(last.revision),
    sequence: BigInt(history.valid),
    previousEventDigest: history.lastValid || ZERO_DIGEST
  };
}

/**
 * An account's anchored history, as a write needs it: how many events (valid or not) and the
 * last one, how many valid and the last valid one, whether the valid ones are numbered in order,
 * and whether any is unresolved. From the Indexer's write state (snapshot.heads, idgram-write:
 * it counted every anchor) or else from the snapshot's anchors.
 */
export function accountHistory(snapshot, key) {
  const head = Object.entries(snapshot?.heads || {}).find(([ref]) => equal(ref, key))?.[1];
  if (head) {
    return { events: Number(head.events), last: head.last || null, valid: Number(head.valid), lastValid: head.lastValid || null,
      validInOrder: head.validInOrder !== false, unresolved: Boolean(head.unresolved) };
  }
  const events = (snapshot?.anchors || []).filter((a) => equal(a.accountRef, key));
  const valid = events.filter((e) => e.admission === 'VALID_PENDING_FINALITY');
  return {
    events: events.length, last: events.at(-1)?.eventCommitment || null,
    valid: valid.length, lastValid: valid.at(-1)?.eventCommitment || null,
    validInOrder: valid.every((v, index) => { try { return BigInt(v.sequence) === BigInt(index); } catch { return false; } }),
    unresolved: events.some((e) => e.admission === 'PENDING_DEPENDENCY' || e.admission === 'REORG_PENDING')
  };
}

/** EIP-712 signature over exact typed data, then canonical DAG-CBOR envelope. */
export async function signEnvelope({
  signer, chainId, nftContract, tokenId, anchorAddress, owner, revision, sequence,
  previousEventDigest, ownershipBlock, ownershipBlockHash, blockTimestamp, body,
  nonceBytes
}) {
  check(nonceBytes instanceof Uint8Array && nonceBytes.length === 32, T('nonceは32バイト必要です。'));
  check(BigInt(chainId) === 31337n, T('署名はテスト用Anvilチェーンでのみ許可します。'));
  check(Number.isSafeInteger(ownershipBlock) && ownershipBlock >= 0 &&
    /^0x[0-9a-fA-F]{64}$/.test(ownershipBlockHash), T('所有権チェックポイントが不正です。'));
  const bodyDigest = keccak256(encode(body));
  const fields = {
    chainId: BigInt(chainId), nftContract: getAddress(nftContract),
    tokenId: BigInt(tokenId), transferRevision: BigInt(revision),
    ownershipBlock: BigInt(ownershipBlock), ownershipBlockHash,
    owner: getAddress(owner), sequence: BigInt(sequence),
    previousEventDigest, nonce: hexlify(nonceBytes),
    expiresAt: BigInt(blockTimestamp) + 900n, bodyDigest
  };
  const signature = await signer.signTypedData({
    name: 'CAWDBProtocol', version: '1', chainId: BigInt(chainId),
    verifyingContract: getAddress(anchorAddress)
  }, EVENT_TYPES, fields);
  const payload = {
    v: 1, body,
    auth: {
      chainId: Number(fields.chainId), nftContract: getBytes(fields.nftContract),
      tokenId: getBytes(zeroPadValue(toBeHex(fields.tokenId), 32)),
      transferRevision: Number(fields.transferRevision),
      ownershipBlock: Number(fields.ownershipBlock),
      ownershipBlockHash: getBytes(fields.ownershipBlockHash),
      owner: getBytes(fields.owner), sequence: Number(fields.sequence),
      previousEventDigest: getBytes(fields.previousEventDigest),
      nonce: getBytes(fields.nonce), expiresAt: Number(fields.expiresAt),
      bodyDigest: getBytes(fields.bodyDigest)
    },
    sig: getBytes(signature)
  };
  const bytes = encode(payload);
  check(bytes.length > 0 && bytes.length <= 8192, T('投稿データがAnchor上限の8,192バイトを超えています。'));
  return { envelopeBytes: hexlify(bytes), commitment: keccak256(bytes), fields };
}
