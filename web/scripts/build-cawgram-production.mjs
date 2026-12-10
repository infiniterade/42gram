// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * CAWGRAM, production build: the ID side reads the production Indexer
 * (42 Chain, bound-v1 profile) instead of the trial (names-v4, testCAW)
 * one. The production Indexer Worker is deployed on production day from
 * indexer/worker/wrangler.production.toml; its state URL is
 *   <the filled __PRODUCTION_INDEXER_API_URL__>/api/names-v4/idgram-state
 * Until then there is nothing truthful to point at, so this script
 * refuses to build: the published CAWGRAM keeps its trial configuration
 * and the production contracts stay locked (src/production-contracts.mjs
 * is not touched by any of this).
 *
 * Usage (production day, after the Indexer Worker is deployed):
 *   CAWGRAM_ID_STATE=https://<production-indexer-host>/api/names-v4/idgram-state \
 *     npm run build:cawgram:production
 */
import { spawnSync } from 'node:child_process';

const url = process.env.CAWGRAM_ID_STATE || '';
if (!/^https:\/\/\S+$/.test(url) || url.includes('__PRODUCTION_')) {
  console.error('build:cawgram:production: CAWGRAM_ID_STATE is not set to the production idgram-state URL.');
  console.error('The production Indexer Worker is not deployed yet (see docs/CAWGRAM.md, 本番切替).');
  console.error('Nothing was built; the published CAWGRAM keeps reading the trial state.');
  process.exit(1);
}
const result = spawnSync('npx', ['vite', 'build', '--config', 'vite.cawgram.config.mjs'], {
  stdio: 'inherit',
  env: process.env,
  shell: process.platform === 'win32'
});
process.exit(result.status ?? 1);
