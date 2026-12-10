// SPDX-License-Identifier: AGPL-3.0-or-later
// The rehearsal (通し稽古) placement pages: the production placement code with
// only its constants replaced, and the testCAW tool's rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Interface, getAddress, parseUnits } from 'ethers';
import { PRODUCTION_PLACEMENT } from '../src/names-production-contracts.mjs';
import { NAMES_TRIAL } from '../src/names-trial-contracts.mjs';
import { rehearsalOwner, rehearsalPlacement } from '../src/names-rehearsal-contracts.mjs';
import { buildRehearsalPlacement } from '../scripts/build-place-rehearsal.mjs';
import { MAX_WHOLE, TOKEN, TOKEN_ABI, amountOf, mintRequest, readyVerdict, recipientOf } from '../src/rehearsal-token-core.mjs';

const OWNER = '0x' + 'ab'.repeat(20);
const trial = (file) => readFile(new URL('../../indexer/real-post-trial/' + file, import.meta.url), 'utf8');

test('the rehearsal is placed from another wallet than the production one, with testCAW', () => {
  assert.throws(() => rehearsalOwner(PRODUCTION_PLACEMENT.launchOwner), /REHEARSAL_OWNER_IS_PRODUCTION/);
  assert.throws(() => rehearsalOwner(PRODUCTION_PLACEMENT.launchOwner.toLowerCase()), /REHEARSAL_OWNER_IS_PRODUCTION/);
  for (const bad of ['', null, '0x1234', '0x' + '0'.repeat(40), 'not an address']) assert.throws(() => rehearsalOwner(bad), /REHEARSAL_OWNER_INVALID/);
  const placement = rehearsalPlacement(OWNER);
  assert.deepEqual(Object.keys(placement).sort(), [...Object.keys(PRODUCTION_PLACEMENT), 'rehearsal'].sort());
  assert.equal(placement.token, NAMES_TRIAL.token);
  assert.equal(placement.tokenCodeHash, NAMES_TRIAL.tokenCodeHash);
  assert.equal(placement.launchOwner, getAddress(OWNER));
  for (const key of ['chainId', 'genesis', 'burnAddress', 'anchorVersion', 'anchorFormat']) assert.equal(placement[key], PRODUCTION_PLACEMENT[key], key);
  assert.ok(Object.isFrozen(placement));
});

test('the rehearsal pages are the production placement code with only the constants replaced', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'place-rehearsal-')) + '/';
  assert.equal(await buildRehearsalPlacement({ owner: OWNER, outDir: dir }), getAddress(OWNER));
  await assert.rejects(buildRehearsalPlacement({ owner: PRODUCTION_PLACEMENT.launchOwner, outDir: dir }), /本番の持ち主のウォレット/);
  for (const [entry, file] of [['names-production-deploy.mjs', 'place-rehearsal-names.js'], ['names-production-anchor-deploy.mjs', 'place-rehearsal-anchor.js']]) {
    const production = join(dir, 'production-' + file);
    await build({ entryPoints: [fileURLToPath(new URL('../src/' + entry, import.meta.url))], bundle: true, format: 'esm', outfile: production, logLevel: 'error' });
    const rehearsal = await readFile(dir + file, 'utf8');
    // Take out the rehearsal constants module; what is left must be the production bundle exactly.
    const block = /\/\/ src\/names-rehearsal-contracts\.mjs\n[\s\S]*?\n\/\/ rehearsal:rehearsal-placement\nvar (PRODUCTION_PLACEMENT\d+) = rehearsalPlacement\("(0x[0-9a-fA-F]{40})"\);\n\n/.exec(rehearsal);
    assert.ok(block, file + ': the rehearsal constants are there');
    assert.equal(block[2], getAddress(OWNER));
    const rest = rehearsal.replace(block[0], '').split(block[1]).join('PRODUCTION_PLACEMENT');
    assert.equal(rest, await readFile(production, 'utf8'), file + ': nothing else differs from the production page');
  }
});

test('the rehearsal pages say they are the rehearsal, keep every element, and load their own scripts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'place-rehearsal-html-')) + '/';
  await buildRehearsalPlacement({ owner: OWNER, outDir: dir });
  const ids = (html) => [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  for (const [production, rehearsal, script] of [['place-names.html', 'place-rehearsal-names.html', '/place-rehearsal-names.js'],
    ['place-anchor.html', 'place-rehearsal-anchor.html', '/place-rehearsal-anchor.js']]) {
    const html = await readFile(dir + rehearsal, 'utf8');
    assert.deepEqual(ids(html), ids(await trial(production)), rehearsal + ': the same elements');
    assert.match(html, /通し稽古の画面です（本番ではありません）/);
    assert.match(html, new RegExp(getAddress(OWNER)));
    assert.match(html, new RegExp('src="' + script + '"'));
    assert.doesNotMatch(html, /本物の CAW|本番チェーン|src="\/place-(names|anchor)\.js"/);
  }
});

test('testCAW tool: who and how much, and the one call it sends', () => {
  assert.equal(recipientOf(' ' + OWNER + ' '), getAddress(OWNER));
  for (const bad of ['', '0x12', '0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead']) {
    assert.throws(() => recipientOf(bad));
  }
  assert.equal(amountOf('2,100,000'), parseUnits('2100000', 18));
  assert.equal(amountOf('1'), 10n ** 18n);
  assert.equal(amountOf(MAX_WHOLE.toString()), MAX_WHOLE * 10n ** 18n);
  for (const bad of ['', '0', '-5', '1.5', '100,000,001', 'abc']) assert.throws(() => amountOf(bad));
  const call = mintRequest(OWNER, getAddress('0x' + 'cd'.repeat(20)), 5n);
  assert.equal(call.to, TOKEN);
  const decoded = new Interface(TOKEN_ABI).decodeFunctionData('mint', call.data);
  assert.deepEqual([decoded[0], decoded[1]], [getAddress('0x' + 'cd'.repeat(20)), 5n]);
});

test('testCAW tool: sends only on 42 Chain, to the real testCAW, from its minter', () => {
  const good = { chainId: 421018n, codeHash: NAMES_TRIAL.tokenCodeHash, decimals: 18n, minter: OWNER, account: OWNER.toUpperCase().replace('0X', '0x') };
  assert.equal(readyVerdict(good), null);
  assert.match(readyVerdict({ ...good, chainId: 1n }), /42 Chain/);
  assert.match(readyVerdict({ ...good, codeHash: '0x' + '00'.repeat(32) }), /コードが一致しません/);
  assert.match(readyVerdict({ ...good, decimals: 6n }), /桁数/);
  assert.match(readyVerdict({ ...good, account: '0x' + 'ef'.repeat(20) }), /testCAW を作れません/);
  assert.match(readyVerdict({ ...good, account: null }), /testCAW を作れません/);
});
