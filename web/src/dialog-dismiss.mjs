// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * A tap on the dimmed background outside a modal window closes it, as on X (2026-12-02, the
 * owner: 「モーダルウィンドウの外をタップするとモーダルウィンドウが閉じるようにしたい」).
 *
 * Only a tap that both starts and ends outside the window counts: a tap on the window's own
 * edge (its padding, which is still the <dialog> element), or a drag that starts inside (choosing
 * text, moving a crop) and ends outside, does not close it. canClose() can say no, e.g. while
 * something is being sent; close() is what closing means for that window (by default
 * dialog.close(), the same as its 閉じる / ×).
 */
export function closeOnOutsideTap(dialog, { canClose = () => true, close = () => dialog.close() } = {}) {
  let startedOutside = false;
  const outside = (event) => {
    if (event.target !== dialog) return false;
    const box = dialog.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    return x < box.left || x > box.right || y < box.top || y > box.bottom;
  };
  dialog.addEventListener('pointerdown', (event) => { startedOutside = outside(event); });
  dialog.addEventListener('click', (event) => {
    const started = startedOutside;
    startedOutside = false;
    if (started && outside(event) && dialog.open && canClose()) close();
  });
}
