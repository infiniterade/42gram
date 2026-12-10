// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * 「アイコンの範囲を選ぶ」: after a photo is picked for the icon, choose the
 * square to use, like X; or, with `aspect: 3`, the 3:1 header photo. Drag (or
 * arrow keys) to move, the slider (or the wheel, + / -) to zoom. Returns a JPEG
 * (512×512, or `output` for another shape), or null when cancelled.
 */
import { initialCrop, moveCrop, sourceBox, zoomCrop, MAX_ZOOM, MIN_ZOOM } from './crop.mjs';
import { T } from './i18n/index.mjs';
import { closeOnOutsideTap } from './dialog-dismiss.mjs';

// The photo around the square stays visible (dimmed), like X.
const MARGIN = 0.12;
function roundedRect(ctx, x, y, w, h, radius) {
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/** The picture as something a canvas can draw, with its size; null when it cannot be read. */
async function openPicture(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { image: bitmap, width: bitmap.width, height: bitmap.height };
    } catch { /* try a data: URL below */ }
  }
  const dataUrl = await new Promise((done) => {
    const reader = new FileReader();
    reader.onload = () => done(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => done(null);
    reader.readAsDataURL(file);
  });
  if (!dataUrl) return null;
  return new Promise((done) => {
    const img = new Image();
    img.onload = () => done({ image: img, width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => done(null);
    img.src = dataUrl;
  });
}

/**
 * `round`: the icon is shown as a circle, so the guide is a circle too.
 * `aspect`: the frame's width ÷ height (1 for the icon, 3 for the header photo).
 */
export function createCropDialog({ doc = document, round = false, aspect = 1, output = [512, 512],
  title: titleText = T('アイコンの範囲を選ぶ'), label = T('アイコンにする範囲') } = {}) {
  const make = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const dialog = make('dialog', 'crop-dialog');
  if (aspect !== 1) dialog.classList.add('crop-wide');
  const title = make('h2', '', titleText);
  title.id = 'crop-title-' + Math.random().toString(36).slice(2, 8);
  dialog.setAttribute('aria-labelledby', title.id);
  const hint = make('p', 'crop-hint', T('ドラッグで位置を、スライダーで大きさを変えられます。'));
  const canvas = make('canvas', 'crop-canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', T('{label}（矢印キーで移動、＋・−で拡大・縮小）', { label }));
  const zoomRow = make('label', 'crop-zoom');
  zoomRow.append(make('span', '', T('縮小')));
  const zoom = make('input');
  zoom.type = 'range';
  zoom.min = String(MIN_ZOOM);
  zoom.max = String(MAX_ZOOM);
  zoom.step = '0.01';
  zoom.value = '1';
  zoom.setAttribute('aria-label', T('拡大'));
  zoomRow.append(zoom, make('span', '', T('拡大')));
  const actions = make('div', 'form-actions');
  const cancel = make('button', 'link-button', T('やめる'));
  cancel.type = 'button';
  const reset = make('button', 'link-button', T('元に戻す'));
  reset.type = 'button';
  const apply = make('button', 'post-button', T('この範囲にする'));
  apply.type = 'button';
  actions.append(reset, cancel, apply);
  dialog.append(title, hint, canvas, zoomRow, actions);
  doc.body.append(dialog);

  let image = null, crop = null, resolve = null, drag = null, stage = 0, stageHeight = 0, margin = 0;
  const ctx = canvas.getContext('2d');
  function draw() {
    if (!image || !crop) return;
    const ratio = globalThis.devicePixelRatio || 1;
    canvas.width = Math.round(stage * ratio);
    canvas.height = Math.round(stageHeight * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, stage, stageHeight);
    const scale = Math.max(crop.view / crop.width, crop.viewHeight / crop.height) * crop.zoom;
    ctx.drawImage(image, margin + crop.x, margin + crop.y, crop.width * scale, crop.height * scale);
    // Dim everything outside the frame (a rounded square, a circle, or the header's rectangle), then outline it.
    const radius = aspect !== 1 ? 0 : round ? crop.view / 2 : crop.view * 0.27;
    ctx.beginPath();
    ctx.rect(0, 0, stage, stageHeight);
    roundedRect(ctx, margin, margin, crop.view, crop.viewHeight, radius);
    ctx.fillStyle = 'rgba(21, 20, 38, 0.62)';
    ctx.fill('evenodd');
    ctx.beginPath();
    roundedRect(ctx, margin, margin, crop.view, crop.viewHeight, radius);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#fac237';
    ctx.stroke();
    zoom.value = String(crop.zoom);
  }
  const set = (next) => { crop = next; draw(); };
  function finish(result) {
    if (image && typeof image.close === 'function') image.close();
    image = null; crop = null;
    const done = resolve; resolve = null;
    if (dialog.open) dialog.close();
    done?.(result);
  }
  canvas.addEventListener('pointerdown', (event) => {
    if (!crop) return;
    drag = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!drag || !crop) return;
    set(moveCrop(crop, event.clientX - drag.x, event.clientY - drag.y));
    drag = { x: event.clientX, y: event.clientY };
  });
  const endDrag = () => { drag = null; canvas.classList.remove('dragging'); };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', (event) => {
    if (!crop) return;
    event.preventDefault();
    set(zoomCrop(crop, crop.zoom * (event.deltaY < 0 ? 1.08 : 1 / 1.08)));
  }, { passive: false });
  canvas.addEventListener('keydown', (event) => {
    if (!crop) return;
    const step = event.shiftKey ? 40 : 10;
    const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[event.key]) { event.preventDefault(); set(moveCrop(crop, ...moves[event.key])); }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); set(zoomCrop(crop, crop.zoom + 0.1)); }
    if (event.key === '-') { event.preventDefault(); set(zoomCrop(crop, crop.zoom - 0.1)); }
  });
  zoom.addEventListener('input', () => { if (crop) set(zoomCrop(crop, Number(zoom.value))); });
  reset.addEventListener('click', () => { if (crop) set(initialCrop(crop.width, crop.height, crop.view, crop.viewHeight)); });
  cancel.addEventListener('click', () => finish(null));
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(null); });
  // A tap outside the window is やめる too (a drag of the picture that ends outside is not).
  closeOnOutsideTap(dialog, { close: () => finish(null) });
  apply.addEventListener('click', () => {
    if (!image || !crop) return;
    const { sx, sy, sw, sh } = sourceBox(crop);
    const [outW, outH] = output;
    const out = doc.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const octx = out.getContext('2d');
    octx.fillStyle = '#ffffff'; // transparent parts of a PNG become white in the JPEG
    octx.fillRect(0, 0, outW, outH);
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(image, sx, sy, sw, sh, 0, 0, outW, outH);
    out.toBlob((blob) => finish(blob), 'image/jpeg', 0.9);
  });

  return {
    element: dialog,
    /** Show the photo and let the person choose the square. Resolves with a JPEG Blob or null. */
    async crop(file) {
      if (resolve) finish(null);
      // Decoded straight from the file: pages whose content policy allows only
      // 'self' and data: images (the trial and published pages) refuse a blob: URL.
      const opened = await openPicture(file);
      if (!opened) throw new Error(T('この画像を開けませんでした。'));
      return new Promise((done) => {
        image = opened.image;
        resolve = done;
        dialog.showModal();
        stage = Math.round(canvas.getBoundingClientRect().width) || 360;
        margin = Math.round(stage * (aspect === 1 ? MARGIN : MARGIN / 2));
        const frame = stage - margin * 2;
        stageHeight = Math.round(frame / aspect) + margin * 2;
        canvas.style.aspectRatio = stage + ' / ' + stageHeight;
        set(initialCrop(opened.width, opened.height, frame, Math.round(frame / aspect)));
        canvas.focus();
      });
    }
  };
}
