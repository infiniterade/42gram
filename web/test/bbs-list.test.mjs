// SPDX-License-Identifier: AGPL-3.0-or-later
// 42Channel's topic list: the whole row opens the topic (2026-12-02), not only the words of its title.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

test('the title\'s link is stretched over the row; the row has no other link to cover', async () => {
  const css = await readFile(new URL('../src/bbs.css', import.meta.url), 'utf8');
  assert.match(css, /\.bbs-topic-row \{ position: relative; \}/);
  assert.match(css, /\.bbs-topic-title::after \{ content: ''; position: absolute; inset: 0;/);
  assert.match(css, /\.bbs-topic-row a:not\(\.bbs-topic-title\), \.bbs-topic-row button \{ position: relative; z-index: 1; \}/);
  const board = await readFile(new URL('../src/bbs.mjs', import.meta.url), 'utf8');
  const row = board.slice(board.indexOf('function topicRow('), board.indexOf('function plainText('));
  assert.equal((row.match(/link\(/g) || []).length, 1, 'one link in a row: the title');
});

test('the list shows 50 topics, then 「もっと見る」 for 50 more; 「〇分前」 at the end of the line under the title (2026-12-02, the owner)', async () => {
  const board = await readFile(new URL('../src/bbs.mjs', import.meta.url), 'utf8');
  assert.match(board, /export const TOPIC_PAGE = 50;/);
  assert.match(board, /listShown: TOPIC_PAGE/);
  const list = board.slice(board.indexOf('function renderTopics()'), board.indexOf('function topicRow('));
  assert.match(list, /const shown = topics\.slice\(0, state\.listShown\);/);
  assert.match(list, /\(\) => \{ state\.listShown \+= TOPIC_PAGE; more\.disabled = true; readList\(\); \}/);
  // With the Indexer's views (2026-12-06), how many there are in all comes from the Indexer.
  assert.match(list, /const total = viewsOn\(\) && Number\.isSafeInteger\(state\.data\?\.snapshot\?\.view\?\.total\) \? state\.data\.snapshot\.view\.total : topics\.length;/);
  assert.match(list, /more\.hidden = shown\.length >= total;/);
  assert.match(list, /T\('もっと見る（残り \{n\} 件）', \{ n: total - shown\.length \}\)/);
  // A new search starts from the first 50 again (read from the Indexer a moment after typing stops).
  assert.match(list, /state\.query = search\.value; state\.listShown = TOPIC_PAGE;\n\s+if \(!viewsOn\(\)\) \{ fill\(\); return; \}/);
  assert.match(list, /searchTimer = setTimeout\(readList, 250\);/);
  // The button under the list, hidden for real (its display: block would show it).
  assert.match(list, /\.\.\.notes, list, more\);/);
  const css = await readFile(new URL('../src/bbs.css', import.meta.url), 'utf8');
  assert.match(css, /\.bbs-more\[hidden\] \{ display: none; \}/);
  // A row: its number; title and count; 「@〇〇 が立てたトピック　最新 N：名前「…」」 and then 「〇分前」.
  const row = board.slice(board.indexOf('function topicRow('), board.indexOf('function plainText('));
  assert.match(row, /titleBox\.append\(title, el\('span', 'bbs-count', '\(' \+ topic\.count \+ '\)'\)\);/);
  assert.match(row, /sub\.append\(el\('span', 'bbs-topic-words', /);
  assert.match(row, /: ''\)\), when\);/);
  // The gap after the words: a time on the next line starts at its edge, not indented.
  assert.match(css, /\.bbs-topic-words \{ margin-right: 10px; \}/);
  assert.match(row, /row\.append\(el\('span', 'bbs-rank', String\(rank\)\), titleBox, sub\);/);
  // Not a grid cell or a float of its own (on a phone a cell was a line of its own).
  assert.doesNotMatch(css, /\.bbs-when \{[^}]*(grid-column|float)/);
});

test('the vote buttons: 👎 on the left, ❤ on the right (2026-12-04)', () => {
  const source = readFileSync(new URL('../src/bbs.mjs', import.meta.url), 'utf8');
  const votes = source.slice(source.indexOf('function votesNode('), source.indexOf('const VOTE_DONE'));
  assert.match(votes, /box\.append\(bad, like\);/);
  assert.doesNotMatch(votes, /box\.append\(like, bad\)/);
  // The heart is in colour like 👎 (2026-12-05): the emoji form, and red where it shows as text.
  assert.match(votes, /el\('span', 'mark', '\\u2764\\uFE0F'\)/);
  const css = readFileSync(new URL('../src/bbs.css', import.meta.url), 'utf8');
  assert.match(css, /\.bbs-vote\.like \.mark \{ color: var\(--like\); \}/);
  // The header's 「42GRAM」 stands apart: the wordmarks' font, bold, an outlined pill (2026-12-06).
  assert.match(source, /nav\.append\(link\(backend\.links\.social, 'bbs-nav-gram', '42GRAM'\)\)/);
  const gram = css.slice(css.indexOf('.bbs-nav a.bbs-nav-gram {'), css.indexOf('}', css.indexOf('.bbs-nav a.bbs-nav-gram {')));
  assert.match(gram, /font-family: "Space Mono"/);
  assert.match(gram, /font-weight: 700/);
  assert.match(gram, /border: 2px solid currentColor/);
  // ... and the board loads Space Mono itself (it fell back to the system's monospace before, 2026-12-06)
  assert.match(css, /^@import '@fontsource\/space-mono\/400\.css';\n@import '@fontsource\/space-mono\/700\.css';$/m);
  assert.match(gram, /letter-spacing: -\.03em/);
});

test('each topic and comment links to its chain record, as 42GRAM does (2026-12-06)', () => {
  const view = readFileSync(new URL('../src/bbs.mjs', import.meta.url), 'utf8');
  const chain = readFileSync(new URL('../src/bbs-chain.mjs', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/bbs.css', import.meta.url), 'utf8');
  // the backend: event commitment -> tx from the anchors, on this chain's explorer (testnet's own)
  assert.match(chain, /const EXPLORER = MODE\.chain\?\.explorer \|\| \(MODE\.chainId === 421018 \? 'https:\/\/scan\.infinitedrive\.xyz' : null\);/);
  assert.match(chain, /map\.set\(String\(a\.eventCommitment\)\.toLowerCase\(\), a\.txHash\)/);
  assert.match(chain, /return tx \? EXPLORER \+ '\/tx\/' \+ tx : null;/);
  assert.match(chain, /\n    recordUrl,\n/);
  // the board: in the comment's head (not in previews), a new tab, kept for deleted ones
  const node = view.slice(view.indexOf('function commentNode('), view.indexOf('function votesNode('));
  assert.match(node, /const recordUrl = preview \? null : backend\.recordUrl\?\.\(comment\.postId\);/);
  assert.match(node, /el\('a', 'bbs-record', T\('チェーンの記録'\)\)/);
  assert.match(node, /record\.target = '_blank';\n      record\.rel = 'noopener noreferrer';/);
  assert.ok(node.indexOf('bbs-record') < node.indexOf('if (comment.deleted)'));
  assert.match(css, /\.bbs-record \{ font-size: 12px;/);
});

test('a comment\'s @CAW NAME opens its 42GRAM page, with the way back to the board (2026-12-06)', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/bbs.mjs', import.meta.url), 'utf8');
  assert.match(source, /toSocial\(backend\.links\.social \+ '#\/u\/' \+ encodeURIComponent\(comment\.accountRef\), 'bbs-handle bbs-handle-link', handleOf\(comment\.accountRef\)\)/);
  const css = await readFile(new URL('../src/bbs.css', import.meta.url), 'utf8');
  assert.match(css, /a\.bbs-handle-link \{ color: var\(--muted\); text-decoration: none; \}/);
});
