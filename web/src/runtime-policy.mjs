// SPDX-License-Identifier: AGPL-3.0-or-later
// Never enable chain signing from URL parameters, local storage or remote config.
export function assertLocalOrigin(location) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ||
      !['http:', 'https:'].includes(location.protocol)) {
    throw new Error('LOCAL_ORIGIN_REQUIRED');
  }
}

// The published trial page (trial.html): only on its own Pages address over
// https, or on this PC for a rehearsal. The page's mode is fixed in its HTML.
export const TRIAL_HOST = 'idgram-trial.pages.dev';
export function assertTrialOrigin(location) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && ['http:', 'https:'].includes(location.protocol);
  if (!local && !(location.protocol === 'https:' && location.hostname === TRIAL_HOST)) throw new Error('TRIAL_ORIGIN_REQUIRED');
}

// CAWGRAM (cawgram.html): only on its own Pages address over https, or on this
// PC for a rehearsal. It only reads; where it reads from is fixed in its HTML.
export const CAWGRAM_HOST = 'cawgram.pages.dev';
export function assertCawgramOrigin(location) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && ['http:', 'https:'].includes(location.protocol);
  if (!local && !(location.protocol === 'https:' && location.hostname === CAWGRAM_HOST)) throw new Error('CAWGRAM_ORIGIN_REQUIRED');
}

// A 42GRAM CAW Social site (site-config.mjs): only on its own Pages address over
// https, or on this PC for a rehearsal. The page's site is fixed in its HTML.
export function assertSiteOrigin(location, host) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && ['http:', 'https:'].includes(location.protocol);
  if (!local && !(location.protocol === 'https:' && location.hostname === host)) throw new Error('SITE_ORIGIN_REQUIRED');
}
