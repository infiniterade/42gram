// SPDX-License-Identifier: AGPL-3.0-or-later
// The order of 42GRAM's reads of the Indexer (main.mjs refresh) and the lists kept from them
// (shown at once when a page is opened again, ensureView).
//
// Each read gets a number when it is asked for. For each page (viewKey), a read that comes back
// after a later read of that page was already shown or kept is neither shown nor kept: the
// screen never goes back to before a record it already showed (2026-12-11), also when the slower
// read comes back after the page was left and the page is opened again (2026-12-13).
// After a record (main.mjs afterRecord) the kept lists are dropped, and reads that were already on
// their way then (they have the lists from before the record) are not kept either.

/** size: how many lists are kept (the oldest goes first). */
export function createViewOrder({ size = 12 } = {}) {
  let asked = 0, dropped = 0;
  const newest = new Map(); // page -> the number of its newest read shown or kept
  const kept = new Map();   // page -> the Indexer's answer for it (the last `size` pages)
  return {
    /** A new read: its number. */
    ask: () => ++asked,
    /** Whether read `n` may be shown on its page: no later read of that page was shown or kept. Marks it shown. */
    show(page, n) {
      if (n < (newest.get(page) || 0)) return false;
      newest.set(page, n);
      return true;
    },
    /** Keeps read `n`'s answer for its page, when it is the newest of that page and began after the last drop. */
    keep(page, answer, n) {
      if (n <= dropped || n < (newest.get(page) || 0)) return false;
      newest.set(page, n);
      kept.delete(page);
      kept.set(page, answer);
      while (kept.size > size) kept.delete(kept.keys().next().value);
      return true;
    },
    /** The kept answer for a page goes (something newer than it is on screen). */
    forget(page) { kept.delete(page); },
    /** Every kept answer goes; reads asked for before now are not kept afterwards. */
    drop() { kept.clear(); dropped = asked; },
    has: (page) => kept.has(page),
    get: (page) => kept.get(page),
    get size() { return kept.size; }
  };
}
