// SPDX-License-Identifier: AGPL-3.0-or-later
// Bundle the Indexer Worker into one ES module (dist/worker.mjs), uploaded as it is.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
export const OUTFILE = here('../dist/worker.mjs');
export async function buildWorker() {
  await build({
    entryPoints: [here('../src/worker.mjs')], outfile: OUTFILE,
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
    conditions: ['worker', 'browser'], legalComments: 'none', logLevel: 'warning',
    external: ['node:*'], // node:crypto and node:buffer come from Cloudflare's nodejs_compat
    // ../../shared/ (bound-envelope.mjs) has no node_modules of its own and
    // imports ethers: resolve the bare imports of our own files as if they
    // were written in indexer/src, so they are found in indexer/node_modules
    // (one copy of each). The packages keep resolving their own imports.
    plugins: [{
      name: 'indexer-packages',
      setup(b) {
        const resolveDir = here('../../src');
        b.onResolve({ filter: /^[^./]/ }, (args) => (args.resolveDir === resolveDir || args.path.startsWith('node:') ||
          args.pluginData === 'indexer-packages' || /[\\/]node_modules[\\/]/.test(args.resolveDir))
          ? undefined
          : b.resolve(args.path, { kind: args.kind, resolveDir, pluginData: 'indexer-packages' }));
      }
    }]
  });
  return OUTFILE;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log('built', await buildWorker());
