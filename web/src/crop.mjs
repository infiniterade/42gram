// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Crop maths for the icon (a square) and the header photo (3:1), no DOM: the
 * image always covers the frame, zoom 1 fits the image to the frame, and the
 * view keeps its centre when zooming. Coordinates are in screen pixels of a
 * `view` × `viewHeight` frame (`viewHeight` defaults to `view`: a square).
 */
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;

const frameHeight = (c) => c.viewHeight ?? c.view;
export function initialCrop(width, height, view, viewHeight = view) {
  const scale = Math.max(view / width, viewHeight / height);
  return clampCrop({ width, height, view, viewHeight, zoom: 1, x: (view - width * scale) / 2, y: (viewHeight - height * scale) / 2 });
}
export const cropScale = (c) => Math.max(c.view / c.width, frameHeight(c) / c.height) * c.zoom;

/** Keep the image covering the whole frame. */
export function clampCrop(c) {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.zoom));
  const next = { ...c, zoom };
  const scale = cropScale(next);
  next.x = Math.min(0, Math.max(c.view - c.width * scale, c.x));
  next.y = Math.min(0, Math.max(frameHeight(c) - c.height * scale, c.y));
  return next;
}
export const moveCrop = (c, dx, dy) => clampCrop({ ...c, x: c.x + dx, y: c.y + dy });

/** Zoom around the centre of the frame. */
export function zoomCrop(c, zoom) {
  const scale = cropScale(c);
  const cx = (c.view / 2 - c.x) / scale, cy = (frameHeight(c) / 2 - c.y) / scale;
  const next = { ...c, zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) };
  const after = cropScale(next);
  return clampCrop({ ...next, x: c.view / 2 - cx * after, y: frameHeight(c) / 2 - cy * after });
}

/** The part of the original image inside the frame: { sx, sy, sw, sh } in image pixels. */
export function sourceBox(c) {
  const scale = cropScale(c);
  const sw = Math.min(c.view / scale, c.width), sh = Math.min(frameHeight(c) / scale, c.height);
  return {
    sx: Math.min(Math.max(0, -c.x / scale), c.width - sw),
    sy: Math.min(Math.max(0, -c.y / scale), c.height - sh),
    sw, sh
  };
}
/** The square case of sourceBox: { sx, sy, size }. */
export function sourceRect(c) {
  const { sx, sy, sw } = sourceBox(c);
  return { sx, sy, size: sw };
}
