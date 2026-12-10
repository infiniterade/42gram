// SPDX-License-Identifier: AGPL-3.0-or-later
// The public test on the 42 Chain Testnet (docs/TESTNET.md): the chain's fixed
// settings, the testnet site, its testCAW that anyone can claim, and the
// placement pages built for it from the production ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { getAddress, keccak256, zeroPadValue } from 'ethers';
import { CHAINS, chainById, walletChainParams } from '../src/chains.mjs';
import { selectInfiniteDrive } from '../src/trial-wallet-network.mjs';
import { SITES, siteMissing } from '../src/site-config.mjs';
import { siteMode } from '../src/view-mode.mjs';
import { PRODUCTION, REHEARSAL, TESTNET } from '../src/production-contracts.mjs';
import { NAMES_TRIAL } from '../src/names-trial-contracts.mjs';
import { PRODUCTION_PLACEMENT } from '../src/names-production-contracts.mjs';
import { testnetPlacement, testnetValues } from '../src/names-testnet-contracts.mjs';
import { buildTestnetPlacement, buildTestnetToken } from '../scripts/build-place-testnet.mjs';
import { CHAIN, chainVerdict, errorWords, expectedRuntime, nextCommand, parseTokenRecord, placedVerdict, tokenRecord, tokenStoreKey } from '../src/testnet-token-core.mjs';
import { chainLabel } from '../src/handles.mjs';
import { TESTNET_CHAIN, TRIAL_CHAIN } from '../src/mainnet-trial-signature.mjs';
import { waitText } from '../src/caw-deposit.mjs';
import { mintConfirmText, mintNotice } from '../src/mint-words.mjs';
import { formatCaw, priceOfLength } from '../src/caw-names.mjs';
import en from '../src/i18n/en.mjs';

const OWNER = getAddress('0x' + 'ab'.repeat(20));
const TOKEN = getAddress('0x' + 'cd'.repeat(20));
const HASH = '0x' + 'ef'.repeat(32);
const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const artifact = JSON.parse(read('web/src/testnet-token-artifact.json'));

test('the two chains: fixed settings, the testnet apart from mainnet', () => {
  assert.equal(CHAINS.mainnet.id, 421018n);
  assert.equal(CHAINS.mainnet.genesis, NAMES_TRIAL.genesis);
  assert.equal(CHAINS.testnet.id, 421018001n);
  assert.equal(CHAINS.testnet.genesis, '0x07b7115eb5ae861e5b5d2a82a9c71cb942468efe9ab85662b55b13836247ffcf');
  assert.equal(CHAINS.testnet.rpc, 'https://evm-rpc-testnet.infinitedrive.xyz');
  assert.equal(CHAINS.testnet.explorer, 'https://testnet-scan.infinitedrive.xyz');
  assert.equal(CHAINS.testnet.currency.symbol, 'TEST42');
  assert.ok(CHAINS.testnet.testnet && !CHAINS.mainnet.testnet);
  assert.deepEqual(walletChainParams(CHAINS.testnet), {
    chainId: '0x19183991', chainName: '42 Chain Testnet', rpcUrls: ['https://evm-rpc-testnet.infinitedrive.xyz'],
    nativeCurrency: { name: 'TEST42', symbol: 'TEST42', decimals: 18 }, blockExplorerUrls: ['https://testnet-scan.infinitedrive.xyz']
  });
  assert.equal(walletChainParams(CHAINS.mainnet).chainId, '0x66c9a');
  assert.equal(chainById('421018001'), CHAINS.testnet);
  assert.equal(chainById(421018), CHAINS.mainnet);
  assert.equal(chainById(1), null);
  assert.equal(chainById('not a number'), null);
  assert.ok(Object.isFrozen(CHAINS.testnet) && Object.isFrozen(CHAINS.testnet.currency));
  // Events are signed for the testnet; handles there read @name@42Testnet.
  assert.equal(TESTNET_CHAIN, 421018001n);
  assert.equal(TRIAL_CHAIN, 421018n);
  assert.match(read('web/src/mainnet-trial-signature.mjs'), /\[TRIAL_CHAIN,TESTNET_CHAIN,31337n\]\.includes/);
  assert.equal(chainLabel(421018001), '42Testnet');
});

test('the wallet switch adds the testnet with its own settings, and checks it is selected', async () => {
  const calls = [];
  let chain = '0x66c9a';
  const wallet = {
    async request({ method, params }) {
      calls.push(method);
      if (method === 'wallet_switchEthereumChain') throw Object.assign(new Error('Unrecognized chain ID'), { code: 4902 });
      if (method === 'wallet_addEthereumChain') { assert.deepEqual(params, [walletChainParams(CHAINS.testnet)]); chain = params[0].chainId; return null; }
      if (method === 'eth_chainId') return chain;
      throw new Error('unexpected ' + method);
    }
  };
  assert.deepEqual(await selectInfiniteDrive(wallet, { add: true, chain: CHAINS.testnet }), { added: true });
  assert.deepEqual(calls, ['wallet_switchEthereumChain', 'wallet_addEthereumChain', 'eth_chainId']);
  // A wallet that stays on mainnet is not taken for the testnet.
  const stuck = { request: async ({ method }) => (method === 'eth_chainId' ? '0x66c9a' : null) };
  await assert.rejects(selectInfiniteDrive(stuck, { chain: CHAINS.testnet }), /42 Chain Testnet/);
  // Without a chain it is 42 Chain, as before.
  const main = { request: async ({ method }) => (method === 'eth_chainId' ? '0x66c9a' : null) };
  assert.deepEqual(await selectInfiniteDrive(main), { added: false });
});

test('the testnet site: its own address, chain, keys and Workers; no uploads; not ready until its contracts are written in', () => {
  const site = SITES.testnet;
  assert.equal(site.host, '42g-testnet.pages.dev');
  assert.equal(site.chain, CHAINS.testnet);
  assert.equal(site.contracts, TESTNET);
  assert.equal(site.uploads, false);
  assert.equal(TESTNET.chainId, CHAINS.testnet.id);
  assert.equal(TESTNET.genesis, CHAINS.testnet.genesis);
  assert.equal(TESTNET.practiceToken, true);
  assert.equal(TESTNET.faucetToken, true);
  assert.equal(TESTNET.anchorFormat, PRODUCTION.anchorFormat, 'the same anchor as production');
  assert.equal(TESTNET.namesVersion, PRODUCTION.namesVersion);
  for (const other of [SITES.production, SITES.rehearsal]) {
    assert.notEqual(site.pendingKey, other.pendingKey);
    assert.notEqual(site.mintPendingKey, other.mintPendingKey);
    for (const key of ['indexer', 'validator', 'photos']) assert.notEqual(site[key], other[key], key);
  }
  for (const key of ['indexer', 'validator', 'photos']) assert.match(site[key], /^https:\/\/idgram-[a-z-]*testnet[a-z-]*\.infiniterade42\.workers\.dev$/, key);
  // Before the contracts are written in, the page says it is not ready; after, it runs.
  const placed = Boolean(TESTNET.token && TESTNET.nft && TESTNET.anchor);
  assert.deepEqual(siteMissing(site), placed ? [] : ['contracts']);
  assert.equal(siteMode(site) === null, !placed);
  assert.deepEqual(siteMissing({ ...site, contracts: { ...TESTNET, anchor: null } }), ['contracts']);
  // Production and the rehearsal stay on 42 Chain.
  assert.equal(SITES.production.chain, CHAINS.mainnet);
  assert.equal(SITES.rehearsal.chain, CHAINS.mainnet);
  assert.equal(REHEARSAL.chainId, 421018n);
});

test('once placed, the testnet page runs on the testnet chain, without uploads, with 「testCAW をもらう」', () => {
  const ready = { ...SITES.testnet, contracts: { ...TESTNET, token: TOKEN, tokenCodeHash: HASH, nft: '0x' + '11'.repeat(20), nftCodeHash: '0x' + '22'.repeat(32),
    anchor: '0x' + '33'.repeat(20), anchorCodeHash: '0x' + '44'.repeat(32) } };
  assert.deepEqual(siteMissing(ready), []);
  const mode = siteMode(ready);
  assert.equal(mode.chainId, 421018001);
  assert.equal(mode.chain, CHAINS.testnet);
  assert.equal(mode.uploads, false);
  assert.equal(mode.faucet, true);
  assert.equal(mode.chainWord, '42 Chain Testnet');
  assert.equal(mode.avatarMaker, 'https://42avater-testnet.pages.dev');
  // 不具合を報告 (2026-12-07): the testnet's report form; an address that is not https gives no link.
  assert.match(mode.reportForm, /^https:\/\/docs\.google\.com\/forms\/d\/e\/[\w-]+\/viewform$/);
  assert.equal(siteMode({ ...ready, reportForm: 'http://example.com/form' }).reportForm, null);
  assert.equal(siteMode({ ...ready, reportForm: 'javascript:alert(1)' }).reportForm, null);
  assert.equal(SITES.production.reportForm, undefined);
  assert.equal(SITES.rehearsal.reportForm, undefined);
  // Production and the rehearsal keep uploads and have no claim button.
  const rehearsal = siteMode({ ...SITES.rehearsal, contracts: { ...REHEARSAL, nft: '0x' + '11'.repeat(20), nftCodeHash: '0x' + '22'.repeat(32),
    anchor: '0x' + '33'.repeat(20), anchorCodeHash: '0x' + '44'.repeat(32) } });
  assert.equal(rehearsal.uploads, true);
  assert.equal(rehearsal.faucet, false);
  assert.equal(rehearsal.chain, CHAINS.mainnet);
  // 42gAvatarMaker is linked only where its mint is open: the testnet now; production and the
  // rehearsal once their avatar contracts are placed (2026-12-05). Only an https origin is taken.
  assert.equal(rehearsal.avatarMaker, null);
  assert.equal(SITES.production.avatarMaker, null);
  assert.equal(siteMode({ ...ready, avatarMaker: 'javascript:alert(1)' }).avatarMaker, null);
  assert.equal(siteMode({ ...ready, avatarMaker: 'http://42avater-testnet.pages.dev' }).avatarMaker, null);
  // The page wires it: its own chain in the switch, no uploads, the claim button.
  const main = read('web/src/main.mjs');
  assert.match(main, /const uploadsOn = \(\) => photosReady && MODE\.uploads !== false;/);
  assert.match(main, /const photosOn = \(\) => uploadsOn\(\);/);
  assert.match(main, /\$\('avatar-upload'\)\.disabled = !uploadsOn\(\);/);
  assert.match(main, /selectInfiniteDrive\(window\.ethereum, \{ add: true, \.\.\.CHAIN_CHOICE \}\)/);
  assert.equal((main.match(/selectInfiniteDrive\(window\.ethereum, \{ add: true \}\)/g) || []).length, 0, 'every switch passes the site\'s chain');
  assert.match(main, /if \(MODE\.faucet\) \$\('testcaw-claim-btn'\)\?\.addEventListener\('click', claimClick\);/);
  // 「はじめに」 on the home (2026-12-09, testers: where are TEST42 and testCAW?): the faucet link and the same claim,
  // connecting a wallet first; only on the testnet (production and the rehearsal put nothing there).
  assert.match(main, /if \(MODE\.faucet\) \$\('testnet-start-claim'\)\?\.addEventListener\('click', startClaimClick\);/);
  const startClaim = main.slice(main.indexOf('async function startClaimClick'), main.indexOf('function accountKey()'));
  assert.match(startClaim, /if \(!state\.wallet\) \{\n    await connectClick\(event\);\n    if \(!state\.wallet\) return;\n  \}\n  await claimClick\(\);/);
  const siteConfig = read('web/vite.production.config.mjs');
  assert.match(read('web/production.html'), /<\/details>\n        <!--SITE_START-->\n/);
  assert.match(siteConfig, /html = replaceOnce\(html, '<!--SITE_START-->', TESTNET_START\(site\)\);/);
  assert.equal((siteConfig.match(/html = replaceOnce\(html, '<!--SITE_START-->', ''\);/g) || []).length, 2, 'production and the rehearsal: nothing');
  const startHtml = siteConfig.slice(siteConfig.indexOf('const TESTNET_START'), siteConfig.indexOf('const TESTNET_SHORT'));
  assert.match(startHtml, /href="' \+ site\.chain\.faucet \+ '" target="_blank" rel="noreferrer">① TEST42 をもらう ↗<\/a>/);
  assert.match(startHtml, /<button type="button" class="outline-chip testnet-start-chip" id="testnet-start-claim">② testCAW をもらう<\/button>/);
  assert.match(main, /const NFT_EXPLORER = MODE\.chain\?\.explorer \|\|/);
  // The maker link sits under the icon choices, only with MODE.avatarMaker, opening in a new tab.
  const maker = main.slice(main.indexOf('if (MODE.avatarMaker && $(\'nft-box\'))'), main.indexOf("$('nft-box').after(note);"));
  assert.ok(maker.length > 0);
  assert.match(maker, /link\.rel = 'noreferrer';/);
  assert.match(maker, /T\('アバターの NFT がまだないときは、'\), link,/);
  // The menu (2026-12-05): プロフィール, CAW NAME 切替, 「CAW NAME をミント」, then 「アバターを作る ↗」 (hidden in
  // the page, shown only with MODE.avatarMaker, a new tab), then 設定. Neither new one is in the phones' tab bar.
  const page = read('web/production.html');
  assert.match(page, /<a class="rail-link rail-link-pc write-only" data-nav="mint" href="#\/mint"><span class="label">CAW NAME をミント<\/span><\/a>/);
  assert.match(page, /<a class="rail-link rail-link-pc" data-nav="maker" id="nav-maker" target="_blank" rel="noreferrer" hidden><span class="label">アバターを作る<span class="nav-ext" aria-hidden="true"> ↗<\/span><\/span><\/a>/);
  const at = (nav) => page.indexOf('data-nav="' + nav + '"');
  assert.ok(at('account') < at('login') && at('login') < at('mint') && at('mint') < at('maker') && at('maker') < at('settings'));
  assert.match(read('web/src/shell.mjs'), /mint: 'addUser'/);
  assert.match(main, /if \(MODE\.avatarMaker && \$\('nav-maker'\)\) \{\n  \$\('nav-maker'\)\.href = makerUrl\(\);\n  \$\('nav-maker'\)\.hidden = false;/);
  assert.match(read('web/src/shell.mjs'), /maker: 'avatar'/);
  assert.match(read('web/src/icons.mjs'), /\n  avatar: \[/);
  const css = read('web/src/public.css');
  const phones = css.slice(css.indexOf('@media (max-width: 760px)'));
  assert.match(phones, /\.rail-link-pc \{ display: none; \}/);
  // The maker opens in this page's language (2026-12-05): every link to it carries ?lang=.
  assert.match(main, /const makerUrl = \(\) => MODE\.avatarMaker \+ '\/\?lang=' \+ encodeURIComponent\(language\(\)\);/);
  assert.match(main, /\$\('nav-maker'\)\.href = makerUrl\(\);/);
  assert.match(main, /link\.href = makerUrl\(\);/);
  assert.match(main, /querySelectorAll\('a\[href="' \+ MODE\.avatarMaker \+ '\/"\]'\)\) a\.href = makerUrl\(\);/);
  // Ten menu items fit a short PC screen: tighter there, and 「投稿」 sticks to the rail's bottom when it scrolls.
  const pcs = css.slice(css.indexOf('@media (min-width: 761px) {'));
  assert.match(pcs, /\.rail \{ overflow-y: auto; scrollbar-width: thin; \}\n  \.rail-post \{ position: sticky; bottom: 0; z-index: 1; \}/);
  assert.match(css, /@media \(min-width: 761px\) and \(max-height: 1000px\) \{\n  \.rail \{ padding-top: 24px; \}/);
  const board = read('web/src/bbs-chain.mjs');
  assert.match(board, /addImage: MODE\.profileService && MODE\.uploads !== false \?/);
  assert.match(board, /selectInfiniteDrive\(win\.ethereum, \{ add: true, \.\.\.\(MODE\.chain \? \{ chain: MODE\.chain \} : \{\}\) \}\)/);
});

test('「testCAW をもらう」: once a day through TestCAWFaucet, checked like a Deposit, the wait told in words', () => {
  const box = read('web/src/caw-deposit.mjs');
  const claim = box.slice(box.indexOf('async function claim('), box.indexOf('return { placed, bound'));
  assert.match(claim, /check\(C\.faucetToken === true,/);
  assert.match(claim, /await ready\(\);/, 'the chain, account and both contracts\' code are checked first');
  assert.match(claim, /check\(wait <= 0, T\('testCAW は 1 日 1 回です。あと \{wait\} でもらえます。'/);
  assert.match(claim, /encodeFunctionData\('claim', \[\]\)/);
  assert.equal(waitText(30), '1 分');
  assert.equal(waitText(3600), '1 時間 0 分');
  assert.equal(waitText(3 * 3600 + 5 * 60), '3 時間 5 分');
  assert.equal(waitText(0), '1 分');
  // The contract: 10,000,000 a claim, once a day, no owner functions.
  const sol = read('src/trial/TestCAWFaucet.sol');
  assert.match(sol, /uint256 public constant CLAIM_AMOUNT = 10_000_000 ether;/);
  assert.match(sol, /uint256 public constant CLAIM_INTERVAL = 1 days;/);
  assert.doesNotMatch(sol, /onlyOwner|Ownable|selfdestruct|delegatecall/);
});

test('the testnet notice and words have English, and the build puts them on the testnet page only', () => {
  const config = read('web/vite.production.config.mjs');
  assert.match(config, /if \(SITE === 'testnet'\) \{/);
  assert.match(config, /replaceOnce\(html, '42 Chain（421018）・CAW NAME<\/p>', '42 Chain Testnet（421018001）・CAW NAME<\/p>'\)/);
  assert.equal(en['42 Chain Testnet（421018001）・CAW NAME'], '42 Chain Testnet (421018001) · CAW NAME');
  assert.match(config, /const SITE = mode === 'rehearsal' \|\| mode === 'testnet' \? mode : 'production';/);
  for (const key of ['テストネット（価値なし）', '手数料の TEST42 は', 'テストネットの配布所', 'のアバターなどの NFT を使えます。', 'testCAW をもらう',
    '1 日 1 回、10,000,000 testCAW（価値なし）', '42 Chain Testnet に切り替える', 'テストネットの画面は準備中です（コントラクトとサーバーがまだ設定されていません）。',
    'testCAW は 1 日 1 回です。あと {wait} でもらえます。', '{amount} testCAW をもらいました。（取引 {short}）',
    'テストネット（価値なし）の掲示板です。42 Chain Testnet の testCAW を使います。この掲示板では写真を上げられません。']) {
    assert.ok(typeof en[key] === 'string' && en[key].length, key);
  }
  // The notice with its links, in both languages, as i18n draws it (a text node keeps its own spaces):
  // no 「配布所 で」 (until 2026-12-08), and no "faucet , and" or "from42gAvatarMaker ." in English.
  const start = config.indexOf("'<p class=\"testnet-notice\">手数料");
  const source = config.slice(start, config.indexOf("';", config.indexOf('</p>', start)) + 1);
  const html = [...source.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]).join('').replace(/\\n\s*$/, '');
  const nodes = html.split(/<[^>]+>/).filter((node) => node.trim());
  const japanese = /[\u3040-\u30ff\u3400-\u9fff\uff00-\uffef]/;
  const english = nodes.map((node) => {
    const key = node.trim();
    if (!japanese.test(key)) return node;
    assert.ok(typeof en[key] === 'string', key);
    return node.slice(0, node.indexOf(key)) + en[key] + node.slice(node.indexOf(key) + key.length);
  }).join('');
  assert.equal(nodes.join(''), '手数料の TEST42 はテストネットの配布所で、testCAW は「CAW Deposit」の「testCAW をもらう」で、1 日 1 回 10,000,000 もらえます。' +
    'この画面では写真や画像を上げられません。アイコンには、CAW NAME や 42gAvatarMaker のアバターなどの NFT を使えます。');
  assert.equal(english, 'Get TEST42 for gas from the testnet faucet, and testCAW with “Get testCAW” in “CAW Deposit” (10,000,000 once a day). ' +
    "You can't upload photos or pictures here. For your icon, use an NFT such as your CAW NAME or a 42gAvatarMaker avatar.");
  const pkg = JSON.parse(read('web/package.json'));
  assert.match(pkg.scripts['build:testnet'], /--mode testnet .*vite\.bbs\.config\.mjs --mode testnet/);
  assert.match(read('web/vite.bbs.config.mjs'), /testnet: 'dist-testnet\/bbs'/);
});

test('the testnet mint screen and confirmations say 42 Chain Testnet, not the live chain, with the day\'s testCAW and the prices', () => {
  const notice = mintNotice(TESTNET, 'CAW NAME');
  assert.equal(notice.head, 'テストネット');
  assert.match(notice.text, /42 Chain Testnet の CAW NAME に記録されます/);
  assert.doesNotMatch(notice.text, /本番チェーン/);
  // The numbers in the notice are the contract's claim and caw.is's prices.
  assert.match(read('src/trial/TestCAWFaucet.sol'), /CLAIM_AMOUNT = 10_000_000 ether;/);
  for (const [length, words] of [[8, '8 文字以上の CAW NAME は '], [7, '7 文字は '], [6, '6 文字は ']]) {
    assert.ok(notice.text.includes(words + formatCaw(priceOfLength(length, 255))), String(length));
  }
  assert.ok(notice.text.includes('1 日 1 回 10,000,000 もらえます'));
  const confirm = mintConfirmText({ contracts: TESTNET, handle: '@ryoshi', price: 20_000_000n * 10n ** 18n, approve: true });
  assert.match(confirm, /42 Chain Testnet に記録され、手数料（TEST42、価値なし）がかかります。/);
  assert.doesNotMatch(confirm, /本番チェーン/);
  // The other sites keep their words.
  assert.equal(mintNotice(PRODUCTION, 'CAW NAME').head, '本番');
  assert.equal(mintNotice(NAMES_TRIAL, 'CAW NAME TEST').head, '本番チェーン');
  assert.match(mintConfirmText({ contracts: NAMES_TRIAL, handle: '@a', price: 10n ** 18n, approve: false }), /42 Chain の本番チェーンに記録され/);
  // 42GRAM's and 42Channel's confirmations and notes name the testnet on the testnet.
  const main = read('web/src/main.mjs');
  for (const words of ['42 Chain Testnet に記録されます。記録はあとから消せません。', '返信は 42 Chain Testnet に記録されます。', '投稿は 42 Chain Testnet に記録されます。',
    '42 Chain Testnet に記録され、手数料（TEST42、価値なし）がかかります。']) assert.ok(main.includes('TESTNET') && main.includes(words), words);
  assert.match(read('web/src/bbs-chain.mjs'), /MODE\.chain\?\.testnet \? T\('42 Chain Testnet に記録されます。記録はあとから消せません。'\)/);
  // 「持っている CAW」 is read again after 「testCAW をもらう」, a Deposit or Withdraw, and 更新.
  const after = (start, end) => main.slice(main.indexOf(start), main.indexOf(end, main.indexOf(start)));
  assert.match(after('async function claimClick()', 'finally { depositEcho'), /redrawMintView\(\);/);
  assert.match(after('async function depositClick(kind)', 'finally { depositEcho'), /redrawMintView\(\);/);
  assert.match(after('async function refreshClick()', 'setBusy(true'), /redrawMintView\(\);/);
});

test('the testnet Workers: their own names, the testnet chain and site, and no uploads', () => {
  const value = (text, key) => new RegExp('^' + key + ' = "([^"]*)"', 'm').exec(text)?.[1];
  for (const path of ['indexer/worker/wrangler.testnet.toml', 'validator/wrangler.testnet.toml', 'profiles/wrangler.testnet.toml']) {
    const text = read(path);
    assert.match(value(text, 'name'), /testnet/, path);
    assert.deepEqual(value(text, 'ALLOWED_ORIGINS').split(','), ['https://42g-testnet.pages.dev', 'http://127.0.0.1:8798'], path);
    assert.doesNotMatch(text, /evm-rpc\.infinitedrive\.xyz|idgram-rehearsal|42g\.pages\.dev|0xA605586dd4e4b7F0D0E19B8f5A6627D9bb63C587|0xC55e547EC4cd114B43e8DdF4576a66EE39476F1A/, path);
    // The names contract once placed (TESTNET.nft), the placeholder before.
    assert.ok(text.includes(TESTNET.nft || '__TESTNET_CAWNAMESV2_ADDRESS__'), path);
  }
  const indexer = read('indexer/worker/wrangler.testnet.toml');
  assert.match(indexer, /^chainId = 421018001$/m);
  assert.match(indexer, new RegExp('genesisBlockHash = "' + CHAINS.testnet.genesis + '"'));
  assert.equal(value(indexer, 'RPC_URL'), CHAINS.testnet.rpc);
  assert.equal(value(indexer, 'tokenAddress'), TESTNET.token, 'the testCAW written in production-contracts.mjs');
  if (TESTNET.nft) assert.match(indexer, new RegExp('\\{ address = "' + TESTNET.nft + '", deploymentBlock = \\d+, runtimeCodeHash = "' + TESTNET.nftCodeHash + '" \\}'));
  // Before placement wrangler refuses the file (the block is a bare placeholder); after, the anchor's values.
  if (TESTNET.anchor) {
    assert.equal(value(indexer, 'anchorAddress'), TESTNET.anchor);
    assert.equal(value(indexer, 'anchorRuntimeCodeHash'), TESTNET.anchorCodeHash);
    assert.match(indexer, /^anchorDeploymentBlock = \d+$/m);
    assert.equal(value(read('validator/wrangler.testnet.toml'), 'ANCHOR_ADDRESS'), TESTNET.anchor);
  } else assert.match(indexer, /anchorDeploymentBlock = __TESTNET_ANCHOR_BLOCK__/);
  const validator = read('validator/wrangler.testnet.toml');
  assert.equal(value(validator, 'CHAIN_ID'), '421018001');
  assert.equal(value(validator, 'MIN_TIP_42'), value(read('validator/wrangler.production.toml'), 'MIN_TIP_42'), 'the same tip as production');
  assert.equal(value(validator, 'ANCHOR_FORMAT'), 'bound-v3');
  const photos = read('profiles/wrangler.testnet.toml');
  assert.equal(value(photos, 'MEDIA_UPLOADS'), 'off');
  assert.doesNotMatch(photos, /\[\[r2_buckets\]\]/);
  assert.equal(value(photos, 'CHAIN_ID'), '421018001');
  assert.equal(value(photos, 'NFT_EXPLORER_API'), CHAINS.testnet.explorer);
  assert.equal(value(photos, 'INDEXER_URL'), SITES.testnet.indexer);
});

test('testnet placement: the production pages\' constants with the testnet chain, its testCAW and wallet', () => {
  const placement = testnetPlacement({ owner: OWNER.toLowerCase(), token: TOKEN, tokenCodeHash: HASH.toUpperCase().replace('0X', '0x') });
  assert.deepEqual(Object.keys(placement).sort(), [...Object.keys(PRODUCTION_PLACEMENT), 'testnet'].sort());
  assert.equal(placement.chainId, 421018001n);
  assert.equal(placement.genesis, CHAINS.testnet.genesis);
  assert.equal(placement.chain, CHAINS.testnet);
  assert.equal(placement.token, TOKEN);
  assert.equal(placement.tokenCodeHash, HASH);
  assert.equal(placement.launchOwner, OWNER);
  for (const key of ['burnAddress', 'anchorVersion', 'anchorFormat']) assert.equal(placement[key], PRODUCTION_PLACEMENT[key], key);
  assert.ok(Object.isFrozen(placement));
  for (const bad of [{ owner: '', token: TOKEN, tokenCodeHash: HASH }, { owner: OWNER, token: '0x' + '0'.repeat(40), tokenCodeHash: HASH },
    { owner: OWNER, token: '0x000000000000000000000000000000000000dEaD', tokenCodeHash: HASH }, { owner: OWNER, token: TOKEN, tokenCodeHash: '0x12' }]) {
    assert.throws(() => testnetValues(bad), /TESTNET_/);
  }
  // Production's constants keep 42 Chain.
  assert.equal(PRODUCTION_PLACEMENT.chain, CHAINS.mainnet);
});

test('the testnet pages are the production placement code with only the constants replaced', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'place-testnet-')) + '/';
  const values = await buildTestnetPlacement({ owner: OWNER, token: TOKEN, tokenCodeHash: HASH, outDir: dir });
  assert.deepEqual(values, { owner: OWNER, token: TOKEN, tokenCodeHash: HASH });
  await assert.rejects(buildTestnetPlacement({ owner: OWNER, token: TOKEN, tokenCodeHash: 'nope', outDir: dir }), /記録のとおり/);
  for (const [entry, file] of [['names-production-deploy.mjs', 'place-testnet-names.js'], ['names-production-anchor-deploy.mjs', 'place-testnet-anchor.js']]) {
    const production = join(dir, 'production-' + file);
    await build({ entryPoints: [fileURLToPath(new URL('../src/' + entry, import.meta.url))], bundle: true, format: 'esm', outfile: production, logLevel: 'error' });
    const testnet = await readFile(dir + file, 'utf8');
    const block = /\/\/ src\/names-testnet-contracts\.mjs\n[\s\S]*?\n\/\/ testnet:testnet-placement\nvar (PRODUCTION_PLACEMENT\d+) = testnetPlacement\((\{[^\n]*\})\);\n\n/.exec(testnet);
    assert.ok(block, file + ': the testnet constants are there');
    assert.deepEqual(JSON.parse(block[2]), { owner: OWNER, token: TOKEN, tokenCodeHash: HASH });
    const rest = testnet.replace(block[0], '').split(block[1]).join('PRODUCTION_PLACEMENT');
    assert.equal(rest, await readFile(production, 'utf8'), file + ': nothing else differs from the production page');
  }
  const ids = (html) => [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  for (const [production, page, script] of [['place-names.html', 'place-testnet-names.html', '/place-testnet-names.js'],
    ['place-anchor.html', 'place-testnet-anchor.html', '/place-testnet-anchor.js']]) {
    const html = await readFile(dir + page, 'utf8');
    assert.deepEqual(ids(html), ids(read('indexer/real-post-trial/' + production)), page + ': the same elements');
    assert.match(html, /テストネットの画面です（本番ではありません）/);
    assert.match(html, new RegExp(OWNER));
    assert.match(html, new RegExp(TOKEN));
    assert.match(html, />42 Chain Testnet に切り替える</);
    assert.match(html, new RegExp('src="' + script + '"'));
    assert.doesNotMatch(html, /本物の CAW|本番チェーン|src="\/place-(names|anchor)\.js"/);
  }
});

test('testCAW placement page: the runtime the chain must hold, the chain checks and the record', async () => {
  assert.equal(artifact.token.contract, 'TestCAWFaucet');
  // Its only immutable (the minter), read at each place the code uses it.
  assert.ok(artifact.token.immutables.length >= 1);
  assert.ok(artifact.token.immutables.every((x) => x.name === 'minter' && x.length === 32));
  const runtime = expectedRuntime(OWNER, artifact.token);
  const word = zeroPadValue(OWNER, 32).slice(2).toLowerCase();
  for (const { start } of artifact.token.immutables) assert.equal(runtime.slice(2 + start * 2, 2 + start * 2 + 64), word);
  const { start } = artifact.token.immutables[0];
  assert.equal(runtime.length, artifact.token.runtime.length);
  assert.notEqual(runtime, expectedRuntime(TOKEN, artifact.token), 'another minter, another code');
  assert.throws(() => expectedRuntime(OWNER, { ...artifact.token, immutables: [{ start, length: 32, name: 'other' }] }), /ARTIFACT_INVALID/);
  assert.equal(chainVerdict({ chainId: '0x19183991', genesis: CHAINS.testnet.genesis }), null);
  assert.match(chainVerdict({ chainId: '0x66c9a', genesis: CHAINS.mainnet.genesis }), /42 Chain Testnet/);
  assert.match(chainVerdict({ chainId: '0x19183991', genesis: CHAINS.mainnet.genesis }), /一致しません/);
  const ok = { code: runtime, minter: OWNER, name: 'testCAW (no value)', symbol: 'tCAW', decimals: 18n, account: OWNER, token: artifact.token };
  assert.equal(placedVerdict(ok), keccak256(runtime));
  assert.throws(() => placedVerdict({ ...ok, code: artifact.token.runtime }), /ビルドと一致しません/);
  assert.throws(() => placedVerdict({ ...ok, minter: TOKEN }), /一致しません|minter/);
  assert.throws(() => placedVerdict({ ...ok, symbol: 'CAW' }), /一致しません/);
  const record = tokenRecord({ token: TOKEN.toLowerCase(), codeHash: keccak256(runtime), block: 4933300, transaction: '0x' + '12'.repeat(32), minter: OWNER });
  assert.equal(record.chainId, 421018001);
  assert.equal(record.token, TOKEN);
  assert.deepEqual(parseTokenRecord(JSON.stringify(record)), record);
  assert.equal(parseTokenRecord(JSON.stringify({ ...record, chainId: 421018 })), null);
  assert.equal(parseTokenRecord('not json'), null);
  assert.equal(nextCommand(record), 'npm run build:place-testnet -- ' + OWNER + ' ' + TOKEN + ' ' + keccak256(runtime));
  assert.equal(tokenStoreKey(OWNER), 'testnet-token:v1:421018001:' + OWNER.toLowerCase());
  assert.equal(CHAIN, CHAINS.testnet);
  // ethers' "could not coalesce error" hides the wallet's words: the page shows those.
  assert.equal(errorWords({ shortMessage: 'could not coalesce error', error: { code: -32603, message: 'insufficient funds for gas * price + value' } }),
    'insufficient funds for gas * price + value');
  assert.equal(errorWords({ shortMessage: 'could not coalesce error', info: { error: { message: 'execution reverted' } } }), 'execution reverted');
  assert.equal(errorWords({ shortMessage: 'user rejected action', error: { message: 'MetaMask Tx Signature: User denied.' } }), 'user rejected action');
  assert.equal(errorWords(new Error('置いたコードがビルドと一致しません。')), '置いたコードがビルドと一致しません。');
  assert.equal(errorWords({}), '失敗しました。');
  // The page builds (esbuild, as the other placement pages) and the server offers it.
  const dir = await mkdtemp(join(tmpdir(), 'testnet-token-')) + '/';
  await buildTestnetToken({ outDir: dir });
  const page = await readFile(dir + 'testnet-token.js', 'utf8');
  assert.match(page, /421018001n/);
  const html = read('indexer/real-post-trial/testnet-token.html');
  for (const id of ['switch-network', 'connect', 'ack', 'go', 'claim', 'record', 'copy-record', 'status', 'next', 'faucet', 'chain', 'token', 'mine', 'next-claim', 'transaction', 'account', 'gas']) {
    assert.match(html, new RegExp('id="' + id + '"'), id);
  }
  assert.match(read('indexer/real-post-trial/place-server.mjs'), /\['\/testnet-token', /);
});
