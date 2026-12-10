// SPDX-License-Identifier: AGPL-3.0-or-later
// Puts Bergamot (the engine of Firefox's translations) and its language models into
// web/bergamot/, for the builds to publish at /bergamot/ (docs/TRANSLATION.md
// 「ブラウザーの中の翻訳（Bergamot）」). Run it on a computer with internet, once, and again to
// add languages or take newer models; then build as usual (npm run build:production …).
//
//   npm run bergamot:fetch                       （web/ で。いつもの言語どうし）
//   npm run bergamot:fetch -- --dry-run          （何を取ってくるかだけ見る）
//   npm run bergamot:fetch -- --sources ja,en,ko,zh,zh-Hant,es,fr   （この 7 言語どうし）
//   node scripts/fetch-bergamot.mjs --sources ja,zh,ko,es --targets ja,en
//
// Options:
//   --sources LIST        languages translated from. Default: the translation server's list
//   --targets LIST        languages translated into (the board's 「翻訳する言語」; Japanese and
//                         English, the display languages, are always among them).
//                         Default: the same as --sources
//   --runtime SPEC        the engine's npm package. Default: @mkljczk/bergamot-translator@0.4.16
//   --runtime-dir PATH    take the engine from this folder (an unpacked package) instead of npm
//   --registry URL        Mozilla's list of models (the ones Firefox uses)
//   --architectures LIST  model sizes, preferred first. Default: base-memory,base,tiny
//   --part-mb N           largest piece of a file, in MB (static hosts limit a file; Cloudflare
//                         Pages: 25 MiB). Default: 20
//   --out PATH            Default: bergamot  (web/bergamot/, not in git)
//   --cache PATH          downloads kept between runs. Default: .bergamot-cache
//   --shortlist           also fetch the lexical shortlists and use them (faster, but short
//                         phrases on their own came out garbled; not used by default)
//   --dry-run             list what would be fetched; write nothing
//
// Every model goes through English (ja → de is ja → en → de), so it fetches "<source>-en" for
// each source and "en-<target>" for each target. The models and the engine are MPL-2.0; their
// licence and where they came from are written to bergamot/NOTICE.txt.
import { createHash } from 'node:crypto';
import { execFileSync, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const FORMAT = 'idgram-bergamot/1';
export const DEFAULTS = Object.freeze({
  targets: null, // the same as sources
  // The translation server's languages (translator/src/service.mjs), as Firefox names them.
  // zh-Hant: Traditional Chinese (Taiwan, Hong Kong); the zh model is Simplified only.
  sources: ['ja', 'en', 'zh', 'zh-Hant', 'ko', 'es', 'fr', 'de', 'pt', 'it', 'ru', 'uk', 'ar', 'hi', 'id', 'ms', 'th', 'vi', 'tr', 'pl', 'nl'],
  runtime: '@mkljczk/bergamot-translator@0.4.16',
  registry: 'https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json',
  architectures: ['base-memory', 'base', 'tiny'],
  partMb: 20,
  out: 'bergamot',
  cache: '.bergamot-cache'
});

const list = (value) => String(value).split(',').map((s) => s.trim()).filter(Boolean);
export function parseArgs(argv) {
  const o = { ...DEFAULTS, runtimeDir: null, dryRun: false, shortlist: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(arg + ' needs a value');
      return argv[++i];
    };
    if (arg === '--dry-run') o.dryRun = true;
    else if (arg === '--shortlist') o.shortlist = true;
    else if (arg === '--targets') o.targets = list(next());
    else if (arg === '--sources') o.sources = list(next());
    else if (arg === '--runtime') o.runtime = next();
    else if (arg === '--runtime-dir') o.runtimeDir = next();
    else if (arg === '--registry') o.registry = next();
    else if (arg === '--architectures') o.architectures = list(next());
    else if (arg === '--part-mb') o.partMb = Number(next());
    else if (arg === '--out') o.out = next();
    else if (arg === '--cache') o.cache = next();
    else throw new Error('unknown option ' + arg);
  }
  if (!(o.partMb >= 1 && o.partMb <= 1000)) throw new Error('--part-mb: 1 to 1000');
  // Into the display languages always (「翻訳する言語」 starts as the display language).
  o.targets = [...new Set(['ja', 'en', ...(o.targets ?? o.sources)])];
  return o;
}

/** The directions to fetch: "<source>-en" and "en-<target>" (everything goes through English). */
export function neededDirections(sources, targets) {
  const out = [];
  for (const s of sources) if (s !== 'en') out.push({ from: s, to: 'en', why: 'source' });
  for (const t of targets) if (t !== 'en' && !out.some((d) => d.from === 'en' && d.to === t)) out.push({ from: 'en', to: t, why: 'target' });
  return out;
}

/** A language as Mozilla's registry writes it: zh-Hant → zh_hant. */
export const mozillaCode = (code) => String(code).replace('-', '_').toLowerCase();
/** The candidates Mozilla's registry has for a direction ("ja-en"; a list or an indexed object). */
export function candidatesFor(registry, from, to) {
  const models = registry?.models || {};
  const [a, b] = [mozillaCode(from), mozillaCode(to)];
  const found = models[a + '-' + b] ?? models[a + b] ?? [];
  return Array.isArray(found) ? found : Object.values(found);
}
const statusOf = (c) => String(c?.releaseStatus ?? c?.release_status ?? '');
const STATUS_ORDER = ['release', 'release desktop', 'release android'];
/** The model to use: released in Firefox, the first architecture of `architectures` that has one. */
export function pickCandidate(candidates, architectures = DEFAULTS.architectures) {
  const ok = candidates.filter((c) => /^release\b/i.test(statusOf(c)) && architectures.includes(String(c?.architecture ?? '')));
  const rank = (c) => architectures.indexOf(String(c.architecture)) * 10 +
    (STATUS_ORDER.includes(statusOf(c).toLowerCase()) ? STATUS_ORDER.indexOf(statusOf(c).toLowerCase()) : 9);
  return ok.sort((a, b) => rank(a) - rank(b))[0] || null;
}

const entry = (x) => (!x ? null : typeof x === 'string' ? { path: x } : x);
/** The files of a candidate, by the names the engine wants (model, vocab | srcvocab + trgvocab, and lex with `shortlist`). */
export function fileEntries(candidate, { shortlist = false } = {}) {
  const f = candidate?.files || {};
  const one = (...names) => entry(names.map((n) => f[n]).find(Boolean));
  const files = { model: one('model') };
  if (shortlist) files.lex = one('lexicalShortlist', 'lex', 'shortlist');
  const vocab = one('vocab');
  if (vocab) files.vocab = vocab;
  else { files.srcvocab = one('srcVocab', 'srcvocab'); files.trgvocab = one('trgVocab', 'trgvocab'); }
  const missing = Object.entries(files).filter(([, v]) => !v || !(v.path || v.name || v.url)).map(([k]) => k);
  if (missing.length) throw new Error('no ' + missing.join(', ') + ' in the registry entry');
  return files;
}
export function fileUrl(registry, registryUrl, file) {
  const path = String(file.url || file.path || file.name);
  if (/^https:\/\//.test(path)) return path;
  const base = registry?.baseUrl ? String(registry.baseUrl) : new URL('.', registryUrl).href;
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
}
const HEX64 = /^[0-9a-f]{64}$/i;
const expectedHash = (file) => [file.sha256, file.hash, file.expectedSha256Hash, file.sha256Hash, file.sha256sum]
  .find((h) => typeof h === 'string' && HEX64.test(h))?.toLowerCase() || null;
const sizeOf = (file) => [file.size, file.bytes, file.fileSize, file.compressedSize].find((n) => Number.isSafeInteger(n) && n > 0) || null;
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const isGzip = (bytes) => bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

/** Checks bytes against the registry's hash, which may be of the packed or the unpacked file. */
export function checkHash(bytes, expected, what) {
  if (!expected) return 'unchecked';
  if (sha256(bytes) === expected) return 'ok';
  if (isGzip(bytes) && sha256(gunzipSync(bytes)) === expected) return 'ok';
  throw new Error(what + ': SHA-256 does not match the registry');
}
/** The bytes cut into pieces of at most `size`. */
export function cutParts(bytes, size) {
  const out = [];
  for (let at = 0; at < bytes.length; at += size) out.push(bytes.subarray(at, at + size));
  return out.length ? out : [bytes];
}

async function download(url, { fetcher, cacheDir, log }) {
  const keep = cacheDir ? join(cacheDir, sha256(Buffer.from(url))) : null;
  if (keep && existsSync(keep)) return readFileSync(keep);
  log('  ↓ ' + url);
  const response = await fetcher(url);
  if (!response.ok) throw new Error(response.status + ' for ' + url);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (keep) { mkdirSync(cacheDir, { recursive: true }); writeFileSync(keep, bytes); }
  return bytes;
}

/** Unpacks the engine's npm package into `into` (npm pack + tar). */
function packRuntime(spec, into, log) {
  const tmp = mkdtempSync(join(tmpdir(), 'bergamot-runtime-'));
  try {
    log('engine: npm pack ' + spec);
    // Through `npm run`, npm's own script is known (npm_execpath): run it with this node. Else
    // npm itself (on Windows npm.cmd, which only a shell runs: one quoted command line).
    const args = ['pack', spec, '--json', '--pack-destination', tmp];
    const cli = process.env.npm_execpath;
    const out = cli && /\.[cm]?js$/.test(cli) ? execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
      : process.platform === 'win32' ? execSync('npm ' + args.map((a) => '"' + a.replace(/"/g, '') + '"').join(' '), { encoding: 'utf8' })
        : execFileSync('npm', args, { encoding: 'utf8' });
    const packed = JSON.parse(out);
    const tgz = join(tmp, packed[0].filename);
    execFileSync('tar', ['-xzf', tgz, '-C', tmp]);
    cpSync(join(tmp, 'package'), into, { recursive: true });
    return { package: packed[0].id || spec, integrity: packed[0].integrity || null };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
function findWorker(dir) {
  const worker = ['worker/translator-worker.js', 'translator-worker.js'].find((p) => existsSync(join(dir, p)));
  if (!existsSync(join(dir, 'translator.js')) || !worker) {
    const seen = readdirSync(dir, { recursive: true }).slice(0, 30).join(', ');
    throw new Error('the engine package has no translator.js / worker/translator-worker.js (found: ' + seen + ')');
  }
  if (!readdirSync(dir, { recursive: true }).some((p) => String(p).endsWith('.wasm'))) throw new Error('the engine package has no .wasm');
  return worker;
}

/**
 * Fetches and writes everything. `fetcher` and `log` for tests. Returns the registry written
 * (or, with dryRun, the plan).
 */
export async function run(options, { fetcher = (...a) => globalThis.fetch(...a), log = console.log, warn = console.warn } = {}) {
  const o = { ...DEFAULTS, ...options };
  o.targets = [...new Set(['ja', 'en', ...(o.targets ?? o.sources)])];
  log('models: ' + o.registry);
  const response = await fetcher(o.registry);
  if (!response.ok) throw new Error(response.status + ' for ' + o.registry);
  const registry = await response.json();
  const plan = [];
  for (const { from, to, why } of neededDirections(o.sources, o.targets)) {
    const chosen = pickCandidate(candidatesFor(registry, from, to), o.architectures);
    if (!chosen) {
      if (why === 'target') throw new Error('no released model ' + from + '-' + to + ': the display language ' + to + ' cannot be a target');
      warn('  (no released model ' + from + '-' + to + ': ' + from + ' is left out)');
      continue;
    }
    plan.push({ from, to, candidate: chosen, files: fileEntries(chosen, { shortlist: o.shortlist }) });
  }
  let known = 0;
  for (const p of plan) {
    const sizes = Object.values(p.files).map(sizeOf);
    const total = sizes.every(Boolean) ? sizes.reduce((a, b) => a + b, 0) : null;
    if (total) known += total;
    log(`  ${p.from}-${p.to}  ${p.candidate.architecture}  ${statusOf(p.candidate)}` + (total ? `  ${(total / 1e6).toFixed(1)} MB` : ''));
  }
  log(plan.length + ' models' + (known ? ', about ' + Math.round(known / 1e6) + ' MB (packed) or more' : ''));
  if (o.dryRun) return { plan };

  const out = resolve(o.out);
  const next = out + '.new';
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  try {
    const runtimeDir = join(next, 'runtime');
    let runtime;
    if (o.runtimeDir) {
      cpSync(resolve(o.runtimeDir), runtimeDir, { recursive: true });
      runtime = { package: o.runtime + ' (from ' + basename(resolve(o.runtimeDir)) + ')', integrity: null };
    } else runtime = packRuntime(o.runtime, runtimeDir, log);
    const worker = findWorker(runtimeDir);

    const partSize = Math.floor(o.partMb * 1024 * 1024);
    const models = [];
    for (const p of plan) {
      log(p.from + '-' + p.to);
      const files = {};
      for (const [kind, file] of Object.entries(p.files)) {
        const url = fileUrl(registry, o.registry, file);
        const bytes = await download(url, { fetcher, cacheDir: o.cache ? resolve(o.cache) : null, log });
        if (checkHash(bytes, expectedHash(file), p.from + '-' + p.to + ' ' + kind) === 'unchecked') {
          warn('  (' + kind + ': the registry gives no SHA-256; the file is published with its own)');
        }
        const sum = sha256(bytes);
        const name = basename(new URL(url).pathname).replace(/\.gz$/, '');
        const dir = join('models', p.from + '-' + p.to);
        mkdirSync(join(next, dir), { recursive: true });
        const parts = cutParts(bytes, partSize).map((piece, i) => {
          const path = dir + '/' + sum.slice(0, 16) + '-' + kind + '-' + i + '.bin';
          writeFileSync(join(next, path), piece);
          return path;
        });
        files[kind] = { name, size: bytes.length, sha256: sum, gzip: isGzip(bytes), parts };
      }
      models.push({ from: p.from, to: p.to, architecture: String(p.candidate.architecture), releaseStatus: statusOf(p.candidate),
        ...(o.shortlist ? { useShortlist: true } : {}), files });
    }
    const written = {
      format: FORMAT,
      made: new Date().toISOString(),
      models_from: o.registry,
      runtime: { module: 'runtime/translator.js', worker: 'runtime/' + worker, ...runtime },
      models
    };
    writeFileSync(join(next, 'registry.json'), JSON.stringify(written, null, 1) + '\n');
    writeFileSync(join(next, 'NOTICE.txt'), [
      'Bergamot for 42GRAM BBS (docs/TRANSLATION.md). Made by web/scripts/fetch-bergamot.mjs on ' + written.made + '.',
      '',
      'runtime/  ' + runtime.package + ' — the Bergamot translator (WebAssembly), Mozilla Public License 2.0.',
      '          Source: https://github.com/browsermt/bergamot-translator and its forks.',
      'models/   Firefox Translations models from ' + o.registry,
      '          (https://github.com/mozilla/translations), Mozilla Public License 2.0.',
      '          ' + models.map((m) => m.from + '-' + m.to + ' (' + m.architecture + ')').join(', '),
      '',
      'Mozilla Public License 2.0: https://mozilla.org/MPL/2.0/', ''
    ].join('\n'));
    rmSync(out, { recursive: true, force: true });
    renameSync(next, out);
    log('written: ' + out + ' (' + models.length + ' models)');
    return written;
  } catch (error) {
    rmSync(next, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  Promise.resolve().then(() => run(parseArgs(process.argv.slice(2)))).catch((error) => {
    console.error('fetch-bergamot: ' + (error?.message || error));
    process.exitCode = 1;
  });
}
