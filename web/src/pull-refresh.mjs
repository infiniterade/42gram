// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Pull to refresh on phones (2026-12-02, the owner: 「下にスワイプで画面更新できるようにしたい」).
 * At the top of the page, pulling down further than THRESHOLD and letting go runs refresh(): the
 * page's own 更新 (the records are read again; what is being typed stays), not a reload of the
 * whole page. A small round mark follows the finger and turns while it reads.
 *
 * Nothing happens while canRefresh() says no (something being sent, the side panel open), while a
 * window (<dialog>) is open, or when the touch starts in a text box or in something that scrolls by
 * itself and is not at its top. The browser's own pull-to-refresh (which would reload the whole page
 * as well) is turned off on pages that use this (overscroll-behavior-y: contain on .pull-refresh-on).
 * The page's CSS draws .pull-refresh (public.css, bbs.css); only transform and opacity are set here.
 */
export const PULL_THRESHOLD = 70;
const PULL_MAX = 110;

/** True when the touch should not start a pull (pure: the page's state is passed in). */
export function pullBlocked({ scrollY, running, allowed, dialogOpen, target }) {
  if (scrollY > 0 || running || !allowed || dialogOpen) return true;
  for (let node = target; node && node.tagName !== 'BODY' && node.tagName !== 'HTML'; node = node.parentElement) {
    if (node.matches?.('input, textarea, select, [contenteditable=""], [contenteditable="true"], dialog')) return true;
    if (node.scrollTop > 0) return true; // a part that scrolls by itself, not at its top
  }
  return false;
}

/** How far the mark comes down for a finger moved dy, and whether letting go refreshes. */
export function pullDistance(dy) {
  const pull = Math.max(0, Math.min(dy * 0.5, PULL_MAX));
  return { pull, ready: pull >= PULL_THRESHOLD };
}

export function createPullRefresh({ doc = document, win = window, refresh, canRefresh = () => true } = {}) {
  const touch = 'ontouchstart' in win || Number(win.navigator?.maxTouchPoints ?? 0) > 0;
  if (!touch || typeof refresh !== 'function') return null;
  doc.documentElement.classList.add('pull-refresh-on');
  const mark = doc.createElement('div');
  mark.className = 'pull-refresh';
  mark.setAttribute('aria-hidden', 'true');
  const icon = doc.createElement('span');
  icon.className = 'pull-refresh-icon';
  icon.textContent = '↻';
  mark.append(icon);
  doc.body.append(mark);
  let start = null, pull = 0, running = false;

  const place = (y) => {
    mark.style.transform = `translate(-50%, ${Math.round(y)}px)`;
    mark.style.opacity = String(Math.min(y / PULL_THRESHOLD, 1));
    icon.style.transform = running ? '' : `rotate(${Math.round(Math.min(y / PULL_THRESHOLD, 1) * 300)}deg)`;
  };
  const hide = () => { mark.style.transform = ''; mark.style.opacity = ''; icon.style.transform = ''; mark.classList.remove('ready'); };
  const stop = () => { start = null; pull = 0; if (!running) hide(); };

  doc.addEventListener('touchstart', (event) => {
    start = null;
    if (event.touches.length !== 1) return;
    if (pullBlocked({ scrollY: win.scrollY, running, allowed: canRefresh(), dialogOpen: Boolean(doc.querySelector('dialog[open]')), target: event.target })) return;
    start = { x: event.touches[0].clientX, y: event.touches[0].clientY, decided: false };
  }, { passive: true });

  doc.addEventListener('touchmove', (event) => {
    if (!start) return;
    const dx = event.touches[0].clientX - start.x, dy = event.touches[0].clientY - start.y;
    if (!start.decided) {
      if (Math.hypot(dx, dy) < 10) return;
      // Sideways or upwards first: a scroll or a swipe, not a pull.
      if (dy <= 0 || Math.abs(dx) > dy) { stop(); return; }
      start.decided = true;
    }
    if (win.scrollY > 0) { stop(); return; }
    ({ pull } = pullDistance(dy));
    place(pull);
    mark.classList.toggle('ready', pullDistance(dy).ready);
  }, { passive: true });

  doc.addEventListener('touchend', async () => {
    if (!start) return;
    const go = pull >= PULL_THRESHOLD && canRefresh() && !running;
    start = null;
    pull = 0;
    if (!go) { hide(); return; }
    running = true;
    mark.classList.remove('ready');
    mark.classList.add('spinning');
    place(PULL_THRESHOLD * 0.7);
    try { await refresh(); } catch { /* refresh() says what went wrong itself */ }
    finally { running = false; mark.classList.remove('spinning'); hide(); }
  }, { passive: true });

  doc.addEventListener('touchcancel', stop, { passive: true });
  return { element: mark };
}
