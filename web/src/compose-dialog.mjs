// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The post window that opens over the page from 「投稿」 in the menu, like X.
 * Shared by the public demo and the local SNS; what posting means is up to
 * the caller. The draft stays when the window is closed, and is cleared
 * once the post has gone out.
 *
 * The same window edits a post (open({ text, media }) fills it with the post)
 * and confirms a delete (confirmOnly: the post is shown, not editable), so
 * neither moves the page to the post box at the top, and both work from any
 * page.
 */
import { icon } from './icons.mjs';
import { T } from './i18n/index.mjs';
import { closeOnOutsideTap } from './dialog-dismiss.mjs';

export const COMPOSE_LIMIT = 420;
export const COMPOSE_MAX_IMAGES = 4;
const length = (text) => [...text].length;
let dialogCount = 0;
const sameMedia = (a, b) => a.length === b.length && a.every((entry, i) => entry.cid === b[i].cid);

/** True when a post can go out: within the limit, with text or a photo. */
export function canPost(text, mediaCount = 0, limit = COMPOSE_LIMIT) {
  return typeof text === 'string' && length(text) <= limit && (text.trim().length > 0 || mediaCount > 0);
}

/**
 * options:
 *   avatar(): the tile to show (an element)
 *   isValid(text, media): the caller's own rules
 *   prepareFile(file) -> { cid, mime, sizeBytes }   checks / stores a photo (throws a plain message)
 *   showThumb(img, entry): fill a thumbnail
 *   submit({ text, media }) -> true when posted, false when stopped (throws a plain message)
 *   busyText: shown while submit runs
 *   note: small text under the window (optional)
 *   heading: a title shown at the top (e.g. 「投稿を編集」); the new-post window has none
 *   sendLabel: the button's word (default 投稿する)
 *   confirmOnly: show the post (open({ text, media })) instead of a text box, for a delete
 *   danger: the button in the danger colour
 *   requireChange: the button stays off until the text or photos differ from what open() was given
 *   draft: { read(), write(text) }: a new post's words are shared with another box (the post
 *     box on the page): read when the window opens, written as they are typed, emptied when posted
 *   limit(): how many characters this window allows now (default 420; less for a 引用 ReCAW)
 *   extra(): an element shown under the text box when the window opens (the quoted post), or null
 */
export function createComposeDialog({ doc = document, avatar, isValid = () => true, prepareFile, showThumb, submit,
  busyText = T('投稿しています…'), note = '', heading = '', sendLabel = T('投稿する'), confirmOnly = false, danger = false,
  requireChange = false, draft = null, limit = () => COMPOSE_LIMIT, extra = null }) {
  const make = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const id = 'compose-dialog-' + (++dialogCount);
  const dialog = make('dialog', 'compose-dialog' + (confirmOnly ? ' confirm-dialog' : ''));
  dialog.setAttribute('aria-labelledby', id + '-title');
  const head = make('div', 'compose-dialog-head');
  const close = make('button', 'compose-dialog-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', T('閉じる'));
  const title = make('h2', heading ? 'compose-dialog-heading' : 'sr-only', heading || T('投稿する'));
  title.id = id + '-title';
  head.append(close, title);
  const body = make('div', 'compose-dialog-body');
  const tileBox = make('div', 'compose-dialog-avatar');
  const main = make('div', 'compose-dialog-main');
  const label = make('label', 'sr-only', T('投稿内容'));
  label.htmlFor = id + '-text';
  const input = make('textarea', 'compose-dialog-text');
  input.id = id + '-text';
  input.rows = 4;
  input.placeholder = T('いま、どうしてる？');
  // confirmOnly: the post as it is, to be sure which one is meant.
  const preview = make('p', 'compose-dialog-preview');
  const thumbs = make('ul', 'media-list');
  const extraBox = make('div', 'compose-dialog-extra');
  const status = make('p', 'compose-dialog-status');
  status.setAttribute('role', 'status');
  if (confirmOnly) main.append(preview, thumbs, status);
  else main.append(label, input, thumbs, extraBox, status);
  body.append(tileBox, main);
  const foot = make('div', 'compose-dialog-foot');
  const file = make('input');
  file.type = 'file';
  file.accept = 'image/png,image/jpeg,image/webp';
  file.multiple = true;
  file.hidden = true;
  const pick = make('button', 'tool-button', T('画像'));
  pick.type = 'button';
  pick.prepend(icon('image', { doc }));
  pick.title = T('写真を付ける（{COMPOSE_MAX_IMAGES}枚まで）', { COMPOSE_MAX_IMAGES });
  const count = make('span', 'char-count');
  const send = make('button', danger ? 'danger-solid' : 'post-button', sendLabel);
  send.type = 'button';
  const cancel = make('button', 'outline-button', T('やめる'));
  cancel.type = 'button';
  if (confirmOnly) foot.append(cancel, send);
  else if (heading) foot.append(file, pick, count, cancel, send);
  else foot.append(file, pick, count, send);
  dialog.append(head, body, foot);
  if (note) dialog.append(make('p', 'compose-dialog-note', note));
  doc.body.append(dialog);

  let media = [], busy = false, adding = false, original = { text: '', media: [] };
  // True while the window holds a new post (not an edit or a delete): only then is the draft shared.
  let sharing = false;
  const say = (text, error = false) => { status.textContent = text; status.classList.toggle('error', error); };
  const changed = () => input.value !== original.text || !sameMedia(media, original.media);
  function update() {
    const max = Number(limit()) || COMPOSE_LIMIT;
    count.textContent = length(input.value) + ' / ' + max;
    count.classList.toggle('error', length(input.value) > max);
    send.disabled = busy || adding || (!confirmOnly && (!canPost(input.value, media.length, max) ||
      !isValid(input.value, media) || (requireChange && !changed())));
    send.textContent = busy ? T('処理中…') : sendLabel;
    pick.disabled = busy || adding || media.length >= COMPOSE_MAX_IMAGES;
    input.disabled = busy;
    close.disabled = busy;
    cancel.disabled = busy;
    thumbs.replaceChildren();
    media.forEach((entry, index) => {
      const item = make('li', 'media-thumb');
      const img = make('img');
      img.alt = T('添付する画像 {x}', { x: (index + 1) });
      showThumb?.(img, entry);
      item.append(img);
      if (!confirmOnly) {
        const remove = make('button', 'thumb-remove', '×');
        remove.type = 'button';
        remove.disabled = busy;
        remove.setAttribute('aria-label', T('画像 {x} を外す', { x: (index + 1) }));
        remove.addEventListener('click', () => { media.splice(index, 1); update(); input.focus(); });
        item.append(remove);
      }
      thumbs.append(item);
    });
  }
  async function addFiles(files) {
    const list = [...files].filter(Boolean);
    if (!list.length || busy || adding) return;
    const room = COMPOSE_MAX_IMAGES - media.length;
    if (room <= 0) { say(T('画像は4枚までです。'), true); return; }
    adding = true; update(); say(T('画像を確かめています…'));
    try {
      for (const one of list.slice(0, room)) {
        const entry = await prepareFile(one);
        if (!media.some((m) => m.cid === entry.cid)) media.push(entry);
      }
      say(list.length > room ? T('画像は4枚までです。最初の {room} 枚を付けました。', { room }) : '', list.length > room);
    } catch (error) {
      say(error.message, true);
    } finally { adding = false; update(); input.focus(); }
  }
  async function post() {
    if (send.disabled) return;
    busy = true; update(); say(busyText);
    try {
      const done = await submit({ text: input.value, media: media.map((entry) => ({ ...entry })) });
      if (done === false) { say(''); return; }
      input.value = '';
      if (sharing) draft?.write('');
      media = [];
      say('');
      dialog.close();
    } catch (error) {
      say(error.shortMessage || error.reason || error.message || T('投稿できませんでした。'), true);
    } finally { busy = false; update(); }
  }
  input.addEventListener('input', () => { if (sharing) draft?.write(input.value); update(); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); post(); }
  });
  input.addEventListener('paste', (event) => {
    const files = [...event.clipboardData.files].filter((f) => f.type.startsWith('image/'));
    if (files.length) { event.preventDefault(); addFiles(files); }
  });
  dialog.addEventListener('dragover', (event) => {
    if ([...event.dataTransfer.types].includes('Files')) { event.preventDefault(); dialog.classList.add('dropping'); }
  });
  dialog.addEventListener('dragleave', () => dialog.classList.remove('dropping'));
  dialog.addEventListener('drop', (event) => {
    dialog.classList.remove('dropping');
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    addFiles(event.dataTransfer.files);
  });
  pick.addEventListener('click', () => file.click());
  file.addEventListener('change', () => { const files = [...file.files]; file.value = ''; addFiles(files); });
  send.addEventListener('click', post);
  close.addEventListener('click', () => dialog.close());
  cancel.addEventListener('click', () => dialog.close());
  // Esc (cancel) and a tap on the dimmed background close it, except while posting (the draft stays).
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  closeOnOutsideTap(dialog, { canClose: () => !busy });

  return {
    element: dialog,
    /**
     * Opens the window. With { text, media }, it starts from that post (an edit,
     * or the post to delete); without, a new post keeps its draft.
     */
    open(start) {
      if (busy || dialog.open) return;
      tileBox.replaceChildren(avatar());
      extraBox.replaceChildren(...[extra?.()].filter(Boolean));
      sharing = Boolean(draft && !start && !confirmOnly);
      if (sharing) input.value = String(draft.read() ?? '');
      if (start) {
        original = { text: String(start.text ?? ''), media: (start.media || []).map((entry) => ({ ...entry })) };
        input.value = original.text;
        media = original.media.map((entry) => ({ ...entry }));
        preview.textContent = original.text || T('（写真だけの投稿）');
      }
      say('');
      update();
      dialog.showModal();
      if (confirmOnly) cancel.focus();
      else {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    },
    close: () => { if (!busy) dialog.close(); },
    isOpen: () => dialog.open,
    /** Show progress from the caller (e.g. "approve in your wallet"). */
    say
  };
}
