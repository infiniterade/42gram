// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Images for posts: check the file really is PNG / JPEG / WebP (by its first
 * bytes, not its name), make it smaller (shrinkImage), keep it within 10 MiB,
 * and compute its CIDv1 (raw, sha2-256) — the same content address the
 * protocol stores on chain, so nobody has to look one up by hand.
 */
import { CID } from 'multiformats/cid';
import * as raw from 'multiformats/codecs/raw';
import { sha256 } from 'multiformats/hashes/sha2';

// Words shown on the screen: main.mjs passes the screen's T (i18n/index.mjs). The photo
// Worker shares this file and keeps the Japanese, without the screen's language files.
let translate = (text, params) => (params ? text.replace(/\{(\w+)\}/g, (all, key) => (key in params ? String(params[key]) : all)) : text);
export function useMediaWords(fn) { translate = fn; }
const T = (text, params) => translate(text, params);

// What is stored (and checked again by the Worker and the protocol).
export const MEDIA_LIMIT_BYTES = 10485760;
// A picked photo before it is made smaller.
export const SOURCE_LIMIT_BYTES = 26214400;
// Long side of a stored photo, in pixels: sharp on any screen, a few hundred KB.
export const MAX_SIDE = 2048;
// A PNG this small and no larger than MAX_SIDE (an icon, a drawing) is
// always redrawn without loss, so its lines stay sharp.
const SMALL_PNG_BYTES = 1048576;
const QUALITIES = [0.85, 0.72, 0.6];
export const MAX_IMAGES = 4;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export function sniffImageType(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
      b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

export async function mediaCid(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return CID.create(1, raw.code, await sha256.digest(data)).toString();
}

function canvasOf(width, height) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  return canvas;
}
/** The canvas written as `type`, or null when this browser cannot write that type. */
async function encode(canvas, type, quality) {
  const blob = typeof canvas.convertToBlob === 'function'
    ? await canvas.convertToBlob({ type, quality }).catch(() => null)
    : await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  // A browser that cannot write a type quietly writes PNG instead.
  return blob && blob.type === type ? blob : null;
}
function transparent(context, width, height) {
  const { data } = context.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
  return false;
}

/**
 * Makes a picked photo smaller before it is stored: at most MAX_SIDE pixels on
 * its long side (turned upright as the camera recorded it), written again as
 * WebP (JPEG, or PNG for see-through images, where the browser cannot write
 * WebP). Writing it again also leaves out what the camera put in the file,
 * such as where the photo was taken. Returns { bytes, mime }, or null where
 * this browser cannot redraw images (then the photo is kept as it is).
 */
export async function shrinkImage(blob, mime) {
  if (typeof createImageBitmap !== 'function') return null;
  let bitmap;
  try { bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch { throw new Error(T('画像を読み込めませんでした。別の写真でお試しください。')); }
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = canvasOf(width, height);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    let out = null;
    if (mime === 'image/png') {
      // Drawings and screenshots: kept without loss, unless WebP is smaller.
      const lossless = await encode(canvas, 'image/png');
      const lossy = scale === 1 && blob.size <= SMALL_PNG_BYTES ? null : await encode(canvas, 'image/webp', QUALITIES[0]);
      out = lossy && (!lossless || lossy.size < lossless.size) ? lossy : lossless;
    }
    for (const quality of QUALITIES) {
      if (out && out.size <= MEDIA_LIMIT_BYTES) break;
      out = await encode(canvas, 'image/webp', quality);
      if (!out) {
        const clear = mime !== 'image/jpeg' && transparent(context, width, height);
        out = clear ? await encode(canvas, 'image/png') : await encode(canvas, 'image/jpeg', quality);
      }
    }
    if (!out) return null;
    const bytes = new Uint8Array(await out.arrayBuffer());
    const written = sniffImageType(bytes);
    return written ? { bytes, mime: written } : null;
  } finally { bitmap.close?.(); }
}

/** Only the checks: a PNG / JPEG / WebP of at most SOURCE_LIMIT_BYTES. Returns its type. */
export async function checkImage(file) {
  if (!file || typeof file.arrayBuffer !== 'function') throw new Error(T('画像ファイルを選んでください。'));
  const name = file.name || T('画像');
  if (file.size > SOURCE_LIMIT_BYTES) throw new Error(T('画像は1枚25MBまでです（{name}）。', { name }));
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffImageType(bytes);
  if (!mime) throw new Error(T('PNG・JPEG・WebP の画像だけ使えます（{name}）。', { name }));
  return { bytes, mime };
}

/** Read a picked / dropped / pasted file, make it smaller, into { bytes, cid, mime, sizeBytes }. */
export async function prepareImage(file, { shrink = shrinkImage } = {}) {
  let { bytes, mime } = await checkImage(file);
  const smaller = shrink ? await shrink(new Blob([bytes], { type: mime }), mime) : null;
  if (smaller) ({ bytes, mime } = smaller);
  if (bytes.length > MEDIA_LIMIT_BYTES) throw new Error(T('画像は1枚10MBまでです（{name}）。', { name: file.name || T('画像') }));
  return { bytes, cid: await mediaCid(bytes), mime, sizeBytes: bytes.length };
}
