// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { SITES, siteMissing, siteReady } from '../src/site-config.mjs';
import { modeOf, siteMode } from '../src/view-mode.mjs';
import { PRODUCTION, REHEARSAL } from '../src/production-contracts.mjs';
import { NAMES_TRIAL } from '../src/names-trial-contracts.mjs';

test('production and its rehearsal: Anchor V4 Bound, CawNamesV2; real CAW and testCAW', () => {
  for (const C of [PRODUCTION, REHEARSAL]) {
    assert.equal(C.anchorVersion, 4);
    assert.ok(['bound-v1', 'bound-v3'].includes(C.anchorFormat));
    assert.equal(C.namesVersion, 2);
  }
  // Production places RC2 (posting keys, docs/DELEGATION.md); the rehearsal moves to it when placed again.
  assert.equal(PRODUCTION.anchorFormat, 'bound-v3');
  assert.equal(PRODUCTION.practiceToken, false);
  assert.equal(REHEARSAL.practiceToken, true);
  assert.equal(REHEARSAL.token, NAMES_TRIAL.token, 'the rehearsal pays with testCAW');
  assert.equal(SITES.production.host, '42g.pages.dev');
  assert.equal(SITES.rehearsal.host, 'idgram-rehearsal.pages.dev');
  assert.notEqual(SITES.production.pendingKey, SITES.rehearsal.pendingKey);
});

test('a site is not ready until its contracts and three Workers are written in, and then its page loads nothing else', () => {
  for (const site of Object.values(SITES)) {
    if (siteReady(site)) continue;
    assert.ok(siteMissing(site).length > 0);
    assert.equal(siteMode(site), null);
    assert.throws(() => modeOf(site.id), /SITE_NOT_READY/);
  }
  const ready = { ...SITES.rehearsal, indexer: 'https://indexer.example', validator: 'https://validator.example', photos: 'https://photos.example',
    contracts: { ...REHEARSAL, nft: '0x' + '11'.repeat(20), nftCodeHash: '0x' + '22'.repeat(32), anchor: '0x' + '33'.repeat(20), anchorCodeHash: '0x' + '44'.repeat(32) } };
  assert.deepEqual(siteMissing(ready), []);
  const mode = siteMode(ready);
  assert.equal(mode.stateUrl, 'https://indexer.example/api/names-v4/idgram-state');
  assert.equal(mode.validatorUrl, 'https://validator.example');
  assert.equal(mode.profileService, 'https://photos.example');
  assert.equal(mode.releasePhotos, true, 'a deleted post\'s photos are released through the site\'s own Indexer');
  assert.equal(modeOf('names-v4-public').releasePhotos, undefined, 'the trial pages keep them');
  assert.equal(mode.contracts.anchorFormat, REHEARSAL.anchorFormat);
  assert.equal(siteMissing({ ...ready, validator: 'http://validator.example' }).join(), 'validator');
  assert.equal(siteMissing({ ...ready, indexer: 'https://indexer.example/path' }).join(), 'indexer');
});

test('the production page states the contracts are not audited by an audit firm and never says testCAW', () => {
  const html = readFileSync(new URL('../production.html', import.meta.url), 'utf8');
  assert.match(html, /data-mode="production"/);
  assert.match(html, /監査会社の監査は受けていません/);
  assert.doesNotMatch(html, /未監査|第三者の監査を受けていません/);
  assert.match(html, /src="\/src\/production-entry\.mjs"/);
  assert.doesNotMatch(html.replace(/id="test-account-btn"[^<]*<\/button>/, ''), /testCAW|CAW NAME TEST|試験/);
});

test('each site\'s Worker settings allow only that site, read its contracts, and never another site\'s', () => {
  const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const value = (text, key) => new RegExp('^' + key + ' = "([^"]*)"', 'm').exec(text)?.[1];
  for (const [id, other] of [['production', 'rehearsal'], ['rehearsal', 'production']]) {
    const origin = 'https://' + SITES[id].host;
    const P = id.toUpperCase();
    for (const path of ['indexer/worker/wrangler.' + id + '.toml', 'validator/wrangler.' + id + '.toml', 'profiles/wrangler.' + id + '.toml']) {
      const text = read(path);
      // The site itself first; the rehearsal may also allow its page served on the
      // owner's PC (web/scripts/serve-site.mjs), production never anything else.
      const [first, ...more] = value(text, 'ALLOWED_ORIGINS').split(',');
      assert.equal(first, origin, path);
      assert.deepEqual(more, id === 'rehearsal' ? ['http://127.0.0.1:8798'] : [], path);
      assert.doesNotMatch(text, new RegExp('__' + other.toUpperCase() + '_|' + SITES[other].host.replace(/\./g, '\\.') + '|idgram-trial'), path);
      assert.match(value(text, 'name'), new RegExp(id === 'production' && path.startsWith('profiles') ? '^idgram-profiles$' : id), path);
    }
    const indexer = read('indexer/worker/wrangler.' + id + '.toml');
    assert.equal(value(indexer, 'tokenAddress'), SITES[id].contracts.token, 'the Indexer reads the site\'s token');
    assert.equal(value(indexer, 'anchorFormat'), SITES[id].contracts.anchorFormat, 'the Indexer reads the site\'s anchor format');
    // Once placed, the Indexer, the validator and the photo server read exactly the site's contracts.
    const C = SITES[id].contracts;
    if (C.anchor) {
      assert.equal(value(indexer, 'anchorAddress'), C.anchor);
      assert.equal(value(indexer, 'anchorRuntimeCodeHash'), C.anchorCodeHash);
      assert.match(indexer, new RegExp('\\{ address = "' + C.nft + '", deploymentBlock = \\d+, runtimeCodeHash = "' + C.nftCodeHash + '" \\}'));
      assert.equal(value(read('validator/wrangler.' + id + '.toml'), 'ANCHOR_ADDRESS'), C.anchor);
      assert.equal(value(read('profiles/wrangler.' + id + '.toml'), 'INDEXER_URL'), SITES[id].indexer, 'photos ask the site\'s own Indexer');
    }
    const validator = read('validator/wrangler.' + id + '.toml');
    assert.equal(value(validator, 'ANCHOR_FORMAT'), SITES[id].contracts.anchorFormat, 'the validator signs for the site\'s anchor format');
    // Until the site's names contract is written in, the placeholder; then that address.
    assert.equal(value(validator, 'COLLECTIONS'), SITES[id].contracts.nft ?? '__' + P + '_CAWNAMESV2_ADDRESS__');
    assert.equal(value(read('profiles/wrangler.' + id + '.toml'), 'ACCOUNT_COLLECTIONS'), SITES[id].contracts.nft ?? '__' + P + '_CAWNAMESV2_ADDRESS__');
  }
});

// Reads the rehearsal build: in a fresh checkout, run `npm run build:rehearsal` first (skipped until then).
const REHEARSAL_HEADERS = new URL('../dist-rehearsal/_headers', import.meta.url);
test('the local site server gives the built page the same headers as Pages, and only its own files',
  { skip: !existsSync(REHEARSAL_HEADERS) && 'build first: npm run build:rehearsal' }, async () => {
  const { headersFrom } = await import('../scripts/serve-site.mjs');
  const headers = headersFrom(readFileSync(REHEARSAL_HEADERS, 'utf8'));
  assert.match(headers['Content-Security-Policy'], /connect-src 'self' https:\/\/idgram-indexer-rehearsal\./);
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.deepEqual(headersFrom('/other\n  X-A: 1\n/*\n  X-B: 2\n'), { 'X-B': '2' });
});
