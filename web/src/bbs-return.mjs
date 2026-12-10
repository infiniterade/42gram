// SPDX-License-Identifier: AGPL-3.0-or-later
// The way back from 42GRAM to 42GRAM BBS.
// The board sends CAW NAME minting and the Deposit to 42GRAM's own screens (they
// move real CAW, so there is one of each; docs/BBS.md). Before it goes, the board
// keeps its place for this tab (sessionStorage; the same address, so 42GRAM reads
// it), and 42GRAM shows 「← 掲示板に戻る」 at the top until it is used or closed.
import { T } from './i18n/index.mjs';

export const BOARD_PLACE_KEY = 'idgram.bbs.back.v1';
// Kept for an hour: long enough to mint or Deposit, not so long that an old tab offers it.
const KEEP_MS = 60 * 60 * 1000;
// A board route only (#/t/<short id>/12, #/new, #/): nothing else is ever put in a link.
const PLACE = /^#\/[A-Za-z0-9/]{0,40}$/;

/** The board: keep where to come back to (a hash of the board's own routes). */
export function keepBoardPlace(storage, hash, now = Date.now()) {
  const place = PLACE.test(String(hash)) ? String(hash) : '#/';
  try { storage.setItem(BOARD_PLACE_KEY, JSON.stringify({ place, at: now })); } catch { /* no way back offered */ }
}
/** 42GRAM: the board address to go back to ("/bbs/#/t/…"), or null. */
export function boardPlace(storage, now = Date.now()) {
  try {
    const data = JSON.parse(storage.getItem(BOARD_PLACE_KEY) || 'null');
    const age = now - Number(data?.at);
    if (data && PLACE.test(String(data.place)) && age >= 0 && age < KEEP_MS) return '/bbs/' + data.place;
  } catch { /* nothing kept */ }
  return null;
}
export function forgetBoardPlace(storage) {
  try { storage.removeItem(BOARD_PLACE_KEY); } catch { /* nothing kept */ }
}

/** 42GRAM: 「← 掲示板に戻る」 with × (an element), or null when the board kept no place. */
export function boardReturnBar({ doc = document, storage, now = Date.now() }) {
  const href = boardPlace(storage, now);
  if (!href) return null;
  const bar = doc.createElement('div');
  bar.className = 'board-return';
  const back = doc.createElement('a');
  back.href = href;
  back.textContent = T('← 掲示板に戻る');
  back.addEventListener('click', () => forgetBoardPlace(storage));
  const close = doc.createElement('button');
  close.type = 'button';
  close.className = 'board-return-close';
  close.textContent = '×';
  close.setAttribute('aria-label', T('「掲示板に戻る」を閉じる'));
  close.addEventListener('click', () => { forgetBoardPlace(storage); bar.remove(); });
  bar.append(back, close);
  return bar;
}
