// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Image bytes for the public demo, kept in this browser (IndexedDB) under
 * their CID. Posts only store the CID, mime type and size, like on chain.
 */
const DB_NAME = 'idgram.demo.media.v1';
const STORE = 'images';
let opening = null;
const urls = new Map();

function open() {
  if (!globalThis.indexedDB) return Promise.reject(new Error('このブラウザーでは画像を保存できません。'));
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opening = null; reject(new Error('画像の保存場所を開けませんでした。')); };
  });
  return opening;
}
function run(mode, action) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(new Error('画像の保存に失敗しました。'));
  }));
}

export const putImage = (cid, bytes, mime) => run('readwrite', (store) => store.put(new Blob([bytes], { type: mime }), cid));
/** Remove saved images, except the ones listed in `keep` (for example your icon). */
export const clearImages = ({ keep = [] } = {}) => run('readwrite', (store) => {
  const request = store.getAllKeys();
  request.onsuccess = () => { for (const key of request.result) if (!keep.includes(key)) store.delete(key); };
  return request;
}).then(() => {
  for (const [cid, url] of urls) if (!keep.includes(cid)) { URL.revokeObjectURL(url); urls.delete(cid); }
});

/** An object URL for the image, or null when this browser does not have it. */
export async function imageUrl(cid) {
  if (urls.has(cid)) return urls.get(cid);
  const blob = await run('readonly', (store) => store.get(cid)).catch(() => null);
  if (!(blob instanceof Blob)) return null;
  const url = URL.createObjectURL(blob);
  urls.set(cid, url);
  return url;
}
