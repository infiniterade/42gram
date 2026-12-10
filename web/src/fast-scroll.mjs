// SPDX-License-Identifier: AGPL-3.0-or-later
// A quick, short scroll that just brings an element into view (about a quarter
// of a second), instead of the browser's slow smooth scroll or a jump to the
// middle. Nothing moves when it is already in view. Scrolls the nearest
// scrolling box (the side panel on phones) or the page. Respects
// 「視差効果を減らす」 (prefers-reduced-motion): then it moves at once.

export const FAST_SCROLL_MS = 250;

/** Ease-out: quick at first, settling at the end (t from 0 to 1). */
export const easeOut = (t) => 1 - (1 - t) ** 3;

/** Room kept clear at the edges: on the page, the bar at the top and the menu at the bottom (phones). */
export const PAGE_MARGIN = { top: 88, bottom: 104 };
export const BOX_MARGIN = { top: 16, bottom: 16 };

/**
 * The scrollTop that just brings an element into view, with `margin` clear at
 * the edges: unchanged when it is already in view, otherwise the least scroll
 * (its bottom just above the bottom edge, or its top just below the top edge).
 */
export function revealScrollTop({ current, elementTop, elementHeight, boxTop, boxHeight, scrollHeight, margin = BOX_MARGIN }) {
  const top = elementTop - boxTop, bottom = top + elementHeight;
  const roomTop = margin.top, roomBottom = boxHeight - margin.bottom;
  let wanted = current;
  if (bottom > roomBottom && top > roomTop) wanted = current + Math.min(bottom - roomBottom, top - roomTop);
  else if (top < roomTop) wanted = current - (roomTop - top);
  return Math.max(0, Math.min(Math.max(0, scrollHeight - boxHeight), Math.round(wanted)));
}

function scrollBox(node) {
  for (let up = node.parentElement; up; up = up.parentElement) {
    const { overflowY } = getComputedStyle(up);
    if (/(auto|scroll)/.test(overflowY) && up.scrollHeight > up.clientHeight) return up;
  }
  return document.scrollingElement || document.documentElement;
}

export function fastScrollIntoView(node, { duration = FAST_SCROLL_MS, win = globalThis } = {}) {
  if (!node?.isConnected) return;
  const box = scrollBox(node);
  const page = box === (document.scrollingElement || document.documentElement);
  const rect = node.getBoundingClientRect();
  const boxRect = page ? { top: 0, height: win.innerHeight } : box.getBoundingClientRect();
  const from = box.scrollTop;
  const to = revealScrollTop({ current: from, elementTop: rect.top, elementHeight: rect.height,
    boxTop: boxRect.top, boxHeight: boxRect.height, scrollHeight: box.scrollHeight, margin: page ? PAGE_MARGIN : BOX_MARGIN });
  if (from === to) return;
  if (win.matchMedia?.('(prefers-reduced-motion: reduce)').matches || !win.requestAnimationFrame) { box.scrollTop = to; return; }
  const start = win.performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / duration);
    box.scrollTop = from + (to - from) * easeOut(t);
    if (t < 1) win.requestAnimationFrame(step);
  };
  win.requestAnimationFrame(step);
}
