// SPDX-License-Identifier: AGPL-3.0-or-later
// 「この端末で投稿する」 (#/key) and 「投稿用の鍵を許可する」 (#/key/permit/<n>/<key>):
// the screens for posting keys (posting-key.mjs, docs/DELEGATION.md). The page
// passes an adapter; nothing here reads the chain or keeps a key itself.
//
// adapter:
//   active()                    the CAW NAME in use: { ref, tokenId, label, handle } or null ("@name", for the input)
//   resolve(text)               "@name" / "#8" → { ref, tokenId, label } (throws plain words)
//   deviceKey(tokenId)          this browser's key for that name, or null
//   createKey(tokenId)          makes and keeps a new key for it (→ the record)
//   removeKey(tokenId)          forgets it in this browser
//   lasting                     false when this browser cannot keep the key (it is lost on closing)
//   chainStatus(tokenId, key)   posting-key.mjs readDelegation (live, left, expiresAt, …)
//   keysOf(ref)                 the name's keys the Indexer knows: [{ key, status }]
//   permitUrl(record)           the full permit link of a key
//   walletApp()                 「MetaMask アプリで開く」 ({ href, label, note }) or null
//   holder(tokenId)             { connected, owns }: the wallet in MetaMask and whether it holds the name
//   connect()                   「ウォレットをつなぐ」
//   permit({ tokenId, key, days, cap, scope }), revoke({ tokenId, key }), revokeAll({ tokenId })
//   timeText(seconds)           a date and time in the chosen time zone
//   copy(text), share(text)     the clipboard and the phone's share sheet (share may be null)
//   nameOf(tokenId)             "@name" of a CAW NAME (the permit screen)
//   onChange()                  the page redraws what depends on the key (the post box)
import {
  CAP_CHOICES, DEFAULT_CAP_CHOICE, DEFAULT_CHOICES, isNoCap, DEFAULT_DAYS, MAX_DAYS, SCOPE_CHOICES, choiceLabel, choicesOf, notLiveWords,
  parsePermit, permitHash, permitProblem, scopeOf
} from './posting-key.mjs';
import { qrMatrix, qrPath } from './qr.mjs';
import { T } from './i18n/index.mjs';

const el = (tag, cls = '', text = '') => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
};
const button = (cls, text, onClick) => {
  const node = el('button', cls, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
};
/** The permit link as a QR code (qr.mjs): black on white, whatever the theme. */
function qrSvg(text) {
  const matrix = qrMatrix(text);
  const size = matrix.length + 8;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', T('許可のリンクの QR コード'));
  const back = document.createElementNS(ns, 'rect');
  back.setAttribute('width', String(size)); back.setAttribute('height', String(size)); back.setAttribute('fill', '#fff');
  const dots = document.createElementNS(ns, 'path');
  dots.setAttribute('d', qrPath(matrix)); dots.setAttribute('fill', '#000');
  svg.append(back, dots);
  return svg;
}
const shortKey = (key) => key.slice(0, 8) + '…' + key.slice(-6);
const caw = (n) => BigInt(n).toLocaleString('en-US');
const scopeText = (scope) => {
  const ids = choicesOf(scope);
  return ids.length ? ids.map(choiceLabel).join('・') : T('（なし）');
};

/** What a posting key can and cannot do, and what to do if the phone is lost (both screens). */
export function keyFacts() {
  const list = el('ul', 'key-facts');
  for (const line of [
    T('できること：許可のときに選んだ記録（投稿・❤・ReCAW・フォロー・👎 など）に、この CAW NAME として署名すること。料金と送り役へのチップは、今と同じく Deposit から引かれます。'),
    T('プロフィールの編集・固定・ブロックも、許可のときに「プロフィール・固定・ブロック」を選べば、この鍵で署名します（チェーンの外の写真サーバーに保存。MetaMask は開きません）。'),
    T('できないこと：Deposit の引き出し、CAW NAME の移動・売却、ほかの鍵の許可、「自分で送る」。'),
    T('盗まれると、取り消すか期限が来るまで、毎日 1 日の上限（許可のときに決めます）まで使われるおそれがあります。スマホをなくしたときは、すぐに持ち主の MetaMask で「すべての鍵を取り消す」を押してください。')
  ]) list.append(el('li', '', line));
  return list;
}

/** 「この端末で投稿する」: this browser's key for the CAW NAME in use, the permit link, and the name's keys. */
export function createPostingKeyView(adapter) {
  const box = el('section', 'settings-view key-view');
  box.setAttribute('aria-label', T('この端末で投稿する'));
  const say = el('p', 'status');
  say.setAttribute('role', 'status');
  const tell = (text, kind = '') => { say.textContent = text; say.className = 'status' + (kind ? ' ' + kind : ''); };
  let busy = false;
  let chain = null; // { tokenId, key, status } of this browser's key, as read last
  const run = async (work) => {
    if (busy) return;
    busy = true; draw();
    try { await work(); } catch (error) { tell(error.shortMessage || error.message || T('処理に失敗しました。'), 'error'); }
    finally { busy = false; draw(); }
  };

  async function readChain() {
    const name = adapter.active();
    const record = name ? adapter.deviceKey(name.tokenId) : null;
    if (!record) { chain = null; return; }
    try { chain = { tokenId: name.tokenId, key: record.address, status: await adapter.chainStatus(name.tokenId, record.address) }; }
    catch { chain = { tokenId: name.tokenId, key: record.address, status: null }; }
  }

  function deviceSection(name) {
    const part = el('div', 'key-part');
    part.append(el('h2', 'section-title', T('この端末の鍵')));
    if (!adapter.lasting) part.append(el('p', 'settings-note error', T('このブラウザーは鍵を保存できません（プライベートモードなど）。閉じると鍵は消えます。ふつうのモードで開いてください。')));
    const record = name ? adapter.deviceKey(name.tokenId) : null;
    if (!record) {
      part.append(el('p', 'settings-note', T('投稿に使う CAW NAME を入れて、「この端末の鍵を作る」を押してください。鍵はこの端末のブラウザーの中で作り、ここにだけ保存します（どこにも送りません。ブラウザーのデータを消すと鍵も消えます）。')));
      const field = el('label', 'field');
      field.append(T('CAW NAME'));
      const input = el('input');
      input.type = 'text'; input.placeholder = T('@CAW NAME か #番号'); input.autocomplete = 'off'; input.spellcheck = false;
      input.value = name ? name.handle || '#' + name.tokenId : '';
      field.append(input);
      const make = button('post-button', T('この端末の鍵を作る'), () => run(async () => {
        const target = adapter.resolve(input.value);
        await adapter.createKey(target.tokenId);
        chain = null;
        tell(T('鍵を作りました。次に、{name} の持ち主の MetaMask で許可してください。', { name: target.label }), 'ok');
        await readChain();
        adapter.onChange();
      }));
      make.disabled = busy;
      part.append(field, make);
      return part;
    }
    part.append(el('p', 'key-line', T('CAW NAME：{name}', { name: name.label })));
    const address = el('p', 'key-line key-address', T('鍵：{key}', { key: record.address }));
    part.append(address);
    const status = chain && chain.key === record.address && chain.tokenId === name.tokenId ? chain.status : null;
    const line = el('p', 'key-status');
    if (!status) line.textContent = T('チェーンの記録を読んでいます…');
    else if (status.state === 'live') {
      line.classList.add('ok');
      const days = Math.max(0, Math.ceil((Number(status.expiresAt) - Number(status.now)) / 86400));
      line.textContent = isNoCap(status.dailyCap)
        ? T('この端末で投稿できます。期限：{time}（あと {days} 日）。1 日の上限：なし。任せている記録：{scope}。',
          { time: adapter.timeText(status.expiresAt), days, scope: scopeText(status.scope) })
        : T('この端末で投稿できます。期限：{time}（あと {days} 日）。1 日の上限：{cap} CAW（今日の残り {left} CAW）。任せている記録：{scope}。',
          { time: adapter.timeText(status.expiresAt), days, cap: caw(status.dailyCap), left: caw(status.left), scope: scopeText(status.scope) });
    } else {
      line.textContent = status.state === 'none' ? T('まだ許可されていません。持ち主の MetaMask で許可してください（下の方法）。')
        : status.state === 'revoked' ? notLiveWords(status.state)
          : notLiveWords(status.state) + T('もう一度許可するか、鍵を作り直してください。');
    }
    part.append(line);
    const again = button('outline-chip', T('確かめる'), () => run(async () => { await readChain(); adapter.onChange(); tell(''); }));
    again.disabled = busy;
    const row = el('div', 'form-actions');
    row.append(again);
    part.append(row);
    if (status?.state === 'revoked') {
      // RC3 (review 2026-12-07 L-2): a revoked key is never permitted again, so this device needs a new one.
      part.append(el('p', 'settings-note', T('この端末で投稿を続けるには、新しい鍵を作って、もう一度許可してください。')));
      const remake = button('post-button', T('新しい鍵を作る'), () => run(async () => {
        await adapter.removeKey(name.tokenId);
        await adapter.createKey(name.tokenId);
        chain = null;
        tell(T('新しい鍵を作りました。次に、{name} の持ち主の MetaMask で許可してください。', { name: name.label }), 'ok');
        await readChain();
        adapter.onChange();
      }));
      remake.disabled = busy;
      part.append(remake);
    } else if (!status || status.state !== 'live') part.append(permitWays(record));
    const drop = button('outline-chip danger-chip', T('この端末の鍵を消す'), () => {
      if (!window.confirm(T('この端末から鍵を消します。\nチェーン上の許可は残るので、持ち主の MetaMask で、この鍵の「取り消す」も押してください。'))) return;
      run(async () => {
        await adapter.removeKey(name.tokenId);
        chain = null;
        tell(T('この端末の鍵を消しました。チェーン上の許可が残っていれば、下の一覧から取り消してください。'), 'ok');
        adapter.onChange();
      });
    });
    drop.disabled = busy;
    part.append(drop);
    return part;
  }

  /** How to get the key permitted: the link (copy, share), its QR code, and the steps. */
  function permitWays(record) {
    const ways = el('div', 'key-permit-ways');
    const url = adapter.permitUrl(record);
    ways.append(el('h3', 'key-subtitle', T('許可のしかた')));
    ways.append(el('p', 'settings-note', T('持ち主の MetaMask で、下の「許可のリンク」を開いてください。許可は 1 回だけで、42 の手数料がかかります（CAW は動きません）。')));
    const link = el('p', 'key-link', url);
    ways.append(link);
    const row = el('div', 'form-actions');
    // This browser has a wallet (the holder's MetaMask, maybe): permit right here (2026-12-06, the owner).
    const here = Boolean(adapter.walletHere?.());
    if (here) {
      const go = el('a', 'post-button', T('このブラウザーの MetaMask で許可する'));
      go.href = url;
      row.append(go);
    }
    const copy = button(here ? 'outline-chip' : 'post-button', T('許可のリンクをコピー'), () => run(async () => {
      await adapter.copy(url);
      tell(T('コピーしました。MetaMask のブラウザーで 42GRAM を開き、設定 →「この端末で投稿する」の「許可のリンクを貼る」に貼り付けてください。'), 'ok');
    }));
    copy.disabled = busy;
    row.append(copy);
    if (adapter.share) {
      const share = button('outline-chip', T('共有する'), () => run(async () => { await adapter.share(url); }));
      share.disabled = busy;
      row.append(share);
    }
    const app = adapter.walletApp();
    if (app) {
      const open = el('a', 'outline-chip', app.label);
      open.href = app.href;
      open.rel = 'noreferrer';
      row.append(open);
    }
    ways.append(row);
    const steps = el('ol', 'key-steps');
    for (const text of [
      ...(here ? [T('このブラウザーに持ち主の MetaMask があるとき：「このブラウザーの MetaMask で許可する」を押します。')] : []),
      T('同じスマホの MetaMask アプリで許可するとき：「許可のリンクをコピー」を押し、「MetaMask アプリで開く」で 42GRAM を開いて、設定 →「この端末で投稿する」→「許可のリンクを貼る」に貼り付けます。'),
      T('パソコンの MetaMask で許可するとき：「共有する」やメールで、このリンクをパソコンに送り、MetaMask の入ったブラウザーで開きます。'),
      T('この画面がパソコンで、MetaMask がスマホにあるとき：スマホの MetaMask アプリの QR 読み取りで、下の QR コードを読みます。')
    ]) steps.append(el('li', '', text));
    ways.append(steps);
    const figure = el('figure', 'key-qr');
    try { figure.append(qrSvg(url)); } catch { /* too long for the QR code: the link is above */ }
    ways.append(figure);
    return ways;
  }

  /** The holder's side: open a permit link pasted here (MetaMask's own browser cannot be given one). */
  function pasteSection() {
    const part = el('div', 'key-part');
    part.append(el('h2', 'section-title', T('許可のリンクを貼る（持ち主の MetaMask で）')));
    part.append(el('p', 'settings-note', T('ほかの端末で作った鍵を許可するときは、その端末の「許可のリンク」をここに貼って「開く」を押してください。')));
    const field = el('label', 'field');
    field.append(T('許可のリンク'));
    const input = el('input');
    input.type = 'url'; input.placeholder = 'https://…/#/key/permit/…'; input.autocomplete = 'off'; input.spellcheck = false;
    field.append(input);
    const open = button('outline-button', T('開く'), () => {
      const text = input.value.trim();
      let hash = text;
      try { hash = new URL(text).hash; } catch { /* the hash itself */ }
      const permit = parsePermit(hash);
      if (!permit) { tell(T('許可のリンクとして読めません。リンクをそのまま貼ってください。'), 'error'); return; }
      location.hash = permitHash(permit);
    });
    part.append(field, open);
    return part;
  }

  /** The name's keys as the chain records them (from the Indexer), with 取り消す and すべて取り消す. */
  function keysSection(name) {
    const part = el('div', 'key-part');
    part.append(el('h2', 'section-title', T('{name} の鍵（チェーンの記録）', { name: name.label })));
    const holder = adapter.holder(name.tokenId);
    if (!holder.owns) {
      part.append(el('p', 'settings-note', T('取り消すには、持ち主のウォレットでつないでください（MetaMask で送ります。42 の手数料だけで、CAW は動きません）。')));
      if (!holder.connected) {
        const connect = button('outline-chip', T('ウォレットをつなぐ'), () => run(async () => { await adapter.connect(); }));
        connect.disabled = busy;
        part.append(connect);
      }
    }
    const keys = adapter.keysOf(name.ref);
    const mine = adapter.deviceKey(name.tokenId)?.address;
    if (!keys.length) { part.append(el('p', 'empty', T('この CAW NAME に許可された鍵はありません。'))); return part; }
    const list = el('ul', 'key-list');
    for (const { key, status } of keys) {
      const item = el('li', 'key-item');
      const head = el('p', 'key-item-head', shortKey(key) + (mine && mine.toLowerCase() === key.toLowerCase() ? T('（この端末）') : ''));
      head.title = key;
      item.append(head);
      const words = status.state === 'live' && isNoCap(status.dailyCap)
        ? T('使えます。期限：{time}。1 日の上限：なし（今日使った {spent} CAW）。任せている記録：{scope}。',
          { time: adapter.timeText(status.expiresAt), spent: caw(status.spentToday), scope: scopeText(status.scope) })
        : status.state === 'live'
        ? T('使えます。期限：{time}。1 日の上限：{cap} CAW（今日使った {spent} CAW）。任せている記録：{scope}。',
          { time: adapter.timeText(status.expiresAt), cap: caw(status.dailyCap), spent: caw(status.spentToday), scope: scopeText(status.scope) })
        : status.state === 'expired' ? T('期限切れ（{time}）。', { time: adapter.timeText(status.expiresAt) })
          : T('使えません（すべての鍵が取り消されたか、CAW NAME が移されました）。');
      item.append(el('p', 'key-item-status' + (status.state === 'live' ? ' ok' : ''), words));
      if (holder.owns && status.state === 'live') {
        const revoke = button('outline-chip danger-chip', T('取り消す'), () => {
          if (!window.confirm(T('鍵 {key} の許可を取り消します。\nMetaMask で送ります（42 の手数料だけ。CAW は動きません）。取り消した鍵で署名した記録は、まだ送られていなくても、もう載りません。', { key: shortKey(key) }))) return;
          run(async () => {
            await adapter.revoke({ tokenId: name.tokenId, key });
            tell(T('取り消しました。'), 'ok');
            await readChain();
            adapter.onChange();
          });
        });
        revoke.disabled = busy;
        item.append(revoke);
      }
      list.append(item);
    }
    part.append(list);
    if (holder.owns && keys.some(({ status }) => status.state === 'live')) {
      const all = button('outline-chip danger-chip', T('すべての鍵を取り消す'), () => {
        if (!window.confirm(T('{name} のすべての投稿用の鍵の許可を、まとめて取り消します（スマホをなくしたときなど）。\nMetaMask で送ります（42 の手数料だけ。CAW は動きません）。使い続ける端末は、あとで許可し直してください。', { name: name.label }))) return;
        run(async () => {
          await adapter.revokeAll({ tokenId: name.tokenId });
          tell(T('すべての鍵を取り消しました。'), 'ok');
          await readChain();
          adapter.onChange();
        });
      });
      all.disabled = busy;
      part.append(all);
    }
    return part;
  }

  function draw() {
    const name = adapter.active();
    box.replaceChildren();
    box.append(el('p', 'settings-note', T('MetaMask の入っていないスマホやブラウザー（Chrome・LINE の中のブラウザーなど）から投稿できるようにします。この端末で「投稿用の鍵」を作り、CAW NAME の持ち主が MetaMask で一度だけ許可します。そのあとは投稿や ❤ のたびに MetaMask を開かず、この端末で署名して送り役に渡します。')));
    box.append(keyFacts());
    box.append(say);
    box.append(deviceSection(name));
    box.append(pasteSection());
    if (name) box.append(keysSection(name));
  }

  draw();
  return {
    element: box,
    /** Reads this browser's key from the chain again and redraws. */
    async refresh() { await readChain(); if (!busy) draw(); },
    redraw() { if (!busy) draw(); }
  };
}

/**
 * 「投稿用の鍵を許可する」 (#/key/permit/<n>/<key>), opened in the holder's MetaMask:
 * the period, the daily cap and what to give (the suggestions filled in), then setDelegate.
 */
export function createPermitView(adapter, { tokenId, key }) {
  const box = el('section', 'settings-view key-view');
  box.setAttribute('aria-label', T('投稿用の鍵を許可する'));
  const say = el('p', 'status');
  say.setAttribute('role', 'status');
  const tell = (text, kind = '') => { say.textContent = text; say.className = 'status' + (kind ? ' ' + kind : ''); };
  let busy = false, done = false, current = null;
  const days = el('input');
  days.type = 'number'; days.min = '1'; days.max = String(MAX_DAYS); days.step = '1'; days.value = String(DEFAULT_DAYS);
  // 1 日の上限: about 10 or 50 records a day, none, or a number of one's own (2026-12-06, the owner).
  const capChoices = new Map(CAP_CHOICES.map((choice) => {
    const input = el('input');
    input.type = 'radio'; input.name = 'key-cap'; input.value = choice.id;
    input.checked = choice.id === DEFAULT_CAP_CHOICE;
    return [choice.id, input];
  }));
  const cap = el('input');
  cap.type = 'text'; cap.inputMode = 'numeric'; cap.placeholder = '3,000,000';
  cap.setAttribute('aria-label', T('1 日の上限（CAW）'));
  cap.addEventListener('focus', () => { capChoices.get('custom').checked = true; });
  const checks = new Map(SCOPE_CHOICES.map((choice) => {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = DEFAULT_CHOICES.includes(choice.id);
    return [choice.id, input];
  }));

  function readForm() {
    const dayCount = Number(days.value);
    const picked = CAP_CHOICES.find((choice) => capChoices.get(choice.id).checked) || CAP_CHOICES.find((choice) => choice.id === DEFAULT_CAP_CHOICE);
    const capText = String(cap.value).replace(/[,，\s]/g, '');
    const capValue = picked.cap ?? (/^\d{1,20}$/.test(capText) ? BigInt(capText) : 0n);
    const scope = scopeOf([...checks].filter(([, input]) => input.checked).map(([id]) => id));
    const problem = permitProblem({ days: dayCount, cap: capValue, scope });
    if (problem) throw new Error(problem);
    return { days: dayCount, cap: capValue, scope };
  }

  async function readCurrent() {
    try { current = await adapter.chainStatus(tokenId, key); } catch { current = null; }
  }

  function draw() {
    const name = adapter.nameOf(tokenId);
    const holder = adapter.holder(tokenId);
    box.replaceChildren();
    box.append(el('p', 'key-question', T('この鍵（{key}）に {name} の投稿を任せますか？', { key, name })));
    // A link someone else sent hands them the name (2026-12-06 audit): say so before anything else.
    box.append(el('p', 'block-notice key-link-warn', T('このリンクは、あなたが自分の端末の「この端末で投稿する」で作ったときだけ許可してください。ほかの人から届いたリンクを許可すると、その人があなたの CAW NAME で書き込み、Deposit の CAW を使えるようになります。')));
    box.append(keyFacts());
    if (current?.state === 'live') {
      box.append(el('p', 'settings-note', isNoCap(current.dailyCap)
        ? T('この鍵はすでに許可されています（期限 {time}、1 日の上限なし）。もう一度許可すると、下の内容で上書きします（今日使った額は 0 に戻ります）。',
          { time: adapter.timeText(current.expiresAt) })
        : T('この鍵はすでに許可されています（期限 {time}、1 日 {cap} CAW まで）。もう一度許可すると、下の内容で上書きします（今日使った額は 0 に戻ります）。',
          { time: adapter.timeText(current.expiresAt), cap: caw(current.dailyCap) })));
    }
    const form = el('div', 'key-form');
    const dayField = el('label', 'field');
    dayField.append(T('期限（日）'), days, el('small', 'settings-note', T('最長 {max} 日。期限が来ると、この鍵では書けなくなります。', { max: MAX_DAYS })));
    const capField = el('fieldset', 'key-scope key-cap');
    capField.append(el('legend', '', T('1 日の上限')));
    for (const choice of CAP_CHOICES) {
      const row = el('label', 'key-scope-row');
      const input = capChoices.get(choice.id);
      if (choice.id === 'none') {
        row.append(input, el('span', '', T('上限なし')));
        capField.append(row, el('small', 'settings-note key-cap-warn', T('盗まれると、取り消すまで Deposit を全部使われるおそれがあります。')));
        continue;
      }
      if (choice.id === 'custom') row.append(input, el('span', '', T('自分で決める')), cap, el('span', '', 'CAW'));
      else row.append(input, el('span', '', T('1 日 {n} 回ぶん（{cap} CAW）', { n: choice.records, cap: caw(choice.cap) }) +
        (choice.id === DEFAULT_CAP_CHOICE ? T('（おすすめ）') : '')));
      capField.append(row);
    }
    capField.append(el('small', 'settings-note', T('回数は、投稿 1 回を約 30,000 CAW（料金 5,000 と送り役へのチップ 25,200）として数えた目安です。❤ は少し少なく、フォローは多くかかります。')),
      el('small', 'settings-note', T('この鍵で 1 日に Deposit から使える CAW（料金と送り役へのチップの合計）。1 日は UTC の日付で、日本時間の 9 時に切り替わります。')));
    const scopeBox = el('fieldset', 'key-scope');
    scopeBox.append(el('legend', '', T('任せる記録')));
    for (const choice of SCOPE_CHOICES) {
      const row = el('label', 'key-scope-row');
      row.append(checks.get(choice.id), el('span', '', choiceLabel(choice.id)));
      scopeBox.append(row);
    }
    scopeBox.append(el('small', 'settings-note', T('編集と削除は、初めは外してあります（削除は取り消せないため、鍵を盗まれたときの害が大きい）。')),
      el('small', 'settings-note', T('「プロフィール・固定・ブロック」はチェーンに記録しないので、CAW はかかりません。盗まれると、プロフィールや固定・ブロックを書き換えられるおそれがありますが、取り消したあと持ち主が直せます。')));
    form.append(dayField, capField, scopeBox);
    for (const input of [days, cap, ...capChoices.values(), ...checks.values()]) input.disabled = busy || done;
    box.append(form);
    box.append(say);
    const row = el('div', 'form-actions');
    if (done) {
      row.append(button('outline-chip', T('「この端末で投稿する」へ'), () => { location.hash = '#/key'; }));
    } else if (!holder.connected) {
      const connect = button('post-button', T('ウォレットをつなぐ'), () => run(() => adapter.connect()));
      connect.disabled = busy;
      row.append(connect);
      box.append(el('p', 'settings-note', T('{name} を持っているウォレット（MetaMask）でつないでください。', { name })));
    } else if (!holder.owns) {
      box.append(el('p', 'settings-note error', T('つないでいるウォレットは {name} の持ち主ではありません。持ち主のウォレットに切り替えてください。', { name })));
    } else if (current?.state === 'revoked') {
      // RC3: the contract refuses a revoked key (KeyWasRevoked), so do not offer to send.
      box.append(el('p', 'settings-note error', T('この鍵は取り消されているので、もう許可できません。鍵を作った端末の「この端末で投稿する」で新しい鍵を作り、その許可のリンクを開いてください。')));
    } else {
      const go = button('post-button', T('MetaMask で許可する'), () => {
        let chosen;
        try { chosen = readForm(); } catch (error) { tell(error.message, 'error'); return; }
        const capLine = isNoCap(chosen.cap) ? T('なし（盗まれると、取り消すまで Deposit を全部使われるおそれがあります）') : caw(chosen.cap) + ' CAW';
        if (!window.confirm(T('鍵 {key} に、{name} の次の記録を任せます。\n任せる記録：{scope}\n期限：{days} 日\n1 日の上限：{cap}\nMetaMask で送ります（42 の手数料だけ。CAW は動きません）。',
          { key: shortKey(key), name, scope: scopeText(chosen.scope), days: chosen.days, cap: capLine }))) return;
        run(async () => {
          await adapter.permit({ tokenId, key, ...chosen });
          done = true;
          await readCurrent();
          tell(T('許可しました。鍵を作った端末で「確かめる」を押すと、その端末から投稿できるようになります。'), 'ok');
        });
      });
      go.disabled = busy;
      row.append(go);
    }
    box.append(row);
  }
  const run = async (work) => {
    if (busy) return;
    busy = true; draw();
    try { await work(); } catch (error) { tell(error.shortMessage || error.message || T('処理に失敗しました。'), 'error'); }
    finally { busy = false; draw(); }
  };

  draw();
  readCurrent().then(() => { if (!busy) draw(); });
  return { element: box, tokenId, key, redraw() { if (!busy) draw(); } };
}
