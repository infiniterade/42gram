// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyTranslation, createTranslator, guessLanguage, needsTranslation, sharedKanji, spaceSentences, splitForTranslation, translatablePieces } from '../src/translate.mjs';

test('the language a comment looks written in, from its letters', () => {
  assert.equal(guessLanguage('今日は雨ですね'), 'ja');
  assert.equal(guessLanguage('CAW NAME 何文字で取った？ 4文字だよ'), 'ja');
  assert.equal(guessLanguage('今天下雨了'), 'zh');
  assert.equal(guessLanguage('안녕하세요'), 'ko');
  assert.equal(guessLanguage('Привет, как дела?'), 'ru');
  assert.equal(guessLanguage('مرحبا'), 'ar');
  assert.equal(guessLanguage('I think this is great'), 'en');
  assert.equal(guessLanguage('Hola, ¿cómo estás hoy?'), 'latin');
  assert.equal(guessLanguage('123 !!! 🎉'), null);
  assert.equal(guessLanguage(''), null);
});

test('「翻訳する」 is offered only for another language than the reader\'s', () => {
  assert.equal(needsTranslation('今日は雨ですね', 'ja'), false);
  assert.equal(needsTranslation('I think this is great', 'ja'), true);
  assert.equal(needsTranslation('I think this is great', 'en'), false);
  assert.equal(needsTranslation('今日は雨ですね', 'en'), true);
  assert.equal(needsTranslation('Hola, ¿cómo estás hoy?', 'en'), true);
  // Too short to tell, for a Latin-letter reader: not offered. A Japanese reader still gets it.
  assert.equal(needsTranslation('Ciao!', 'en'), false);
  assert.equal(needsTranslation('Ciao!', 'ja'), true);
  assert.equal(needsTranslation('🎉🎉', 'ja'), false);
  assert.equal(needsTranslation('ሰላም', 'ja'), true);
});

test('what is translated: words; kept: line breaks, spaces, URLs, the board\'s address, anchors, @names', () => {
  const text = '>>3vQB7B6MrGQ I agree with @alice\nsee https://example.com/a?b=1 and 42g.pages.dev/bbs/ ok\n\n123';
  assert.deepEqual(splitForTranslation(text), [
    { keep: true, text: '>>3vQB7B6MrGQ ' }, { keep: false, text: 'I agree with' }, { keep: true, text: ' @alice\n' },
    { keep: false, text: 'see' }, { keep: true, text: ' https://example.com/a?b=1 ' }, { keep: false, text: 'and' },
    { keep: true, text: ' 42g.pages.dev/bbs/ ' }, { keep: false, text: 'ok' }, { keep: true, text: '\n\n123' }
  ]);
  assert.deepEqual(translatablePieces('Hello\nHello\nworld'), ['Hello', 'world']);
  const map = new Map([['I agree with', '同意です、'], ['see', '見て'], ['and', 'と'], ['ok', 'OK']]);
  assert.equal(applyTranslation(text, map), '>>3vQB7B6MrGQ 同意です、 @alice\n見て https://example.com/a?b=1 と 42g.pages.dev/bbs/ OK\n\n123');
  // Typed anchors (full-width too) are kept.
  assert.deepEqual(splitForTranslation('＞＞３ yes'), [{ keep: true, text: '＞＞３ ' }, { keep: false, text: 'yes' }]);
});

/** Chrome's built-in APIs, as far as the page sees them. */
function fakeChrome({ detected = 'en', availability = 'available' } = {}) {
  const made = [];
  return {
    made,
    LanguageDetector: { availability: async () => availability, create: async () => ({ detect: async () => [{ detectedLanguage: detected, confidence: 0.98 }] }) },
    Translator: {
      availability: async () => availability,
      create: async (options) => { made.push(options); return { translate: async (text) => '«' + options.targetLanguage + ':' + text + '»' }; }
    }
  };
}
function fakeServer() {
  const calls = [];
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push([url, body]);
    return new Response(JSON.stringify({ target: body.target, engine: 'echo',
      results: body.texts.map((text) => (/[ぁ-ん]/.test(text) ? { text, source: 'ja', same: true } : { text: '[' + body.target + '] ' + text, source: 'en' })) }));
  };
  return { calls, fetcher };
}

test('the browser\'s own translation first (desktop Chrome); nothing is sent anywhere', async () => {
  const win = fakeChrome();
  const server = fakeServer();
  const translator = createTranslator({ serviceUrl: null, win, fetcher: server.fetcher });
  // Not offered until the browser has said its translation works here.
  assert.equal(translator.available, false);
  assert.equal(await translator.probe(), true);
  assert.equal(translator.available, true);
  const out = await translator.translate(['Hello', 'world'], 'ja', { userAction: true });
  assert.deepEqual(out.results.map((r) => r.text), ['«ja:Hello»', '«ja:world»']);
  assert.equal(out.source, 'en');
  assert.equal(out.engine, 'browser');
  assert.equal(server.calls.length, 0);
  assert.deepEqual(win.made, [{ sourceLanguage: 'en', targetLanguage: 'ja' }]);
  // Already the reader's language: marked same.
  const sameTranslator = createTranslator({ win: fakeChrome({ detected: 'ja' }) });
  await sameTranslator.probe();
  assert.equal((await sameTranslator.translate(['こんにちは'], 'ja')).same, true);
});

test('a Chrome with the API but no model for this computer: not offered (and the server used, if any)', async () => {
  const win = fakeChrome({ availability: 'unavailable' });
  const none = createTranslator({ win });
  assert.equal(await none.probe(), false);
  assert.equal(none.available, false);
  const server = fakeServer();
  const withServer = createTranslator({ serviceUrl: 'https://tr.example', win, fetcher: server.fetcher });
  await withServer.probe();
  assert.equal((await withServer.translate(['Hello'], 'ja')).engine, 'server');
  // A pair of languages the browser has no model for, and no server: said so.
  const pairless = { ...fakeChrome(), Translator: { availability: async () => 'unavailable', create: async () => { throw new Error('no'); } } };
  const only = createTranslator({ win: pairless });
  await only.probe();
  await assert.rejects(only.translate(['Hello'], 'ja', { userAction: true }), /この言語を翻訳できません/);
});

test('a language pack to download: only when the reader pressed; else the server', async () => {
  const win = fakeChrome({ availability: 'downloadable' });
  const server = fakeServer();
  const translator = createTranslator({ serviceUrl: 'https://tr.example', win, fetcher: server.fetcher });
  await translator.probe();
  const auto = await translator.translate(['Hello'], 'ja');
  assert.equal(auto.engine, 'server');
  assert.equal(server.calls[0][0], 'https://tr.example/v1/translate');
  assert.deepEqual(server.calls[0][1], { target: 'ja', texts: ['Hello'] });
  const pressed = await translator.translate(['world'], 'ja', { userAction: true });
  assert.equal(pressed.engine, 'browser');
  // Asked again: from memory, nothing sent.
  const again = await translator.translate(['Hello', 'world'], 'ja');
  assert.equal(again.engine, 'memory');
  assert.equal(server.calls.length, 1);
});

test('no browser translation (phones, Safari, Firefox): the server, in requests it takes; none: not offered', async () => {
  const server = fakeServer();
  const translator = createTranslator({ serviceUrl: 'https://tr.example', win: {}, fetcher: server.fetcher });
  const texts = Array.from({ length: 60 }, (_, i) => 'line ' + i);
  const out = await translator.translate(texts, 'ja');
  assert.equal(out.results.length, 60);
  assert.deepEqual(server.calls.map(([, body]) => body.texts.length), [50, 10]);
  const mixed = await translator.translate(['こんにちは', 'Hello'], 'ja');
  assert.deepEqual(mixed.results, [{ text: 'こんにちは', source: 'ja', same: true }, { text: '[ja] Hello', source: 'en' }]);
  const none = createTranslator({ win: {} });
  assert.equal(none.available, false);
  await assert.rejects(none.translate(['Hello'], 'ja'), /翻訳できません/);
});

test('the server says no: busy (429), down, or an odd reply', async () => {
  const busy = createTranslator({ serviceUrl: 'https://tr.example', win: {}, fetcher: async () => new Response('{}', { status: 429 }) });
  await assert.rejects(busy.translate(['Hello'], 'ja'), /混み合って/);
  const down = createTranslator({ serviceUrl: 'https://tr.example', win: {}, fetcher: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(down.translate(['Hello'], 'ja'), /つながりませんでした/);
  const odd = createTranslator({ serviceUrl: 'https://tr.example', win: {}, fetcher: async () => new Response('{"results":[]}') });
  await assert.rejects(odd.translate(['Hello'], 'ja'), /翻訳できませんでした/);
});

test('guessSourceLanguage: the language for Bergamot, or null when not sure', async () => {
  const { guessSourceLanguage } = await import('../src/translate.mjs');
  const cases = [
    ['これはテストです', 'ja'], ['Hola, ¿cómo estás? Muy bien', 'es'], ['Der Hund ist nicht hier', 'de'],
    ['Je ne sais pas pourquoi il est là', 'fr'], ['This is a test of the system', 'en'], ['Olá, você não está em casa', 'pt'],
    ['你好世界今天', 'zh'], ['Привіт, як справи? Їжак', 'uk'], ['Привет, как дела?', 'ru'], ['안녕하세요', 'ko'],
    ['42GRAM BBS のまとめ Part2', 'ja'], ['【雑談】42GRAM BBS 総合 Part1', null], ['GM', null], ['Ciao', null], ['', null],
    ['名言', null], ['翻訳測試', 'ja'], ['雑談', 'ja'], ['翻譯測試', 'zh-Hant'], ['謝謝你的幫忙', 'zh-Hant'],
    ['這個論壇很有趣', 'zh-Hant'], ['今天天气很好，我们去公园散步吧。', 'zh'], ['翻译测试', 'zh']
  ];
  for (const [text, want] of cases) assert.equal(guessSourceLanguage(text), want, text);
  // With the topic's language: kanji that could be either, and kanji among Latin names.
  assert.equal(guessSourceLanguage('名言', 'ja'), 'ja');
  // Forms Japanese does not use are Chinese even in a Japanese topic.
  assert.equal(guessSourceLanguage('翻譯測試', 'ja'), 'zh-Hant');
  assert.equal(guessSourceLanguage('今天天气很好', 'ja'), 'zh');
  assert.equal(guessSourceLanguage('翻訳測試', 'ja'), 'ja');
  assert.equal(guessSourceLanguage('問題', 'ja'), 'ja'); // shared by both: the topic decides
  // A few shared kanji: not guessed (taken as Chinese, 「編集」 came back as "The Set"), unless
  // the topic or the author says Chinese.
  assert.equal(guessSourceLanguage('名言', 'ko'), null);
  assert.equal(guessSourceLanguage('test8-編集'), null);
  assert.equal(guessSourceLanguage('名言', 'zh'), 'zh');
  assert.equal(guessSourceLanguage('【雑談】42GRAM BBS 総合 Part1', 'ja'), 'ja');
  assert.equal(guessSourceLanguage('GM', 'ja'), null); // no kanji: not guessed from the topic
});

test('a sentence\'s end gets its space back from Japanese or Chinese into a language written with spaces', () => {
  assert.equal(spaceSentences("This is a Japanese post.I'm testing the translation.", 'ja', 'en'), "This is a Japanese post. I'm testing the translation.");
  assert.equal(spaceSentences("It's a 42GRAM training.Thank you!See you?Yes", 'ja', 'en'), "It's a 42GRAM training. Thank you! See you? Yes");
  assert.equal(spaceSentences('감사합니다.오늘은 좋네요', 'ja', 'ko'), '감사합니다. 오늘은 좋네요');
  // Left as they are: abbreviations, numbers, a domain, a language with no spaces, an original with spaces.
  assert.equal(spaceSentences('The U.S.A is big. It costs 3.5 CAW at example.com', 'ja', 'en'), 'The U.S.A is big. It costs 3.5 CAW at example.com');
  assert.equal(spaceSentences('これは。テスト', 'zh', 'ja'), 'これは。テスト');
  assert.equal(spaceSentences('ありがとう。 今日は天気がとても良いです。', 'ko', 'ja'), 'ありがとう。今日は天気がとても良いです。');
  assert.equal(spaceSentences('ありがとう。 Thank you', 'en', 'zh'), 'ありがとう。Thank you');
  assert.equal(spaceSentences('Hello.World', 'en', 'fr'), 'Hello.World');
});

test('a few kanji that Japanese and Chinese share are not offered to Japanese or Chinese readers', () => {
  for (const text of ['test8-編集', '名言', '東京大学', 'Part2 開始']) {
    assert.equal(sharedKanji(text), true, text);
    assert.equal(needsTranslation(text, 'ja'), false, text);
    assert.equal(needsTranslation(text, 'zh-Hant'), false, text);
  }
  // Told apart, or not short: offered as before.
  assert.equal(sharedKanji('这是测试'), false);          // Simplified-only forms
  assert.equal(sharedKanji('翻譯測試'), false);          // Traditional-only forms
  assert.equal(sharedKanji('【雑談】総合 Part1'), false); // Japanese-only forms
  assert.equal(sharedKanji('テスト編集'), false);         // kana
  assert.equal(sharedKanji('中華人民共和国中央人民政府'), false); // long
  assert.equal(needsTranslation('这是测试', 'ja'), true);
  assert.equal(sharedKanji('你好世界'), false);          // 你: everyday Chinese
  assert.equal(needsTranslation('你好世界', 'ja'), true);
  // Other readers are still offered it.
  assert.equal(needsTranslation('test8-編集', 'en'), true);
  // An English sentence with a few shared kanji in it is English: offered to them too (2026-12-07).
  const post = 'Settings → "Language": 日本語 or English. It runs in your own browser and it\'s free.';
  assert.equal(sharedKanji(post), true);
  assert.equal(needsTranslation(post, 'ja'), true);
  assert.equal(needsTranslation(post, 'zh'), true);
  assert.equal(needsTranslation('I love 東京', 'ja'), true);
});

test('a few shared kanji with nothing to tell the language are not offered by Chrome\'s own translation either', async () => {
  const unsure = {
    LanguageDetector: { availability: async () => 'available', create: async () => ({ detect: async () => [{ detectedLanguage: 'ja', confidence: 0.3 }] }) },
    Translator: { availability: async () => 'available', create: async () => ({ translate: async (text) => text }) }
  };
  const translator = createTranslator({ win: unsure });
  await translator.probe();
  assert.equal(translator.offers('test8-編集', 'en'), false);
  assert.equal(translator.offers('test8-編集', 'en', 'ja'), true); // the author writes Japanese
  // Pressed anyway: why it could not be done.
  await assert.rejects(translator.translate(['test8-編集'], 'en', { userAction: true }), /この文の言語が分かりませんでした|Could not tell the language/);
});
