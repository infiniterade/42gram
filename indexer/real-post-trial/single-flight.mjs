// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Runs `task` one at a time. A caller that arrives while it is running does not
 * start a second run and is not turned away: it gets the result of the run
 * already in progress. Used for the trial's chain reading, so two open tabs
 * (or a reload during a read) share one read instead of one of them failing.
 */
export function singleFlight(task) {
  let running = null;
  return () => {
    if (!running) {
      running = (async () => {
        try { return await task(); } finally { running = null; }
      })();
    }
    return running;
  };
}
