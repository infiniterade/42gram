// SPDX-License-Identifier: AGPL-3.0-or-later
// テストネット（42 Chain Testnet）の配置画面を作ります（docs/TESTNET.md）。本番の配置画面と同じコード
// （手順・確かめ・復元）を、定数（names-production-contracts.mjs）だけ names-testnet-contracts.mjs に
// 差し替えて組み立てます。testCAW（TestCAWFaucet）の画面も一緒に作ります。
//
//   cd web
//   npm run build:place-testnet                          （まず testCAW の画面だけ）
//   npm run build:place-testnet -- 0x持ち主 0xtestCAW 0xコードハッシュ   （testCAW を置いたあと。記録の値）
//
// 出力：indexer/real-post-trial/testnet-token.js と、値があれば place-testnet-names.(js|html)・
// place-testnet-anchor.(js|html)。place-server.mjs が /testnet-token/・/place-testnet-names/・/place-testnet-anchor/ で出します。
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { testnetValues } from '../src/names-testnet-contracts.mjs';

const web = fileURLToPath(new URL('..', import.meta.url));
const trial = fileURLToPath(new URL('../../indexer/real-post-trial/', import.meta.url));
const CONSTANTS = fileURLToPath(new URL('../src/names-production-contracts.mjs', import.meta.url));
const TESTNET = fileURLToPath(new URL('../src/names-testnet-contracts.mjs', import.meta.url));

class BuildStop extends Error {}
function stop(text) { throw new BuildStop(text); }

/** Only the placement pages' own constants are replaced (as build-place-rehearsal.mjs does). */
export const testnetConstants = (values) => ({
  name: 'testnet-constants',
  setup(b) {
    b.onResolve({ filter: /names-production-contracts\.mjs$/ }, (args) => {
      if (args.importer === TESTNET || args.namespace === 'testnet') return { path: CONSTANTS };
      return { path: 'testnet-placement', namespace: 'testnet' };
    });
    b.onLoad({ filter: /^testnet-placement$/, namespace: 'testnet' }, () => ({
      resolveDir: web,
      contents: `import { testnetPlacement } from ${JSON.stringify(TESTNET)};\n` +
        `export const PRODUCTION_PLACEMENT = testnetPlacement(${JSON.stringify(values)});\n`
    }));
  }
});

/** The token page (no values needed). */
export async function buildTestnetToken({ outDir = trial } = {}) {
  await build({ entryPoints: [web + 'src/testnet-token.mjs'], bundle: true, format: 'esm', outfile: outDir + 'testnet-token.js', logLevel: 'warning' });
}

/** The two placement pages, with the testnet's values, into outDir (default: indexer/real-post-trial/). */
export async function buildTestnetPlacement({ owner, token, tokenCodeHash, outDir = trial }) {
  let values;
  try { values = testnetValues({ owner, token, tokenCodeHash }); } catch {
    stop('値を、testCAW の画面の記録のとおりに付けてください：\n  npm run build:place-testnet -- 0x持ち主 0xtestCAW 0xコードハッシュ');
  }
  function testnetHtml(file, swaps) {
    let html = readFileSync(trial + file, 'utf8');
    for (const [from, to] of swaps) {
      if (html.split(from).length !== 2) stop('画面のもとの文が見つかりません（' + file + '）: ' + String(from).slice(0, 40));
      html = html.replace(from, to);
    }
    return html;
  }
  const warning = (file) => /<p class="warning">この画面の操作は、42 Chain の<strong>本番チェーン<\/strong>[^\n]*<\/p>/.exec(readFileSync(trial + file, 'utf8'))?.[0] ?? '\0';
  const common = [
    ['.badge{background:#fac237', '.badge{background:#ffb3b3'],
    ['<span class="badge">本番の配置（このパソコンだけの画面）</span>', '<span class="badge">テストネットの配置（42 Chain Testnet・このパソコンだけの画面）</span>'],
    ['<button id="switch-network">42 Chainに切り替える</button>', '<button id="switch-network">42 Chain Testnet に切り替える</button>']
  ];
  const banner = '<p class="warning"><strong>テストネットの画面です（本番ではありません）。</strong>' +
    '42 Chain Testnet に、本番と同じコントラクトを置きます。使うのは価値のない <strong>testCAW</strong>（' + values.token + '）と、' +
    'テストネット用のウォレット（' + values.owner + '）です。この画面の中の「CAW」は、すべて testCAW のことです。手数料は TEST42 で、置いたものは消せません。</p>';
  const pages = {
    'place-testnet-names.html': testnetHtml('place-names.html', [...common,
      ['<title>本番の名前コントラクト（CawNamesV2）を置く</title>', '<title>テストネット：名前コントラクト（CawNamesV2）を置く</title>'],
      ['<h1>本番の名前コントラクト（CawNamesV2）を置く</h1>', '<h1>テストネット：名前コントラクト（CawNamesV2）を置く</h1>'],
      [warning('place-names.html'), banner],
      ['<a href="/place-anchor/">Anchor の配置へ</a>　<a href="/airdrop/">配る試験の画面へ</a>', '<a href="/place-testnet-anchor/">テストネット：Anchor の配置へ</a>　<a href="/testnet-token/">testCAW の画面へ</a>'],
      ['本番チェーンに記録が残り、本物の CAW が燃えて戻らず、手数料がかかり、消せないことを確認しました',
        'テストネットであること、42 Chain Testnet に記録が残り、testCAW が燃えて戻らず、手数料（TEST42）がかかり、消せないことを確認しました'],
      ['<script type="module" src="/place-names.js"></script>', '<script type="module" src="/place-testnet-names.js"></script>']
    ]),
    'place-testnet-anchor.html': testnetHtml('place-anchor.html', [...common,
      ['<title>本番の投稿コントラクト（AnchorV4Bound）を置く</title>', '<title>テストネット：投稿コントラクト（AnchorV4Bound）を置く</title>'],
      ['<h1>本番の投稿コントラクト（AnchorV4Bound）を置く</h1>', '<h1>テストネット：投稿コントラクト（AnchorV4Bound）を置く</h1>'],
      [warning('place-anchor.html'), banner],
      ['caw.is と同じ枚数の本物の CAW を', 'caw.is と同じ枚数の testCAW を'],
      ['先に置いた本番の名前コントラクト（CawNamesV2）だけです。', '先に置いたテストネットの名前コントラクト（CawNamesV2）だけです。'],
      ['<a href="/place-names/">名前の配置へ</a>', '<a href="/place-testnet-names/">テストネット：名前の配置へ</a>'],
      ['本番チェーンに記録が残り、手数料がかかり、消せないことを確認しました', 'テストネットであること、42 Chain Testnet に記録が残り、手数料（TEST42）がかかり、消せないことを確認しました'],
      ['<script type="module" src="/place-anchor.js"></script>', '<script type="module" src="/place-testnet-anchor.js"></script>']
    ])
  };
  const outputs = [
    ['src/names-production-deploy.mjs', 'place-testnet-names.js'],
    ['src/names-production-anchor-deploy.mjs', 'place-testnet-anchor.js']
  ];
  for (const [entry, out] of outputs) {
    await build({ entryPoints: [web + entry], bundle: true, format: 'esm', outfile: outDir + out, logLevel: 'warning',
      plugins: [testnetConstants(values)] });
  }
  for (const [file, html] of Object.entries(pages)) writeFileSync(outDir + file, html);
  return values;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await buildTestnetToken();
    console.log('testCAW の画面を作りました：place-server.mjs を起動して http://127.0.0.1:8797/testnet-token/ を開いてください。');
    const [owner, token, tokenCodeHash] = process.argv.slice(2);
    if (owner || token || tokenCodeHash) {
      const values = await buildTestnetPlacement({ owner, token, tokenCodeHash });
      console.log('テストネットの配置画面を作りました（ウォレット ' + values.owner + '、testCAW ' + values.token + '）。');
      console.log('http://127.0.0.1:8797/place-testnet-names/ を開いてください。');
    }
  } catch (error) {
    console.error(error instanceof BuildStop ? error.message : error);
    process.exit(1);
  }
}
