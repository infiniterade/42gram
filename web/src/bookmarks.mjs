// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Bookmarks (ブックマーク), like X: posts a viewer keeps to read again,
 * remembered in this browser only, one list per CAW NAME.
 *
 * Honest scope (also written on the bookmarks page): nothing is signed,
 * sent or recorded on the chain; nobody else can see the list; another
 * browser or phone does not have it. A post that is deleted later stays in
 * the list (shown as deleted) until it is taken out.
 */
export const BOOKMARKS_KEY = 'idgram.bookmarks.v1';
/** Per CAW NAME; the oldest go first when a list is full (localStorage is small). */
export const MAX_BOOKMARKS = 1000;

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 200;

/** One stored entry, checked; null when it is not one. */
function clean(entry) {
  if (!isId(entry?.postId)) return null;
  return { postId: entry.postId, at: Number.isFinite(entry.at) ? entry.at : 0 };
}

/**
 * The store. `storage` is anything with getItem/setItem (localStorage in the
 * page, a fake in tests). Stored as { [accountRef]: [{ postId, at }] }, each
 * list newest first.
 */
export function createBookmarks(storage = globalThis.localStorage, now = () => Date.now()) {
  let lists = {};
  try {
    const saved = JSON.parse(storage?.getItem(BOOKMARKS_KEY) || 'null');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [owner, entries] of Object.entries(saved)) {
        if (!isId(owner) || !Array.isArray(entries)) continue;
        const kept = [];
        for (const entry of entries.map(clean).filter(Boolean)) {
          if (!kept.some((x) => same(x.postId, entry.postId))) kept.push(entry);
        }
        if (kept.length) lists[owner] = kept.slice(0, MAX_BOOKMARKS);
      }
    }
  } catch { lists = {}; }
  const save = () => {
    try { storage?.setItem(BOOKMARKS_KEY, JSON.stringify(lists)); } catch { /* kept for this visit */ }
  };
  const listOf = (owner) => (isId(owner) ? lists[owner] || [] : []);
  const api = {
    /** The bookmarked post ids of one CAW NAME, newest first. */
    list: (owner) => listOf(owner).map((entry) => ({ ...entry })),
    has: (owner, postId) => isId(postId) && listOf(owner).some((entry) => same(entry.postId, postId)),
    /** True when it was added (false when already there, or no CAW NAME). */
    add(owner, postId) {
      if (!isId(owner) || !isId(postId) || api.has(owner, postId)) return false;
      lists[owner] = [{ postId, at: now() }, ...listOf(owner)].slice(0, MAX_BOOKMARKS);
      save();
      return true;
    },
    /** True when it was taken out. */
    remove(owner, postId) {
      const before = listOf(owner);
      const after = before.filter((entry) => !same(entry.postId, postId));
      if (after.length === before.length) return false;
      if (after.length) lists[owner] = after; else delete lists[owner];
      save();
      return true;
    },
    /**
     * Gives an entry a new id where it stands (its time and place kept), for a change in how
     * ids are written (CAWGRAM, 2026-12-12). When the new id is already there, the old entry is
     * taken out. True when the list changed.
     */
    rename(owner, from, to) {
      if (!isId(owner) || !isId(to)) return false;
      const list = listOf(owner);
      const at = list.findIndex((entry) => same(entry.postId, from));
      if (at < 0) return false;
      lists[owner] = list.some((entry) => same(entry.postId, to))
        ? list.filter((_, i) => i !== at)
        : list.map((entry, i) => (i === at ? { ...entry, postId: to } : entry));
      save();
      return true;
    },
    /** Adds or takes out; returns whether it is bookmarked now. */
    toggle: (owner, postId) => (api.has(owner, postId) ? (api.remove(owner, postId), false) : api.add(owner, postId)),
    /** Takes out every bookmark of one CAW NAME; returns how many. */
    clear(owner) {
      const count = listOf(owner).length;
      if (count) { delete lists[owner]; save(); }
      return count;
    }
  };
  return api;
}
