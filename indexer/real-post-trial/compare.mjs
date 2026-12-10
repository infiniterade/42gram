// SPDX-License-Identifier: AGPL-3.0-or-later
import { summarizeSocial } from './social.mjs';
const status = document.querySelector('#status'), select = document.querySelector('#post');
const panels = [document.querySelector('#idgram'), document.querySelector('#cawgram')];
let snapshot;
const line = (tag, text, className = '') => { const n = document.createElement(tag); n.textContent = text; n.className = className; return n; };
function draw() {
  const post = snapshot?.posts.find(p => p.postId === select.value);
  for (const panel of panels) {
    panel.replaceChildren();
    if (!post) { panel.append(line('p', '表示できる投稿がありません。')); continue; }
    const recaws = snapshot.recaws.filter(r => r.postId.toLowerCase() === post.postId.toLowerCase());
    panel.append(line('p', '投稿者：CAWID #' + post.accountRef.split(':').at(-1)),
      line('p', post.text || '本文のない投稿', 'post'),
      line('p', 'ReCAW：' + summarizeSocial(snapshot).recaws(post.postId) + '件'));
    for (const r of recaws) panel.append(line('p', 'CAWID #' + r.accountRef.split(':').at(-1) + ' がReCAW'));
    panel.append(line('small', '投稿ID：' + post.postId));
  }
}
async function load() {
  status.textContent = '保存済みの同期結果を読み込んでいます…';
  try {
    const response = await fetch('/api/snapshot', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (String(data.chainId) !== '421018' || !Array.isArray(data.posts) || !Array.isArray(data.recaws)) throw new Error();
    snapshot = data;
    const previous = select.value;
    select.replaceChildren();
    for (const p of data.posts.filter(p => !p.deleted)) {
      const option = document.createElement('option'); option.value = p.postId;
      option.textContent = 'CAWID #' + p.accountRef.split(':').at(-1) + '：' + (p.text || '本文のない投稿').slice(0, 45);
      select.append(option);
    }
    if ([...select.options].some(o => o.value === previous)) select.value = previous;
    select.disabled = !select.options.length;
    status.textContent = 'ブロック #' + data.asOfBlockNumber.toLocaleString() + ' までの保存済みデータ。ReCAWは合計 ' + data.recaws.length + ' 件。';
    draw();
  } catch { snapshot = null; select.replaceChildren(); select.disabled = true; panels.forEach(p => p.replaceChildren()); status.textContent = '読み取りデータを確認できません。同期が完了しているか確認してください。'; }
}
select.addEventListener('change', draw);
document.querySelector('#refresh').addEventListener('click', load);
await load();
