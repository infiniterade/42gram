// SPDX-License-Identifier: AGPL-3.0-or-later
// cawgram.html's description and OGP card name the 42 network the build reads (2026-12-12 audit).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cawgramHead } from '../scripts/cawgram-head.mjs';

const html = readFileSync(new URL('../cawgram.html', import.meta.url), 'utf8');
const metas = (page) => Object.fromEntries([...page.matchAll(/<meta (?:name|property)="(description|og:[a-z_:]+|twitter:card)" content="([^"]*)"/g)].map((m) => [m[1], m[2]]));

test('the card and the description: written for the testnet, named 42 Chain in the production build', () => {
  const testnet = metas(cawgramHead(html, '421018001'));
  assert.equal(cawgramHead(html, '421018001'), html);
  assert.equal(testnet['og:title'], 'CAWGRAM｜42GRAM（42 Chain Testnet）と QL1 の CAW を見る');
  assert.equal(testnet['og:url'], 'https://cawgram.pages.dev/');
  assert.equal(testnet['og:type'], 'website');
  assert.equal(testnet['twitter:card'], 'summary');
  // The round CAW logo, CAWGRAM's favicon (the owner, 2026-12-13; the CAW community's: NOTICE).
  assert.equal(testnet['og:image'], 'https://cawgram.pages.dev/favicon.png');
  assert.deepEqual([testnet['og:image:width'], testnet['og:image:height']], ['180', '180']);
  const page = cawgramHead(html, '421018');
  const production = metas(page);
  for (const key of ['description', 'og:title', 'og:description']) {
    assert.ok(production[key].includes('42 Chain') && !production[key].includes('Testnet'), key);
  }
  assert.equal(page.slice(page.indexOf('</head>')), html.slice(html.indexOf('</head>')), 'the body is left as it is');
  assert.equal(cawgramHead(html, '31337'), html, 'a chain it does not know: as written');
  assert.throws(() => cawgramHead(html.replace('42 Chain Testnet の 42GRAM', '42GRAM'), '421018'), /three times/);
});
