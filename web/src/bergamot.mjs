// SPDX-License-Identifier: AGPL-3.0-or-later
// Translation inside the reader's own browser with Bergamot, the engine of Firefox's
// translations (docs/TRANSLATION.md 「ブラウザーの中の翻訳（Bergamot）」). It runs wherever
// WebAssembly and workers do (Chrome on phones, Safari, Firefox, …), sends nothing anywhere,
// and costs the site nothing but static files.
//
// The engine and the models are files of the site itself, under one folder (`base`, e.g.
// /bergamot/): web/scripts/fetch-bergamot.mjs puts them in web/bergamot/ and the build copies
// them. Its registry.json lists them:
//   { format: 'idgram-bergamot/1',
//     runtime: { module: 'runtime/translator.js', worker: 'runtime/worker/translator-worker.js' },
//     models: [{ from: 'ja', to: 'en', files: { model, lex, vocab | srcvocab + trgvocab } }] }
// each file { name, size, sha256, gzip, parts: ['models/ja-en/…', …] } (parts: the stored bytes
// cut into pieces any static host takes; size and sha256 are of the stored bytes; gzip: they
// are gzip, unpacked here).
//
// The lexical shortlist ("lex") is not used unless a model says useShortlist: with it, a short
// phrase on its own came out garbled ("Good morning" → 「おおの朝」, tried with Mozilla's en-ja
// model, 2026-12-01), without it the same at about the same speed, and a few MB less to fetch.
//
// At most two language pairs are kept in the worker (one route through English): with four
// (zh-Hant, ja, fr, zh) the engine ran out of memory and aborted, on a PC (2026-12-01).
//
// A language pair's model (about 20–45 MB) is fetched only when the caller says so
// (`download`; the reader agreed), checked against its SHA-256, and kept in the browser's
// Cache Storage, so the next visit translates without fetching it again.

export const FORMAT = 'idgram-bergamot/1';
const CACHE = 'idgram-bergamot-v1';
const CODE = /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** Thrown when the models for a pair are not in this browser yet; `bytes`: how much to fetch. */
export class NeedsDownload extends Error {
  constructor(bytes) {
    super('download');
    this.name = 'NeedsDownload';
    this.code = 'download';
    this.bytes = bytes;
  }
}

/** The registry, checked: every path stays under `root` (same origin), every file has its hash. */
export function checkRegistry(data, root) {
  const fail = (what) => { throw new Error('bergamot registry: ' + what); };
  if (data?.format !== FORMAT) fail('format');
  const inside = (path) => {
    if (typeof path !== 'string' || !path || path.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.split('/').includes('..')) {
      fail('path ' + JSON.stringify(path));
    }
    const url = new URL(path, root);
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) fail('path ' + JSON.stringify(path));
    return path;
  };
  const runtime = { module: inside(data.runtime?.module), worker: inside(data.runtime?.worker) };
  if (!Array.isArray(data.models)) fail('models');
  const file = (f, what) => {
    if (!f || typeof f.name !== 'string' || !HEX64.test(f.sha256 || '') || !Number.isSafeInteger(f.size) || f.size <= 0 ||
      !Array.isArray(f.parts) || !f.parts.length) fail(what);
    return { name: f.name, size: f.size, sha256: f.sha256, gzip: f.gzip === true, parts: f.parts.map(inside) };
  };
  const seen = new Set();
  const models = data.models.map((m, i) => {
    if (!CODE.test(m?.from || '') || !CODE.test(m?.to || '') || m.from === m.to) fail('model ' + i);
    const key = m.from + '-' + m.to;
    if (seen.has(key)) fail('model ' + key + ' twice');
    seen.add(key);
    const f = m.files || {};
    const useShortlist = m.useShortlist === true;
    const files = { model: file(f.model, key + ' model') };
    if (useShortlist) files.lex = file(f.lex, key + ' lex');
    if (f.vocab) files.vocab = file(f.vocab, key + ' vocab');
    else { files.srcvocab = file(f.srcvocab, key + ' srcvocab'); files.trgvocab = file(f.trgvocab, key + ' trgvocab'); }
    const config = m.config && typeof m.config === 'object' ? Object.fromEntries(Object.entries(m.config)
      .filter(([k, v]) => /^[a-z][a-z0-9-]*$/.test(k) && ['string', 'number', 'boolean'].includes(typeof v))) : {};
    return { from: m.from, to: m.to, files, config, useShortlist };
  });
  return { runtime, models };
}

const filesOf = (model) => Object.values(model.files);
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Bergamot for this page. `base`: the folder with registry.json (relative to the page or
 * absolute, on the page's own origin). probe() reads the registry (small); nothing big is
 * fetched until translate(…, { download: true }).
 */
export function createBergamot({ base, win = globalThis, fetcher = (...args) => globalThis.fetch(...args),
  loadRuntime = (url) => import(/* @vite-ignore */ url), maxLoaded = 2 } = {}) {
  const root = new URL(base, win.location?.href);
  const href = (path) => new URL(path, root).href;
  let registry = null;
  let usable = null;
  const verified = new Set(); // sha256 of files fetched and checked in this visit
  let runtime = null; // Promise of { translator, loaded: Set of 'from-to' in the worker, pending }
  let current = null; // what `runtime` resolved to

  const canRun = () => typeof win.WebAssembly === 'object' && typeof win.Worker === 'function' &&
    typeof win.crypto?.subtle?.digest === 'function';
  const store = async () => {
    try { return win.caches ? await win.caches.open(CACHE) : null; } catch { return null; }
  };
  const find = (from, to) => registry.models.find((m) => m.from === from && m.to === to) || null;
  /** The models from → to: one, or two through English; null when there are none. */
  function route(from, to) {
    if (!registry || from === to) return null;
    const direct = find(from, to);
    if (direct) return [direct];
    if (from === 'en' || to === 'en') return null;
    const first = find(from, 'en'), second = find('en', to);
    return first && second ? [first, second] : null;
  }
  async function cached(file, cache) {
    if (verified.has(file.sha256)) return true;
    if (!cache) return false;
    try {
      for (const part of file.parts) if (!(await cache.match(href(part)))) return false;
      return true;
    } catch { return false; }
  }
  /** Bytes still to fetch for the models (0: all here, or already in the worker). */
  async function need(models, loaded) {
    const cache = await store();
    let bytes = 0;
    for (const model of models) {
      if (loaded?.has(model.from + '-' + model.to)) continue;
      for (const file of filesOf(model)) if (!(await cached(file, cache))) bytes += file.size;
    }
    return bytes;
  }
  async function part(url, cache) {
    const hit = cache ? await cache.match(url).catch(() => null) : null;
    if (hit) return new Uint8Array(await hit.arrayBuffer());
    const response = await fetcher(url, { credentials: 'omit' });
    if (!response.ok) throw new Error('bergamot: ' + response.status + ' for ' + url);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (cache) await cache.put(url, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {});
    return bytes;
  }
  // One fetch per file even when two translations ask for it at once (kept only while it runs).
  const fetching = new Map();
  function bytesOf(file) {
    if (!fetching.has(file.sha256)) {
      fetching.set(file.sha256, fetchFile(file).finally(() => fetching.delete(file.sha256)));
    }
    return fetching.get(file.sha256).then((buffer) => buffer.slice(0));
  }
  /** A file's bytes (fetched or from the cache), checked, unpacked. */
  async function fetchFile(file) {
    const cache = await store();
    const pieces = [];
    for (const path of file.parts) pieces.push(await part(href(path), cache));
    const all = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of pieces) { all.set(p, at); at += p.length; }
    const sum = hex(await win.crypto.subtle.digest('SHA-256', all));
    if (all.length !== file.size || sum !== file.sha256) {
      if (cache) for (const path of file.parts) await cache.delete(href(path)).catch(() => {});
      throw new Error('bergamot: ' + file.name + ' is not the file the registry names');
    }
    verified.add(file.sha256);
    if (!file.gzip) return all.buffer;
    const Stream = win.DecompressionStream || globalThis.DecompressionStream;
    if (typeof Stream !== 'function') throw new Error('bergamot: no DecompressionStream');
    return new Response(new Blob([all]).stream().pipeThrough(new Stream('gzip'))).arrayBuffer();
  }
  /** Drops cached pieces the registry no longer names (an updated model). */
  async function prune() {
    const cache = await store();
    if (!cache) return;
    const wanted = new Set(registry.models.flatMap((m) => filesOf(m).flatMap((f) => f.parts.map(href))));
    try { for (const request of await cache.keys()) if (!wanted.has(request.url)) await cache.delete(request); } catch { /* next time */ }
  }

  function start() {
    return (async () => {
      const mod = await loadRuntime(href(registry.runtime.module));
      const { BatchTranslator, TranslatorBacking } = mod || {};
      if (typeof BatchTranslator !== 'function' || typeof TranslatorBacking !== 'function') throw new Error('bergamot: the runtime is not usable');
      const loaded = new Set();
      const list = registry.models.map((m) => ({ from: m.from, to: m.to }));
      const models = registry.models;
      // Models from this site's own files (the package's own backing would fetch Mozilla's list).
      // Both spellings: the package's code says loadModelRegistery, its README loadModelRegistry.
      class SiteBacking extends TranslatorBacking {
        loadModelRegistery() { return Promise.resolve(list); }
        loadModelRegistry() { return Promise.resolve(list); }
        async loadTranslationModel({ from, to }) {
          const model = models.find((m) => m.from === from && m.to === to);
          if (!model) throw new Error('bergamot: no model ' + from + '-' + to);
          const f = model.files;
          const vocabFiles = f.vocab ? [f.vocab] : [f.srcvocab, f.trgvocab];
          const [modelBytes, ...vocabs] = await Promise.all([f.model, ...vocabFiles].map(bytesOf));
          // No shortlist: an empty one (the engine then decodes over the whole vocabulary).
          const shortlist = f.lex ? await bytesOf(f.lex) : new ArrayBuffer(0);
          loaded.add(from + '-' + to);
          // Models with "alphas" in their name carry their quantisation scales (Firefox's models).
          const precision = /alphas/.test(f.model.name) ? 'int8shiftAlphaAll' : 'int8shiftAll';
          return { model: modelBytes, shortlist, vocabs, config: { 'gemm-precision': precision, ...model.config } };
        }
      }
      // The engine reports a worker that could not start (or died) only to onerror, and the
      // translations waiting for it would wait for ever: they are failed here instead.
      const made = { loaded, pending: new Set(), translator: null };
      const onerror = (error) => {
        const failure = error instanceof Error ? error : new Error('bergamot: the engine stopped');
        for (const reject of made.pending) reject(failure);
        made.pending.clear();
        drop(made);
      };
      // The backing's options go to the worker (postMessage): only plain values there; its
      // onerror is set on it afterwards.
      const options = { workerUrl: href(registry.runtime.worker), registryUrl: href('registry.json'), pivotLanguage: 'en',
        workers: 1, batchSize: 8, cacheSize: 0, downloadTimeout: 0 };
      const backing = new SiteBacking(options);
      backing.onerror = onerror;
      made.translator = new BatchTranslator({ ...options, onerror }, backing);
      current = made;
      return made;
    })();
  }
  /** Stops an engine; the next translation starts a new one. */
  function drop(made) {
    try { made.translator?.delete(); } catch { /* gone */ }
    if (current === made) { runtime = null; current = null; }
  }
  async function engine(models) {
    if (runtime) {
      const now = await runtime.catch(() => null);
      // Each pair in the worker holds its model in memory: start afresh past `maxLoaded`.
      const keys = new Set([...(now?.loaded || []), ...models.map((m) => m.from + '-' + m.to)]);
      if (!now || keys.size > maxLoaded) {
        try { now?.translator.delete(); } catch { /* gone */ }
        runtime = null;
      }
    }
    runtime ||= start();
    try { return await runtime; } catch (error) { runtime = null; throw error; }
  }

  return {
    get usable() { return usable === true; },
    /** Reads registry.json; true when this browser can use Bergamot with the site's models. */
    async probe() {
      try {
        if (!canRun()) throw new Error('no WebAssembly / Worker / crypto.subtle');
        const response = await fetcher(href('registry.json'), { credentials: 'omit', cache: 'no-cache' });
        if (!response.ok) throw new Error(String(response.status));
        registry = checkRegistry(await response.json(), root);
        usable = registry.models.length > 0;
      } catch {
        registry = null;
        usable = false;
      }
      if (usable) prune();
      return usable;
    },
    /** The languages it can translate from and into (directly or through English). */
    languages() {
      return registry ? [...new Set(registry.models.flatMap((m) => [m.from, m.to]))].sort() : [];
    },
    /** The languages it can translate into (some model ends in them: English, and en → X). */
    targets() {
      return registry ? [...new Set(registry.models.map((m) => m.to))].sort() : [];
    },
    canTranslate: (from, to) => Boolean(route(from, to)),
    /** Bytes still to fetch before from → to can be translated (0: ready). */
    async bytesNeeded(from, to) {
      const models = route(from, to);
      if (!models) throw new Error('bergamot: no models for ' + from + ' → ' + to);
      const now = runtime ? await runtime.catch(() => null) : null;
      return need(models, now?.loaded);
    },
    /** The texts translated, in order. Throws NeedsDownload unless `download` or nothing is to fetch. */
    async translate(texts, from, to, { download = false } = {}) {
      const models = route(from, to);
      if (!models) throw new Error('bergamot: no models for ' + from + ' → ' + to);
      if (!download) {
        const bytes = await this.bytesNeeded(from, to);
        if (bytes > 0) throw new NeedsDownload(bytes);
      }
      const made = await engine(models);
      const { translator, pending } = made;
      let out;
      try {
        out = await Promise.all(texts.map((text) => new Promise((resolve, reject) => {
          pending.add(reject);
          translator.translate({ from, to, text, html: false }).then(resolve, reject).finally(() => pending.delete(reject));
        })));
      } catch (error) {
        // A WebAssembly abort (out of memory, a model it cannot run) leaves the worker broken:
        // the next try starts afresh.
        drop(made);
        throw error;
      }
      return out.map((response) => {
        if (typeof response?.target?.text !== 'string') throw new Error('bergamot: no translation in the answer');
        return response.target.text;
      });
    }
  };
}
