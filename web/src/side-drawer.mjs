// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Phones: the side panel (your CAW NAME, the wallet, CAW Deposit, switching
 * and minting names, following by name) slides in from the left when your
 * icon at the top-left is pressed, like X. On wider screens the panel stays
 * beside the timeline and this changes nothing.
 *
 * Closed on a phone, the panel is hidden (visibility), so it is out of the
 * tab order; the 「プロフィールを編集」 window inside it opens on its own. Open,
 * the rest of the page is inert. Esc, the ×, a tap outside it or moving to
 * another page closes it. It slides only after the page is drawn, so a
 * reload does not show it sliding away.
 */
import { T } from './i18n/index.mjs';
export const DRAWER_QUERY = '(max-width: 760px)';

export function createSideDrawer({ doc = document, win = window } = {}) {
  const button = doc.getElementById('side-open');
  const panel = doc.getElementById('side-panel');
  if (!button || !panel) return null;
  const root = doc.documentElement;
  root.classList.add('side-drawer');
  const backdrop = doc.createElement('div');
  backdrop.className = 'side-backdrop';
  backdrop.hidden = true;
  panel.before(backdrop);
  const close = doc.createElement('button');
  close.type = 'button';
  close.className = 'side-close';
  close.setAttribute('aria-label', T('メニューを閉じる'));
  close.textContent = '×';
  panel.prepend(close);
  const behind = [doc.querySelector('main'), doc.querySelector('.rail')].filter(Boolean);
  const media = win.matchMedia(DRAWER_QUERY);
  let open = false;

  function apply() {
    const shown = media.matches && open;
    root.classList.toggle('side-drawer-open', shown);
    backdrop.hidden = !shown;
    for (const part of behind) part.inert = shown;
    button.setAttribute('aria-expanded', String(shown));
  }
  function show() {
    if (!media.matches || open) return;
    open = true;
    apply();
    panel.scrollTop = 0;
    close.focus({ preventScroll: true });
  }
  function hide({ focus = true } = {}) {
    if (!open) return;
    open = false;
    apply();
    if (focus && media.matches) button.focus({ preventScroll: true });
  }
  button.addEventListener('click', () => (open ? hide() : show()));
  close.addEventListener('click', () => hide());
  backdrop.addEventListener('click', () => hide());
  // A link inside it (your page, follow lists, 切り替える, ミント) goes to another page: close.
  panel.addEventListener('click', (event) => {
    if (event.target.closest?.('a[href^="#"]')) hide({ focus: false });
  });
  doc.addEventListener('keydown', (event) => {
    // A window opened from it (プロフィールを編集) takes its own Esc first.
    if (event.key === 'Escape' && open && !doc.querySelector('dialog[open]')) hide();
  });
  win.addEventListener('hashchange', () => hide({ focus: false }));
  // No sliding while the page is being drawn (or the screen changes width): only after two frames.
  const settle = () => {
    root.classList.remove('side-drawer-ready');
    const frame = win.requestAnimationFrame?.bind(win) || ((next) => win.setTimeout(next, 16));
    frame(() => frame(() => root.classList.add('side-drawer-ready')));
  };
  media.addEventListener?.('change', () => { if (!media.matches) open = false; apply(); settle(); });
  apply();
  settle();
  return { show, hide, get open() { return open; } };
}
