// SPDX-License-Identifier: AGPL-3.0-or-later
// Bundle the QL1 reader Worker into one ES module (dist/worker.mjs), uploaded as it is.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
export const OUTFILE = here('../dist/worker.mjs');
export async function buildWorker() {
  await build({
    entryPoints: [here('../src/worker.mjs')], outfile: OUTFILE,
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
    conditions: ['worker', 'browser'], legalComments: 'none', logLevel: 'warning',
    external: ['node:*']
  });
  return OUTFILE;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log('built', await buildWorker());
