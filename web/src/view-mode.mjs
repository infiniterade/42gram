// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  NAMES_TRIAL, NAMES_TRIAL_MINT_PENDING_KEY, NAMES_TRIAL_PENDING_KEY, NAMES_V3, NAMES_V3_PENDING_KEY,
  NAMES_V4, NAMES_V4_PENDING_KEY
} from './names-trial-contracts.mjs';
import { SITES, httpsOrigin, httpsUrl, siteReady } from './site-config.mjs';
import { knownSenders } from './validator-stats.mjs';
import { T } from './i18n/index.mjs';

// Which chain a page of the real IDGRAM screen works with. The mode is fixed by
// the page itself (the data-mode attribute written in its HTML). It is never
// taken from the URL, browser storage or a server answer, so a read-only page
// cannot be turned into a signing page from outside.
// The published Anchor V4 trial (trial.html on idgram-trial.pages.dev) talks to
// these Cloudflare Workers instead of this PC's server.
export const TRIAL_INDEXER = 'https://idgram-indexer.infiniterade42.workers.dev';
export const TRIAL_VALIDATOR = 'https://idgram-validator.infiniterade42.workers.dev';
// The trial photo server (photos in posts, display names and icons): the same
// Worker this PC's server passes /profiles-api/ on to (profiles/scripts/deploy-trial.mjs).
export const TRIAL_PHOTOS = 'https://idgram-trial-photos.infiniterade42.workers.dev';

export const MODES = Object.freeze({
  // local.html: the local test chain (Anvil). Reads and writes.
  local: Object.freeze({
    id: 'local', chainId: 31337, canWrite: true, profiles: true,
    stateUrl: '/api/v1/local/state', stateMode: 'LOCAL_ONLY', syncUrl: null,
    accountLabel: T('NFTアカウント'), ownLabel: 'IIDP MOCK', kindLabel: 'IIDP MOCK', nameKind: 'CAW NAME',
    chainWord: T('テスト用チェーン')
  }),
  // mainnet.html: Infinite Drive, through the trial Indexer on this PC. Reads only.
  'mainnet-read': Object.freeze({
    id: 'mainnet-read', chainId: 421018, canWrite: false, profiles: false,
    stateUrl: '/api/idgram-state', stateMode: 'MAINNET_READ_ONLY', syncUrl: '/api/sync',
    accountLabel: 'CAWID', ownLabel: 'CAWID', kindLabel: '42 Chain', nameKind: 'CAWID'
  }),
  // mainnet-names.html: Infinite Drive, the names trial (CAW NAME TEST and its
  // own trial anchor), through its own Indexer database on this PC. Reads and
  // writes: every event goes through trial-writer.mjs (checked against the
  // chain, signed and sent by the owner in their own wallet), and minting a
  // name through names-mint.mjs. Photos when this PC's server reaches a photo
  // server (media 'check'). No profile editing yet.
  'names-trial': Object.freeze({
    id: 'names-trial', chainId: 421018, canWrite: true, mainnet: true, profiles: 'check', media: 'check',
    contracts: NAMES_TRIAL, pendingKey: NAMES_TRIAL_PENDING_KEY, mintPendingKey: NAMES_TRIAL_MINT_PENDING_KEY,
    stateUrl: '/api/names-trial/idgram-state', stateMode: 'MAINNET_READ_ONLY', syncUrl: '/api/names-trial/sync',
    chainUrl: '/api/names-trial/chain',
    accountLabel: 'CAW NAME TEST', ownLabel: 'CAW NAME TEST', kindLabel: 'CAW NAME TEST', nameKind: 'CAW NAME TEST',
    chainWord: T('42 Chain の本番チェーン')
  }),
  // mainnet-names-v3.html: the same names on Anchor V3 (validator mode). The
  // owner only signs; the event is handed to the validator (validatorUrl,
  // passed on by this PC's server), which sends it with others and pays the
  // gas. 「自分で送る」 sends it from the owner's wallet instead.
  'names-v3': Object.freeze({
    id: 'names-v3', chainId: 421018, canWrite: true, mainnet: true, profiles: 'check', media: 'check',
    contracts: NAMES_V3, pendingKey: NAMES_V3_PENDING_KEY, mintPendingKey: NAMES_TRIAL_MINT_PENDING_KEY,
    stateUrl: '/api/names-v3/idgram-state', stateMode: 'MAINNET_READ_ONLY', syncUrl: '/api/names-v3/sync',
    chainUrl: '/api/names-v3/chain', validatorUrl: '/validator-api',
    accountLabel: 'CAW NAME TEST', ownLabel: 'CAW NAME TEST', kindLabel: 'CAW NAME TEST', nameKind: 'CAW NAME TEST',
    chainWord: T('42 Chain の本番チェーン')
  }),
  // mainnet-names-v4.html: Anchor V4, the validator mode with caw.is payments.
  // Each event pays the caw.is cost and a tip from testCAW deposited in the
  // name (the CAW Deposit on the screen); its own validator and Indexer database.
  'names-v4': Object.freeze({
    id: 'names-v4', chainId: 421018, canWrite: true, mainnet: true, profiles: 'check', media: 'check',
    contracts: NAMES_V4, pendingKey: NAMES_V4_PENDING_KEY, mintPendingKey: NAMES_TRIAL_MINT_PENDING_KEY,
    stateUrl: '/api/names-v4/idgram-state', stateMode: 'MAINNET_READ_ONLY', syncUrl: '/api/names-v4/sync',
    chainUrl: '/api/names-v4/chain', validatorUrl: '/validator-v4-api',
    accountLabel: 'CAW NAME TEST', ownLabel: 'CAW NAME TEST', kindLabel: 'CAW NAME TEST', nameKind: 'CAW NAME TEST',
    chainWord: T('42 Chain の本番チェーン')
  }),
  // trial.html (published at idgram-trial.pages.dev): the same Anchor V4 screen,
  // with the Indexer, the validator and the photo server on Cloudflare Workers
  // (they let this page's origin hand over events, ask for syncs, store photos
  // and save signed profiles). Photos and profiles when the photo server answers.
  'names-v4-public': Object.freeze({
    id: 'names-v4-public', chainId: 421018, canWrite: true, mainnet: true, profiles: 'check', media: 'check',
    profileService: TRIAL_PHOTOS,
    contracts: NAMES_V4, pendingKey: NAMES_V4_PENDING_KEY, mintPendingKey: NAMES_TRIAL_MINT_PENDING_KEY,
    stateUrl: TRIAL_INDEXER + '/api/names-v4/idgram-state', stateMode: 'MAINNET_READ_ONLY',
    syncUrl: TRIAL_INDEXER + '/api/names-v4/sync', chainUrl: TRIAL_INDEXER + '/api/names-v4/chain',
    validatorUrl: TRIAL_VALIDATOR,
    accountLabel: 'CAW NAME TEST', ownLabel: 'CAW NAME TEST', kindLabel: 'CAW NAME TEST', nameKind: 'CAW NAME TEST',
    chainWord: T('42 Chain の本番チェーン')
  })
});

/**
 * The 42GRAM CAW Social sites (site-config.mjs): production (real CAW) and its
 * rehearsal (testCAW). The same screen as names-v4-public, on CawNamesV2 and
 * Anchor V4 Bound, with the site's own Indexer, validator and photo server.
 * Null until the site is ready: production-entry.mjs then shows that it is not
 * ready and loads nothing else.
 */
export function siteMode(site) {
  if (!siteReady(site)) return null;
  const practice = site.contracts.practiceToken !== false;
  return Object.freeze({
    id: site.id, chainId: Number(site.contracts.chainId), canWrite: true, mainnet: true, site: site.id,
    // The chain's fixed settings (chains.mjs): the wallet switch, explorer links.
    chain: site.chain,
    // false: nobody uploads pictures on this site (the testnet); icons are NFTs or the CAW NAME's.
    uploads: site.uploads !== false,
    // testCAW with claim() once a day (the testnet's TestCAWFaucet): 「testCAW をもらう」.
    faucet: site.contracts.faucetToken === true,
    // 42gAvatarMaker's address (an https origin only), for the link under the icon choices; null: no link.
    avatarMaker: httpsOrigin(site.avatarMaker) ? site.avatarMaker : null,
    // 不具合を報告: the site's report form (an https address only); null: no link.
    reportForm: httpsUrl(site.reportForm),
    profiles: 'check', media: 'check', profileService: site.photos,
    // The site's photo server asks the site's Indexer Worker (GET /v1/media/...)
    // before it removes a deleted post's photo, so the page asks it to (audit 14).
    releasePhotos: true,
    contracts: site.contracts, pendingKey: site.pendingKey, mintPendingKey: site.mintPendingKey,
    stateUrl: site.indexer + '/api/names-v4/idgram-state', stateMode: 'MAINNET_READ_ONLY',
    // One page's part of the snapshot, 30 at a time (page-view.mjs; idgram-state when the Indexer has no view).
    viewUrl: site.indexer + '/api/names-v4/idgram-view',
    syncUrl: site.indexer + '/api/names-v4/sync', chainUrl: site.indexer + '/api/names-v4/chain',
    validatorUrl: site.validator,
    // The site's own sender first, then the other known ones (設定 → 送り役).
    knownValidators: knownSenders(site.validator, site.validators || []),
    accountLabel: 'CAW NAME', ownLabel: 'CAW NAME', kindLabel: 'CAW NAME', nameKind: 'CAW NAME',
    chainWord: site.chain?.testnet ? '42 Chain Testnet' : practice ? T('42 Chain（通し稽古）') : '42 Chain'
  });
}

export function modeOf(value) {
  if (value === 'production' || value === 'rehearsal' || value === 'testnet') {
    const mode = siteMode(SITES[value]);
    if (!mode) throw new Error('SITE_NOT_READY');
    return mode;
  }
  return ['mainnet-read', 'names-trial', 'names-v3', 'names-v4', 'names-v4-public'].includes(value) ? MODES[value] : MODES.local;
}

/** True when a state answer is the one this page's mode expects. */
export function stateMatches(mode, info) {
  return Boolean(info) && info.mode === mode.stateMode && info.profile?.chainId === mode.chainId &&
    Boolean(info.snapshot) && Array.isArray(info.snapshot.posts) && Array.isArray(info.snapshot.anchors) &&
    Array.isArray(info.snapshot.transfers) &&
    (mode.id === 'local' || String(info.snapshot.chainId) === String(mode.chainId));
}

/** Token IDs of every account NFT the snapshot has seen, smallest first. */
export function viewerTokens(transfers) {
  const ids = new Set();
  for (const transfer of transfers || []) {
    const id = String(transfer?.accountRef || '').split(':').at(-1);
    if (/^\d{1,78}$/.test(id)) ids.add(BigInt(id).toString());
  }
  return [...ids].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
}

/** The account a read-only page shows as "you": the remembered one, else the first. */
export function pickViewer(saved, tokens) {
  if (typeof saved === 'string' && tokens.includes(saved)) return saved;
  return tokens.length ? tokens[0] : null;
}

/**
 * Ask the Indexer on this PC to read the chain up to its newest block, a step
 * at a time. Read-only requests; nothing is signed or sent to the chain.
 * Returns 'ready', 'behind' (still catching up after `steps`) or 'failed'.
 */
// One catch-up step that has not answered within this time counts as failed,
// so the screen never waits forever (for example while the server restarts).
export const SYNC_STEP_TIMEOUT_MS = 120000;
export async function syncToHead(url, { fetcher = fetch, steps = 8, timeoutMs = SYNC_STEP_TIMEOUT_MS } = {}) {
  for (let step = 0; step < steps; step++) {
    let response, body = null;
    try {
      response = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs) });
      body = await response.json();
    } catch { return 'failed'; }
    if (response.ok && body?.status === 'READY') return 'ready';
    if (response.status !== 503 || body?.status !== 'SYNCING') return 'failed';
  }
  return 'behind';
}
