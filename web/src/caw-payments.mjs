// SPDX-License-Identifier: AGPL-3.0-or-later
// caw.is payments on the IDGRAM screen (Anchor V4). Every event pays the
// caw.is action cost from the name's deposited CAW (testCAW in the trial) and a
// tip to the validator. The same numbers as src/CAWDBPAnchorV4.sol and
// indexer/src/core.mjs; a test keeps them equal.
import { getAddress, hexlify } from 'ethers';
import { parseAccountRef } from './protocol.mjs';
import { T } from './i18n/index.mjs';

const ZERO_ADDRESS = '0x' + '00'.repeat(20);

/** The caw.is action each IDGRAM event signs (IDGRAM-only kinds are OTHER, 7). */
export const ACTION_OF_KIND = Object.freeze({
  'post.create': 0, 'post.like': 1, 'post.unlike': 2, 'post.recaw': 3,
  'account.follow': 4, 'account.unfollow': 5,
  'post.unrecaw': 7, 'post.update': 7, 'post.delete': 7,
  // 42GRAM BBS 👎 (docs/BBS.md): no receiver, so a Bad pays only the validator.
  'post.bad': 7, 'post.unbad': 7
});

/**
 * What one event moves, in whole CAW (BigInt): cost (from the name), its
 * split, and toValidator (the tip, or OTHER's 1,000 when there is no tip),
 * paid on top of cost. null for an unknown action.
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

/**
 * The payment fields an event signs: its action and who receives the
 * receiver's share (the liked or reCAWed post's author, the followed account).
 * `snapshot` is the Indexer snapshot the event is checked against.
 */
export function paymentFor(body, { snapshot }) {
  const action = ACTION_OF_KIND[body?.kind];
  if (action === undefined) throw new Error(T('この記録には CAW の支払いを決められません。'));
  let receiverContract = ZERO_ADDRESS, receiverTokenId = 0n;
  if (body.kind === 'post.like' || body.kind === 'post.recaw') {
    const id = hexlify(body.target).toLowerCase();
    const post = (snapshot?.posts || []).find((p) => String(p.postId).toLowerCase() === id);
    if (!post) throw new Error(T('対象の投稿が見つかりません。画面を更新してから、もう一度お試しください。'));
    const author = parseAccountRef(post.accountRef);
    receiverContract = getAddress(author.nftContract);
    receiverTokenId = BigInt(author.tokenId);
  } else if (body.kind === 'account.follow') {
    receiverContract = getAddress(hexlify(body.targetContract));
    receiverTokenId = BigInt(hexlify(body.targetTokenId));
  }
  return { action, receiverContract, receiverTokenId };
}

const LABEL = { 0: T('投稿'), 1: T('いいね'), 2: T('いいねの取り消し'), 3: 'ReCAW', 4: T('フォロー'), 5: T('フォロー解除'), 7: T('そのほか') };
// Who receives the share that goes to another name: "いいねした相手に", and so on.
const RECEIVER = { 1: T('いいねした相手に'), 3: T('ReCAWした相手に'), 4: T('フォローした相手に') };
const caw = (n) => BigInt(n).toLocaleString('en-US');

/** What an event costs, in plain words, for the confirmation before signing. */
export function costLines(action, tip) {
  const p = priceOf(action, tip);
  const total = p.cost + p.toValidator;
  const lines = [];
  if (p.cost > 0n) {
    // Where the CAW goes: to the other name, and the rest shared among everyone else
    // who has CAW deposited (in proportion to what each has deposited; never the payer).
    const split = p.toReceiver > 0n
      ? T('{receiver} {caw}、残り {rest} はあなた以外の Deposit している人全員で分け合います', { receiver: RECEIVER[action] || T('相手に'), caw: caw(p.toReceiver), rest: caw(p.toDepositors) })
      : T('あなた以外の Deposit している人全員で分け合います');
    lines.push(T('{x}：{caw} CAW（{split}）', { x: LABEL[action], caw: caw(p.cost), split }));
  } else {
    lines.push(T('{x}：0 CAW', { x: LABEL[action] }));
  }
  lines.push(T('送り役（バリデーター）へのチップ：{caw} CAW', { caw: caw(p.toValidator) }));
  lines.push(T('合計：{caw} CAW（あなたの CAW NAME に Deposit した分から引かれます）', { caw: caw(total) }));
  return { lines, total };
}
