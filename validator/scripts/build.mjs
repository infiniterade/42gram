// SPDX-License-Identifier: AGPL-3.0-or-later
// Bundle the Worker (and the Indexer's envelope checks) into one ES module.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
export const OUTFILE = here('../dist/worker.mjs');
export async function buildWorker() {
  await build({
    entryPoints: [here('../src/worker.mjs')], outfile: OUTFILE,
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
    conditions: ['worker', 'browser'], legalComments: 'none', logLevel: 'warning',
    // node:crypto and Buffer come from Cloudflare's nodejs_compat (wrangler.toml).
    external: ['node:*'],
    // One copy of each package, also for indexer/src/core.mjs: resolve every
    // bare import as if it were written in validator/src.
    plugins: [{
      name: 'validator-packages',
      setup(b) {
        const resolveDir = here('../src');
        b.onResolve({ filter: /^[^./]/ }, (args) => (args.resolveDir === resolveDir || args.path.startsWith('node:') ||
          args.pluginData === 'validator-packages')
          ? undefined
          : b.resolve(args.path, { kind: args.kind, resolveDir, pluginData: 'validator-packages' }));
      }
    }]
  });
  return OUTFILE;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log('built', await buildWorker());
