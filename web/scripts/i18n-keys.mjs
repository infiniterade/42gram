// SPDX-License-Identifier: AGPL-3.0-or-later
// The Japanese texts the 42GRAM screen translates (keys of src/i18n/<id>.mjs):
// every T('…') in the modules the page loads, the words of production.html
// (and what vite.production.config.mjs puts into it), and the few texts kept
// in constants and passed to T() by name. 42GRAM BBS (bbs.html, /bbs/ on the
// same site) shares the language choice, so its modules are read too. CAWGRAM (cawgram.html,
// its own site) follows its own choice in the same words since 2026-12-12: its modules and the
// words of cawgram.html are read as well.
//
//   node scripts/i18n-keys.mjs            the keys, one JSON string per line
//   node scripts/i18n-keys.mjs --missing en  keys src/i18n/en.mjs lacks
//   node scripts/i18n-keys.mjs --unused en   entries no key uses any more
//   node scripts/i18n-keys.mjs --template ko  a starting file for a new language
//     (every key, with the English as the value to translate)
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, normalize, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const JAPANESE = /[぀-ヿ㐀-鿿！-｠]/;

/** The modules production.html loads, following ./ imports (from main.mjs, or another entry). */
export function pageModules(entry = join(WEB, 'src/main.mjs')) {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file) || !existsSync(file)) return;
    seen.add(file);
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(/from '(\.{1,2}\/[^']+)'/g)) visit(normalize(join(dirname(file), spec)));
  };
  visit(entry);
  return [...seen];
}

const unquote = (body) => body.replace(/\\(.)/g, (all, ch) => ({ n: '\n', t: '\t' }[ch] ?? ch));

/** T('…') and T('…', {…}) with a plain string first argument. */
export function codeKeys(source) {
  const keys = [];
  for (const [, body] of source.matchAll(/(?<![\w$.])T\(\s*'((?:[^'\\\n]|\\.)*)'/g)) keys.push(unquote(body));
  return keys;
}

/** Texts the code keeps in a constant and passes as T(NAME). */
const NAMED = [['src/names-mint.mjs', ['MINT_STOPPED', 'LOST', 'NO_FEE', 'NOT_PLACED']]];
function namedKeys() {
  const keys = [];
  for (const [file, names] of NAMED) {
    const source = readFileSync(join(WEB, file), 'utf8');
    for (const name of names) {
      const hit = source.match(new RegExp('const ' + name + " = '((?:[^'\\\\]|\\\\.)*)';"));
      if (!hit) throw new Error(file + ': no ' + name);
      keys.push(unquote(hit[1]));
    }
  }
  return keys;
}

/** Labels passed to T() as data: the options of 設定 (theme.mjs) and the linked page names (message-links.mjs). */
function labelKeys() {
  return ['src/theme.mjs', 'src/message-links.mjs'].flatMap((file) =>
    [...readFileSync(join(WEB, file), 'utf8').matchAll(/label: '([^']+)'/g)].map((hit) => hit[1]).filter((text) => JAPANESE.test(text)));
}

const decode = (text) => text.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Text and placeholder/title/aria-label/alt values with Japanese, as captureStaticText reads them. */
export function htmlKeys(html) {
  const keys = [];
  const body = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<template[\s\S]*?<\/template>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const head = body.match(/<title>([^<]*)<\/title>/);
  if (head && JAPANESE.test(head[1])) keys.push(decode(head[1]).trim());
  const inBody = body.slice(body.search(/<body[\s>]/));
  for (const [, text] of inBody.matchAll(/>([^<]+)</g)) {
    const key = decode(text).trim();
    if (key && JAPANESE.test(key)) keys.push(key);
  }
  for (const [, , value] of inBody.matchAll(/\s(placeholder|title|aria-label|alt)="([^"]*)"/g)) {
    const key = decode(value).trim();
    if (key && JAPANESE.test(key)) keys.push(key);
  }
  return keys;
}

function pageHtml() {
  let html = readFileSync(join(WEB, 'production.html'), 'utf8');
  // What the build puts in (rehearsal and production).
  const config = readFileSync(join(WEB, 'vite.production.config.mjs'), 'utf8').replace(/'\s*\+\s*'/g, '');
  for (const [, quoted] of config.matchAll(/'((?:[^'\\\n]|\\.)*<[^']*)'/g)) html += '\n' + unquote(quoted);
  for (const [, title] of config.matchAll(/'<title>([^<']*)<\/title>'/g)) html += '<title>' + title + '</title>';
  return html;
}

const BBS_ENTRIES = ['src/bbs-entry.mjs', 'src/bbs-demo.mjs', 'src/bbs-chain.mjs'];
// CAWGRAM: its entry, and the screen it loads with import().
const CAWGRAM_ENTRIES = ['src/cawgram-entry.mjs', 'src/cawgram.mjs'];

export function allKeys() {
  const keys = new Set();
  const files = new Set([...pageModules(), ...pageModules(join(WEB, 'src/production-entry.mjs')),
    // 42GRAM BBS: its entry, and the two it loads with import() (the demo and the chain).
    ...BBS_ENTRIES.flatMap((entry) => pageModules(join(WEB, entry))),
    ...CAWGRAM_ENTRIES.flatMap((entry) => pageModules(join(WEB, entry)))]);
  for (const file of files) for (const key of codeKeys(readFileSync(file, 'utf8'))) keys.add(key);
  for (const key of htmlKeys(pageHtml())) keys.add(key);
  for (const key of htmlKeys(readFileSync(join(WEB, 'cawgram.html'), 'utf8'))) keys.add(key);
  for (const key of [...namedKeys(), ...labelKeys()]) keys.add(key);
  return [...keys];
}

async function catalog(id) {
  return (await import(pathToFileURL(join(WEB, 'src/i18n', id + '.mjs')).href)).default;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [flag, id] = process.argv.slice(2);
  const keys = allKeys();
  if (!flag) for (const key of keys) console.log(JSON.stringify(key));
  else if (flag === '--missing') { const words = await catalog(id); for (const key of keys) if (!(key in words)) console.log(JSON.stringify(key)); }
  else if (flag === '--unused') { const words = await catalog(id); const set = new Set(keys); for (const key of Object.keys(words)) if (!set.has(key)) console.log(JSON.stringify(key)); }
  else if (flag === '--template') {
    const en = await catalog('en');
    const out = {};
    for (const key of keys) out[key] = en[key] ?? '';
    console.log('// ' + id + ': translate each value (the English); keep the keys and {names} as they are.\nexport default ' + JSON.stringify(out, null, 2) + ';');
  } else throw new Error('unknown option ' + flag);
}
