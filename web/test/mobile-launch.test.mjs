// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dropExternalBrowserMark, externalBrowserLink, isLineBrowser, isMobileBrowser, metamaskBrowserAddress, metamaskDappLink, metamaskFallbackText, shouldOfferMetamaskApp, walletAppLink } from '../src/mobile-wallet.mjs';
import { HOME_ICONS, manifestFor } from '../src/web-manifest.mjs';

const IPHONE = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1', maxTouchPoints: 5 };
const ANDROID = { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36', maxTouchPoints: 5 };
const IPAD = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', maxTouchPoints: 5 };
const MAC = { userAgent: IPAD.userAgent, maxTouchPoints: 0 };
const WINDOWS = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', maxTouchPoints: 0 };
const PAGE = { href: 'https://42g.pages.dev/#/post/abc' };
// LINE's own browser (Android and iPhone), as its user agent ends.
const LINE_ANDROID = { userAgent: ANDROID.userAgent + ' Line/15.20.1/IAB', maxTouchPoints: 5 };
const LINE_IPHONE = { userAgent: IPHONE.userAgent.replace(' Safari/604.1', ' Safari Line/15.20.0'), maxTouchPoints: 5 };

test('phones and tablets are told apart from computers', () => {
  assert.equal(isMobileBrowser(IPHONE), true);
  assert.equal(isMobileBrowser(ANDROID), true);
  assert.equal(isMobileBrowser(IPAD), true, 'iPadOS reports a Mac with touch');
  assert.equal(isMobileBrowser(MAC), false);
  assert.equal(isMobileBrowser(WINDOWS), false);
  assert.equal(isMobileBrowser(undefined), false);
});

test('the MetaMask link opens the same page (at its top) in the MetaMask app, and names the address to open by hand', () => {
  // MetaMask's documented form; no #part or query, no lone trailing "/" (2026-12-02: the old form opened
  // MetaMask's 「このページは存在しません」 on Android).
  assert.equal(metamaskDappLink(PAGE), 'https://link.metamask.io/dapp/42g.pages.dev');
  assert.equal(metamaskDappLink({ href: 'https://idgram-rehearsal.pages.dev/' }), 'https://link.metamask.io/dapp/idgram-rehearsal.pages.dev');
  assert.equal(metamaskDappLink({ href: 'https://42g.pages.dev/bbs/?x=1#/t/QxUuzHreFFB/3' }), 'https://link.metamask.io/dapp/42g.pages.dev/bbs/');
  assert.equal(metamaskBrowserAddress({ href: 'https://42g.pages.dev/bbs/#/new' }), '42g.pages.dev/bbs/');
  assert.equal(metamaskBrowserAddress({ href: 'http://127.0.0.1:8798/' }), null);
  assert.equal(metamaskFallbackText((key, v) => key.replace('{address}', v.address), '42g.pages.dev'),
    '開かないときは、MetaMask アプリのブラウザーで 42g.pages.dev を開いてください。');
  assert.equal(metamaskDappLink({ href: 'http://127.0.0.1:8798/' }), null, 'the local page is not reachable from a phone');
});

test('the link is offered only on a phone without a wallet, on an https page', () => {
  assert.equal(shouldOfferMetamaskApp({ nav: IPHONE, loc: PAGE, ethereum: undefined }), true);
  assert.equal(shouldOfferMetamaskApp({ nav: ANDROID, loc: PAGE, ethereum: undefined }), true);
  assert.equal(shouldOfferMetamaskApp({ nav: IPHONE, loc: PAGE, ethereum: {} }), false, 'already inside the MetaMask app');
  assert.equal(shouldOfferMetamaskApp({ nav: WINDOWS, loc: PAGE, ethereum: undefined }), false, 'a computer: install the extension');
  assert.equal(shouldOfferMetamaskApp({ nav: IPHONE, loc: { href: 'http://127.0.0.1:8798/' }, ethereum: undefined }), false);
});

test('the page has the home-screen manifest, icon and the hidden MetaMask link', () => {
  const html = readFileSync(new URL('../production.html', import.meta.url), 'utf8');
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest" \/>/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png" \/>/);
  assert.match(html, /<a [^>]*id="metamask-app-link"[^>]*hidden>MetaMask アプリで開く<\/a>/);
  assert.match(html, /id="metamask-app-hint" hidden>/);
  // Also right under the composer, so it is found where one tries to post.
  assert.match(html, /<a [^>]*id="compose-metamask-link"[^>]*hidden>MetaMask アプリで開く<\/a>/);
  assert.ok(html.indexOf('id="compose-metamask-link"') > html.indexOf('id="publish-btn"'), 'under the 投稿する button');
  assert.ok(html.indexOf('id="compose-metamask-link"') < html.indexOf('id="compose-hint"'));
});

test('the manifest opens the page like an app, with icons that exist at their stated sizes', () => {
  for (const site of ['production', 'rehearsal']) {
    const m = manifestFor(site);
    assert.equal(m.display, 'standalone');
    assert.equal(m.start_url, '/');
    assert.equal(m.scope, '/');
    assert.equal(m.background_color, '#ffffff', 'Android draws its navigation bar with it: white, like the bottom menu');
    assert.equal(m.theme_color, '#ffffff');
    assert.ok(m.icons.some((i) => i.purpose === 'maskable'));
    for (const icon of m.icons) {
      const name = icon.src.slice(1);
      assert.ok(HOME_ICONS.includes(name), name + ' is copied into the build');
      const png = readFileSync(new URL('../public/' + name, import.meta.url));
      const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
      assert.equal(width + 'x' + height, icon.sizes, name);
    }
  }
  assert.equal(manifestFor('production').short_name, '42GRAM');
  assert.match(manifestFor('rehearsal').name, /通し稽古/);
  const apple = readFileSync(new URL('../public/apple-touch-icon.png', import.meta.url));
  assert.equal(apple.readUInt32BE(16), 180);
});

test('chain pages show no CAW NAME until one is chosen (not #1 for every visitor)', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../src/main.mjs', import.meta.url), 'utf8');
  // Only the read-only page picks the first name to view as; the chain pages wait for a choice.
  assert.match(main, /if \(READ_ONLY\) return pickViewer\(saved, viewerTokens\(state\.snapshot\?\.transfers\)\);/);
  assert.match(main, /if \(SYNCED_READS\) return typeof saved === 'string' && viewerTokens\(state\.snapshot\?\.transfers\)\.includes\(saved\) \? saved : null;/);
  assert.match(main, /if \(accountKey\(\) === null\) return nobody\(\);/);
  assert.match(main, /const nobody = \(\) => T\('未ログイン'\);/);
  // 「未ログイン」 links to 「CAW NAME を切り替える」 in the post box and the side panel.
  assert.match(main, /link\.href = '#\/login';/);
  assert.match(main, /writeOwnName\(\$\('compose-owner'\)\);/);
  assert.match(main, /writeOwnName\(\$\('profile-display-name'\)\);/);
  // Sending and Deposit stop with a plain message instead of using no name.
  assert.match(main, /if \(activeTokenId\(\) === null\) throw new Error\(noNameNote\(\)\);/);
  assert.match(main, /if \(activeTokenId\(\) === null\) \{ depositEcho = true; tell\(noNameNote\(\), 'error'\);/);
  assert.match(main, /\$\('nav-profile'\)\.href = key \? routeHref\('account', key\) : MAINNET \? '#\/login' : '#\/';/);
});

test('in LINE\'s own browser the button is 「ブラウザーで開く」: the same page, opened by LINE in the phone\'s browser', () => {
  const T = (key) => key;
  assert.equal(isLineBrowser(LINE_ANDROID), true);
  assert.equal(isLineBrowser(LINE_IPHONE), true);
  for (const nav of [IPHONE, ANDROID, WINDOWS, { userAgent: 'Mozilla/5.0 Inline/2.0' }]) assert.equal(isLineBrowser(nav), false);
  // LINE's openExternalBrowser=1, before the #route, which stays (the same topic or post opens).
  assert.equal(externalBrowserLink({ href: 'https://42g.pages.dev/bbs/#/t/QxUuzHreFFB/3' }), 'https://42g.pages.dev/bbs/?openExternalBrowser=1#/t/QxUuzHreFFB/3');
  assert.equal(externalBrowserLink({ href: 'https://42g.pages.dev/?x=1' }), 'https://42g.pages.dev/?x=1&openExternalBrowser=1');
  const inLine = walletAppLink(T, { nav: LINE_ANDROID, loc: PAGE, ethereum: undefined });
  assert.deepEqual({ ...inLine, note: undefined }, { href: 'https://42g.pages.dev/?openExternalBrowser=1#/post/abc', label: 'ブラウザーで開く', line: true, note: undefined });
  assert.match(inLine.note, /^LINE の中のブラウザーからは MetaMask アプリを開けません。/);
  const inChrome = walletAppLink(T, { nav: ANDROID, loc: PAGE, ethereum: undefined });
  assert.equal(inChrome.href, 'https://link.metamask.io/dapp/42g.pages.dev');
  assert.equal(inChrome.label, 'MetaMask アプリで開く');
  assert.equal(inChrome.line, false);
  assert.equal(walletAppLink(T, { nav: LINE_ANDROID, loc: PAGE, ethereum: {} }), null, 'a wallet here: nothing to offer');
  assert.equal(walletAppLink(T, { nav: WINDOWS, loc: PAGE, ethereum: undefined }), null);
});

test('opened in the phone\'s browser, the openExternalBrowser mark is taken out of the address (the route stays)', () => {
  const calls = [];
  const history = { state: { a: 1 }, replaceState: (...args) => calls.push(args) };
  assert.equal(dropExternalBrowserMark({ href: 'https://42g.pages.dev/bbs/?openExternalBrowser=1#/t/QxUuzHreFFB' }, history), true);
  assert.deepEqual(calls, [[{ a: 1 }, '', '/bbs/#/t/QxUuzHreFFB']]);
  assert.equal(dropExternalBrowserMark({ href: 'https://42g.pages.dev/?x=1&openExternalBrowser=1' }, history), true);
  assert.deepEqual(calls[1], [{ a: 1 }, '', '/?x=1']);
  assert.equal(dropExternalBrowserMark({ href: 'https://42g.pages.dev/#/' }, history), false);
  assert.equal(calls.length, 2);
});
