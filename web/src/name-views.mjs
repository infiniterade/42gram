// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The two CAW NAME screens, shared by the public demo and the local SNS:
 *   #/mint   choose a name, see its price in CAW, mint it
 *   #/login  choose which of your names to use
 * What happens on the chain is up to the caller (`adapter`); the demo passes
 * an adapter that only explains.
 */
import { NAME_MAX, PRICE_TABLE, formatCaw, nameProblem, priceOfLength } from './caw-names.mjs';
import { T } from './i18n/index.mjs';

function maker(doc) {
  return (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
}

/**
 * adapter:
 *   demo: true for the public demo (nothing is minted)
 *   connected: a wallet is connected
 *   onConnect(event): connect the wallet (a message about it shows under the pressed button)
 *   availability(name) -> 'free' | 'taken' | 'unknown'
 *   balance() -> whole CAW (bigint) or null
 *   mint(name, price) -> { tokenId }       (throws with a plain message)
 *   faucet() -> void                       (local test chain only)
 *   onLogin(tokenId)                       after minting: use the new name
 *   label: the chain label after the name (e.g. "42Chain"), or null for none (42GRAM)
 *   maxLength: the longest name the contract allows (default 32, CawNames;
 *              CawNamesV2 in production allows 255)
 *   openState() -> { open, delivered, total }   (optional; CawNamesV2 opens
 *              minting only after every QL1 name on its list is delivered)
 */
export function createMintView({ doc = document, adapter }) {
  const make = maker(doc);
  const view = make('section', 'names-view');
  view.setAttribute('aria-labelledby', 'mint-heading');
  const title = make('h2', 'names-title', T('CAW NAME をミントする'));
  title.id = 'mint-heading';
  view.append(title, make('p', 'names-lead', T('CAW NAME は caw.is のユーザー名です。CAW を燃やしてミントすると、その CAW NAME の NFT がウォレットに届き、42GRAM のアカウントになります。CAW NAME はあとから変えられません。')));
  if (adapter.demo) view.append(make('p', 'demo-notice', T('公開デモではミントはできません。CAW NAME に使える文字と値段を試せます。')));
  // CawNamesV2: closed until the QL1 names are delivered. Names and prices can still be checked.
  const closed = make('p', 'demo-notice mint-closed');
  closed.hidden = true;
  view.append(closed);

  // How long a name the contract being minted on allows (CawNames 32, CawNamesV2 255).
  const max = Number.isInteger(adapter.maxLength) && adapter.maxLength > 0 ? adapter.maxLength : NAME_MAX;
  const rule = T('小文字の英字（a〜z）と数字（0〜9）、{max}文字まで。', { max });
  const field = make('label', 'field');
  field.htmlFor = 'mint-name';
  field.append(T('ほしい CAW NAME'));
  const row = make('div', 'name-input');
  const input = make('input');
  input.id = 'mint-name';
  input.type = 'text';
  input.maxLength = max;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = T('例：belle');
  input.setAttribute('aria-describedby', 'mint-check');
  row.append(make('span', 'name-at', '@'), input);
  if (adapter.label) row.append(make('span', 'name-at', '@' + adapter.label));
  const check = make('p', 'name-check', rule);
  check.id = 'mint-check';
  check.setAttribute('role', 'status');
  view.append(field, row, check);

  // Right under 「@… は空いています」: the mint button (and what it minted), then
  // 「ウォレットをつなぐ」 when no wallet is connected, then the numbers and the note.
  const action = make('button', 'post-button wide mint-button', adapter.demo ? T('ミントする（本番のみ）') : T('ミントする'));
  action.type = 'button';
  action.disabled = true;
  view.append(action);
  const done = make('div', 'mint-done');
  done.hidden = true;
  view.append(done);

  if (!adapter.demo && !adapter.connected) {
    const connect = make('button', 'outline-button mint-connect', T('ウォレットをつなぐ'));
    connect.type = 'button';
    connect.addEventListener('click', (event) => adapter.onConnect?.(event));
    view.append(connect, make('p', 'field-note', T('ウォレットをつなぐと、CAW NAME の空きと持っている CAW を確かめられます。')));
  }

  const summary = make('dl', 'mint-summary');
  const lengthValue = make('dd', '', '—'), priceValue = make('dd', 'mint-price', '—'), balanceValue = make('dd', '', '—');
  summary.append(make('dt', '', T('文字数')), lengthValue, make('dt', '', T('燃やす CAW')), priceValue,
    make('dt', '', T('持っている CAW')), balanceValue);
  view.append(summary);
  const note = make('p', 'field-note');
  note.textContent = adapter.demo ?
    T('本番では、ここでウォレットの確認画面が2回出ます（CAW の使用許可とミント）。燃やした CAW は戻りません。') :
    T('ウォレットの確認画面が2回出ます（CAW の使用許可とミント）。燃やした CAW は戻りません。');
  view.append(note);
  if (adapter.faucet && adapter.connected) {
    const faucet = make('button', 'link-button', T('テスト用の CAW を受け取る（ローカルのテスト用チェーンだけ）'));
    faucet.type = 'button';
    faucet.addEventListener('click', async () => {
      faucet.disabled = true;
      try { await adapter.faucet(); balance = await adapter.balance(); update(); } catch (error) { check.textContent = error.message; }
      finally { faucet.disabled = false; }
    });
    view.append(faucet);
  }

  const table = make('details', 'price-table');
  table.append(make('summary', '', T('文字数ごとの値段（caw.is の表・変更されません）')));
  const list = make('table');
  for (const entry of PRICE_TABLE) {
    const tr = make('tr');
    tr.append(make('th', '', entry.label), make('td', '', formatCaw(entry.price) + ' CAW'));
    list.append(tr);
  }
  table.append(list);
  view.append(table);

  // A long name (up to 255 characters) is shortened in the line under the field; the field shows all of it.
  const shown = (name) => (name.length > 24 ? name.slice(0, 20) + '…' : name);
  let balance = null, availability = null, timer = null, asked = 0, busy = false;
  // null while asking; without openState (CawNames, the demo, the local chain) always open.
  let open = adapter.openState ? null : true;
  const current = () => input.value;
  function update() {
    const name = current();
    const problem = name ? nameProblem(name, max) : null;
    const price = name && !problem ? priceOfLength(name.length, max) : null;
    lengthValue.textContent = name ? String([...name].length) : '—';
    priceValue.textContent = price !== null ? formatCaw(price) + ' CAW' : '—';
    balanceValue.textContent = balance !== null ? formatCaw(balance) + ' CAW' : (adapter.demo ? T('—（デモ）') : '—');
    const short = price !== null && balance !== null && balance < price;
    if (!name) check.textContent = rule;
    else if (problem) check.textContent = problem;
    else if (availability === 'taken') check.textContent = T('@{shown} はもう使われています。', { shown: shown(name) });
    else if (availability === 'free' && short && adapter.buyGuideHref) {
      // Real CAW: where to buy it, right under the name.
      const guide = make('a', '', T('CAW 購入ガイド'));
      guide.href = adapter.buyGuideHref;
      check.replaceChildren(T('@{shown} は空いていますが、CAW が足りません。 ', { shown: shown(name) }), guide);
    }
    else if (availability === 'free') check.textContent = short ? T('@{shown} は空いていますが、CAW が足りません。', { shown: shown(name) }) : T('@{shown} は空いています。', { shown: shown(name) });
    else if (availability === 'unknown') check.textContent = adapter.demo ? T('空いているかどうかは本番で確かめます（公開デモはチェーンにつながっていません）。') : T('空いているかどうかを確かめられませんでした。');
    else check.textContent = T('空いているか確かめています…');
    check.className = 'name-check' + (problem || availability === 'taken' || short ? ' error' : availability === 'free' ? ' ok' : '');
    action.disabled = adapter.demo || busy || !adapter.connected || !price || availability !== 'free' || short || open !== true;
    if (!adapter.demo && price !== null) action.textContent = T('{formatCaw} CAW を燃やしてミントする', { formatCaw: formatCaw(price) });
    else if (!adapter.demo) action.textContent = T('ミントする');
  }
  input.addEventListener('input', () => {
    availability = null;
    clearTimeout(timer);
    const name = current();
    update();
    if (!name || nameProblem(name, max)) return;
    const ticket = ++asked;
    timer = setTimeout(async () => {
      const answer = await adapter.availability(name).catch(() => 'unknown');
      if (ticket === asked) { availability = answer; update(); }
    }, 300);
  });
  action.addEventListener('click', async () => {
    const name = current();
    if (action.disabled || nameProblem(name, max)) return;
    busy = true; update();
    try {
      const result = await adapter.mint(name, priceOfLength(name.length, max));
      if (!result) return;
      done.hidden = false;
      done.replaceChildren(make('p', 'mint-done-text', T('@{name}{x} をミントしました（#{tokenId}）。', { name, x: (adapter.label ? '@' + adapter.label : ''), tokenId: result.tokenId })));
      const login = make('button', 'post-button', T('この CAW NAME でログイン'));
      login.type = 'button';
      login.addEventListener('click', () => adapter.onLogin?.(result.tokenId));
      done.append(login);
      input.value = '';
      availability = null;
      balance = await adapter.balance().catch(() => null);
    } catch (error) {
      check.textContent = error.shortMessage || error.message;
      check.className = 'name-check error';
    } finally { busy = false; update(); }
  });
  if (adapter.connected && !adapter.demo) adapter.balance().then((value) => { balance = value; update(); }).catch(() => {});
  if (adapter.openState) {
    adapter.openState().then((answer) => {
      open = answer.open === true;
      closed.hidden = open;
      if (!open) {
        closed.textContent = T('いまは QL1 の CAW NAME を配っている途中です（{formatCaw} / {formatCaw2} 個）。配り終わると、ミントできるようになります。CAW NAME が空いているかと値段は、いまも確かめられます。', { formatCaw: formatCaw(answer.delivered), formatCaw2: formatCaw(answer.total) });
      }
      update();
    }).catch(() => {
      closed.hidden = false;
      closed.textContent = T('いまミントできるかどうかを確かめられませんでした。少し待ってから「更新」を押してください。');
    });
  }
  update();
  return { element: view, focus: () => input.focus({ preventScroll: true }) };
}

/**
 * accounts: [{ tokenId, handle, name, active, tile }] (tile: an element)
 * adapter: { demo, connected, onConnect(), onLogin(tokenId), mintHref }
 *   mintHref: where 「新しい CAW NAME をミントする」 goes (default '#/mint'; null: not shown).
 *   42GRAM BBS shows this screen too, and sends minting to 42GRAM's #/mint.
 */
export function createLoginView({ doc = document, accounts, adapter }) {
  const make = maker(doc);
  const view = make('section', 'names-view');
  view.setAttribute('aria-labelledby', 'login-heading');
  const title = make('h2', 'names-title', T('CAW NAME でログイン'));
  title.id = 'login-heading';
  view.append(title, make('p', 'names-lead', adapter.demo ?
    T('本番では、ウォレットをつなぐと持っている CAW NAME がここに並び、使う CAW NAME を選んでログインします。投稿・いいね・フォローは、選んだ CAW NAME で行います。') :
    T('ウォレットが持っている CAW NAME から、使う CAW NAME を選びます。投稿・いいね・フォローは、選んだ CAW NAME で行います。')));
  if (adapter.demo) view.append(make('p', 'demo-notice', T('公開デモは、このブラウザーのデモアカウントだけで使います。')));
  if (!adapter.demo && !adapter.connected) {
    const connect = make('button', 'post-button', T('ウォレットをつなぐ'));
    connect.type = 'button';
    connect.addEventListener('click', (event) => adapter.onConnect?.(event));
    view.append(connect);
    return view;
  }
  const list = make('div', 'name-list');
  list.setAttribute('role', 'list');
  for (const account of accounts) {
    const row = make('div', 'account-row name-row' + (account.active ? ' active' : ''));
    row.setAttribute('role', 'listitem');
    const text = make('span', 'account-row-text');
    text.append(make('span', 'post-name', account.handle));
    if (account.name && account.name !== account.handle) text.append(make('span', 'post-handle', account.name));
    if (account.tokenId) text.append(make('span', 'post-handle', '#' + account.tokenId));
    const who = make('span', 'name-row-who');
    who.append(account.tile, text);
    row.append(who);
    if (account.active) row.append(make('span', 'name-active', T('ログイン中')));
    else if (!adapter.demo) {
      const login = make('button', 'outline-chip small-chip', T('この CAW NAME でログイン'));
      login.type = 'button';
      login.setAttribute('aria-label', T('{handle} でログイン', { handle: account.handle }));
      login.addEventListener('click', () => adapter.onLogin?.(account.tokenId));
      row.append(login);
    }
    list.append(row);
  }
  if (!accounts.length) view.append(make('p', 'empty', T('このウォレットは CAW NAME を持っていません。')));
  else view.append(list);
  const mintHref = adapter.mintHref === undefined ? '#/mint' : adapter.mintHref;
  if (mintHref) {
    const mint = make('a', 'outline-button names-link', T('新しい CAW NAME をミントする'));
    mint.href = mintHref;
    view.append(mint);
  }
  return view;
}
