// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { NeedsDownload, checkRegistry, createBergamot } from '../src/bergamot.mjs';
import { createTranslator } from '../src/translate.mjs';

const SITE = 'https://site.test/bergamot/';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const text = (buffer) => new TextDecoder().decode(buffer);

/** A site with models (each file "<KIND>-<from>-<to>", vocab gzipped, model cut in 2 parts). */
function site(pairs, { partSize = 8 } = {}) {
  const files = new Map();
  const models = pairs.map(([from, to]) => {
    const made = {};
    for (const kind of ['model', 'lex', 'vocab']) {
      const raw = Buffer.from(kind.toUpperCase() + '-' + from + '-' + to);
      const stored = kind === 'vocab' ? gzipSync(raw) : raw;
      const size = kind === 'model' ? partSize : stored.length;
      const parts = [];
      for (let at = 0, i = 0; at < stored.length; at += size, i++) {
        const path = `models/${from}-${to}/${sha(stored).slice(0, 16)}-${kind}-${i}.bin`;
        files.set(SITE + path, stored.subarray(at, at + size));
        parts.push(path);
      }
      made[kind] = { name: kind === 'model' ? `model.${from}${to}.intgemm.alphas.bin` : kind + '.spm', size: stored.length, sha256: sha(stored), gzip: kind === 'vocab', parts };
    }
    return { from, to, files: made };
  });
  const registry = { format: 'idgram-bergamot/1', runtime: { module: 'runtime/translator.js', worker: 'runtime/worker/translator-worker.js' }, models };
  files.set(SITE + 'registry.json', Buffer.from(JSON.stringify(registry)));
  const fetched = [];
  const fetcher = async (url) => {
    fetched.push(String(url));
    const body = files.get(String(url));
    return body ? new Response(body) : new Response('no', { status: 404 });
  };
  return { files, registry, fetcher, fetched };
}
function fakeCaches() {
  const store = new Map();
  const cache = {
    match: async (url) => (store.has(String(url)) ? new Response(store.get(String(url))) : undefined),
    put: async (url, response) => { store.set(String(url), new Uint8Array(await response.arrayBuffer())); },
    delete: async (url) => store.delete(typeof url === 'string' ? url : url.url),
    keys: async () => [...store.keys()].map((url) => ({ url }))
  };
  return { open: async () => cache, store };
}
const browser = (caches = fakeCaches()) => ({
  location: { href: 'https://site.test/bbs/' }, WebAssembly: {}, Worker: function Worker() {}, crypto: globalThis.crypto, caches
});
/** The package's API, as far as the board uses it: BatchTranslator(options, backing), translate, delete. */
function fakeRuntime() {
  const log = { created: 0, deleted: 0, loaded: [], options: null };
  class TranslatorBacking {
    // The real one posts its options to the worker ("initialize"): they must survive structuredClone.
    constructor(options) { structuredClone(options); this.options = options; this.registry = this.loadModelRegistery(); }
  }
  class BatchTranslator {
    constructor(options, backing) {
      log.created++; log.options = options; this.backing = backing; this.models = new Map();
      log.backingOnerror = typeof backing.onerror;
    }
    async model(from, to) {
      const key = from + '-' + to;
      if (!this.models.has(key)) {
        this.models.set(key, this.backing.loadTranslationModel({ from, to }).then((m) => {
          log.loaded.push({ key, model: text(m.model), shortlist: text(m.shortlist), vocabs: m.vocabs.map(text), config: m.config });
          return m;
        }));
      }
      return this.models.get(key);
    }
    async translate({ from, to, text: words }) {
      const list = await this.backing.registry;
      const steps = list.some((m) => m.from === from && m.to === to) ? [[from, to]] : [[from, 'en'], ['en', to]];
      for (const [a, b] of steps) await this.model(a, b);
      return { target: { text: `[${to}] ${words}` } };
    }
    delete() { log.deleted++; }
  }
  return { log, module: { BatchTranslator, TranslatorBacking } };
}

test('checkRegistry keeps every path on the site and every file with its SHA-256', () => {
  const { registry } = site([['ja', 'en']]);
  const root = new URL(SITE);
  assert.equal(checkRegistry(registry, root).models[0].files.vocab.gzip, true);
  const bad = (change) => { const copy = structuredClone(registry); change(copy); assert.throws(() => checkRegistry(copy, root)); };
  bad((r) => { r.format = 'other'; });
  bad((r) => { r.runtime.module = 'https://elsewhere.test/translator.js'; });
  bad((r) => { r.runtime.worker = '../worker.js'; });
  bad((r) => { r.runtime.worker = '/other/worker.js'; });
  bad((r) => { r.models[0].files.model.parts = ['//elsewhere.test/x.bin']; });
  bad((r) => { r.models[0].files.vocab.sha256 = 'abc'; });
  bad((r) => { r.models[0].useShortlist = true; r.models[0].files.lex.sha256 = 'abc'; }); // checked when used
  assert.equal(checkRegistry({ ...registry, models: [{ ...registry.models[0], files: { ...registry.models[0].files, lex: undefined } }] }, root).models.length, 1);
  bad((r) => { delete r.models[0].files.vocab; });
  bad((r) => { r.models.push(structuredClone(r.models[0])); });
});

test('a pair is fetched only when allowed, checked, unpacked, and then kept in the browser', async () => {
  const s = site([['ko', 'en'], ['en', 'ja']]);
  const caches = fakeCaches();
  const rt = fakeRuntime();
  const bergamot = createBergamot({ base: '/bergamot/', win: browser(caches), fetcher: s.fetcher, loadRuntime: async () => rt.module });
  assert.equal(await bergamot.probe(), true);
  assert.deepEqual(bergamot.languages(), ['en', 'ja', 'ko']);
  assert.equal(bergamot.canTranslate('ko', 'ja'), true); // through English
  assert.equal(bergamot.canTranslate('ja', 'ko'), false);
  const all = s.registry.models.flatMap((m) => [m.files.model, m.files.vocab]).reduce((n, f) => n + f.size, 0);
  assert.equal(await bergamot.bytesNeeded('ko', 'ja'), all);
  await assert.rejects(bergamot.translate(['안녕'], 'ko', 'ja'), (e) => e instanceof NeedsDownload && e.bytes === all);
  assert.deepEqual(s.fetched, [SITE + 'registry.json']); // nothing big before the reader agreed

  assert.deepEqual(await bergamot.translate(['안녕', '세계'], 'ko', 'ja', { download: true }), ['[ja] 안녕', '[ja] 세계']);
  // No shortlist (an empty one) unless the registry says useShortlist; lex is not fetched.
  assert.deepEqual(rt.log.loaded.map((l) => [l.key, l.model, l.shortlist, l.vocabs]), [
    ['ko-en', 'MODEL-ko-en', '', ['VOCAB-ko-en']],
    ['en-ja', 'MODEL-en-ja', '', ['VOCAB-en-ja']]
  ]);
  assert.ok(!s.fetched.some((url) => url.includes('-lex-')));
  assert.equal(rt.log.loaded[0].config['gemm-precision'], 'int8shiftAlphaAll');
  assert.equal(rt.log.options.workerUrl, SITE + 'runtime/worker/translator-worker.js');
  assert.equal(rt.log.backingOnerror, 'function');
  assert.equal(await bergamot.bytesNeeded('ko', 'ja'), 0);

  // The next visit: from Cache Storage, nothing fetched but the registry.
  const again = createBergamot({ base: '/bergamot/', win: browser(caches), fetcher: s.fetcher, loadRuntime: async () => fakeRuntime().module });
  await again.probe();
  const before = s.fetched.length;
  assert.equal(await again.bytesNeeded('ko', 'ja'), 0);
  assert.deepEqual(await again.translate(['안녕'], 'ko', 'ja'), ['[ja] 안녕']);
  assert.equal(s.fetched.length, before);
});

test('a file that does not match its SHA-256 is refused and dropped from the cache', async () => {
  const s = site([['de', 'en']]);
  s.registry.models[0].useShortlist = true;
  s.files.set(SITE + 'registry.json', Buffer.from(JSON.stringify(s.registry)));
  const caches = fakeCaches();
  const lex = s.registry.models[0].files.lex.parts[0];
  s.files.set(SITE + lex, Buffer.from('LEX-de-XX'));
  const bergamot = createBergamot({ base: SITE, win: browser(caches), fetcher: s.fetcher, loadRuntime: async () => fakeRuntime().module });
  await bergamot.probe();
  await assert.rejects(bergamot.translate(['Hallo'], 'de', 'en', { download: true }), /not the file the registry names/);
  assert.equal(caches.store.has(SITE + lex), false);
});

test('past maxLoaded pairs the worker is started afresh (its memory freed)', async () => {
  const s = site([['de', 'en'], ['fr', 'en']]);
  const rt = fakeRuntime();
  const bergamot = createBergamot({ base: SITE, win: browser(), fetcher: s.fetcher, loadRuntime: async () => rt.module, maxLoaded: 1 });
  await bergamot.probe();
  await bergamot.translate(['Hallo'], 'de', 'en', { download: true });
  await bergamot.translate(['Bonjour'], 'fr', 'en', { download: true });
  assert.equal(rt.log.created, 2);
  assert.equal(rt.log.deleted, 1);
});

test('not offered where it cannot run or the site has no models', async () => {
  const s = site([['de', 'en']]);
  const noWasm = { ...browser(), WebAssembly: undefined };
  assert.equal(await createBergamot({ base: SITE, win: noWasm, fetcher: s.fetcher }).probe(), false);
  const none = async () => new Response('no', { status: 404 });
  assert.equal(await createBergamot({ base: SITE, win: browser(), fetcher: none }).probe(), false);
  const broken = createBergamot({ base: SITE, win: browser(), fetcher: s.fetcher, loadRuntime: async () => ({}) });
  await broken.probe();
  await assert.rejects(broken.translate(['Hallo'], 'de', 'en', { download: true }), /runtime is not usable/);
});

test('the translator: Bergamot after the browser, asking before a download, the server instead of one', async () => {
  const s = site([['es', 'en'], ['en', 'ja']]);
  const make = (serviceUrl = null, fetcher = s.fetcher) => {
    const bergamot = createBergamot({ base: SITE, win: browser(), fetcher: s.fetcher, loadRuntime: async () => fakeRuntime().module });
    return createTranslator({ serviceUrl, bergamot, win: {}, fetcher });
  };
  const spanish = ['Hola, ¿cómo estás?', 'Muy bien, gracias'];

  const alone = make();
  assert.equal(alone.available, false);
  assert.equal(await alone.probe(), true);
  assert.deepEqual(alone.engines, ['bergamot']);
  await assert.rejects(alone.translate(spanish, 'ja'), (e) => e.code === 'download' && e.bytes > 0);
  await assert.rejects(alone.translate(spanish, 'ja', { download: true }), (e) => e.code === 'download'); // not pressed
  const out = await alone.translate(spanish, 'ja', { userAction: true, download: true });
  assert.equal(out.engine, 'bergamot');
  assert.equal(out.source, 'es');
  assert.deepEqual(out.results.map((r) => r.text), ['[ja] Hola, ¿cómo estás?', '[ja] Muy bien, gracias']);
  // Here now: the next ones go without asking.
  assert.equal((await alone.translate(['La casa es muy grande y bonita'], 'ja')).engine, 'bergamot');
  // A language it has no model for, or cannot tell.
  await assert.rejects(alone.translate(['Der Hund ist nicht hier'], 'ja'), /この言語を翻訳できません|cannot be translated/);
  await assert.rejects(alone.translate(['GM'], 'ja'), /この文の言語が分かりませんでした|Could not tell the language/);
  // Offered only what Bergamot can do: a language it can tell, with models for it.
  assert.equal(alone.offers('Hola, ¿cómo estás? Muy bien', 'ja'), true);
  assert.equal(alone.offers('【雑談】42GRAM BBS 総合 Part1', 'ja'), false); // names in Latin letters, no words
  assert.equal(alone.offers('Der Hund ist nicht hier und ich bin müde', 'ja'), false); // no German model here
  assert.equal(alone.offers('これは日本語です', 'ja'), false);
  // A title of names and kanji, with its topic's body in Spanish: taken as Spanish.
  assert.equal(alone.offers('【雑談】42GRAM BBS 総合 Part1', 'ja', 'es'), true);
  const hinted = await alone.translate(['【雑談】42GRAM BBS 総合 Part1'], 'ja', { hint: 'es' });
  assert.equal(hinted.source, 'es');

  // With a translation server, a model not fetched yet is not asked for: the server translates.
  const calls = [];
  const server = async (url, init) => {
    if (!String(url).startsWith('https://tr.test')) return s.fetcher(url, init);
    const body = JSON.parse(init.body);
    calls.push(body);
    return new Response(JSON.stringify({ results: body.texts.map((t) => ({ text: 'S:' + t, source: 'es' })) }));
  };
  const both = make('https://tr.test', server);
  await both.probe();
  assert.equal(both.offers('Der Hund ist nicht hier und ich bin müde', 'ja'), true); // the server tells the language
  const viaServer = await both.translate(spanish, 'ja');
  assert.equal(viaServer.engine, 'server');
  assert.equal(calls.length, 1);
});

test('two translations at once fetch each file once', async () => {
  const s = site([['de', 'en']]);
  const bergamot = createBergamot({ base: SITE, win: browser(), fetcher: s.fetcher, loadRuntime: async () => fakeRuntime().module });
  await bergamot.probe();
  const twice = { model: 0 };
  const watch = s.fetcher;
  const counting = async (url) => { if (String(url).includes('-model-')) twice.model++; return watch(url); };
  const again = createBergamot({ base: SITE, win: browser(), fetcher: counting, loadRuntime: async () => {
    // A runtime that asks for the same pair twice at once.
    const { module } = fakeRuntime();
    return { TranslatorBacking: module.TranslatorBacking, BatchTranslator: class extends module.BatchTranslator {
      async translate(request) { await Promise.all([this.backing.loadTranslationModel(request), this.backing.loadTranslationModel(request)]); return super.translate(request); }
    } };
  } });
  await again.probe();
  await again.translate(['Hallo'], 'de', 'en', { download: true });
  assert.equal(twice.model, 2); // its 2 parts, once each
  assert.equal(bergamot.usable, true);
});

test('an engine whose worker cannot start fails the translation instead of waiting for ever', async () => {
  const s = site([['de', 'en']]);
  class TranslatorBacking { constructor(options) { this.options = options; this.registry = this.loadModelRegistery(); } }
  class BatchTranslator {
    constructor(options) { this.options = options; }
    translate() { setTimeout(() => this.options.onerror(new Error('Could not initialise translation worker: CSP')), 5); return new Promise(() => {}); }
    delete() {}
  }
  const bergamot = createBergamot({ base: SITE, win: browser(), fetcher: s.fetcher, loadRuntime: async () => ({ BatchTranslator, TranslatorBacking }) });
  await bergamot.probe();
  await assert.rejects(bergamot.translate(['Hallo'], 'de', 'en', { download: true }), /Could not initialise translation worker/);
  // The next try starts a new engine.
  await assert.rejects(bergamot.translate(['Hallo'], 'de', 'en', { download: true }), /Could not initialise/);
});

test('a model with useShortlist gets its shortlist', async () => {
  const s = site([['de', 'en']]);
  s.registry.models[0].useShortlist = true;
  s.files.set(SITE + 'registry.json', Buffer.from(JSON.stringify(s.registry)));
  const rt = fakeRuntime();
  const bergamot = createBergamot({ base: SITE, win: browser(), fetcher: s.fetcher, loadRuntime: async () => rt.module });
  await bergamot.probe();
  await bergamot.translate(['Hallo'], 'de', 'en', { download: true });
  assert.equal(rt.log.loaded[0].shortlist, 'LEX-de-en');
});

test('a translation given back as written is not shown as one', async () => {
  const s = site([['zh', 'en']]);
  class TranslatorBacking { constructor(options) { this.options = options; this.registry = this.loadModelRegistery(); } }
  class BatchTranslator {
    constructor(options, backing) { this.backing = backing; }
    async translate({ from, to, text }) { await this.backing.loadTranslationModel({ from, to }); return { target: { text } }; }
    delete() {}
  }
  const bergamot = createBergamot({ base: SITE, win: browser(), fetcher: s.fetcher, loadRuntime: async () => ({ BatchTranslator, TranslatorBacking }) });
  const translator = createTranslator({ bergamot, win: {} });
  await translator.probe();
  await assert.rejects(translator.translate(['翻译测试'], 'en', { userAction: true, download: true }), /この文は訳せませんでした|could not be translated/);
});

test('after the engine fails (a WebAssembly abort), the next translation starts a new one', async () => {
  const s = site([['de', 'en']]);
  const rt = fakeRuntime();
  let fail = true;
  const module = { TranslatorBacking: rt.module.TranslatorBacking, BatchTranslator: class extends rt.module.BatchTranslator {
    async translate(request) {
      if (fail) { fail = false; throw new Error('RuntimeError: Aborted()'); }
      return super.translate(request);
    }
  } };
  const bergamot = createBergamot({ base: SITE, win: browser(), fetcher: s.fetcher, loadRuntime: async () => module });
  await bergamot.probe();
  await assert.rejects(bergamot.translate(['Hallo'], 'de', 'en', { download: true }), /Aborted/);
  assert.deepEqual(await bergamot.translate(['Hallo'], 'de', 'en', { download: true }), ['[en] Hallo']);
  assert.equal(rt.log.created, 2);
  assert.equal(rt.log.deleted, 1);
});

test('翻訳する言語: the languages Bergamot can translate into, and Traditional Chinese as its own', async () => {
  const s = site([['ja', 'en'], ['ko', 'en'], ['zh', 'en'], ['en', 'ja'], ['en', 'ko'], ['en', 'zh'], ['en', 'zh-Hant']]);
  const runtime = fakeRuntime();
  const bergamot = createBergamot({ base: SITE, win: browser(), fetcher: s.fetcher, loadRuntime: async () => runtime.module });
  const translator = createTranslator({ bergamot, win: {} });
  assert.deepEqual(translator.targets(), []); // not asked yet
  await translator.probe();
  // In TRANSLATE_TARGETS's order; English because models end in it.
  assert.deepEqual(translator.targets(), ['ja', 'en', 'ko', 'zh', 'zh-Hant']);
  // Japanese into Korean: through English (ja → en, en → ko).
  assert.equal(translator.offers('これは日本語のテストです', 'ko'), true);
  const ko = await translator.translate(['これは日本語のテストです'], 'ko', { userAction: true, download: true });
  assert.equal(ko.source, 'ja');
  assert.deepEqual(runtime.log.loaded.map((m) => m.key), ['ja-en', 'en-ko']);
  // Traditional Chinese has its own model (en → zh-Hant), not Simplified's.
  assert.equal(translator.offers('これは日本語のテストです', 'zh-Hant'), true);
  await translator.translate(['これは日本語のテストです'], 'zh-Hant', { userAction: true, download: true });
  assert.ok(runtime.log.loaded.some((m) => m.key === 'en-zh-Hant'));
  assert.ok(!runtime.log.loaded.some((m) => m.key === 'en-zh'));
  // zh-TW is the same as zh-Hant; Chinese to a Chinese reader (either script) is not translated.
  assert.equal(translator.offers('这是一个测试，我们一起看看', 'zh-TW'), false);
  assert.equal(translator.offers('這是一個測試，我們一起看看', 'zh'), false);
  // A language without a model into it here: not offered.
  assert.equal(translator.offers('これは日本語のテストです', 'fr'), false);
});

test('翻訳する言語 with the browser\'s own translation or a server: the usual list', async () => {
  const withServer = createTranslator({ serviceUrl: 'https://tr.test', win: {}, fetcher: async () => new Response('{}') });
  await withServer.probe();
  const list = withServer.targets();
  assert.ok(list.includes('ko') && list.includes('zh-Hant') && list.includes('th'));
  assert.deepEqual(list.slice(0, 3), ['ja', 'en', 'ko']);
  assert.deepEqual(createTranslator({ win: {} }).targets(), []);
  // A title the page knows is in the reader's language (kanji only, in a Japanese topic): not offered.
  assert.equal(withServer.offers('名言', 'ja', 'ja'), false);
  assert.equal(withServer.offers('名言', 'en', 'ja'), true);
});
