// SPDX-License-Identifier: AGPL-3.0-or-later
// 通し稽古（testCAW）の配置画面を作ります。本番の配置画面と同じコード（手順・確かめ・復元）を、
// 定数（names-production-contracts.mjs）だけ names-rehearsal-contracts.mjs に差し替えて組み立てます。
//
//   cd web
//   npm run build:place-rehearsal -- 0x（通し稽古に使うウォレットの住所）
//
// 住所は、本番の持ち主のウォレット（0x2493…4200）とは別のものにしてください（同じだと止まります）。
// 出力：indexer/real-post-trial/place-rehearsal-names.(js|html) と place-rehearsal-anchor.(js|html)。
// compare-server.mjs が /place-rehearsal-names/ と /place-rehearsal-anchor/ で出します。
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rehearsalOwner } from '../src/names-rehearsal-contracts.mjs';

const web = fileURLToPath(new URL('..', import.meta.url));
const trial = fileURLToPath(new URL('../../indexer/real-post-trial/', import.meta.url));
const CONSTANTS = fileURLToPath(new URL('../src/names-production-contracts.mjs', import.meta.url));
const REHEARSAL = fileURLToPath(new URL('../src/names-rehearsal-contracts.mjs', import.meta.url));

class BuildStop extends Error {}
function stop(text) { throw new BuildStop(text); }

/**
 * Only the placement pages' own constants are replaced (imports of
 * names-production-contracts.mjs from any file but the rehearsal module, which
 * reads the production values it keeps). Every other module is the same file.
 */
export const rehearsalConstants = (ownerAddress) => ({
  name: 'rehearsal-constants',
  setup(b) {
    b.onResolve({ filter: /names-production-contracts\.mjs$/ }, (args) => {
      if (args.importer === REHEARSAL || args.namespace === 'rehearsal') return { path: CONSTANTS };
      return { path: 'rehearsal-placement', namespace: 'rehearsal' };
    });
    b.onLoad({ filter: /^rehearsal-placement$/, namespace: 'rehearsal' }, () => ({
      resolveDir: web,
      contents: `import { rehearsalPlacement } from ${JSON.stringify(REHEARSAL)};\n` +
        `export const PRODUCTION_PLACEMENT = rehearsalPlacement(${JSON.stringify(ownerAddress)});\n`
    }));
  }
});

/** Builds the two rehearsal pages into outDir (default: indexer/real-post-trial/). */
export async function buildRehearsalPlacement({ owner: given, outDir = trial }) {
  let owner;
  try { owner = rehearsalOwner(given); } catch (error) {
    stop(error.message === 'REHEARSAL_OWNER_IS_PRODUCTION'
      ? 'これは本番の持ち主のウォレットです。通し稽古には、別のウォレットの住所を指定してください。'
      : '通し稽古に使うウォレットの住所（0x で始まる42文字）を、次のように付けてください：\n  npm run build:place-rehearsal -- 0x…');
  }
  // The rehearsal pages: the production pages' HTML with the rehearsal's words and scripts.
  function rehearsalHtml(file, swaps) {
    let html = readFileSync(trial + file, 'utf8');
    for (const [from, to] of swaps) {
      if (html.split(from).length !== 2) stop('画面のもとの文が見つかりません（' + file + '）: ' + from.slice(0, 40));
      html = html.replace(from, to);
    }
    return html;
  }
  const common = [
    ['.badge{background:#fac237', '.badge{background:#9fd3ff'],
    ['<span class="badge">本番の配置（このパソコンだけの画面）</span>', '<span class="badge">通し稽古の配置（testCAW・このパソコンだけの画面）</span>']
  ];
  const banner = '<p class="warning"><strong>通し稽古の画面です（本番ではありません）。</strong>' +
    '使うのは価値のない <strong>testCAW</strong> と、通し稽古用のウォレット（' + owner + '）です。' +
    'この画面の中の「CAW」は、すべて testCAW のことです。42 Chain に記録されるので、手数料（42）はかかり、置いたものは消せません。' +
    'MetaMask で高リスクの警告が出たら、拒否してください。</p>';
  const pages = {
    'place-rehearsal-names.html': rehearsalHtml('place-names.html', [...common,
      ['<title>本番の名前コントラクト（CawNamesV2）を置く</title>', '<title>通し稽古：名前コントラクト（CawNamesV2）を置く</title>'],
      ['<h1>本番の名前コントラクト（CawNamesV2）を置く</h1>', '<h1>通し稽古：名前コントラクト（CawNamesV2）を置く</h1>'],
      [/<p class="warning">この画面の操作は、42 Chain の<strong>本番チェーン<\/strong>[^\n]*<\/p>/.exec(readFileSync(trial + 'place-names.html', 'utf8'))?.[0] ?? '\0', banner],
      ['42GRAM CAW Social の本番ローンチの手順です。', '42GRAM CAW Social の本番ローンチと同じ手順を、testCAW で通しで試します。'],
      ['<a href="/place-anchor/">Anchor の配置へ</a>　<a href="/airdrop/">配る試験の画面へ</a>', '<a href="/place-rehearsal-anchor/">通し稽古：Anchor の配置へ</a>　<a href="/rehearsal-token/">testCAW を作って渡す</a>'],
      ['本番チェーンに記録が残り、本物の CAW が燃えて戻らず、手数料がかかり、消せないことを確認しました',
        '通し稽古であること、42 Chain に記録が残り、testCAW が燃えて戻らず、手数料（42）がかかり、消せないことを確認しました'],
      ['<script type="module" src="/place-names.js"></script>', '<script type="module" src="/place-rehearsal-names.js"></script>']
    ]),
    'place-rehearsal-anchor.html': rehearsalHtml('place-anchor.html', [...common,
      ['<title>本番の投稿コントラクト（AnchorV4Bound）を置く</title>', '<title>通し稽古：投稿コントラクト（AnchorV4Bound）を置く</title>'],
      ['<h1>本番の投稿コントラクト（AnchorV4Bound）を置く</h1>', '<h1>通し稽古：投稿コントラクト（AnchorV4Bound）を置く</h1>'],
      [/<p class="warning">この画面の操作は、42 Chain の<strong>本番チェーン<\/strong>[^\n]*<\/p>/.exec(readFileSync(trial + 'place-anchor.html', 'utf8'))?.[0] ?? '\0', banner],
      ['caw.is と同じ枚数の本物の CAW を', 'caw.is と同じ枚数の testCAW を'],
      ['先に置いた本番の名前コントラクト（CawNamesV2）だけです。', '先に置いた通し稽古の名前コントラクト（CawNamesV2）だけです。'],
      ['<a href="/place-names/">名前の配置へ</a>', '<a href="/place-rehearsal-names/">通し稽古：名前の配置へ</a>'],
      ['本番チェーンに記録が残り、手数料がかかり、消せないことを確認しました', '通し稽古であること、42 Chain に記録が残り、手数料（42）がかかり、消せないことを確認しました'],
      ['<script type="module" src="/place-anchor.js"></script>', '<script type="module" src="/place-rehearsal-anchor.js"></script>']
    ])
  };

  const outputs = [
    ['src/names-production-deploy.mjs', 'place-rehearsal-names.js'],
    ['src/names-production-anchor-deploy.mjs', 'place-rehearsal-anchor.js']
  ];
  for (const [entry, out] of outputs) {
    await build({ entryPoints: [web + entry], bundle: true, format: 'esm', outfile: outDir + out, logLevel: 'warning',
      plugins: [rehearsalConstants(owner)] });
  }
  for (const [file, html] of Object.entries(pages)) writeFileSync(outDir + file, html);
  return owner;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const owner = await buildRehearsalPlacement({ owner: process.argv[2] || process.env.REHEARSAL_OWNER });
    console.log('通し稽古の配置画面を作りました（ウォレット ' + owner + '）。');
    console.log('compare-server.mjs を起動して http://127.0.0.1:8797/place-rehearsal-names/ を開いてください。');
  } catch (error) {
    console.error(error instanceof BuildStop ? error.message : error);
    process.exit(1);
  }
}
