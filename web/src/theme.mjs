// SPDX-License-Identifier: AGPL-3.0-or-later
// How the page looks, remembered in this browser:
//   配色: からし (day, the default), 青 (blue) or 夜 (night, everything dark).
//     The pages' 「夜の配色」 button (#theme-toggle) is replaced by the three choices.
//   文字の大きさ: 小さめ / 標準 / 大きめ / 特大 (chosen in 設定; public.css --text-scale).
import { T } from './i18n/index.mjs';

const KEY = 'idgram.theme.v1';
const TEXT_KEY = 'idgram.text-size.v1';
export const THEMES = Object.freeze([
  { id: 'day', label: 'からし', bar: '#fac237' },
  { id: 'blue', label: '青', bar: '#1a8cd8' },
  { id: 'night', label: '夜', bar: '#0e0d1c' }
]);
export const TEXT_SIZES = Object.freeze([
  { id: 'smaller', label: '小さめ' },
  { id: 'standard', label: '標準' },
  { id: 'larger', label: '大きめ' },
  { id: 'largest', label: '特大' }
]);
const root = document.documentElement;
const meta = document.querySelector('meta[name="theme-color"]');
const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, value); } catch { /* still applied for this visit */ } };

const group = document.createElement('div');
group.className = 'theme-choice';
group.setAttribute('role', 'group');
group.setAttribute('aria-label', T('配色'));
const buttons = THEMES.map((theme) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = T(theme.label);
  button.dataset.choice = theme.id; // not data-theme: the colour rules match that attribute
  button.addEventListener('click', () => setTheme(theme.id));
  group.append(button);
  return button;
});
document.getElementById('theme-toggle')?.replaceWith(group);

function showTheme(id) {
  const theme = THEMES.find((one) => one.id === id) || THEMES[0];
  root.dataset.theme = theme.id;
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.choice === theme.id));
  // The browser's bar takes the rail's colour.
  if (meta) meta.content = theme.bar;
  return theme.id;
}
/** Use and remember a colour choice (from the rail or 設定). */
export function setTheme(id) { write(KEY, showTheme(id)); }
export const currentTheme = () => root.dataset.theme;

function showTextSize(id) {
  const size = TEXT_SIZES.find((one) => one.id === id) || TEXT_SIZES[1];
  if (size.id === 'standard') delete root.dataset.text; else root.dataset.text = size.id;
  return size.id;
}
/** Use and remember a text size (from 設定). */
export function setTextSize(id) { write(TEXT_KEY, showTextSize(id)); }
export const currentTextSize = () => root.dataset.text || 'standard';

showTheme(read(KEY));
showTextSize(read(TEXT_KEY));
