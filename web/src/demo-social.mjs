// SPDX-License-Identifier: AGPL-3.0-or-later
// Browser-only demo of the caw.is social actions (like / reCAW / follow).
// Kept under its own key so the existing v1 post storage stays unchanged.
// Like the protocol, a post can be liked and unliked, reCAWed once (there is
// no un-reCAW in caw.is), and an account can be followed and unfollowed.
export const SOCIAL_KEY = 'iidam.public-demo.social.v1';
export const MAX_SOCIAL = 200;
const POST_ID = /^(?:demo|sample)-[a-zA-Z0-9-]{1,80}$/;
const AUTHOR_ID = /^[a-z0-9-]{1,40}$/;

const unique = (list) => new Set(list).size === list.length;
export function parseSocial(raw) {
  if (!raw) return { likes: [], recaws: [], follows: [] };
  const data = JSON.parse(raw);
  if (!data || data.version !== 1 || !Array.isArray(data.likes) || !Array.isArray(data.recaws) ||
      !Array.isArray(data.follows) || data.likes.length > MAX_SOCIAL ||
      data.recaws.length > MAX_SOCIAL || data.follows.length > MAX_SOCIAL) throw new Error('INVALID_SOCIAL');
  if (!data.likes.every((id) => typeof id === 'string' && POST_ID.test(id)) || !unique(data.likes)) {
    throw new Error('INVALID_SOCIAL');
  }
  const recaws = data.recaws.map((entry) => {
    if (!entry || typeof entry.id !== 'string' || !POST_ID.test(entry.id) ||
        !Number.isSafeInteger(entry.at) || entry.at < 0) throw new Error('INVALID_SOCIAL');
    return { id: entry.id, at: entry.at };
  });
  if (!unique(recaws.map((entry) => entry.id))) throw new Error('INVALID_SOCIAL');
  if (!data.follows.every((id) => typeof id === 'string' && AUTHOR_ID.test(id)) || !unique(data.follows)) {
    throw new Error('INVALID_SOCIAL');
  }
  return { likes: [...data.likes], recaws, follows: [...data.follows] };
}

export function createDemoSocial({ storage, now = () => Date.now() }) {
  let state = { likes: [], recaws: [], follows: [] }, persistence = 'saved', loaded = false, lastRaw = null;
  try { lastRaw = storage.getItem(SOCIAL_KEY); state = parseSocial(lastRaw); loaded = true; }
  catch { persistence = 'unavailable'; }
  const persist = () => {
    if (!loaded) { persistence = 'unavailable'; return; }
    try {
      const raw = JSON.stringify({ version: 1, ...state });
      storage.setItem(SOCIAL_KEY, raw); lastRaw = raw; persistence = 'saved';
    } catch { persistence = 'unavailable'; }
  };
  const checkPost = (id) => {
    if (typeof id !== 'string' || !POST_ID.test(id)) throw new Error('対象の投稿が正しくありません。');
  };
  const checkRoom = (list) => {
    if (list.length >= MAX_SOCIAL) throw new Error('デモで保存できる件数の上限です。リセットしてからお試しください。');
  };
  return {
    persistence: () => persistence,
    liked: (id) => state.likes.includes(id),
    recawed: (id) => state.recaws.some((entry) => entry.id === id),
    follows: (author) => state.follows.includes(author),
    followingCount: () => state.follows.length,
    // Followed sample accounts, newest follow first.
    followed: () => [...state.follows].reverse(),
    recaws: () => state.recaws.map((entry) => ({ ...entry })),
    isEmpty: () => !state.likes.length && !state.recaws.length && !state.follows.length,
    assertUnchanged() {
      if (!loaded) return;
      let current;
      try { current = storage.getItem(SOCIAL_KEY); }
      catch { loaded = false; persistence = 'unavailable'; return; }
      if (current !== lastRaw) throw new Error('別のタブでいいね・フォローが変更されました。再読み込みしてください。');
    },
    toggleLike(id) {
      checkPost(id);
      if (state.likes.includes(id)) state.likes = state.likes.filter((x) => x !== id);
      else { checkRoom(state.likes); state.likes = [...state.likes, id]; }
      persist();
      return state.likes.includes(id);
    },
    recaw(id) {
      checkPost(id);
      if (state.recaws.some((entry) => entry.id === id)) throw new Error('この投稿はすでにReCAWしています。');
      checkRoom(state.recaws);
      state.recaws = [{ id, at: now() }, ...state.recaws];
      persist();
    },
    /** Withdraw a reCAW (IDGRAM extension, like post.unrecaw on chain). */
    unrecaw(id) {
      checkPost(id);
      if (!state.recaws.some((entry) => entry.id === id)) throw new Error('この投稿はReCAWしていません。');
      state.recaws = state.recaws.filter((entry) => entry.id !== id);
      persist();
    },
    toggleFollow(author) {
      if (typeof author !== 'string' || !AUTHOR_ID.test(author)) throw new Error('フォロー先が正しくありません。');
      if (state.follows.includes(author)) state.follows = state.follows.filter((x) => x !== author);
      else { checkRoom(state.follows); state.follows = [...state.follows, author]; }
      persist();
      return state.follows.includes(author);
    },
    /** Drop likes / reCAWs of demo posts that were deleted from this browser. */
    forgetPost(id) {
      const before = state.likes.length + state.recaws.length;
      state.likes = state.likes.filter((x) => x !== id);
      state.recaws = state.recaws.filter((entry) => entry.id !== id);
      if (state.likes.length + state.recaws.length !== before) persist();
    },
    reset() { state = { likes: [], recaws: [], follows: [] }; persist(); }
  };
}
