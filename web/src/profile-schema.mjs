// SPDX-License-Identifier: AGPL-3.0-or-later
// Shared IDGRAM profile format (SNS layer, never part of CAWDBProtocol).
// Used by the browser to build what the wallet signs and by the profile
// Worker to verify it, so both sides hash exactly the same EIP-712 data.
import { getAddress, verifyTypedData } from 'ethers';

export const PROFILE_LIMITS = Object.freeze({ name: 50, bio: 280, maxSkewSeconds: 600, maxFutureSeconds: 120 });
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
export const PROFILE_TYPES = Object.freeze({
  Profile: [
    { name: 'account', type: 'string' },
    { name: 'owner', type: 'address' },
    { name: 'name', type: 'string' },
    { name: 'bio', type: 'string' },
    { name: 'avatarContract', type: 'address' },
    { name: 'avatarTokenId', type: 'uint256' },
    { name: 'avatarImage', type: 'string' },
    { name: 'headerImage', type: 'string' },
    { name: 'updatedAt', type: 'uint64' }
  ]
});
// Version 2 added avatarImage (an uploaded icon). Profiles stored with version 1
// stay as they are; every new save is signed as version 2. headerImage (the
// header photo, 2026-11-22) changed the Profile type itself, so a signature
// made before it can never be read as one with a header; the domain is unchanged
// (block lists are signed in it too).
export function profileDomain(chainId) {
  return { name: 'IDGRAM Profile', version: '2', chainId: BigInt(chainId) };
}
/** An uploaded icon: the CIDv1 (base32, sha2-256) the photo service gave for it. */
export const AVATAR_CID = /^b[a-z2-7]{58}$/;

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };

/**
 * Posting keys (docs/DELEGATION.md, bound-v3): a key its holder gave 「プロフィール・固定・ブロック」
 * (bit PROFILE_KEY_BIT of its scope) may sign the name's profile, block list and pin list
 * (2026-12-06, the owner), so they need no MetaMask either. What it signs still names the holder
 * as owner; the profile server checks on the chain that the key is live for the name with this
 * bit (profiles/src/worker.mjs). The contract never reads this bit (it reads bits 0-7).
 */
export const PROFILE_KEY_BIT = 12;
export const coversProfile = (scope) => ((Number(scope) >>> PROFILE_KEY_BIT) & 1) === 1;
/** The address that signed typed data (any address: the owner, or a posting key). */
function signerOf({ domain, types, message }, signature) {
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) fail('INVALID_SIGNATURE');
  try { return verifyTypedData(domain, types, message, signature); } catch { return fail('INVALID_SIGNATURE'); }
}
const ACCOUNT_REF = /^cawdbp:eip155:(\d{1,20}):(0x[0-9a-f]{40}):(\d{1,78})$/;

/** Canonical accountRef -> { chainId, collection, tokenId }; rejects anything non-canonical. */
export function parseProfileAccount(ref) {
  const match = ACCOUNT_REF.exec(String(ref));
  if (!match) fail('INVALID_ACCOUNT');
  const tokenId = BigInt(match[3]);
  if (tokenId >= 1n << 256n || match[3] !== tokenId.toString() || match[1] !== BigInt(match[1]).toString()) {
    fail('INVALID_ACCOUNT');
  }
  return { chainId: BigInt(match[1]), collection: match[2], tokenId };
}

function cleanText(value, max, allowNewlines) {
  if (typeof value !== 'string' || [...value].length > max) fail('INVALID_PROFILE_TEXT');
  const controls = allowNewlines ? /[\u0000-\u0009\u000b-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u;
  if (controls.test(value)) fail('INVALID_PROFILE_TEXT');
  return value;
}

/**
 * Validate and normalize the signed fields. `avatar` is null, { cid } (an
 * image uploaded to the photo service) or { contract, tokenId } (an ERC-721
 * on the same chain as the account) — never both. `header` is null or { cid }
 * (a wide photo uploaded to the photo service, shown at the top of the account page).
 */
export function normalizeProfile({ account, owner, name = '', bio = '', avatar = null, header = null, updatedAt }) {
  parseProfileAccount(account);
  let ownerAddress;
  try { ownerAddress = getAddress(owner); } catch { fail('INVALID_OWNER'); }
  let avatarContract = ZERO_ADDRESS, avatarTokenId = 0n, avatarImage = '';
  if (avatar !== null && (!avatar || typeof avatar !== 'object' || Array.isArray(avatar))) fail('INVALID_AVATAR');
  if (avatar && Object.hasOwn(avatar, 'cid')) {
    if (Object.keys(avatar).length !== 1 || typeof avatar.cid !== 'string' || !AVATAR_CID.test(avatar.cid)) fail('INVALID_AVATAR');
    avatarImage = avatar.cid;
  } else if (avatar !== null) {
    if (Object.keys(avatar).some((key) => key !== 'contract' && key !== 'tokenId')) fail('INVALID_AVATAR');
    try { avatarContract = getAddress(avatar.contract); } catch { fail('INVALID_AVATAR'); }
    if (avatarContract === ZERO_ADDRESS || !/^\d{1,78}$/.test(String(avatar.tokenId))) fail('INVALID_AVATAR');
    avatarTokenId = BigInt(avatar.tokenId);
    if (avatarTokenId >= 1n << 256n) fail('INVALID_AVATAR');
  }
  let headerImage = '';
  if (header !== null) {
    if (!header || typeof header !== 'object' || Array.isArray(header) || Object.keys(header).length !== 1 ||
        typeof header.cid !== 'string' || !AVATAR_CID.test(header.cid)) fail('INVALID_HEADER');
    headerImage = header.cid;
  }
  if (!Number.isSafeInteger(updatedAt) || updatedAt <= 0) fail('INVALID_TIMESTAMP');
  return {
    account, owner: ownerAddress,
    name: cleanText(name, PROFILE_LIMITS.name, false),
    bio: cleanText(bio, PROFILE_LIMITS.bio, true),
    avatarContract, avatarTokenId, avatarImage, headerImage, updatedAt
  };
}
/** Which icon the signed fields carry: 'image', 'nft' or null. */
export function avatarKind(fields) {
  if (fields.avatarImage) return 'image';
  return fields.avatarContract === ZERO_ADDRESS ? null : 'nft';
}

/** The exact typed data a wallet signs (ethers signTypedData / eth_signTypedData_v4). */
export function profileTypedData(fields) {
  const { chainId } = parseProfileAccount(fields.account);
  return { domain: profileDomain(chainId), types: PROFILE_TYPES, message: fields };
}

/** Address that signed `fields`; throws INVALID_SIGNATURE when it is not `fields.owner`. */
export function verifyProfileSignature(fields, signature) {
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) fail('INVALID_SIGNATURE');
  const { domain, types, message } = profileTypedData(fields);
  let signer;
  try { signer = verifyTypedData(domain, types, message, signature); } catch { fail('INVALID_SIGNATURE'); }
  if (signer !== fields.owner) fail('INVALID_SIGNATURE');
  return signer;
}

/** Who signed a profile: its owner, or a key (the server checks that the key may). */
export const profileSigner = (fields, signature) => signerOf(profileTypedData(fields), signature);

/** The JSON body sent to PUT /v1/profiles. */
export function profileRequestBody(fields, signature) {
  return {
    account: fields.account, owner: fields.owner, name: fields.name, bio: fields.bio,
    avatar: avatarKind(fields) === 'image' ? { cid: fields.avatarImage } :
      avatarKind(fields) === 'nft' ? { contract: fields.avatarContract, tokenId: fields.avatarTokenId.toString() } : null,
    header: fields.headerImage ? { cid: fields.headerImage } : null,
    updatedAt: fields.updatedAt, signature
  };
}

/**
 * Accept only image URLs that are safe to put in <img src>: https, ipfs (via
 * the gateway) or a small base64 data image. Returns null for anything else.
 */
export function safeImageUrl(raw, gateway = 'https://ipfs.io/ipfs/') {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value.length > 65536) return null;
  if (/^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(value)) return value;
  if (value.startsWith('ipfs://')) {
    const path = value.slice(7).replace(/^ipfs\//, '');
    return /^[A-Za-z0-9._\-/]{1,300}$/.test(path) && !path.includes('..') ? gateway + path : null;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || value.length > 2048) return null;
    return url.href;
  } catch { return null; }
}

// Block lists (a 42GRAM screen feature, never part of CAWDBProtocol): the
// accounts an account blocks, signed by that account's owner in the same
// domain as the profile (no gas). The screen hides by them; nothing on the
// chain changes, and other screens are free to ignore them.
export const BLOCK_LIMITS = Object.freeze({ maxBlocked: 500 });
export const BLOCK_TYPES = Object.freeze({
  BlockList: [
    { name: 'account', type: 'string' },
    { name: 'owner', type: 'address' },
    { name: 'blocked', type: 'string[]' },
    { name: 'updatedAt', type: 'uint64' }
  ]
});

/**
 * Validate and normalize a block list: the account, its owner, the blocked
 * accounts (canonical refs on the same chain, never the account itself; sorted
 * and without repeats, so the same list always signs the same) and the time.
 */
export function normalizeBlockList({ account, owner, blocked, updatedAt }) {
  const me = parseProfileAccount(account);
  let ownerAddress;
  try { ownerAddress = getAddress(owner); } catch { fail('INVALID_OWNER'); }
  if (!Array.isArray(blocked) || blocked.length > BLOCK_LIMITS.maxBlocked) fail('INVALID_BLOCKS');
  const refs = new Set();
  for (const ref of blocked) {
    let other;
    try { other = parseProfileAccount(ref); } catch { fail('INVALID_BLOCKS'); }
    if (other.chainId !== me.chainId || ref === account) fail('INVALID_BLOCKS');
    refs.add(ref);
  }
  if (!Number.isSafeInteger(updatedAt) || updatedAt <= 0) fail('INVALID_TIMESTAMP');
  return { account, owner: ownerAddress, blocked: [...refs].sort(), updatedAt };
}
/** The exact typed data a wallet signs for a block list. */
export function blockListTypedData(fields) {
  const { chainId } = parseProfileAccount(fields.account);
  return { domain: profileDomain(chainId), types: BLOCK_TYPES, message: fields };
}
/** Address that signed the block list; throws INVALID_SIGNATURE when it is not `fields.owner`. */
export function verifyBlockListSignature(fields, signature) {
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) fail('INVALID_SIGNATURE');
  const { domain, types, message } = blockListTypedData(fields);
  let signer;
  try { signer = verifyTypedData(domain, types, message, signature); } catch { fail('INVALID_SIGNATURE'); }
  if (signer !== fields.owner) fail('INVALID_SIGNATURE');
  return signer;
}
/** Who signed a block list: its owner, or a key (the server checks that the key may). */
export const blockListSigner = (fields, signature) => signerOf(blockListTypedData(fields), signature);
/** The JSON body sent to PUT /v1/blocks. */
export const blockListRequestBody = (fields, signature) => ({
  account: fields.account, owner: fields.owner, blocked: [...fields.blocked], updatedAt: fields.updatedAt, signature
});

// Pinned posts (a 42GRAM screen feature, never part of CAWDBProtocol): up to two
// posts shown first on an account's page, signed by the account's owner in the
// same domain as the profile (no gas). The screen shows only pins that are the
// account's own posts and not deleted; nothing on the chain changes.
export const PIN_LIMITS = Object.freeze({ maxPinned: 2 });
export const PIN_TYPES = Object.freeze({
  PinList: [
    { name: 'account', type: 'string' },
    { name: 'owner', type: 'address' },
    { name: 'pinned', type: 'string[]' },
    { name: 'updatedAt', type: 'uint64' }
  ]
});
const POST_ID = /^0x[0-9a-f]{64}$/;

/**
 * Validate and normalize a pin list: the account, its owner, the pinned post IDs
 * (0x + 64 hex, lowercase, no repeats, at most PIN_LIMITS.maxPinned; the order is
 * kept: the first is shown at the top) and the time.
 */
export function normalizePinList({ account, owner, pinned, updatedAt }) {
  parseProfileAccount(account);
  let ownerAddress;
  try { ownerAddress = getAddress(owner); } catch { fail('INVALID_OWNER'); }
  if (!Array.isArray(pinned) || pinned.length > PIN_LIMITS.maxPinned) fail('INVALID_PINS');
  const ids = [];
  for (const raw of pinned) {
    const id = typeof raw === 'string' ? raw.toLowerCase() : '';
    if (!POST_ID.test(id) || ids.includes(id)) fail('INVALID_PINS');
    ids.push(id);
  }
  if (!Number.isSafeInteger(updatedAt) || updatedAt <= 0) fail('INVALID_TIMESTAMP');
  return { account, owner: ownerAddress, pinned: ids, updatedAt };
}
/** The exact typed data a wallet signs for a pin list. */
export function pinListTypedData(fields) {
  const { chainId } = parseProfileAccount(fields.account);
  return { domain: profileDomain(chainId), types: PIN_TYPES, message: fields };
}
/** Address that signed the pin list; throws INVALID_SIGNATURE when it is not `fields.owner`. */
export function verifyPinListSignature(fields, signature) {
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) fail('INVALID_SIGNATURE');
  const { domain, types, message } = pinListTypedData(fields);
  let signer;
  try { signer = verifyTypedData(domain, types, message, signature); } catch { fail('INVALID_SIGNATURE'); }
  if (signer !== fields.owner) fail('INVALID_SIGNATURE');
  return signer;
}
/** Who signed a pin list: its owner, or a key (the server checks that the key may). */
export const pinListSigner = (fields, signature) => signerOf(pinListTypedData(fields), signature);
/** The JSON body sent to PUT /v1/pins. */
export const pinListRequestBody = (fields, signature) => ({
  account: fields.account, owner: fields.owner, pinned: [...fields.pinned], updatedAt: fields.updatedAt, signature
});
