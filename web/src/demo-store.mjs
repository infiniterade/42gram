// SPDX-License-Identifier: AGPL-3.0-or-later
// Former name prefix kept on purpose: renaming the key would drop saved demo posts.
export const STORAGE_KEY = 'iidam.public-demo.v1';
export const MAX_POSTS = 100;
export function validateDemoText(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('投稿内容を入力してください。');
  if ([...text].length > 420) throw new Error('420文字以内で入力してください。');
  if (new TextEncoder().encode(text).length > 2048) throw new Error('本文は2,048バイト以内にしてください。');
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text)) throw new Error('利用できない制御文字があります。');
  return text;
}
const REPLY_TARGET = /^(?:demo|sample)-[a-zA-Z0-9-]{1,80}$/;
const MEDIA_CID = /^b[a-z2-7]{58}$/;
const MEDIA_MIMES = ['image/png', 'image/jpeg', 'image/webp'];
export function validateDemoMedia(media) {
  if (!Array.isArray(media) || media.length > 4) throw new Error('メディアは最大4件までです。');
  return media.map(entry => {
    if (!entry || typeof entry.cid !== 'string' || !MEDIA_CID.test(entry.cid) ||
        !MEDIA_MIMES.includes(entry.mime) ||
        !Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0 || entry.sizeBytes > 10485760) {
      throw new Error('メディアの指定が正しくありません。');
    }
    return { cid: entry.cid, mime: entry.mime, sizeBytes: entry.sizeBytes };
  });
}
/** Text and images of a post: with at least one image the text may be empty. */
export function validateDemoContent(text, media = []) {
  const checkedMedia = validateDemoMedia(media);
  if (typeof text === 'string' && !text.trim() && checkedMedia.length) return { text: '', media: checkedMedia };
  return { text: validateDemoText(text), media: checkedMedia };
}
export function parseSaved(raw) {
  if (!raw) return [];
  const data = JSON.parse(raw);
  if (data.version !== 1 || !Array.isArray(data.posts) || data.posts.length > MAX_POSTS) throw new Error('INVALID_STORAGE');
  const ids = new Set();
  return data.posts.map(post => {
    if (!post || typeof post.id !== 'string' || !/^demo-[a-zA-Z0-9-]{1,80}$/.test(post.id) ||
        ids.has(post.id) || !Number.isSafeInteger(post.createdAt) || post.createdAt < 0 ||
        typeof post.edited !== 'boolean' ||
        (post.replyTo !== undefined && post.replyTo !== null &&
          (typeof post.replyTo !== 'string' || !REPLY_TARGET.test(post.replyTo)))) throw new Error('INVALID_POST');
    ids.add(post.id);
    let content;
    try { content = validateDemoContent(post.text, post.media ?? []); } catch { throw new Error('INVALID_POST'); }
    return { id: post.id, text: content.text, createdAt: post.createdAt, edited: post.edited, replyTo: post.replyTo ?? null, media: content.media };
  });
}
export function createDemoStore({ storage, makeId = () => 'demo-' + crypto.randomUUID(), now = () => Date.now() }) {
  let posts = [], persistence = 'saved', loaded = false, lastRaw = null;
  try { lastRaw = storage.getItem(STORAGE_KEY); posts = parseSaved(lastRaw); loaded = true; }
  catch { persistence = 'unavailable'; }
  const persist = () => {
    if (!loaded) { persistence = 'unavailable'; return; }
    try { const raw = JSON.stringify({ version: 1, posts }); storage.setItem(STORAGE_KEY, raw); lastRaw = raw; persistence = 'saved'; }
    catch { persistence = 'unavailable'; }
  };
  const locate = id => {
    const post = posts.find(p => p.id === id);
    if (!post) throw new Error('編集・削除できるのは自分のデモ投稿だけです。');
    return post;
  };
  return {
    list: () => posts.map(p => ({ ...p })),
    persistence: () => persistence,
    assertUnchanged() {
      if (!loaded) return;
      let current;
      try { current = storage.getItem(STORAGE_KEY); }
      catch { loaded = false; persistence = 'unavailable'; return; }
      if (current !== lastRaw) throw new Error('別のタブで投稿が変更されました。入力中の文章を控えてから再読み込みしてください。');
    },
    create(text, replyTo = null, media = []) {
      const content = validateDemoContent(text, media);
      if (replyTo !== null && (typeof replyTo !== 'string' || !REPLY_TARGET.test(replyTo))) {
        throw new Error('返信先の投稿が正しくありません。');
      }
      if (posts.length >= MAX_POSTS) throw new Error('保存できる投稿は100件までです。不要なデモ投稿を削除してください。');
      posts.unshift({ id: makeId(), text: content.text, createdAt: now(), edited: false, replyTo, media: content.media });
      persist();
    },
    update(id, text, media) {
      const post = locate(id);
      const content = validateDemoContent(text, media === undefined ? post.media : media);
      Object.assign(post, { text: content.text, media: content.media, edited: true }); persist();
    },
    remove(id) { locate(id); posts = posts.filter(p => p.id !== id); persist(); },
    reset() { posts = []; persist(); }
  };
}
