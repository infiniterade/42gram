// SPDX-License-Identifier: AGPL-3.0-or-later
// Translating posts for reading (docs/TRANSLATION.md). The record keeps the original;
// nothing here is written anywhere. Used by 42GRAM BBS; made to be used by 42GRAM too.
//
//   guessLanguage / needsTranslation   whether to offer 「翻訳する」 (from the letters used)
//   splitForTranslation / applyTranslation   what is translated (words) and what is kept
//                                        (line breaks, URLs, >> anchors, @names)
//   guessSourceLanguage                 the language to translate from, for an engine that cannot
//                                        tell it itself (Bergamot): ja, zh, zh-Hant, ko, uk, ru, es, …
//   createTranslator                    the browser's own translation (desktop Chrome), else
//                                        Bergamot in the page (bergamot.mjs, any browser), else the
//                                        site's translation server (translator/), else none
import { T } from './i18n/index.mjs';
import { NeedsDownload } from './bergamot.mjs';

export { NeedsDownload };

const base = (code) => String(code || '').split('-')[0].toLowerCase();
// The code Bergamot's models use for a language to translate into: Traditional Chinese keeps its
// own ('zh-Hant': another model than Simplified 'zh'), the others their first part ('pt-BR' → 'pt').
const modelCode = (code) => (/^zh-(?:hant|tw|hk|mo)$/i.test(String(code || '')) ? 'zh-Hant' : base(code));

/**
 * 「翻訳する言語」 offered where the translation does not list its own (the browser's, a
 * translation server): the languages the site reads from (scripts/fetch-bergamot.mjs) and the
 * server takes (translator/). Bergamot offers the ones it has models for.
 */
export const TRANSLATE_TARGETS = Object.freeze(['ja', 'en', 'ko', 'zh', 'zh-Hant', 'es', 'fr', 'de', 'pt', 'it', 'ru', 'uk',
  'ar', 'hi', 'id', 'ms', 'th', 'vi', 'tr', 'pl', 'nl']);
const isLetter = (ch) => /\p{L}/u.test(ch);
const SCRIPTS = [
  [/\p{Script=Hangul}/u, 'ko'], [/\p{Script=Cyrillic}/u, 'ru'], [/\p{Script=Arabic}/u, 'ar'], [/\p{Script=Hebrew}/u, 'he'],
  [/\p{Script=Thai}/u, 'th'], [/\p{Script=Devanagari}/u, 'hi'], [/\p{Script=Greek}/u, 'el'], [/\p{Script=Bengali}/u, 'bn'],
  [/\p{Script=Tamil}/u, 'ta'], [/\p{Script=Georgian}/u, 'ka'], [/\p{Script=Armenian}/u, 'hy'], [/\p{Script=Khmer}/u, 'km'],
  [/\p{Script=Lao}/u, 'lo'], [/\p{Script=Myanmar}/u, 'my'], [/\p{Script=Ethiopic}/u, 'am']
];
// Common English words: Latin letters with some of these are taken as English.
const ENGLISH = new Set(('the a an and or but is are was were be been am to of in on at for with from by as it its this that ' +
  'these those i you he she we they me my your our their not no yes do does did have has had what how why when where who ' +
  'can will would should could just so if then than there here all any some about up out more very too also only ' +
  'im i\'m it\'s don\'t can\'t lol thanks thank please good great nice hello hi hey ok okay').split(' '));
// Languages written in Latin letters (a short Latin text is not offered to their readers).
const LATIN_TARGETS = new Set(['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'pl', 'tr', 'id', 'ms', 'vi', 'sv', 'da', 'no', 'fi', 'cs', 'ro', 'hu']);

/**
 * The language a text looks written in, from its letters: 'ja', 'zh', 'ko', 'ru', … ,
 * 'en' (Latin letters with common English words), 'latin' (Latin letters, language not
 * known), 'other', or null (no letters at all).
 */
export function guessLanguage(text) {
  const letters = [...String(text ?? '')].filter(isLetter);
  if (!letters.length) return null;
  const share = (re) => letters.filter((ch) => re.test(ch)).length / letters.length;
  const kana = share(/[\p{Script=Hiragana}\p{Script=Katakana}]/u), han = share(/\p{Script=Han}/u);
  if (kana > 0 && kana + han >= 0.2) return 'ja';
  if (han >= 0.3) return 'zh';
  for (const [re, code] of SCRIPTS) if (share(re) >= 0.3) return code;
  if (share(/\p{Script=Latin}/u) >= 0.5) {
    const words = String(text).toLowerCase().match(/[a-z']+/g) || [];
    return words.some((word) => ENGLISH.has(word)) ? 'en' : 'latin';
  }
  return 'other';
}

// Latin-letter languages told apart by their commonest short words (a word in several lists
// counts for each) and by letters only some of them use.
const LATIN_WORDS = Object.fromEntries(Object.entries({
  en: 'the and is are was were of to in that it you for with this have has not be on as at but they what',
  es: 'el la los las de del que y en un una es por con para no se lo como pero más está muy son yo',
  fr: 'le la les de des du et est un une que qui en dans pour pas sur avec ce il je vous au ne sont',
  de: 'der die das und ist nicht ein eine ich zu mit den von sie es auf für sich auch dem ist wir',
  pt: 'o a os as de do da dos das que e em um uma não para com é por mais se na no muito',
  it: 'il la di che e un una non per con sono è del della lo gli le da si ma anche questo',
  nl: 'de het een en van is dat niet ik je op te met voor zijn er maar ook wat',
  pl: 'i w nie na się z że to jest do jak ale co tak od po za już',
  tr: 've bir bu da de için ne ile çok ben sen mi değil var gibi daha',
  id: 'yang dan di ini itu dengan untuk tidak dari ada saya akan ke juga bisa',
  vi: 'là và của có không một những được cho người này đã với các',
  sv: 'och att det som en är på för med jag har inte av till',
  cs: 'a je se na v že to s z do jsem ale jak tak',
  ro: 'și în de la cu pe nu este o un că mai din pentru'
}).map(([code, words]) => [code, new Set(words.split(' '))]));
const LATIN_LETTERS = [
  [/[ñ¿¡]/u, 'es'], [/[ãõ]/u, 'pt'], [/ß/u, 'de'], [/[łśźżćń]/u, 'pl'], [/[ğış]/u, 'tr'], [/[ășț]/u, 'ro'],
  [/[ạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹđơư]/u, 'vi'], [/[řěů]/u, 'cs'], [/å/u, 'sv']
];
function guessLatin(text) {
  const lower = String(text).toLowerCase();
  const words = lower.match(/\p{L}+/gu) || [];
  const score = new Map();
  for (const [code, set] of Object.entries(LATIN_WORDS)) {
    const hits = words.filter((word) => set.has(word)).length;
    if (hits) score.set(code, hits);
  }
  for (const [re, code] of LATIN_LETTERS) if (re.test(lower)) score.set(code, (score.get(code) || 0) + 2);
  const [first, second] = [...score].sort((a, b) => b[1] - a[1]);
  if (!first || (second && second[1] === first[1])) return null; // not sure: better not to guess
  return first[0];
}

// Chinese characters written one way in Traditional and another in Simplified Chinese (譯 / 译 …).
const TRADITIONAL = new Set('這個們說為與從後頭體業機帶錯歡讀邊員處兒萬億譯測試謝幫論壇氣國會來對發過還麼沒讓給現實話問題應經該種樣點動關長車東門見間聽寫買賣錢銀號學習書語認識電場無開愛網頁時嗎聯縣灣義華級總將專傳視覺計歲歷區醫藥鐵飛馬魚鳥雞龍齊夢請誰變戰興舊聲樂參線紅綠藍黃顏張帳備錄標檔風隨鄉驗險檢權觀獎願讚嘆飯館憶懷戀歸漢爭獨產畫當盡碼禮窮簡紀約細終組結絕統續維練職聞腦臉蘭衛補裝規親觸訂訊記許設評詞誤調談證護負財貨費資質賽購趕軍軟載輕輸轉辦農運進遠適選郵鄰釋針銷鋼鏡閉閱隊階際難雙雜離靈韓響項順預領頻顯飲養騎驚鬧鮮麗黨齒');
const SIMPLIFIED = new Set('这个们说为与从后头体业机带错欢读边员处儿万亿译测试谢帮论坛气国会来对发过还么没让给现实话问题应经该种样点动关长车东门见间听写买卖钱银号学习书语认识电场无开爱网页时吗联县湾义华级总将专传视觉计岁历区医药铁飞马鱼鸟鸡龙齐梦请谁变战兴旧声乐参线红绿蓝黄颜张账备录标档风随乡验险检权观奖愿赞叹饭馆忆怀恋归汉争独产画当尽码礼穷简纪约细终组结绝统续维练职闻脑脸兰卫补装规亲触订讯记许设评词误调谈证护负财货费资质赛购赶军软载轻输转办农运进远适选邮邻释针销钢镜闭阅队阶际难双杂离灵韩响项顺预领频显饮养骑惊闹鲜丽党齿');
/** 'zh-Hant' when a Chinese text has more Traditional-only characters than Simplified-only. */
function chineseScript(text) {
  let t = 0, s = 0;
  for (const ch of String(text)) { if (TRADITIONAL.has(ch)) t++; else if (SIMPLIFIED.has(ch)) s++; }
  return t > s ? 'zh-Hant' : 'zh';
}
// Forms Japanese does not use: Traditional (譯 這 們 …) and Simplified (译 这 们 …) Chinese only.
const HANT_ONLY = new Set('譯這們說與從體帶歡讀邊處兒萬幫氣國會來對發麼沒讓實應經樣點關聽寫賣錢號學嗎聯縣灣總將專傳覺歲歷區醫藥鐵雞齊變戰舊聲樂參綠黃顏錄檔隨鄉驗險檢權觀獎讚懷戀歸爭獨產畫當盡碼禮絕續腦臉裝觸證趕輕轉辦鄰釋閱雙雜靈顯鬧黨齒');
const HANS_ONLY = new Set('这个们说为从后头业带错欢读边员处儿亿译测试谢帮论坛气对发过还么让给现实话问题应经该种样动长车东门见间听买卖钱银习书语认识电场无开爱网页时吗联县义华级总专传视觉计岁历药铁飞马鱼鸟鸡龙齐梦请谁变战兴乐线红绿蓝颜张账备录标档风乡验险检权观奖愿赞叹饭馆忆怀归汉产码穷简纪约细终组结绝统续维练职闻脑脸兰卫补规亲订讯记许设评词误调谈证护负财货费资质赛购赶军软载轻输转办农运进远适选邮邻释针销钢镜闭阅队阶际难杂离灵韩响项顺预领频显饮养骑惊闹鲜丽齿');
// Kanji in their Japanese forms only (Chinese writes them otherwise: 訳 译/譯, 気 气/氣, 雑 杂/雜 …).
// Characters of everyday Chinese that Japanese practically never writes (你好, 她, 吗, 很好).
const CHINESE_WORDS = /[你妳她牠祂吗嗎呢吧很啊呀哪咱]/u;
const JAPANESE_FORMS = /[訳駅気図広歳円鉄戦変発楽薬売読続実単黒込働枠畑峠雑総縁拡済険検験権観覚様価経説関浜恵両満転営県]/u;

/**
 * The language a text is written in, for an engine that must be told (Bergamot): from its
 * letters, and for Latin letters from its commonest words. null when not sure.
 * `hint`: the language around it (its topic's), taken for kanji that could be Japanese or
 * Chinese (「名言」 in a Japanese topic) and for kanji among Latin names (「【雑談】42GRAM BBS」).
 */
export function guessSourceLanguage(text, hint = null) {
  const guess = guessLanguage(text);
  if (!guess || guess === 'other') return null;
  if (guess === 'en' || guess === 'latin') {
    // "42GRAM BBS のまとめ": Latin names around Japanese / Korean words.
    return guessLatin(text) || (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? 'ja' : /\p{Script=Hangul}/u.test(text) ? 'ko'
      : /\p{Script=Han}/u.test(text) ? hint || null : null);
  }
  // Kanji only: Japanese or Chinese. Forms only Chinese uses (譯, 这) say Chinese, whatever the
  // topic; forms only Japanese uses (訳, 気), or a Japanese topic, say Japanese.
  if (guess === 'zh') {
    let hantOnly = 0, hansOnly = 0, japanese = 0;
    for (const ch of String(text)) {
      if (HANT_ONLY.has(ch)) hantOnly++;
      else if (HANS_ONLY.has(ch)) hansOnly++;
      else if (JAPANESE_FORMS.test(ch)) japanese++;
    }
    if (hantOnly + hansOnly > japanese) return hantOnly > hansOnly ? 'zh-Hant' : 'zh';
    if (japanese || hint === 'ja') return 'ja';
    // A few kanji both use ("test8-編集", 「名言」) and nothing saying Chinese: not guessed
    // (taken as Chinese, 「編集」 came back as "The Set").
    if (hint !== 'zh' && hint !== 'zh-Hant' && sharedKanji(text)) return null;
    return chineseScript(text);
  }
  if (guess === 'ru') return /[іїєґ]/iu.test(text) ? 'uk' : 'ru';
  return guess;
}

/**
 * A short text whose only East Asian letters are kanji in forms Japanese and Chinese share
 * ("test8-編集", 「名言」): which of the two it is cannot be told, and a Japanese or Chinese
 * reader reads it as it is (translated through English, 「編集」 came back as 「セット」).
 */
export function sharedKanji(text) {
  const chars = [...String(text ?? '')];
  const han = chars.filter((ch) => /\p{Script=Han}/u.test(ch));
  if (!han.length || han.length > 8) return false;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text) || JAPANESE_FORMS.test(text) || CHINESE_WORDS.test(text)) return false;
  return !han.some((ch) => HANT_ONLY.has(ch) || HANS_ONLY.has(ch));
}
const readsKanji = (target) => base(target) === 'ja' || base(target) === 'zh';

/** Whether to offer 「翻訳する」 to a reader whose display language is `target`. */
export function needsTranslation(text, target) {
  const guess = guessLanguage(text);
  // Only when the kanji are all there is to read in another language ("test8-編集", 「名言」): an
  // English sentence with a kanji word in it ("… switches between 日本語 and English") is English,
  // and a Japanese or Chinese reader is offered it (2026-12-07: such a post got no 「翻訳する」).
  if (readsKanji(target) && guess !== 'en' && sharedKanji(text)) return false;
  if (!guess) return false;
  if (guess === 'other') return true;
  if (base(guess) === base(target)) return false;
  if (guess === 'latin' && LATIN_TARGETS.has(base(target))) {
    // "GM", "Ciao", a name: too short to tell, so not offered to a Latin-letter reader.
    return (String(text).match(/\p{L}+/gu) || []).length >= 3;
  }
  return true;
}

// Kept as written: URLs and addresses with a path, >> anchors (typed or recorded), @names.
const KEEP = /(https?:\/\/\S+|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?::\d+)?\/\S*|(?:>>|＞＞|≫)\S+|@[A-Za-z0-9_.-]{1,32})/gu;

/**
 * A text in pieces: { keep: true, text } as it is (line breaks, the spaces around words, URLs,
 * anchors, @names, pieces with no letters) and { keep: false, text } to translate.
 */
export function splitForTranslation(text) {
  const pieces = [];
  const push = (keep, value) => {
    if (!value) return;
    const last = pieces.at(-1);
    if (keep && last?.keep) last.text += value; else pieces.push({ keep, text: value });
  };
  const words = (value) => {
    const [, lead, core, tail] = /^(\s*)([\s\S]*?)(\s*)$/u.exec(value);
    push(true, lead);
    push(!/\p{L}/u.test(core), core);
    push(true, tail);
  };
  String(text ?? '').split(/(\n)/).forEach((line) => {
    if (line === '\n') { push(true, line); return; }
    let at = 0;
    for (const match of line.matchAll(KEEP)) {
      words(line.slice(at, match.index));
      push(true, match[0]);
      at = match.index + match[0].length;
    }
    words(line.slice(at));
  });
  return pieces;
}
/** The pieces to translate, each once. */
export const translatablePieces = (text) => [...new Set(splitForTranslation(text).filter((p) => !p.keep).map((p) => p.text))];
/** The text with its translatable pieces replaced from `map` (original → translation). */
export const applyTranslation = (text, map) => splitForTranslation(text)
  .map((piece) => (piece.keep ? piece.text : map.get(piece.text) ?? piece.text)).join('');

/** "英語", "English": a language's name in the screen's language. */
export function languageName(code, locale) {
  try { return new Intl.DisplayNames([locale], { type: 'language' }).of(code) || code; } catch { return code; }
}

// Languages written without spaces between words (and sentences).
const NO_SPACES = new Set(['ja', 'zh', 'th', 'lo', 'km', 'my']);
/**
 * Bergamot keeps the space between sentences that the original had: none after 「。」, so
 * Japanese into English comes out as "a post.I'm testing". Into a language written with spaces,
 * a sentence's end gets one ("a post. I'm testing"); "U.S.A" and "3.5" stay as they are. And the
 * other way, into Japanese or Chinese, the space after 「。」 is taken out.
 */
export function spaceSentences(text, source, target) {
  const from = NO_SPACES.has(base(source)), to = NO_SPACES.has(base(target));
  // The other way (Korean into Japanese): no space after 「。」.
  if (to && !from) return String(text).replace(/([。！？])[ \t]+(?=\S)/gu, '$1');
  if (!from || to) return text;
  return String(text).replace(/([\p{Ll}\p{Lo}\p{N})"'”’][.!?])(?=[\p{Lu}\p{Lo}])/gu, '$1 ');
}

const MAX_PIECES = 50, MAX_CHARS = 2000;
/** Pieces in requests the translation server takes (50 pieces, 2,000 characters). */
function batches(texts) {
  const out = [];
  let batch = [], size = 0;
  for (const text of texts) {
    const length = [...text].length;
    if (batch.length && (batch.length >= MAX_PIECES || size + length > MAX_CHARS)) { out.push(batch); batch = []; size = 0; }
    batch.push(text); size += length;
  }
  if (batch.length) out.push(batch);
  return out;
}

/**
 * The translator for the page. `serviceUrl`: the site's translation server (null: none).
 * `bergamot`: translation in the page (bergamot.mjs createBergamot), or null.
 * translate(texts, target, { userAction, download }) → { results: [{ text, source, same? }], source, engine }.
 * Tried in this order:
 *   1. the browser's own translation; a language pack it would have to download is only
 *      fetched when the reader pressed something (userAction);
 *   2. Bergamot, when its models for the pair are already in this browser; when they are not
 *      and there is no server, NeedsDownload (with the size) is thrown, and they are fetched
 *      only when asked again with { userAction: true, download: true } (the reader agreed);
 *   3. the site's translation server.
 */
export function createTranslator({ serviceUrl = null, bergamot = null, win = globalThis, fetcher = (...args) => globalThis.fetch(...args) } = {}) {
  const service = serviceUrl ? String(serviceUrl).replace(/\/+$/, '') : null;
  const builtIn = () => typeof win?.Translator?.create === 'function' && typeof win?.LanguageDetector?.create === 'function';
  // Whether the browser's own translation can really be used here: some Chrome have the API but no
  // model for this computer (LanguageDetector.availability() says 'unavailable'). Not known until
  // probe() has asked; till then it is not offered.
  let usable = null;
  const memory = new Map(); // target \n text → result
  let detector = null;
  const translators = new Map();

  async function ready(api, options, userAction) {
    const state = await api.availability(options);
    if (state === 'unavailable') return null;
    if (state !== 'available' && !userAction) return null; // a download: only when pressed
    return api.create(options);
  }
  async function inBrowser(texts, target, userAction) {
    if (!builtIn() || usable === false) return null;
    try {
      detector ||= await ready(win.LanguageDetector, undefined, userAction);
      if (!detector) return null;
      const [top] = await detector.detect(texts.join('\n'));
      const source = top?.detectedLanguage;
      if (!source || source === 'und' || !(top.confidence >= 0.5)) { unknown = true; return null; }
      if (base(source) === base(target)) return texts.map((text) => ({ text, source, same: true }));
      const pair = source + '>' + target;
      if (!translators.has(pair)) {
        const made = await ready(win.Translator, { sourceLanguage: source, targetLanguage: target }, userAction);
        if (!made) { unsupported = true; return null; }
        translators.set(pair, made);
      }
      const translator = translators.get(pair);
      const out = [];
      for (const text of texts) out.push({ text: await translator.translate(text), source });
      return out;
    } catch {
      return null; // not this way: the server, if there is one
    }
  }
  async function inPage(texts, target, userAction, download, hint) {
    if (!bergamot?.usable) return null;
    const source = guessSourceLanguage(texts.join('\n'), hint);
    if (!source) { unknown = true; return null; }
    const to = modelCode(target);
    if (base(source) === base(target)) return texts.map((text) => ({ text, source, same: true }));
    if (!bergamot.canTranslate(source, to)) { unsupported = true; return null; }
    let need;
    try { need = await bergamot.bytesNeeded(source, to); } catch { return null; }
    if (need > 0) {
      if (service) return null; // the server needs no download
      if (!(userAction && download)) throw new NeedsDownload(need);
    }
    let out;
    try {
      out = await bergamot.translate(texts, source, to, { download: true });
    } catch (error) {
      if (error?.code === 'download') throw error;
      if (service) return null;
      throw new Error(T('翻訳できませんでした。'));
    }
    // Given back as written (a language or a form the model does not know, as 「翻譯測試」 in
    // Traditional Chinese to a Simplified model): not a translation.
    if (out.every((text, i) => text.trim() === texts[i].trim())) {
      if (service) return null;
      throw new Error(T('この文は訳せませんでした。'));
    }
    return out.map((text) => ({ text: spaceSentences(text, source, to), source }));
  }
  async function onServer(texts, target) {
    const out = [];
    for (const batch of batches(texts)) {
      let response;
      try {
        response = await fetcher(service + '/v1/translate', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target, texts: batch })
        });
      } catch { throw new Error(T('翻訳サーバーにつながりませんでした。')); }
      if (response.status === 429) throw new Error(T('翻訳が混み合っています。少し待ってから、もう一度押してください。'));
      if (!response.ok) throw new Error(T('翻訳できませんでした。'));
      const data = await response.json().catch(() => null);
      const results = data?.results;
      if (!Array.isArray(results) || results.length !== batch.length || results.some((r) => typeof r?.text !== 'string')) {
        throw new Error(T('翻訳できませんでした。'));
      }
      out.push(...results.map((r, i) => (r.same ? { text: batch[i], source: r.source ?? null, same: true } : { text: r.text, source: r.source ?? null })));
    }
    return out;
  }

  let unsupported = false; // the last try: the browser has no model for that pair of languages
  let unknown = false;     // the last try: Bergamot could not tell the text's language
  return {
    get available() { return Boolean(service) || (builtIn() && usable === true) || bergamot?.usable === true; },
    get engines() {
      return [...(builtIn() && usable ? ['browser'] : []), ...(bergamot?.usable ? ['bergamot'] : []), ...(service ? ['server'] : [])];
    },
    /**
     * Whether to offer 「翻訳する」 for `text`: with the browser's own translation or a server (they
     * tell the language themselves), as needsTranslation; with Bergamot only, when its language is
     * known here and Bergamot has models for it. `hint`: the language to take when the text alone
     * does not tell (a title of Latin names and kanji: the language of the topic's body).
     */
    offers(text, target, hint = null) {
      // A few kanji that Japanese and Chinese share, and nothing saying which ("test8-編集" by an
      // author whose other posts do not tell either): not offered with any engine. The browser's
      // own detection could not tell it either ("この画面では翻訳できません" after pressing).
      if (sharedKanji(text) && !guessSourceLanguage(text, hint)) return false;
      if (service || (builtIn() && usable === true)) {
        // Known here to be in that language already (「名言」 in a Japanese topic): not offered.
        const known = guessSourceLanguage(text, hint);
        if (known && base(known) === base(target)) return false;
        return needsTranslation(text, target);
      }
      if (!bergamot?.usable) return false;
      if (readsKanji(target) && sharedKanji(text)) return false;
      const source = guessSourceLanguage(text, hint);
      return Boolean(source) && base(source) !== base(target) && bergamot.canTranslate(source, modelCode(target));
    },
    /**
     * The languages posts can be translated into here (「翻訳する言語」), in TRANSLATE_TARGETS's
     * order: all of them with the browser's own translation or a server, else Bergamot's.
     */
    targets() {
      const out = new Set();
      if (service || (builtIn() && usable === true)) for (const code of TRANSLATE_TARGETS) out.add(code);
      if (bergamot?.usable && bergamot.targets) for (const code of bergamot.targets()) out.add(code);
      const rank = (code) => (TRANSLATE_TARGETS.includes(code) ? TRANSLATE_TARGETS.indexOf(code) : TRANSLATE_TARGETS.length);
      return [...out].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    },
    /** Asks the browser (and Bergamot's list of models) what works here; true when `available` changed. */
    async probe() {
      const before = this.available;
      const asking = bergamot?.probe ? bergamot.probe().catch(() => false) : null;
      if (!builtIn()) usable = false;
      else {
        try { usable = (await win.LanguageDetector.availability()) !== 'unavailable'; } catch { usable = false; }
      }
      await asking;
      return this.available !== before;
    },
    async translate(texts, target, { userAction = false, download = false, hint = null } = {}) {
      const list = [...new Set(texts)];
      const misses = list.filter((text) => !memory.has(target + '\n' + text));
      let engine = 'memory';
      if (misses.length) {
        unsupported = false;
        unknown = false;
        let fresh = await inBrowser(misses, target, userAction);
        engine = 'browser';
        if (!fresh) {
          fresh = await inPage(misses, target, userAction, download, hint);
          engine = 'bergamot';
        }
        if (!fresh) {
          if (!service) {
            throw new Error(unsupported ? T('この画面では、この言語を翻訳できません。')
              : unknown ? T('この文の言語が分かりませんでした。') : T('この画面では翻訳できません。'));
          }
          fresh = await onServer(misses, target);
          engine = 'server';
        }
        misses.forEach((text, i) => memory.set(target + '\n' + text, fresh[i]));
      }
      const results = texts.map((text) => memory.get(target + '\n' + text));
      // The comment's language: the one most of its pieces were in.
      const counts = new Map();
      for (const r of results) if (r.source) counts.set(r.source, (counts.get(r.source) || 0) + 1);
      const source = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
      return { results, source, engine, same: results.every((r) => r.same) };
    }
  };
}
