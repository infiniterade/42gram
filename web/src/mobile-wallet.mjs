// SPDX-License-Identifier: AGPL-3.0-or-later
// Phones: MetaMask lives only inside its own app's browser, so a page opened in
// Safari/Chrome (or from the home-screen icon) has no wallet. There the page
// offers a link that opens the same page inside the MetaMask app, where
// posting works. Reading works everywhere.

/** A phone or tablet browser (iPadOS reports itself as a Mac with touch). */
export function isMobileBrowser(nav = globalThis.navigator) {
  const ua = String(nav?.userAgent ?? '');
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  return /Macintosh/.test(ua) && Number(nav?.maxTouchPoints ?? 0) > 1;
}

/**
 * The address to open in the MetaMask app's own browser: this page without its
 * query or #part ("idgram-rehearsal.pages.dev", "42g.pages.dev/bbs/"). https only.
 */
export function metamaskBrowserAddress(loc = globalThis.location) {
  let url;
  try { url = new URL(String(loc?.href ?? '')); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  return url.host + (url.pathname === '/' ? '' : url.pathname);
}

/**
 * MetaMask's link that opens this page in the MetaMask app (https only), in the
 * form MetaMask documents (https://link.metamask.io/dapp/{dappUrl}, 2026-12-02).
 * The older metamask.app.link/dapp/<host>/<path>#<route> opened MetaMask's
 * 「このページは存在しません」 on an Android phone (2026-12-02), so the link
 * carries no #part or query: the page opens at its top (42GRAM's home, the
 * board's list). The pages also say to open the address in MetaMask's browser
 * when the link does not work (links from apps' own browsers are unreliable).
 */
export function metamaskDappLink(loc = globalThis.location) {
  const address = metamaskBrowserAddress(loc);
  return address === null ? null : 'https://link.metamask.io/dapp/' + address;
}

/** The words under 「MetaMask アプリで開く」 for when the link does not open the app. */
export const metamaskFallbackText = (T, address) =>
  T('開かないときは、MetaMask アプリのブラウザーで {address} を開いてください。', { address });

/** LINE's own in-app browser (its user agent ends with "Line/<version>"). */
export function isLineBrowser(nav = globalThis.navigator) {
  return /\bLine\/\d/.test(String(nav?.userAgent ?? ''));
}

/**
 * This page, to be opened by LINE in the phone's own browser (Chrome, Safari): LINE opens
 * a URL with openExternalBrowser=1 outside its in-app browser. The #route stays, so the
 * same page opens there.
 */
export function externalBrowserLink(loc = globalThis.location) {
  const url = new URL(String(loc?.href ?? ''));
  url.searchParams.set('openExternalBrowser', '1');
  return url.href;
}

/** Takes openExternalBrowser=1 out of this page's address again (once opened in the phone's browser). */
export function dropExternalBrowserMark(loc = globalThis.location, history = globalThis.history) {
  try {
    const url = new URL(String(loc?.href ?? ''));
    if (!url.searchParams.has('openExternalBrowser')) return false;
    url.searchParams.delete('openExternalBrowser');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    return true;
  } catch { return false; }
}

/**
 * What 「MetaMask アプリで開く」 is on this phone: { href, label, note, line }, or null where it
 * is not offered. Inside LINE's own browser the MetaMask link does not open the app (the owner's
 * Android, 2026-12-02): there it is 「ブラウザーで開く」, this page in the phone's browser, where
 * 「MetaMask アプリで開く」 then works. note: the words under it.
 */
export function walletAppLink(T, { nav, loc, ethereum } = {}) {
  if (!shouldOfferMetamaskApp({ nav, loc, ethereum })) return null;
  const where = loc ?? globalThis.location;
  if (isLineBrowser(nav)) {
    return { href: externalBrowserLink(where), label: T('ブラウザーで開く'), line: true,
      note: T('LINE の中のブラウザーからは MetaMask アプリを開けません。「ブラウザーで開く」でスマホのブラウザー（Chrome・Safari）に移り、そこで「MetaMask アプリで開く」を押してください。') };
  }
  return { href: metamaskDappLink(where), label: T('MetaMask アプリで開く'), line: false,
    note: metamaskFallbackText(T, metamaskBrowserAddress(where)) };
}

/** Show the 「MetaMask アプリで開く」 link: a phone, no wallet in this browser, and an https page. */
export function shouldOfferMetamaskApp({ nav = globalThis.navigator, loc = globalThis.location, ethereum = globalThis.ethereum } = {}) {
  return !ethereum && isMobileBrowser(nav) && metamaskDappLink(loc) !== null;
}
