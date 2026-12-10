// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Post photos for the on-chain versions: the picked photo is checked here
 * (type, size), sent to the IDGRAM profile service, which stores it (Pinata
 * in production, a local bucket in development) and answers with its CID.
 * Only that CID goes into the signed post.
 */
import { prepareImage } from './media.mjs';
import { parseMediaCid } from './protocol.mjs';
import { T } from './i18n/index.mjs';

const MESSAGES = {
  UNSUPPORTED_IMAGE: T('PNG・JPEG・WebP の画像だけ使えます。'),
  IMAGE_TOO_LARGE: T('画像は1枚10MBまでです。'),
  TOO_MANY_UPLOADS: T('短い時間に画像を送りすぎました。しばらく待ってからもう一度お試しください。'),
  MEDIA_UNAVAILABLE: T('いまは画像を受け付けていません（画像の保存先が設定されていません）。'),
  STORAGE_REJECTED: T('画像の保存先が受け付けませんでした。時間をおいてもう一度お試しください。'),
  STORAGE_FULL: T('写真の保存場所がいっぱいのため、いまは新しい写真を受け付けていません。'),
  STORAGE_UNAVAILABLE: T('画像の保存先に接続できませんでした。時間をおいてもう一度お試しください。')
};

export const mediaUrl = (service, cid) => service + '/v1/media/' + encodeURIComponent(cid);

/** Upload one picked file; returns the media entry for the post: { cid, mime, sizeBytes }. */
export async function uploadImage(service, file, { fetchImpl = fetch } = {}) {
  const image = await prepareImage(file);
  let response;
  try {
    response = await fetchImpl(service + '/v1/media', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: image.bytes
    });
  } catch {
    throw new Error(T('画像を送れませんでした。接続を確かめてください。'));
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(MESSAGES[data.error] || T('画像を保存できませんでした。'));
  // The service must hand back a usable CID for exactly this photo.
  try { parseMediaCid(data.cid); } catch { throw new Error(T('保存先から正しくない返事が来ました。')); }
  if (data.mime !== image.mime || data.sizeBytes !== image.sizeBytes) {
    throw new Error(T('保存先から正しくない返事が来ました。'));
  }
  return { cid: data.cid, mime: image.mime, sizeBytes: image.sizeBytes };
}

/**
 * Photos newly attached in this draft that the service no longer holds (for
 * example removed meanwhile because another post with the same photo was
 * deleted). Only a clear "not found" counts; an unreachable service does not.
 */
export async function missingImages(service, cids, { fetchImpl = fetch } = {}) {
  const missing = [];
  for (const cid of cids) {
    try {
      const response = await fetchImpl(mediaUrl(service, cid), { method: 'HEAD', redirect: 'manual', cache: 'no-store' });
      if (response.status === 404) missing.push(cid);
    } catch { /* unreachable: let the post go ahead */ }
  }
  return missing;
}

/**
 * After a 削除宣言: ask the service to remove the deleted post's photos from
 * storage. It removes a photo only when no live post shows it any more.
 * Returns how many were removed, kept (still used elsewhere) and unsettled.
 */
export async function releaseImages(service, cids, { fetchImpl = fetch, retries = 2, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const outcome = { released: 0, kept: 0, unsettled: 0 };
  let pending = [...new Set(cids)];
  for (let attempt = 0; pending.length && attempt <= retries; attempt += 1) {
    if (attempt) await wait(3000);
    let results = null;
    try {
      const response = await fetchImpl(service + '/v1/media/release', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cids: pending })
      });
      if (response.ok) results = (await response.json()).results;
    } catch { /* try again */ }
    if (!Array.isArray(results)) continue;
    const again = [];
    for (const { cid, status } of results) {
      if (status === 'released') outcome.released += 1;
      else if (status === 'in_use') outcome.kept += 1;
      // not_stored: not held by this service, nothing to do. unknown / not_posted:
      // the Indexer or the storage may just be behind, so ask again.
      else if (status !== 'not_stored') again.push(cid);
    }
    pending = again.filter((cid) => pending.includes(cid));
  }
  outcome.unsettled = pending.length;
  return outcome;
}
