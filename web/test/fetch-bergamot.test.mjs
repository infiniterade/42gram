// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { DEFAULTS, candidatesFor, checkHash, cutParts, fileEntries, fileUrl, neededDirections, parseArgs, pickCandidate, run } from '../scripts/fetch-bergamot.mjs';
import { bergamotProblems, bergamotReady } from '../scripts/bergamot-files.mjs';
import { checkRegistry, createBergamot } from '../src/bergamot.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('options and the directions to fetch (everything through English)', () => {
  const o = parseArgs(['--sources', 'ja,ko,en', '--targets', 'ja,en', '--part-mb', '5', '--dry-run']);
  assert.deepEqual([o.sources, o.targets, o.partMb, o.dryRun], [['ja', 'ko', 'en'], ['ja', 'en'], 5, true]);
  // 「翻訳する言語」: into the same languages as from, unless told; always Japanese and English.
  assert.deepEqual(parseArgs(['--sources', 'ko,zh-Hant,es']).targets, ['ja', 'en', 'ko', 'zh-Hant', 'es']);
  assert.deepEqual(parseArgs(['--sources', 'ko,es', '--targets', 'fr']).targets, ['ja', 'en', 'fr']);
  assert.deepEqual(parseArgs([]).targets, ['ja', 'en', ...DEFAULTS.sources.filter((c) => c !== 'ja' && c !== 'en')]);
  assert.throws(() => parseArgs(['--nope']), /unknown option/);
  assert.throws(() => parseArgs(['--part-mb', '0']), /part-mb/);
  assert.deepEqual(neededDirections(['ja', 'ko', 'en'], ['ja', 'en']).map((d) => d.from + '-' + d.to), ['ja-en', 'ko-en', 'en-ja']);
});

test('the released model of the preferred size; its files under the names the engine uses', () => {
  const candidates = [
    { architecture: 'base', releaseStatus: 'Release', files: {} },
    { architecture: 'base-memory', releaseStatus: 'Nightly', files: {} },
    { architecture: 'base-memory', releaseStatus: 'Release Android', files: {} },
    { architecture: 'tiny', releaseStatus: 'Release', files: {} }
  ];
  assert.equal(pickCandidate(candidates).releaseStatus, 'Release Android');
  assert.equal(pickCandidate(candidates, ['tiny', 'base']).architecture, 'tiny');
  assert.equal(pickCandidate([{ architecture: 'base', releaseStatus: 'Beta' }]), null);
  const registry = { models: { 'ja-en': { 0: candidates[0] } } };
  assert.equal(candidatesFor(registry, 'ja', 'en').length, 1);
  assert.equal(candidatesFor({ models: { 'zh_hant-en': [candidates[0]] } }, 'zh-Hant', 'en').length, 1); // Mozilla's zh_hant
  const both = { files: { model: { path: 'm.bin.gz' }, lexicalShortlist: { path: 'l.bin.gz' }, srcVocab: { path: 's.spm.gz' }, trgVocab: { path: 't.spm.gz' } } };
  assert.deepEqual(Object.keys(fileEntries(both)), ['model', 'srcvocab', 'trgvocab']); // no shortlist by default
  assert.deepEqual(Object.keys(fileEntries(both, { shortlist: true })), ['model', 'lex', 'srcvocab', 'trgvocab']);
  assert.throws(() => fileEntries({ files: { model: { path: 'm' } } }), /no srcvocab, trgvocab/);
  assert.throws(() => fileEntries({ files: { model: { path: 'm' }, vocab: { path: 'v' } } }, { shortlist: true }), /no lex/);
  assert.equal(fileUrl({ baseUrl: 'https://b.test/x/' }, 'https://r.test/db/models.json', { path: '/models/a.gz' }), 'https://b.test/x/models/a.gz');
  assert.equal(fileUrl({}, 'https://r.test/db/models.json', { path: 'a.gz' }), 'https://r.test/db/a.gz');
});

test('hashes of the packed or the unpacked file; pieces', () => {
  const raw = Buffer.from('vocab');
  const packed = gzipSync(raw);
  assert.equal(checkHash(packed, sha(packed), 'v'), 'ok');
  assert.equal(checkHash(packed, sha(raw), 'v'), 'ok');
  assert.equal(checkHash(packed, null, 'v'), 'unchecked');
  assert.throws(() => checkHash(packed, sha(Buffer.from('x')), 'v'), /does not match/);
  assert.deepEqual(cutParts(Buffer.from('abcdefg'), 3).map(String), ['abc', 'def', 'g']);
});

test('fetch → web/bergamot → the build takes it → the board translates with it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fetch-bergamot-'));
  try {
    // An engine package, as unpacked from npm.
    const pkg = join(dir, 'pkg');
    mkdirSync(join(pkg, 'worker'), { recursive: true });
    writeFileSync(join(pkg, 'translator.js'), 'export {};\n');
    writeFileSync(join(pkg, 'worker', 'translator-worker.js'), '');
    writeFileSync(join(pkg, 'worker', 'bergamot-translator-worker.wasm'), 'wasm');
    // Mozilla's registry, as far as it is read: baseUrl, models[dir][i] { architecture, releaseStatus, files }.
    const remote = new Map();
    const add = (path, raw) => { const bytes = gzipSync(Buffer.from(raw)); remote.set('https://models.test/' + path, bytes); return { path, sha256: sha(Buffer.from(raw)) }; };
    const pair = (from, to) => ({ architecture: 'base-memory', releaseStatus: 'Release', files: {
      model: add(`${from}-${to}/model.${from}${to}.intgemm.alphas.bin.gz`, 'MODEL-' + from + to + '-'.repeat(40)),
      lexicalShortlist: add(`${from}-${to}/lex.50.50.${from}${to}.s2t.bin.gz`, 'LEX-' + from + to),
      vocab: add(`${from}-${to}/vocab.${from}${to}.spm.gz`, 'VOCAB-' + from + to)
    } });
    const registry = { baseUrl: 'https://models.test/', models: { 'ko-en': [pair('ko', 'en')], 'en-ja': [pair('en', 'ja')], 'th-en': [{ architecture: 'tiny', releaseStatus: 'Nightly', files: {} }] } };
    const fetcher = async (url) => (url === 'https://models.test/db/models.json' ? new Response(JSON.stringify(registry))
      : remote.has(url) ? new Response(remote.get(url)) : new Response('no', { status: 404 }));
    const out = join(dir, 'bergamot');
    const warnings = [];
    const options = { ...parseArgs(['--sources', 'ko,th', '--targets', 'ja,en']), registry: 'https://models.test/db/models.json',
      runtimeDir: pkg, out, cache: join(dir, 'cache'), partMb: 1 };
    const written = await run(options, { fetcher, log: () => {}, warn: (w) => warnings.push(w) });
    assert.deepEqual(written.models.map((m) => m.from + '-' + m.to), ['ko-en', 'en-ja']);
    assert.ok(warnings.some((w) => /th-en/.test(w))); // no released model: left out
    assert.deepEqual(bergamotProblems(out), []);
    assert.equal(bergamotReady(out, {}), true);
    assert.equal(bergamotReady(out, { BERGAMOT: 'off' }), false);
    const onDisk = JSON.parse(readFileSync(join(out, 'registry.json'), 'utf8'));
    const root = new URL('https://site.test/bergamot/');
    assert.equal(checkRegistry(onDisk, root).models[0].files.model.gzip, true);
    assert.match(readFileSync(join(out, 'NOTICE.txt'), 'utf8'), /Mozilla Public License 2\.0/);

    // The board, served those files.
    const served = async (url) => {
      const path = String(url).replace('https://site.test/bergamot/', '');
      try { return new Response(readFileSync(join(out, path))); } catch { return new Response('no', { status: 404 }); }
    };
    const loaded = [];
    class TranslatorBacking { constructor() { this.registry = this.loadModelRegistery(); } }
    class BatchTranslator {
      constructor(options, backing) { this.backing = backing; }
      async translate({ from, to, text }) {
        for (const [a, b] of [[from, 'en'], ['en', to]]) {
          const m = await this.backing.loadTranslationModel({ from: a, to: b });
          loaded.push(new TextDecoder().decode(m.model).slice(0, 11));
        }
        return { target: { text: '[' + to + '] ' + text } };
      }
      delete() {}
    }
    const bergamot = createBergamot({ base: 'https://site.test/bergamot/', fetcher: served, loadRuntime: async () => ({ BatchTranslator, TranslatorBacking }),
      win: { WebAssembly: {}, Worker() {}, crypto: globalThis.crypto } });
    assert.equal(await bergamot.probe(), true);
    assert.deepEqual(await bergamot.translate(['안녕하세요'], 'ko', 'ja', { download: true }), ['[ja] 안녕하세요']);
    assert.deepEqual(loaded, ['MODEL-koen-', 'MODEL-enja-']);

    // Run again: from the download cache (nothing fetched but the list), and the old folder replaced.
    const again = [];
    await run(options, { fetcher: async (url) => { again.push(url); return fetcher(url); }, log: () => {}, warn: () => {} });
    assert.deepEqual(again, ['https://models.test/db/models.json']);

    // A target with no released model is an error (the display language must work).
    await assert.rejects(run({ ...options, targets: ['ja', 'xx'] }, { fetcher, log: () => {}, warn: () => {} }), /en-xx/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
