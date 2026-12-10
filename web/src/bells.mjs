// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * 🔔 (2026-12-06, the owner): the accounts whose new posts a CAW NAME wants among its
 * notifications, like X's bell. One list per CAW NAME, remembered in this browser only:
 * nothing is signed or recorded on the chain, and another browser or phone does not have it.
 *
 * Only accounts the CAW NAME follows are notified (the Indexer and notifications.mjs check),
 * and only posts made after the 🔔 was turned on (since, Unix seconds), not replies.
 */
export const BELLS_KEY = 'idgram.bells.v1';
/** Per CAW NAME (the Indexer reads at most this many from the address). */
export const MAX_BELLS = 100;

const isRef = (value) => typeof value === 'string' && value.length > 0 && value.length <= 200;

/**
 * The store. `storage` is anything with getItem/setItem (localStorage in the page, a fake in
 * tests). Stored as { [owner]: { [ref]: since } }.
 */
export function createBells(storage = globalThis.localStorage, now = () => Date.now()) {
  let lists = {};
  try {
    const saved = JSON.parse(storage?.getItem(BELLS_KEY) || 'null');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [owner, bells] of Object.entries(saved)) {
        if (!isRef(owner) || !bells || typeof bells !== 'object' || Array.isArray(bells)) continue;
        const kept = {};
        for (const [ref, since] of Object.entries(bells)) {
          if (isRef(ref) && ref !== owner && Number.isSafeInteger(since) && since >= 0) kept[ref] = since;
        }
        if (Object.keys(kept).length) lists[owner] = kept;
      }
    }
  } catch { lists = {}; }
  const save = () => {
    try { storage?.setItem(BELLS_KEY, JSON.stringify(lists)); } catch { /* kept for this visit */ }
  };
  const listOf = (owner) => (isRef(owner) ? lists[owner] || {} : {});
  const api = {
    /** [{ ref, since }] of one CAW NAME, the first turned on first. */
    list: (owner) => Object.entries(listOf(owner)).map(([ref, since]) => ({ ref, since })),
    has: (owner, ref) => Object.hasOwn(listOf(owner), ref),
    /**
     * Turns the 🔔 on or off. `keep` says which of the others to keep when the list is full
     * (the accounts still followed). Returns false when it could not be turned on (full).
     */
    set(owner, ref, on, { keep = () => true } = {}) {
      if (!isRef(owner) || !isRef(ref) || ref === owner) return false;
      const bells = { ...listOf(owner) };
      if (!on) {
        if (!Object.hasOwn(bells, ref)) return true;
        delete bells[ref];
      } else {
        if (Object.hasOwn(bells, ref)) return true;
        if (Object.keys(bells).length >= MAX_BELLS) for (const other of Object.keys(bells)) if (!keep(other)) delete bells[other];
        if (Object.keys(bells).length >= MAX_BELLS) return false;
        bells[ref] = Math.floor(now() / 1000);
      }
      if (Object.keys(bells).length) lists[owner] = bells; else delete lists[owner];
      save();
      return true;
    }
  };
  return api;
}

/**
 * The bells of `owner` as the Indexer reads them (indexer/src/page-views.mjs readBells):
 * "<token id or ref>@<since>,…", a token id for the CAW NAMEs of the owner's own collection.
 */
export function bellsParam(owner, bells) {
  const prefix = String(owner).slice(0, String(owner).lastIndexOf(':') + 1);
  return bells.slice(0, MAX_BELLS)
    .map(({ ref, since }) => (prefix && ref.startsWith(prefix) && /^\d{1,78}$/.test(ref.slice(prefix.length)) ? ref.slice(prefix.length) : ref) + '@' + since)
    .join(',');
}
