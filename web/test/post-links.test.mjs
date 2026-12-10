// SPDX-License-Identifier: AGPL-3.0-or-later
// Web addresses in posts as links (2026-12-09, the owner): ours open, any other site asks first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isOwnHost, leaveMessage, urlLink, urlParts } from '../src/post-links.mjs';
import { ownSiteHosts } from '../src/site-config.mjs';

const urls = (text) => urlParts(text).filter((p) => p.url).map((p) => p.url);

test('addresses are found as written, and the text around them stays text', () => {
  // The topic in the owner's screenshot.
  const text = 'まずはCAW NAMEをミントして\nhttps://42g-testnet.pages.dev/#/mint\nアバター作ってね✨\nhttps://42avater-testnet.pages.dev/#make';
  assert.deepEqual(urlParts(text), [
    { text: 'まずはCAW NAMEをミントして\n' },
    { url: 'https://42g-testnet.pages.dev/#/mint', host: '42g-testnet.pages.dev' },
    { text: '\nアバター作ってね✨\n' },
    { url: 'https://42avater-testnet.pages.dev/#make', host: '42avater-testnet.pages.dev' }
  ]);
  assert.equal(urlParts(text).map((p) => p.text ?? p.url).join(''), text, 'nothing lost');
  // Japanese right after it, the sentence's punctuation, brackets of the text.
  assert.deepEqual(urls('ここ→https://42g.pages.dev/#/mintを開いて'), ['https://42g.pages.dev/#/mint']);
  assert.deepEqual(urls('見て https://example.com/a. それと https://example.com/b, ね'), ['https://example.com/a', 'https://example.com/b']);
  assert.deepEqual(urls('（https://example.com/x）「https://example.com/y」'), ['https://example.com/x', 'https://example.com/y']);
  assert.deepEqual(urls('(see https://en.wikipedia.org/wiki/Foo_(bar))'), ['https://en.wikipedia.org/wiki/Foo_(bar)']);
  assert.deepEqual(urls('HTTPS://Example.com/Path?q=1&r=2#h'), ['HTTPS://Example.com/Path?q=1&r=2#h']);
  // Not links: other schemes, a user name in the address, no scheme, nothing after it.
  assert.deepEqual(urls('javascript:alert(1) data:text/html,x ftp://example.com example.com https:// http://'), []);
  assert.deepEqual(urls('https://user:pw@evil.example/login https://user@evil.example/'), []);
  assert.equal(urlParts('https://user:pw@evil.example/').map((p) => p.text ?? p.url).join(''), 'https://user:pw@evil.example/');
  // The host as the browser reads it: a look-alike name in its ASCII form.
  assert.equal(urlParts('https://аpple.com/').find((p) => p.url)?.host, undefined, 'Cyrillic is not an address character here');
  assert.equal(urlParts('https://xn--pple-43d.com/').find((p) => p.url).host, 'xn--pple-43d.com');
});

test('our own sites: every site\'s 42GRAM and 42gAvatarMaker, a Pages preview of one, and nothing that only looks like one', () => {
  const own = ownSiteHosts();
  for (const host of ['42g.pages.dev', '42g-testnet.pages.dev', 'idgram-rehearsal.pages.dev', '42avater-testnet.pages.dev']) {
    assert.ok(own.includes(host), host);
  }
  assert.ok(isOwnHost('42g-testnet.pages.dev', own));
  assert.ok(isOwnHost('8aee87b8.42g-testnet.pages.dev', own), 'a preview of our Pages project');
  assert.ok(isOwnHost('42G-TESTNET.pages.dev:443', own));
  for (const host of ['42g-testnet.pages.dev.evil.example', 'evil42g-testnet.pages.dev', 'pages.dev', '42g-testnet-pages.dev', 'example.com']) {
    assert.ok(!isOwnHost(host, own), host);
  }
});

function fakeDocument(host) {
  const opened = [];
  const view = { location: { host }, open: (...args) => { opened.push(args); return null; } };
  const doc = {
    defaultView: view,
    createElement(tag) {
      const listeners = {};
      return {
        tag, listeners, href: '', rel: '', target: '', className: '', textContent: '',
        addEventListener(type, fn) { listeners[type] = fn; }
      };
    }
  };
  return { doc, opened };
}
const T = (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, k) => values[k]);

test('a link opens ours as it is, and asks before any other site, naming its host', () => {
  const own = ['42g-testnet.pages.dev', '42avater-testnet.pages.dev'];
  const { doc, opened } = fakeDocument('42g-testnet.pages.dev');
  const asked = [];
  const ask = (message) => { asked.push(message); return asked.length > 1; };
  // This site: the same tab, no question.
  const here = urlLink(doc, urlParts('https://42g-testnet.pages.dev/#/mint')[0], { own, ask, T });
  assert.equal(here.textContent, 'https://42g-testnet.pages.dev/#/mint', 'the address in full, as text');
  assert.equal(here.href, 'https://42g-testnet.pages.dev/#/mint');
  assert.equal(here.target, '');
  assert.equal(here.className, 'post-url');
  assert.equal(here.listeners.click, undefined);
  // Our other site: a new tab, no question.
  const maker = urlLink(doc, urlParts('https://42avater-testnet.pages.dev/#make')[0], { own, ask, T });
  assert.equal(maker.target, '_blank');
  assert.equal(maker.listeners.click, undefined);
  assert.match(maker.rel, /noopener/);
  // Another site: asked first; "no" opens nothing, "yes" opens it in a new tab that is not told where from.
  const other = urlLink(doc, urlParts('https://xn--pple-43d.com/claim')[0], { own, ask, T });
  assert.equal(other.className, 'post-url external');
  assert.equal(other.rel, 'noopener noreferrer nofollow ugc');
  let prevented = 0, stopped = 0;
  const event = { preventDefault: () => { prevented++; }, stopPropagation: () => { stopped++; } };
  other.listeners.click(event);
  assert.equal(opened.length, 0, 'not opened after "no"');
  assert.equal(asked[0], leaveMessage(T, 'xn--pple-43d.com'));
  assert.match(asked[0], /xn--pple-43d\.com/);
  other.listeners.click(event);
  assert.deepEqual(opened, [['https://xn--pple-43d.com/claim', '_blank', 'noopener,noreferrer']]);
  assert.equal(prevented, 2);
  assert.equal(stopped, 2, 'the post card does not open too');
  // A page where questions cannot be asked: nothing opens.
  const { doc: framed, opened: none } = fakeDocument('42g-testnet.pages.dev');
  const quiet = urlLink(framed, urlParts('https://example.com/')[0], { own, ask: () => { throw new Error('no dialogs'); }, T });
  quiet.listeners.click(event);
  assert.equal(none.length, 0);
});

test('42GRAM and 42Channel draw addresses this way, after the board\'s own links and before mentions', () => {
  const main = readFileSync(new URL('../src/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /if \(!part\.link\) \{ node\.append\(\.\.\.urlNodes\(part\.text\)\); continue; \}/);
  assert.match(main, /\? \[urlLink\(document, part, \{ own: OWN_HOSTS, ask: \(message\) => window\.confirm\(message\), T \}\)\]\n    : mentionNodes\(part\.text\)/);
  assert.match(main, /const OWN_HOSTS = ownSiteHosts\(\);/);
  const bbs = readFileSync(new URL('../src/bbs.mjs', import.meta.url), 'utf8');
  assert.match(bbs, /\(part\.type === 'text' \? urlNodes\(part\.text\) : \[anchorNode\(part, true\)\]\)/);
  assert.match(bbs, /\? urlNodes\(applyTranslation\(part\.text, done\.map\)\) : \[anchorNode\(part, true\)\]/, 'translated words too');
  assert.match(bbs, /own: backend\.ownHosts \|\| \[\], ask: \(message\) => win\.confirm\(message\), T/);
  assert.match(readFileSync(new URL('../src/bbs-chain.mjs', import.meta.url), 'utf8'), /ownHosts: ownSiteHosts\(\),/);
  // Drawn with textContent and DOM nodes only.
  assert.doesNotMatch(readFileSync(new URL('../src/post-links.mjs', import.meta.url), 'utf8'), /innerHTML|insertAdjacentHTML|outerHTML/);
});
