// SPDX-License-Identifier: AGPL-3.0-or-later
// Translating 42GRAM's posts for reading (docs/TRANSLATION.md 「42GRAM」). The same engines as
// 42GRAM BBS (translate.mjs: the browser's own translation, Bergamot in the page, a translation
// server) and the same choices, kept with the other preferences (idgram.preferences.v1):
// 翻訳する言語 (translateTo) and 自動で翻訳する (autoTranslate). The record keeps the original;
// nothing here is written anywhere.
//
//   const translation = createPostTranslation({ doc, win, bergamotUrl, serviceUrl, onRedraw });
//   translation.block(key, text, makeText, hint)   the post's words (made by makeText) and, under
//                                            them, 「翻訳する」 / 「機械翻訳（英語 → 日本語） 原文を表示」 …
//   translation.quoteNode(key, text, make, hint)   words shown elsewhere (a quote card): translated
//                                            when the post is, with no buttons
//   (hint: the language to take when the words alone do not tell, as "test8-編集": the author's)
//   translation.offerNode()                  the one notice of a page when 自動で翻訳する needs a
//                                            download (empty otherwise)
//   translation.settings()                   what 設定 shows: 翻訳する言語 and 自動で翻訳する
//
// A key is a post's id; the same post shown twice (a post and its ReCAW) shares it. What is
// drawn is kept, so a finished translation changes those words in place (no redraw of the page).
import { T, language, locale } from './i18n/index.mjs';
import { createBergamot } from './bergamot.mjs';
import { createPreferences } from './preferences.mjs';
import { applyTranslation, createTranslator, guessSourceLanguage, languageName, splitForTranslation, translatablePieces } from './translate.mjs';

/** The words of a post that are translated (URLs, @names and anchors left out), to tell its language. */
const wordsOf = (text) => splitForTranslation(text).filter((part) => !part.keep).map((part) => part.text).join('\n');

export function createPostTranslation({
  doc = globalThis.document, win = globalThis.window, translator = null, bergamotUrl = null, serviceUrl = null,
  onRedraw = () => {}
} = {}) {
  const engine = translator || createTranslator({
    serviceUrl, win, bergamot: bergamotUrl ? createBergamot({ base: bergamotUrl, win }) : null
  });
  const store = () => { try { return createPreferences(win.localStorage); } catch { return null; } };
  const saved = store();
  let translateTo = saved?.translateTo ?? null;
  let auto = saved?.autoTranslate ?? false;
  let targetList = [];
  // Nothing is offered until probe() has asked what this browser can do: before that the
  // languages it translates into are not known, and 翻訳する言語 could not be followed.
  let probed = false;

  const tr = new Map();     // key → { status: 'busy' | 'done' | 'failed' | 'download', … }
  const shown = new Set();  // keys shown translated
  const blocks = new WeakMap();
  let gen = 0;              // goes up when 翻訳する言語 changes: what was on its way is dropped
  let arrivals = 0;         // models that finished loading so far

  const available = () => probed && engine.available;
  /** The language posts are translated into: 翻訳する言語 when this page can, else the display language. */
  const target = () => (translateTo && targetList.includes(translateTo) ? translateTo : language());
  const offers = (text, hint = null) => available() && (engine.offers ? engine.offers(wordsOf(text), target(), hint) : false);
  const sizeText = (bytes) => T('約 {mb} MB', { mb: String(Math.max(1, Math.round(bytes / 1e6))) });
  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };
  const button = (text, onClick) => {
    const node = el('button', 'post-tr-button', text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  };
  const keep = (node, draw) => { blocks.set(node, draw); return node; };
  /** Draws again what shows `key`. */
  function refresh(key) {
    for (const node of doc.querySelectorAll('[data-tr-key]')) {
      if (node.dataset.trKey === key && blocks.has(node)) node.replaceWith(blocks.get(node)());
    }
  }

  // A few at a time; one language after another (Bergamot keeps two languages' models in memory).
  const waiting = [];
  let working = 0, lastLang = null;
  function queue(key, text, options = {}) {
    waiting.push({ run: () => translateKey(key, text, options), lang: guessSourceLanguage(wordsOf(text), options.hint || null) || '' });
    pump();
  }
  function pump() {
    while (working < 2 && waiting.length) {
      const same = waiting.findIndex((w) => w.lang === lastLang);
      const { run, lang } = waiting.splice(same >= 0 ? same : 0, 1)[0];
      lastLang = lang;
      working++;
      Promise.resolve().then(run).catch(() => {}).finally(() => { working--; pump(); });
    }
  }
  async function translateKey(key, text, { userAction = false, download = false, bytes = 0, hint = null } = {}) {
    const have = tr.get(key);
    if (have?.status === 'busy') return;
    if (have?.status === 'done') { shown.add(key); refresh(key); return; }
    const pieces = translatablePieces(text);
    if (!pieces.length) return;
    tr.set(key, { status: 'busy', loading: download ? bytes : 0 });
    shown.add(key);
    refresh(key);
    const seen = arrivals, started = gen;
    let out = null, error = null;
    try { out = await engine.translate(pieces, target(), { userAction, download, hint }); } catch (thrown) { error = thrown || new Error(); }
    if (started !== gen) return; // 翻訳する言語 changed meanwhile
    if (out) {
      tr.set(key, { status: 'done', map: new Map(pieces.map((piece, i) => [piece, out.results[i].text])), source: out.source, same: out.same });
    } else if (error?.code === 'download' && !download && arrivals !== seen) {
      // A model arrived while this one was asking: try again (it is likely the same one).
      tr.delete(key);
      queue(key, text, { userAction, hint });
      return;
    } else if (error?.code === 'download') {
      // Bergamot's model for this language is not in this browser yet: ask first (it is big).
      // Asked by itself (自動で翻訳する): one notice for the page (offerNode), a short button here.
      tr.set(key, { status: 'download', bytes: error.bytes, text, hint, auto: !userAction });
    } else if (!userAction) {
      // Started by itself (自動で翻訳する) and could not be done (a language not told, none of
      // the engines for it): nothing is said; 「翻訳する」 stays, and pressing it says why.
      tr.set(key, { status: 'skipped' });
    } else {
      tr.set(key, { status: 'failed', error: error?.message || T('翻訳できませんでした。') });
    }
    refresh(key);
    refresh('offer');
    // The model is here now: the others that waited for it are translated too.
    if (download && tr.get(key)?.status === 'done') {
      arrivals++;
      for (const [other, what] of [...tr]) {
        if (what.status !== 'download') continue;
        tr.delete(other);
        queue(other, what.text, { hint: what.hint });
      }
      refresh('offer');
      if (auto) onRedraw(); // the posts not tried yet start on the redraw
    }
  }
  /** 「翻訳する」 / 「翻訳しています…」 / 「機械翻訳（英語 → 日本語） 原文を表示」 … for `key`, or null. */
  function row(key, text, hint) {
    const done = tr.get(key)?.status === 'skipped' ? null : tr.get(key);
    if (!done && !offers(text, hint)) return null;
    const line = el('div', 'post-tr');
    const name = (code) => languageName(code, locale());
    if (!done) {
      line.append(button(T('翻訳する'), () => translateKey(key, text, { userAction: true, hint })));
    } else if (done.status === 'busy') {
      line.append(el('span', 'post-tr-note', done.loading ? T('翻訳データを読み込んでいます…（{size}）', { size: sizeText(done.loading) }) : T('翻訳しています…')));
    } else if (done.status === 'download') {
      // Once per language on this device: the model comes from this site, then stays in the browser.
      const load = () => { tr.delete(key); translateKey(key, text, { userAction: true, download: true, bytes: done.bytes, hint }); };
      if (done.auto) line.append(button(T('読み込んで翻訳（{size}）', { size: sizeText(done.bytes) }), load));
      else {
        line.append(el('span', 'post-tr-note', T('訳すには、翻訳データ（{size}）をこの端末に一度読み込みます。次からはすぐに訳せます。', { size: sizeText(done.bytes) }) + ' '),
          button(T('読み込んで翻訳'), load));
      }
    } else if (done.status === 'failed') {
      line.append(el('span', 'post-tr-note error', done.error + ' '),
        button(T('もう一度'), () => { tr.delete(key); translateKey(key, text, { userAction: true, hint }); }));
    } else if (done.same) {
      line.append(el('span', 'post-tr-note', done.source ? T('{lang}の文なので、翻訳はありません。', { lang: name(done.source) }) : T('翻訳はありません。')));
    } else if (shown.has(key)) {
      line.append(el('span', 'post-tr-note', done.source ? T('機械翻訳（{from} → {to}）', { from: name(done.source), to: name(target()) }) : T('機械翻訳')),
        button(T('原文を表示'), () => { shown.delete(key); refresh(key); }));
    } else {
      line.append(button(T('翻訳を表示'), () => { shown.add(key); refresh(key); }));
    }
    return line;
  }
  /** The words to show for `key`: translated when the reader chose to. */
  function words(key, text) {
    const done = tr.get(key);
    return shown.has(key) && done?.status === 'done' && !done.same ? { text: applyTranslation(text, done.map), translated: true } : { text, translated: false };
  }
  function mark(node, translated) {
    if (!translated || !node) return node;
    node.classList.add('translated');
    node.lang = target();
    return node;
  }
  const autoStart = (key, text, hint) => {
    if (auto && !tr.has(key) && offers(text, hint)) queue(key, text, { hint });
  };

  return {
    get available() { return available(); },
    target,
    /** The post's words (makeText(words) → a node) with the translation row under them. */
    block(key, text, makeText, hint = null) {
      const draw = () => {
        const box = el('div', 'post-textblock');
        box.dataset.trKey = key;
        const shownWords = words(key, text);
        box.append(mark(makeText(shownWords.text), shownWords.translated));
        const line = row(key, text, hint);
        if (line) box.append(line);
        return keep(box, draw);
      };
      autoStart(key, text, hint);
      return draw();
    },
    /** Words shown in another post's card (a quote): translated when this post is; no buttons. */
    quoteNode(key, text, makeNode, hint = null) {
      const draw = () => {
        const shownWords = words(key, text);
        const node = mark(makeNode(shownWords.text), shownWords.translated);
        node.dataset.trKey = key;
        return keep(node, draw);
      };
      autoStart(key, text, hint);
      return draw();
    },
    /** The page's notice when 自動で翻訳する waits for a download (empty when nothing waits). */
    offerNode() {
      const draw = () => {
        const box = el('div', 'post-tr post-tr-offer');
        box.dataset.trKey = 'offer';
        const first = [...tr].find(([, what]) => what.status === 'download' && what.auto);
        if (first) {
          const [key, what] = first;
          box.append(el('span', 'post-tr-note', T('訳すには、翻訳データ（{size}）をこの端末に一度読み込みます。次からはすぐに訳せます。', { size: sizeText(what.bytes) }) + ' '),
            button(T('読み込んで翻訳'), () => {
              tr.delete(key);
              translateKey(key, what.text, { userAction: true, download: true, bytes: what.bytes, hint: what.hint });
            }));
        }
        return keep(box, draw);
      };
      return draw();
    },
    /** For 設定: 翻訳する言語 (options and the choice) and 自動で翻訳する. */
    settings() {
      const options = [{ id: '', label: T('表示言語と同じ（{lang}）', { lang: languageName(language(), locale()) }) }];
      for (const code of targetList) {
        if (code === language()) continue;
        // In its own language (to be found by its readers), and in the screen's.
        const native = languageName(code, code), here = languageName(code, locale());
        options.push({ id: code, label: native === here ? native : T('{native}（{name}）', { native, name: here }) });
      }
      return { options, value: target() === language() ? '' : target(), auto };
    },
    /** 翻訳する言語 chosen (a code, or null for the display language); kept with the preferences. */
    setTarget(code) {
      try { store()?.set({ translateTo: code || null }); } catch { /* this visit only */ }
      this.follow({ translateTo: code || null });
    },
    /** 自動で翻訳する on or off; kept with the preferences. */
    setAuto(on) {
      try { store()?.set({ autoTranslate: Boolean(on) }); } catch { /* this visit only */ }
      this.follow({ autoTranslate: Boolean(on) });
    },
    /**
     * The choices changed (here, or in another tab: call with nothing to read them again).
     * A new 翻訳する言語 drops the translations into the old one, the ones on their way too.
     */
    follow(next = null) {
      const now = next ?? store() ?? {};
      const before = target(), wasAuto = auto;
      if ('translateTo' in now) translateTo = now.translateTo ?? null;
      if ('autoTranslate' in now) auto = Boolean(now.autoTranslate);
      const changed = target() !== before;
      if (changed) {
        gen++;
        tr.clear();
        shown.clear();
        waiting.length = 0;
      }
      if (changed || auto !== wasAuto) onRedraw();
    },
    /** Asks what this browser can do (once); the page is drawn again when that changed. */
    async probe() {
      try { await engine.probe?.(); } catch { /* none */ }
      targetList = engine.available ? (engine.targets?.() || []) : [];
      probed = true;
      if (engine.available) onRedraw();
      return engine.available;
    }
  };
}
