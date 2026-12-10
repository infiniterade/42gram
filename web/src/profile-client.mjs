// SPDX-License-Identifier: AGPL-3.0-or-later
// Browser client for the shared IDGRAM profile Worker (profiles/). Profiles are
// SNS-layer data: signed by the account NFT's owner (no gas), never on chain.
import {
  AVATAR_CID, PIN_LIMITS, PROFILE_LIMITS, blockListRequestBody, blockListTypedData, normalizeBlockList, normalizePinList,
  normalizeProfile, pinListRequestBody, pinListTypedData, profileRequestBody, profileTypedData, safeImageUrl
} from './profile-schema.mjs';
import { T } from './i18n/index.mjs';

export const PROFILE_BATCH = 25;
const MESSAGES = {
  NOT_ACCOUNT_OWNER: T('接続中のウォレットは、このアカウント（CAW NAME の NFT）の今の持ち主ではありません。'),
  NOT_AVATAR_OWNER: T('アイコンに選んだNFTを、このウォレットが持っていません。'),
  AVATAR_IMAGE_UNAVAILABLE: T('アイコンに選んだNFTの画像を、写真サーバーが読み込めませんでした。別のNFTを選ぶか、画像をアップロードしてください。'),
  INVALID_SIGNATURE: T('署名を確認できませんでした。'),
  STALE_UPDATE: T('より新しいプロフィールが保存されています。再読み込みしてください。'),
  TOO_FREQUENT: T('少し時間をおいてから保存してください（10秒に1回まで）。'),
  STALE_TIMESTAMP: T('パソコンの時計がずれている可能性があります。'),
  INVALID_PROFILE_TEXT: T('表示名は50文字、自己紹介は280文字以内で入力してください。'),
  INVALID_AVATAR: T('アイコンNFTのコントラクトとトークンIDを正しく入力してください。'),
  AVATAR_IMAGE_NOT_FOUND: T('アイコンの画像が保存先に見つかりませんでした。もう一度画像を選んでください。'),
  HEADER_IMAGE_NOT_FOUND: T('ヘッダー画像が保存先に見つかりませんでした。もう一度画像を選んでください。'),
  INVALID_HEADER: T('ヘッダー画像を正しく選べていません。もう一度画像を選んでください。'),
  RPC_UNAVAILABLE: T('チェーンに接続できず、持ち主を確認できませんでした。'),
  NFT_SCAN_UNAVAILABLE: T('NFTの一覧を読み込めませんでした。下の「番号を直接入れる」から指定できます。'),
  TOO_MANY_REQUESTS: T('少し時間をおいてから、もう一度お試しください。'),
  // The photo server's per-client hourly limit on profile, pin and block writes (PROFILE_WRITES_PER_HOUR).
  TOO_MANY_WRITES: T('短い時間に保存しすぎました。しばらく待ってからもう一度お試しください。'),
  INVALID_OWNER: T('ウォレットのアドレスが正しくありません。'),
  ORIGIN_DENIED: T('このページからはプロフィールを保存できません。'),
  INVALID_BLOCKS: T('ブロックできるのは、この SNS の CAW NAME だけです（500 件まで）。'),
  INVALID_PINS: T('固定できる投稿は2件までです。'),
  // A posting key's signature, but the chain says it may not (revoked, expired, or not given the profile).
  KEY_NOT_ALLOWED: T('この端末の鍵には、いまプロフィール・固定・ブロックが任されていません（取り消し・期限切れ・許可のときに選んでいない）。持ち主の MetaMask で許可し直してください。')
};
export function profileErrorMessage(code) {
  return MESSAGES[code] || T('プロフィール共有サービスでエラーが発生しました（{x}）。', { x: (code || 'UNKNOWN') });
}
function failWith(code) {
  const error = new Error(profileErrorMessage(code));
  error.code = code;
  throw error;
}

/**
 * Where the page loads an NFT's image from: an inline data: image as it is,
 * anything else through the profile service (the page only loads images from
 * its own origin, and viewers never contact the NFT's image host).
 */
export const nftImageUrl = (base, contract, tokenId, image) =>
  image && image.startsWith('data:') ? image : base + '/v1/nft-image/' + contract.toLowerCase() + '/' + tokenId;
/**
 * A dressed avatar (42gAvatarMaker: the items it wears change its picture) has
 * no saved picture; the profile service reads it from dressedTokenURI each
 * time (a few minutes' cache), so it is always loaded from there.
 */
const isNftRef = (contract, tokenId) =>
  typeof contract === 'string' && /^0x[0-9a-fA-F]{40}$/.test(contract) && /^\d{1,78}$/.test(String(tokenId));
/**
 * The icon to show: { kind: 'image', cid, image } for an uploaded image (read
 * from the same service, `base`), { kind: 'nft', contract, tokenId, image }
 * for an NFT the owner still holds, or null.
 */
function sanitizeAvatar(avatar, base) {
  if (!avatar || typeof avatar !== 'object') return null;
  if (avatar.kind === 'image') {
    return typeof avatar.cid === 'string' && AVATAR_CID.test(avatar.cid) ?
      { kind: 'image', cid: avatar.cid, image: base + '/v1/media/' + avatar.cid } : null;
  }
  if (avatar.dressed === true) {
    return isNftRef(avatar.contract, avatar.tokenId) ? { kind: 'nft', contract: avatar.contract, tokenId: String(avatar.tokenId),
      image: nftImageUrl(base, avatar.contract, String(avatar.tokenId), null), dressed: true } : null;
  }
  const image = safeImageUrl(avatar.image);
  if (!image || !isNftRef(avatar.contract, avatar.tokenId)) return null;
  return { kind: 'nft', contract: avatar.contract, tokenId: String(avatar.tokenId),
    image: nftImageUrl(base, avatar.contract, String(avatar.tokenId), image) };
}
/** The account's own name NFT picture (shown when no icon was chosen), or null. */
function sanitizeCard(card, base) {
  if (!card || typeof card !== 'object') return null;
  const avatar = sanitizeAvatar({ ...card, kind: 'nft' }, base);
  return avatar && { contract: avatar.contract, tokenId: avatar.tokenId, image: avatar.image };
}
/** Keep only what the timeline may render; anything unexpected is dropped. */
export function sanitizeProfile(profile, base = '') {
  if (!profile || typeof profile !== 'object') return null;
  const name = typeof profile.name === 'string' && [...profile.name].length <= PROFILE_LIMITS.name ? profile.name : '';
  const bio = typeof profile.bio === 'string' && [...profile.bio].length <= PROFILE_LIMITS.bio ? profile.bio : '';
  return {
    name, bio, owner: typeof profile.owner === 'string' ? profile.owner : null,
    avatar: sanitizeAvatar(profile.avatar, base),
    header: sanitizeHeader(profile.header, base)
  };
}
/** The header photo: { cid, image } read from the same service, or null. */
function sanitizeHeader(header, base) {
  return header && typeof header === 'object' && typeof header.cid === 'string' && AVATAR_CID.test(header.cid) ?
    { cid: header.cid, image: base + '/v1/media/' + header.cid } : null;
}

/**
 * NFTs that `owner` holds on this chain and that can be an icon (the Worker
 * checked ownership and the image). Anything malformed is dropped.
 */
export async function fetchOwnedNfts(base, owner, fetchImpl = fetch) {
  let response;
  try { response = await fetchImpl(base + '/v1/nfts?owner=' + encodeURIComponent(owner), { cache: 'no-store' }); }
  catch { failWith('NFT_SCAN_UNAVAILABLE'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) failWith(data.error || 'NFT_SCAN_UNAVAILABLE');
  return (Array.isArray(data.nfts) ? data.nfts : []).flatMap((nft) => {
    const dressed = nft?.dressed === true;
    const image = dressed ? null : safeImageUrl(nft?.image);
    if ((!dressed && !image) || typeof nft.tokenId !== 'string' || !isNftRef(nft.contract, nft.tokenId)) return [];
    const name = typeof nft.name === 'string' && nft.name ? [...nft.name].slice(0, 80).join('') : '#' + nft.tokenId;
    return [{ contract: nft.contract, tokenId: nft.tokenId, name,
      image: nftImageUrl(base, nft.contract, nft.tokenId, image), account: nft.account === true, ...(dressed ? { dressed: true } : {}) }];
  });
}

/**
 * Verified profiles for `refs` (already re-checked on chain by the Worker).
 * Each also carries `card`: the picture of the account's own name NFT, the
 * icon of anyone who has not chosen one. An account with only a card gets a
 * profile with an empty name and bio.
 */
export async function fetchProfiles(base, refs, fetchImpl = fetch) {
  const unique = [...new Set(refs.filter(Boolean))];
  const profiles = {};
  for (let i = 0; i < unique.length; i += PROFILE_BATCH) {
    const chunk = unique.slice(i, i + PROFILE_BATCH);
    const response = await fetchImpl(base + '/v1/profiles?accounts=' + chunk.map(encodeURIComponent).join(','),
      { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) failWith(data.error || 'PROFILE_SERVICE_UNAVAILABLE');
    for (const ref of chunk) {
      const profile = sanitizeProfile(data.profiles?.[ref], base);
      const card = sanitizeCard(data.cards?.[ref], base);
      if (profile || card) profiles[ref] = { ...(profile || { name: '', bio: '', owner: null, avatar: null, header: null }), card };
    }
  }
  return profiles;
}

/**
 * Sign (EIP-712, no gas) and store the profile of `account`, owned by `owner`.
 * `avatar` is null, { cid } (an image already uploaded to `base`) or { contract, tokenId }.
 */
export async function saveProfile(base, signer, { account, owner, name, bio, avatar, header = null }, fetchImpl = fetch) {
  let fields;
  try {
    fields = normalizeProfile({ account, owner, name, bio, avatar, header, updatedAt: Math.floor(Date.now() / 1000) });
  } catch (error) { failWith(error.code); }
  const { domain, types, message } = profileTypedData(fields);
  const signature = await signer.signTypedData(domain, types, message);
  const response = await fetchImpl(base + '/v1/profiles', {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(profileRequestBody(fields, signature))
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) failWith(data.error);
  return sanitizeProfile(data.profile, base);
}

const BLOCK_REF = /^cawdbp:eip155:\d{1,20}:0x[0-9a-f]{40}:\d{1,78}$/;
/** Every block list the service applies now ({ <accountRef>: [<blocked>, ...] }); anything malformed is dropped. */
export async function fetchBlockLists(base, fetchImpl = fetch) {
  const response = await fetchImpl(base + '/v1/blocks', { cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) failWith(data.error || 'PROFILE_SERVICE_UNAVAILABLE');
  const lists = {};
  for (const [account, blocked] of Object.entries(data.lists && typeof data.lists === 'object' ? data.lists : {})) {
    if (!BLOCK_REF.test(account) || !Array.isArray(blocked)) continue;
    lists[account] = blocked.filter((ref) => typeof ref === 'string' && BLOCK_REF.test(ref));
  }
  return lists;
}
/** Sign (EIP-712, no gas) and store the whole block list of `account`, owned by `owner`. Returns the stored list. */
export async function saveBlockList(base, signer, { account, owner, blocked }, fetchImpl = fetch) {
  let fields;
  try { fields = normalizeBlockList({ account, owner, blocked, updatedAt: Math.floor(Date.now() / 1000) }); }
  catch (error) { failWith(error.code); }
  const { domain, types, message } = blockListTypedData(fields);
  const signature = await signer.signTypedData(domain, types, message);
  const response = await fetchImpl(base + '/v1/blocks', {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(blockListRequestBody(fields, signature))
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) failWith(data.error);
  return Array.isArray(data.blocked) ? data.blocked.filter((ref) => typeof ref === 'string' && BLOCK_REF.test(ref)) : fields.blocked;
}

const PIN_ID = /^0x[0-9a-f]{64}$/;
/** Every pin list the service applies now ({ <accountRef>: [<postId>, ...] }); anything malformed is dropped. */
export async function fetchPinLists(base, fetchImpl = fetch) {
  const response = await fetchImpl(base + '/v1/pins', { cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) failWith(data.error || 'PROFILE_SERVICE_UNAVAILABLE');
  const lists = {};
  for (const [account, pinned] of Object.entries(data.lists && typeof data.lists === 'object' ? data.lists : {})) {
    if (!BLOCK_REF.test(account) || !Array.isArray(pinned)) continue;
    const ids = pinned.filter((id) => typeof id === 'string' && PIN_ID.test(id)).slice(0, PIN_LIMITS.maxPinned);
    if (ids.length) lists[account] = ids;
  }
  return lists;
}
/** Sign (EIP-712, no gas) and store the pinned posts of `account`, owned by `owner` (first = top). Returns the stored list. */
export async function savePinList(base, signer, { account, owner, pinned }, fetchImpl = fetch) {
  let fields;
  try { fields = normalizePinList({ account, owner, pinned, updatedAt: Math.floor(Date.now() / 1000) }); }
  catch (error) { failWith(error.code); }
  const { domain, types, message } = pinListTypedData(fields);
  const signature = await signer.signTypedData(domain, types, message);
  const response = await fetchImpl(base + '/v1/pins', {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(pinListRequestBody(fields, signature))
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) failWith(data.error);
  return Array.isArray(data.pinned) ? data.pinned.filter((id) => typeof id === 'string' && PIN_ID.test(id)) : fields.pinned;
}
