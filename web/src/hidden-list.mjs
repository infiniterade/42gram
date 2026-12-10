// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The hide list of this screen: posts and accounts this viewer chose not
 * to see, remembered in this browser only.
 *
 * Honest scope (also written on the settings screen): this is a display
 * filter in this browser. Posts are public records on the chain — hiding
 * deletes nothing, blocks nobody, and changes nothing for anyone else.
 * There is no on-chain "block" in the CAW protocol to call.
 */
export const HIDDEN_KEY = 'idgram.hidden.v1';

const kindOf = (entry) => (entry && (entry.kind === 'account' || entry.kind === 'post') ? entry.kind : null);
const idOf = (entry) => {
  const value = entry?.kind === 'account' ? entry.ref : entry?.postId;
  return typeof value === 'string' && value ? value : null;
};
/** One stored entry, checked; null when it is not one. */
function clean(entry) {
  const kind = kindOf(entry);
  const id = idOf(entry);
  if (!kind || !id) return null;
  return {
    kind,
    ...(kind === 'account' ? { ref: id } : { postId: id }),
    ...(typeof entry.name === 'string' && entry.name ? { name: entry.name } : {}),
    at: Number.isFinite(entry.at) ? entry.at : 0
  };
}
/** Case-insensitive identity: account refs and post ids are hex-ish ids. */
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/**
 * The store. `storage` is anything with getItem/setItem (localStorage in
 * the page, a fake in tests). Entries are kept newest first.
 */
export function createHiddenList(storage = globalThis.localStorage, now = () => Date.now()) {
  let entries = [];
  try {
    const saved = JSON.parse(storage?.getItem(HIDDEN_KEY) || 'null');
    if (Array.isArray(saved)) entries = saved.map(clean).filter(Boolean);
  } catch { /* start empty */ }
  const save = () => {
    try { storage?.setItem(HIDDEN_KEY, JSON.stringify(entries)); } catch { /* kept for this visit */ }
  };
  const has = (kind, id) => entries.some((entry) => entry.kind === kind && same(idOf(entry), id));
  const add = (entry) => {
    const checked = clean({ ...entry, at: now() });
    if (!checked || has(checked.kind, idOf(checked))) return false;
    entries = [checked, ...entries];
    save();
    return true;
  };
  const remove = (kind, id) => {
    const before = entries.length;
    entries = entries.filter((entry) => !(entry.kind === kind && same(idOf(entry), id)));
    if (entries.length !== before) save();
    return entries.length !== before;
  };
  const api = {
    /** A copy of the entries, newest first. */
    list: () => entries.map((entry) => ({ ...entry })),
    hideAccount: (ref, name) => add({ kind: 'account', ref, name }),
    hidePost: (postId, name) => add({ kind: 'post', postId, name }),
    unhideAccount: (ref) => remove('account', ref),
    unhidePost: (postId) => remove('post', postId),
    unhide: (entry) => (entry?.kind === 'account' ? api.unhideAccount(entry.ref) : api.unhidePost(entry?.postId)),
    isAccountHidden: (ref) => typeof ref === 'string' && has('account', ref),
    isPostHidden: (postId) => typeof postId === 'string' && has('post', postId),
    /**
     * Whether one timeline item ({ type: 'post' | 'recaw', post, by? })
     * is filtered out for this viewer: its post is hidden, its author is
     * hidden, or (a recaw) the account that recawed it is hidden.
     */
    hidesItem(item) {
      if (!item?.post) return false;
      if (api.isPostHidden(item.post.postId)) return true;
      if (api.isAccountHidden(item.post.accountRef)) return true;
      if (item.type === 'recaw' && api.isAccountHidden(item.by)) return true;
      return false;
    },
    /** The items of a timeline with the hidden ones taken out. */
    filterItems: (items) => (items || []).filter((item) => !api.hidesItem(item))
  };
  return api;
}
