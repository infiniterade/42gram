// SPDX-License-Identifier: AGPL-3.0-or-later
// Where each published 42GRAM CAW Social site runs: its address, its
// contracts, and its three Workers (Indexer, validator, photo server).
// Every value the owner has not placed or deployed yet is null; the site's
// page then says it is not ready and loads nothing else (production-entry.mjs).
//
// After placing the contracts (docs/PRODUCTION_PLACEMENT.md) and deploying the
// Workers, write their addresses here (and the contracts in
// production-contracts.mjs), rebuild with `npm run build:production` (or
// build:rehearsal) and deploy the output. The page's Content-Security-Policy is
// made from these values (vite.production.config.mjs).
import { PRODUCTION, PRODUCTION_MINT_PENDING_KEY, PRODUCTION_PENDING_KEY, REHEARSAL, REHEARSAL_MINT_PENDING_KEY,
  REHEARSAL_PENDING_KEY, TESTNET, TESTNET_MINT_PENDING_KEY, TESTNET_PENDING_KEY } from './production-contracts.mjs';
import { CHAINS } from './chains.mjs';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/, HASH = /^0x[0-9a-fA-F]{64}$/;
/** The names contract, the token and the anchor written in with their code hashes (as depositPlaced in caw-deposit.mjs). */
export const contractsWritten = (C) => Boolean(C) && [C.nft, C.token, C.anchor].every((a) => ADDRESS.test(a || '')) &&
  [C.nftCodeHash, C.tokenCodeHash, C.anchorCodeHash].every((h) => HASH.test(h || ''));

export const SITES = Object.freeze({
  // 42GRAM CAW Social: real CAW. Published at https://42g.pages.dev (Pages project 42g;
  // decided 2026-11-22: short, so a 引用 ReCAW link is short). The wallet-less public
  // demo stays at idgram.pages.dev.
  production: Object.freeze({
    id: 'production', host: '42g.pages.dev', contracts: PRODUCTION, chain: CHAINS.mainnet,
    pendingKey: PRODUCTION_PENDING_KEY, mintPendingKey: PRODUCTION_MINT_PENDING_KEY,
    indexer: null, validator: null, photos: null,
    // Other senders (送り役) shown in 設定 to choose with one press, after the site's own
    // ('validator' above). Add one that told us its address: { url: 'https://…' }. Each is
    // checked live (same chain, same Deposit, signature format) before it is used.
    validators: [],
    // 42GRAM BBS: addresses this site had before. A topic's last line is "<host>/bbs/"; one
    // started at an old address stays a topic (docs/BBS.md 「トピックの印」). Add the old
    // host here when `host` changes, e.g. '42g.pages.dev'.
    formerHosts: [],
    // The translation server (translator/, docs/TRANSLATION.md): https://… once one is up.
    // null: posts are translated in the reader's browser only (desktop Chrome's own translation,
    // and Bergamot in any browser when the build had web/bergamot/: npm run bergamot:fetch).
    translator: null,
    // 42gAvatarMaker (https://42avater.pages.dev), linked from the profile's icon choices
    // (「アバターの NFT がまだないときは…」). null until its mainnet contracts are placed and its
    // mint is open, so nobody is sent to a page where they cannot mint yet (2026-12-05, the owner).
    avatarMaker: null
  }),
  // The rehearsal of production with testCAW (通し稽古), at its own address (Pages
  // project idgram-rehearsal): wallets are not connected on the trial's address
  // until MetaMask's warning about it is cleared.
  rehearsal: Object.freeze({
    id: 'rehearsal', host: 'idgram-rehearsal.pages.dev', contracts: REHEARSAL, chain: CHAINS.mainnet,
    pendingKey: REHEARSAL_PENDING_KEY, mintPendingKey: REHEARSAL_MINT_PENDING_KEY,
    // The rehearsal's own Workers (wrangler.rehearsal.toml in indexer/worker, validator, profiles).
    indexer: 'https://idgram-indexer-rehearsal.infiniterade42.workers.dev',
    validator: 'https://idgram-validator-rehearsal.infiniterade42.workers.dev',
    photos: 'https://idgram-rehearsal-photos.infiniterade42.workers.dev',
    validators: [],
    formerHosts: [],
    translator: null
  }),
  // The public test on the 42 Chain Testnet (docs/TESTNET.md, Pages project 42g-testnet):
  // anyone can try everything for free. testCAW comes from 「testCAW をもらう」 (TestCAWFaucet),
  // gas (TEST42) from the testnet's faucet. Nobody can upload pictures here (uploads: false;
  // its photo server refuses them too): icons are NFTs (42gAvatarMaker) or the CAW NAME's.
  testnet: Object.freeze({
    id: 'testnet', host: '42g-testnet.pages.dev', contracts: TESTNET, chain: CHAINS.testnet,
    pendingKey: TESTNET_PENDING_KEY, mintPendingKey: TESTNET_MINT_PENDING_KEY,
    // The testnet's own Workers (wrangler.testnet.toml in indexer/worker, validator, profiles).
    indexer: 'https://idgram-indexer-testnet.infiniterade42.workers.dev',
    validator: 'https://idgram-validator-testnet.infiniterade42.workers.dev',
    photos: 'https://idgram-testnet-photos.infiniterade42.workers.dev',
    validators: [],
    formerHosts: [],
    translator: null,
    uploads: false,
    // The avatar maker on the testnet (42avater: its testnet build), linked from the notice
    // and from the profile's icon choices.
    avatarMaker: 'https://42avater-testnet.pages.dev',
    // Where testers report a bug or something confusing (2026-12-07, the owner: one place, one
    // format, instead of messages one by one): a Google Form whose answers go to the owner's sheet.
    // Linked from 42GRAM's menu and 設定, and 42Channel's footer. Other sites: none (no link).
    reportForm: 'https://docs.google.com/forms/d/e/1FAIpQLSe7JrC9M7hobbibNu6I_i6oYHg04DTUgWDlF6b4nMdL3W0fOA/viewform'
  })
});

export const httpsOrigin = (value) => {
  try { const url = new URL(value); return url.protocol === 'https:' && url.origin === value; } catch { return false; }
};
/** An https address (a page, not only an origin), as it is; null otherwise. */
export const httpsUrl = (value) => {
  try { return new URL(value).protocol === 'https:' ? String(value) : null; } catch { return null; }
};
/** What is still missing before the site can open (empty when ready). */
export function siteMissing(site) {
  const missing = [];
  if (!contractsWritten(site.contracts)) missing.push('contracts');
  for (const key of ['indexer', 'validator', 'photos']) if (!httpsOrigin(site[key])) missing.push(key);
  return missing;
}
export const siteReady = (site) => siteMissing(site).length === 0;
/**
 * Our own sites' host names (post-links.mjs): every site's 42GRAM and 42Channel (now and before) and its
 * 42gAvatarMaker. Addresses on these open without asking; any other site asks first (2026-12-09).
 */
export function ownSiteHosts() {
  const out = new Set();
  for (const site of Object.values(SITES)) {
    for (const value of [site.host, ...(Array.isArray(site.formerHosts) ? site.formerHosts : []), site.avatarMaker]) {
      const text = String(value ?? '').trim();
      if (!text) continue;
      try { out.add(new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text).hostname.toLowerCase()); } catch { /* not an address */ }
    }
  }
  return [...out];
}
