// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Reply box shown right under the post being answered, so a reply is
 * written next to that post instead of in the composer at the top.
 * Shared by the public demo (demo.mjs) and the local SNS (main.mjs).
 */
import { icon } from './icons.mjs';
import { T } from './i18n/index.mjs';

export const REPLY_LIMIT = 420;
export const REPLY_MAX_IMAGES = 4;

/** Characters as people count them (code points), the same rule as posts. */
export const replyLength = (text) => [...text].length;

/**
 * True when the reply can be sent: at most REPLY_LIMIT characters, and some
 * text or at least one photo (a photo-only reply is fine, like a post).
 */
export function canSendReply(text, mediaCount = 0) {
  return typeof text === 'string' && replyLength(text) <= REPLY_LIMIT &&
    (text.trim().length > 0 || mediaCount > 0);
}

/**
 * Build the reply form. Every change goes through the callbacks, so the
 * caller keeps the draft and can rebuild the timeline without losing it.
 * `isValid(text, media)` adds the caller's own rules (byte length, control characters).
 * Photos: `media` is the draft's photos; `onAddFiles(files)` gets picked,
 * dropped or pasted files, `onRemoveMedia(index)` removes one, and
 * `showThumb(img, entry)` fills a thumbnail. Without `onAddFiles` there is no
 * photo button.
 * - Esc closes the box; Ctrl+Enter / Cmd+Enter sends.
 */
export function createReplyBox({
  doc = document, parentName, draft = '', busy = false,
  submitLabel = T('返信する'), sendClass = 'primary', note = '', isValid = () => true,
  media = [], mediaBusy = false, onAddFiles, onRemoveMedia, showThumb,
  onInput, onSubmit, onCancel
}) {
  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const form = make('form', 'reply-box');
  form.noValidate = true;
  form.append(make('p', 'reply-box-to', T('↩ {parentName} さんへの返信', { parentName })));
  const input = make('textarea', 'reply-input');
  input.rows = 3;
  input.placeholder = T('返信を入力…');
  input.setAttribute('aria-label', T('{parentName} さんへの返信の内容', { parentName }));
  input.value = draft;
  input.disabled = busy;
  form.append(input);
  const thumbs = make('ul', 'media-list reply-media');
  media.forEach((entry, index) => {
    const item = make('li', 'media-thumb');
    const img = make('img');
    img.alt = T('返信に付ける画像 {x}', { x: (index + 1) });
    showThumb?.(img, entry);
    const remove = make('button', 'thumb-remove', '×');
    remove.type = 'button';
    remove.disabled = busy;
    remove.setAttribute('aria-label', T('画像 {x} を外す', { x: (index + 1) }));
    remove.addEventListener('click', () => onRemoveMedia?.(index));
    item.append(img, remove);
    thumbs.append(item);
  });
  form.append(thumbs);
  const foot = make('div', 'reply-box-foot');
  const left = make('div', 'reply-box-tools');
  if (onAddFiles) {
    const file = make('input');
    file.type = 'file';
    file.accept = 'image/png,image/jpeg,image/webp';
    file.multiple = true;
    file.hidden = true;
    const pick = make('button', 'tool-button reply-photo', T('画像'));
    pick.type = 'button';
    pick.prepend(icon('image', { doc }));
    pick.title = T('返信に写真を付ける（{REPLY_MAX_IMAGES}枚まで）', { REPLY_MAX_IMAGES });
    pick.disabled = busy || mediaBusy || media.length >= REPLY_MAX_IMAGES;
    pick.addEventListener('click', () => file.click());
    file.addEventListener('change', () => { const files = [...file.files]; file.value = ''; if (files.length) onAddFiles(files); });
    left.append(file, pick);
    // Photos can also be dropped on the box or pasted into it.
    form.addEventListener('dragover', (event) => {
      if ([...event.dataTransfer.types].includes('Files')) { event.preventDefault(); form.classList.add('dropping'); }
    });
    form.addEventListener('dragleave', () => form.classList.remove('dropping'));
    form.addEventListener('drop', (event) => {
      form.classList.remove('dropping');
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      onAddFiles([...event.dataTransfer.files]);
    });
    input.addEventListener('paste', (event) => {
      const files = [...event.clipboardData.files].filter((f) => f.type.startsWith('image/'));
      if (files.length) { event.preventDefault(); onAddFiles(files); }
    });
  }
  const count = make('span', 'reply-count');
  left.append(count);
  const buttons = make('div', 'reply-box-buttons');
  const cancel = make('button', 'text-button', T('キャンセル'));
  cancel.type = 'button';
  cancel.disabled = busy;
  const send = make('button', sendClass + ' reply-send', submitLabel);
  send.type = 'submit';
  buttons.append(cancel, send);
  foot.append(left, buttons);
  form.append(foot);
  if (note) form.append(make('p', 'reply-box-note', note));

  const update = () => {
    const length = replyLength(input.value);
    count.textContent = length + ' / ' + REPLY_LIMIT;
    count.classList.toggle('error', length > REPLY_LIMIT);
    send.disabled = busy || mediaBusy || !canSendReply(input.value, media.length) || !isValid(input.value, media);
  };
  input.addEventListener('input', () => { update(); onInput?.(input.value); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); onCancel?.(); }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!send.disabled) form.requestSubmit();
    }
  });
  cancel.addEventListener('click', () => onCancel?.());
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!send.disabled) onSubmit?.(input.value);
  });
  update();
  return {
    element: form,
    /** Focus without jumping: scroll only as far as needed to show the box. */
    focus() {
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
      form.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    }
  };
}

/**
 * Note left in the place where the reply box was. Sending a reply never moves
 * the page; 「見る」 shows the new reply (on the home timeline it sits right
 * under the post it answers) only when asked. Removes itself.
 */
export function createSentNotice({ doc = document, onShow, timeoutMs = 10000 }) {
  const note = doc.createElement('p');
  note.className = 'reply-sent';
  note.setAttribute('role', 'status');
  note.textContent = T('✓ 返信しました');
  const show = doc.createElement('button');
  show.type = 'button';
  show.className = 'text-button';
  show.textContent = T('見る');
  show.addEventListener('click', () => { note.remove(); onShow?.(); });
  note.append(' ', show);
  setTimeout(() => note.remove(), timeoutMs);
  return note;
}

/** Scroll to a timeline card and flash it briefly. */
export function flashCard(card) {
  if (!card) return;
  card.classList.add('just-posted');
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => card.classList.remove('just-posted'), 2400);
}
