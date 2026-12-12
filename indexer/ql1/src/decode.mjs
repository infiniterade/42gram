// SPDX-License-Identifier: AGPL-3.0-or-later
// Reading the CAW community port on QL1 (chain 766).
//
// The contracts are not verified on the QL1 explorer. What is read here was
// worked out from the chain itself and agrees with the community front end
// "CAW SocialFi (QL1)" (MIT, github.com/QL1-Infinite42-Guppy-Histoire/caw-social-ql1):
//
// - Every action is sent inside a batch call, processActions (0x84e33f2f):
//     (uint64, (Action[] actions, uint8[] v, bytes32[] r, bytes32[] s))
//     Action = (uint8 type, uint64 senderId, uint64 receiverId, uint256[] tipAmounts,
//               uint64 signedAt, address sender, uint256[] tipRecipients, bytes32 cawId, string text)
//   Type 0 post, 1 like, 2 recaw, 3 follow, 4 unfollow. A like or a recaw carries
//   the cawId and the author (receiverId) of the post it points at.
// - The contract logs ActionProcessed(uint64 senderId, uint8 v, bytes32 r, bytes32 s)
//   for each action it accepted. Only actions with that log count.
// - A name's card (CawName.tokenURI) carries the name it was minted with.
//   CawName.usernames() is shifted by one and is not used.
// - Replies and quotes are a convention of the CAW Social app: an ordinary post
//   whose LAST line is [caw:reply:<base64url cawId>] or [caw:quote:<…>].
import { AbiCoder, id as keccakText } from 'ethers';

export const QL1 = Object.freeze({
  chainId: 766,
  actions: '0x95c2afec2de8b09323cdc7e40bcce42c3c49e496',
  names: '0x864f08af11f6dc2c0de42562e4664d4f033d393f',
  startBlock: 5170681,
  explorer: 'https://scan.qom.network'
});
export const PROCESS_SELECTOR = '0x84e33f2f';
export const ACTION_PROCESSED = keccakText('ActionProcessed(uint64,uint8,bytes32,bytes32)');
export const TYPES = Object.freeze(['post', 'like', 'recaw', 'follow', 'unfollow']);
export const MAX_TEXT_BYTES = 4096;
export const MAX_ACTIONS = 64;

const coder = AbiCoder.defaultAbiCoder();
// The text is read as bytes so that text which is not valid UTF-8 still decodes.
const BATCH_TYPES = ['uint64',
  'tuple(tuple(uint8,uint64,uint64,uint256[],uint64,address,uint256[],bytes32,bytes)[],uint8[],bytes32[],bytes32[])'];
const utf8 = new TextDecoder('utf-8', { fatal: false });
const hexToBytes = (hex) => {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const safeId = (big) => (big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : null);

/**
 * The actions in one processActions call, in order, or null when the input is
 * not such a call or does not decode. Each action keeps its signature (v, r, s)
 * so it can be matched with the contract's ActionProcessed log.
 */
export function decodeBatch(input) {
  if (typeof input !== 'string' || !input.toLowerCase().startsWith(PROCESS_SELECTOR)) return null;
  let decoded;
  try { decoded = coder.decode(BATCH_TYPES, '0x' + input.slice(10)); } catch { return null; }
  const [actions, vs, rs, ss] = decoded[1];
  if (actions.length !== vs.length || actions.length !== rs.length || actions.length !== ss.length) return null;
  if (actions.length > MAX_ACTIONS) return null;
  return actions.map((a, index) => {
    const [type, senderId, receiverId, tipAmounts, signedAt, sender, tipRecipients, cawId, text] = a;
    const bytes = hexToBytes(text);
    return {
      index,
      type: Number(type),
      senderId: safeId(senderId),
      receiverId: safeId(receiverId),
      tips: tipAmounts.length + tipRecipients.length,
      signedAt: safeId(signedAt),
      sender: sender.toLowerCase(),
      cawId: cawId.toLowerCase(),
      textBytes: bytes.length,
      text: bytes.length <= MAX_TEXT_BYTES ? utf8.decode(bytes) : null,
      v: Number(vs[index]),
      r: rs[index].toLowerCase(),
      s: ss[index].toLowerCase()
    };
  });
}

/** An ActionProcessed log as { senderId, v, r, s }, or null for any other log. */
export function readProcessedLog(log) {
  if (!log || String(log.topics?.[0]).toLowerCase() !== ACTION_PROCESSED) return null;
  try {
    const [senderId, v, r, s] = coder.decode(['uint64', 'uint8', 'bytes32', 'bytes32'], log.data);
    return { senderId: safeId(senderId), v: Number(v), r: r.toLowerCase(), s: s.toLowerCase(), logIndex: parseInt(log.logIndex, 16) };
  } catch { return null; }
}

/**
 * Pairs the actions of one transaction with its ActionProcessed logs (same
 * sender and signature; each log is used once). Returns the accepted actions,
 * each with the index of its log, and how many were left without a log.
 */
export function acceptedActions(actions, logs) {
  const processed = logs.map(readProcessedLog).filter(Boolean);
  const used = new Set();
  const accepted = [];
  let rejected = 0;
  for (const a of actions) {
    const k = processed.findIndex((p, i) => !used.has(i) && p.r === a.r && p.s === a.s && p.v === a.v && p.senderId === a.senderId);
    if (k < 0) { rejected += 1; continue; }
    used.add(k);
    accepted.push({ ...a, logIndex: processed[k].logIndex });
  }
  return { accepted, rejected, unmatchedLogs: processed.length - used.size };
}

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function base64UrlToHex(s) {
  let bits = 0, acc = 0;
  const bytes = [];
  for (const ch of s) {
    const v = B64URL.indexOf(ch);
    if (v < 0) return null;
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff); }
  }
  if (bytes.length !== 32) return null;
  return '0x' + bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}
const MARKER = /^\[caw:(reply|quote):([A-Za-z0-9_-]{43})\]$/;

/** A post's text without its reply/quote marker line, and what the marker points at. */
export function splitMarker(text) {
  const raw = String(text ?? '');
  const cut = raw.lastIndexOf('\n');
  const last = (cut >= 0 ? raw.slice(cut + 1) : raw).trim();
  const m = MARKER.exec(last);
  const parent = m ? base64UrlToHex(m[2]) : null;
  if (!parent) return { body: raw, kind: null, parent: null };
  return { body: (cut >= 0 ? raw.slice(0, cut) : '').replace(/\s+$/u, ''), kind: m[1], parent };
}

const NAME = /^[a-z0-9_]{1,64}$/;
/** A CawName card (tokenURI) as its JSON document, or null when it cannot be read. */
function cardDocument(uri) {
  if (typeof uri !== 'string' || uri.length > 200_000) return null;
  let json;
  try {
    if (uri.startsWith('data:application/json;base64,')) json = new TextDecoder().decode(Uint8Array.from(atob(uri.slice(29)), (c) => c.charCodeAt(0)));
    else if (uri.startsWith('data:application/json,')) json = decodeURIComponent(uri.slice(22));
    else return null;
    const doc = JSON.parse(json);
    return doc && typeof doc === 'object' ? doc : null;
  } catch { return null; }
}
/** The name on a CawName card (tokenURI), or null when the card cannot be read. */
export function nameFromCard(uri) {
  const name = cardDocument(uri)?.name;
  return typeof name === 'string' && NAME.test(name) ? name : null;
}
// The card's picture (CAWGRAM's icons, 2026-12-12): the QL1 cards are inline SVGs of about 3 KB.
export const MAX_CARD_IMAGE = 64_000;
const CARD_IMAGE = /^data:image\/(?:svg\+xml|png);base64,[A-Za-z0-9+/]+={0,2}$/;
/** The picture on a CawName card: a base64 data:image/svg+xml or data:image/png only (never a link), else null. */
export function imageFromCard(uri) {
  const image = cardDocument(uri)?.image;
  return typeof image === 'string' && image.length <= MAX_CARD_IMAGE && CARD_IMAGE.test(image) ? image : null;
}

/** A text normalised for search, the way IDGRAM searches: NFKC, lower case, hiragana as katakana. */
export function searchText(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 96));
}
