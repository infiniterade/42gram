// SPDX-License-Identifier: AGPL-3.0-or-later
import { assertLocalOrigin } from './runtime-policy.mjs';
import { buildTimeline, summarizeSocial } from './social.mjs';

assertLocalOrigin(window.location);
const feed = document.getElementById('feed');
const status = document.getElementById('status');
const refreshButton = document.getElementById('refresh');

function line(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
function accountName(ref, names) {
  const name = names?.[ref];
  if (typeof name === 'string' && /^[a-z0-9]{1,255}$/.test(name)) return '@' + name + '@42Chain';
  const id = String(ref).split(':').at(-1);
  return /^\d{1,78}$/.test(id) ? 'CAW NAME #' + id : '不明なアカウント';
}
function render(data) {
  if (data?.mode !== 'LOCAL_ONLY' || data.profile?.chainId !== 31337 ||
      !Array.isArray(data.snapshot?.posts) || !Array.isArray(data.snapshot?.recaws)) {
    throw new Error('読み取り先の試験データを確認できません。');
  }
  const social = summarizeSocial(data.snapshot);
  const items = buildTimeline(data.snapshot).filter(item => !item.post.deleted);
  const cards = items.map(item => {
    const card = document.createElement('article');
    card.className = 'card';
    card.dataset.kind = item.type;
    card.dataset.postId = item.post.postId;
    if (item.type === 'recaw') card.append(line('p', 'recaw-label', accountName(item.by, data.names) + ' がReCAW'));
    card.append(line('p', 'author', accountName(item.post.accountRef, data.names)));
    card.append(line('p', 'content', item.post.text || '画像の投稿'));
    card.append(line('p', 'details', 'ReCAW ' + social.recaws(item.post.postId)));
    return card;
  });
  feed.replaceChildren(...cards);
  if (!cards.length) feed.append(line('p', 'empty', 'まだ投稿がありません。'));
  status.textContent = '試験用ブロック #' + data.snapshot.asOfBlockNumber + ' まで確認しました。QL1は未接続です。';
}
async function refresh() {
  refreshButton.disabled = true;
  status.textContent = '読み取り先を確認しています…';
  try {
    const response = await fetch('/api/v1/local/state', { cache: 'no-store' });
    if (!response.ok) throw new Error('読み取り先に接続できません。');
    render(await response.json());
  } catch {
    feed.replaceChildren();
    status.textContent = '読み取り先を確認できません。ローカルの試験環境を確認してください。';
  } finally { refreshButton.disabled = false; }
}
refreshButton.addEventListener('click', refresh);
await refresh();
