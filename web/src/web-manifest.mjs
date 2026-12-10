// SPDX-License-Identifier: AGPL-3.0-or-later
// The home-screen icon (「ホーム画面に追加」) for the 42GRAM page: the web app
// manifest and its icons, written by vite.production.config.mjs for each site.

export const HOME_ICONS = ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];
/** The web app manifest: opens the page like an app from the home screen (no store, no download). */
export function manifestFor(SITE) {
  const rehearsal = SITE === 'rehearsal', testnet = SITE === 'testnet';
  return {
    name: rehearsal ? '42GRAM CAW Social（通し稽古）' : testnet ? '42GRAM CAW Social (Testnet)' : '42GRAM CAW Social',
    short_name: rehearsal ? '42GRAM 稽古' : testnet ? '42GRAM Test' : '42GRAM',
    description: 'caw.is のマニフェストに基づく、42 Chain のオンチェーン SNS',
    lang: 'ja',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    // White, like the menu bar at the bottom on phones: Android colours its own
    // navigation bar (戻る・ホーム) with this and it cannot follow the 配色 choice
    // (the page's <meta name="theme-color"> does follow it, see theme.mjs).
    background_color: '#ffffff',
    theme_color: '#ffffff',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ]
  };
}
