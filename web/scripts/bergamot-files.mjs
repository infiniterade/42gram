// SPDX-License-Identifier: AGPL-3.0-or-later
// The Bergamot files for the builds (docs/TRANSLATION.md 「ブラウザーの中の翻訳（Bergamot）」).
// web/bergamot/ is made by `npm run bergamot:fetch` (fetch-bergamot.mjs) and is not in git.
// When it is complete, the builds copy it next to the pages (/bergamot/) and allow WebAssembly
// in the Content-Security-Policy ('wasm-unsafe-eval'); when it is missing, the board is built
// without it (翻訳 then works as before: desktop Chrome, or a translation server).
// BERGAMOT=off builds without it even when it is there.
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

export const BERGAMOT_DIR = resolve('bergamot');
export const BERGAMOT_FORMAT = 'idgram-bergamot/1';

/** What is wrong with the folder ([] when it can be published). */
export function bergamotProblems(dir = BERGAMOT_DIR) {
  let data;
  try { data = JSON.parse(readFileSync(resolve(dir, 'registry.json'), 'utf8')); } catch { return ['no registry.json (run: npm run bergamot:fetch)']; }
  if (data?.format !== BERGAMOT_FORMAT) return ['registry.json is not ' + BERGAMOT_FORMAT];
  const problems = [];
  if (!Array.isArray(data.models) || !data.models.length) problems.push('no models');
  for (const path of [data.runtime?.module, data.runtime?.worker]) {
    if (typeof path !== 'string' || !existsSync(resolve(dir, path))) problems.push('missing ' + path);
  }
  for (const model of data.models || []) {
    for (const file of Object.values(model.files || {})) {
      for (const part of file.parts || []) if (!existsSync(resolve(dir, part))) problems.push('missing ' + part);
    }
  }
  return problems;
}

/** Whether the builds include Bergamot (warns once when the folder is there but incomplete). */
export function bergamotReady(dir = BERGAMOT_DIR, env = process.env, warn = console.warn) {
  if (/^(0|off|false|no)$/i.test(env.BERGAMOT || '')) return false;
  if (!existsSync(dir)) return false;
  const problems = bergamotProblems(dir);
  if (problems.length) warn('[bergamot] web/bergamot/ is left out of the build: ' + problems.slice(0, 5).join('; '));
  return problems.length === 0;
}

/** Copies the folder to `out` (replacing what was there). */
export function copyBergamot(dir, out) {
  rmSync(out, { recursive: true, force: true });
  cpSync(dir, out, { recursive: true });
}
