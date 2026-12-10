// SPDX-License-Identifier: AGPL-3.0-or-later
// Bundle the Worker (and the shared web/src/profile-schema.mjs) into one ES module.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

export const OUTFILE = fileURLToPath(new URL('../dist/worker.mjs', import.meta.url));
export async function buildWorker() {
  await build({
    entryPoints: [fileURLToPath(new URL('../src/worker.mjs', import.meta.url))],
    outfile: OUTFILE, bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
    conditions: ['worker', 'browser'], legalComments: 'none', logLevel: 'warning',
    // One copy of ethers for both the Worker and the shared schema module.
    alias: { ethers: fileURLToPath(new URL('../node_modules/ethers', import.meta.url)) },
    // Shared web/src modules resolve other packages (multiformats) from here too.
    nodePaths: [fileURLToPath(new URL('../node_modules', import.meta.url))]
  });
  return OUTFILE;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log('built', await buildWorker());
