// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getAddress } from 'ethers';
import { PRODUCTION, PRODUCTION_MINT_PENDING_KEY, PRODUCTION_PENDING_KEY } from '../src/production-contracts.mjs';
import { NAMES_TRIAL, NAMES_TRIAL_MINT_PENDING_KEY, NAMES_TRIAL_PENDING_KEY, NAMES_V3_PENDING_KEY, NAMES_V4_PENDING_KEY } from '../src/names-trial-contracts.mjs';
import { contractsPlaced } from '../src/names-mint.mjs';
import { mintConfirmText, mintNotice } from '../src/mint-words.mjs';

const E = 10n ** 18n;
const doc = readFileSync(new URL('../../docs/CAW_NAMES.md', import.meta.url), 'utf8');

test('production: 42 Chain, CawNamesV2 rules, real CAW', () => {
  assert.equal(PRODUCTION.chainId, 421018n);
  assert.equal(PRODUCTION.genesis, NAMES_TRIAL.genesis);
  assert.equal(PRODUCTION.namesVersion, 2);
  assert.equal(PRODUCTION.practiceToken, false);
  assert.equal(PRODUCTION.anchorVersion, 4);
  // The CAW named in docs/CAW_NAMES.md, written with its checksum.
  assert.equal(getAddress(PRODUCTION.token), PRODUCTION.token);
  assert.ok(doc.includes(PRODUCTION.token.toLowerCase()));
  assert.notEqual(PRODUCTION.token.toLowerCase(), NAMES_TRIAL.token.toLowerCase(), 'never testCAW');
  assert.ok(Object.isFrozen(PRODUCTION));
});

test('production contracts: all placed together, or none yet', () => {
  const fields = ['nft', 'nftCodeHash', 'tokenCodeHash', 'anchor', 'anchorCodeHash'];
  const filled = fields.filter((key) => PRODUCTION[key] !== null);
  if (!filled.length) {
    assert.equal(contractsPlaced(PRODUCTION), false);
    return;
  }
  assert.deepEqual(filled, fields, 'every address and code hash is written in at once');
  for (const key of ['nft', 'anchor']) assert.equal(getAddress(PRODUCTION[key]), PRODUCTION[key]);
  for (const key of ['nftCodeHash', 'tokenCodeHash', 'anchorCodeHash']) assert.match(PRODUCTION[key], /^0x[0-9a-f]{64}$/);
  assert.equal(contractsPlaced(PRODUCTION), true);
});

test('a production send waiting never stops a trial, and the reverse', () => {
  const keys = [PRODUCTION_PENDING_KEY, PRODUCTION_MINT_PENDING_KEY, NAMES_TRIAL_PENDING_KEY, NAMES_TRIAL_MINT_PENDING_KEY,
    NAMES_V3_PENDING_KEY, NAMES_V4_PENDING_KEY];
  assert.equal(new Set(keys).size, keys.length);
});

test('the words for real CAW and for testCAW', () => {
  const real = mintConfirmText({ contracts: PRODUCTION, handle: '@belle@ID', price: 20_000_000n * E, approve: true });
  assert.match(real, /^@belle@ID をミントします。/);
  assert.match(real, /燃やす CAW：20,000,000 CAW（本物の CAW です。0x…dEaD に送られ、戻りません）/);
  assert.match(real, /確認が2回出ます。\n1回目：CAW を使ってよいという許可（この金額だけ）\n2回目：ミント$/);
  assert.doesNotMatch(real, /testCAW|tCAW|試験/);
  assert.match(mintConfirmText({ contracts: PRODUCTION, handle: '@belle@ID', price: E, approve: false }), /確認が1回出ます（ミント）/);
  const trial = mintConfirmText({ contracts: NAMES_TRIAL, handle: '@belle@ID', price: 1_000_000n * E, approve: true });
  assert.match(trial, /燃やす testCAW：1,000,000 tCAW（価値のない試験用。戻りません）/);
  assert.match(trial, /1回目：testCAW を使ってよいという許可（この金額だけ）\n2回目：ミント$/);
  const notice = mintNotice(PRODUCTION, 'CAW NAME');
  assert.equal(notice.head, '本番');
  assert.match(notice.text, /42 Chain の CAW NAME に記録され/);
  assert.match(notice.text, /燃やすのは本物の CAW です。燃やした CAW は戻りません。/);
  assert.doesNotMatch(notice.text, /testCAW|試験/);
  assert.match(mintNotice(NAMES_TRIAL, 'CAW NAME TEST').text, /試験用の CAW NAME TEST に記録され/);
});
