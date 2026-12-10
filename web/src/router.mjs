// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Hash routes, so the static site needs no server rewrites:
 *   #/                 ホーム（すべて）
 *   #/following        ホーム（フォロー中）: the CAW NAME's own posts and those of the accounts it follows
 *   #/u/<account>      an account's page (demo: "me" or a sample id; local: accountRef)
 *   #/u/<account>?q=<text>  that account's posts containing <text>
 *   #/u/<account>/following, #/u/<account>/followers   who it follows / who follows it
 *   #/search?q=<text>  検索
 *   #/notifications    通知
 *   #/mint, #/login    CAW NAME をミントする / 使う名前を選ぶ
 *   #/settings         this browser's settings (language, timezone, hidden list)
 *   #/key              この端末で投稿する: this browser's posting key (posting-key-view.mjs)
 *   #/key/permit/<n>/<key>  投稿用の鍵を許可する, opened in the holder's MetaMask
 *   #/post/<id>        one post with the posts it answers and its replies
 *   #/post/<id>/likes  who liked that post (2026-12-09)
 * Anything else (#main, #about, …) is an in-page anchor on the home view.
 */
export const FOLLOW_LISTS = ['following', 'followers'];
export function parseRoute(hash = '') {
  if (!hash.startsWith('#/')) return { view: 'home' };
  const [path, query = ''] = hash.slice(2).split('?');
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'u' && parts[1]) {
    let id;
    try { id = decodeURIComponent(parts[1]); } catch { return { view: 'home' }; }
    if (parts.length === 2) return { view: 'account', id, query: new URLSearchParams(query).get('q') || '' };
    if (parts.length === 3 && FOLLOW_LISTS.includes(parts[2])) return { view: 'follows', id, list: parts[2] };
    return { view: 'home' };
  }
  if (parts[0] === 'following' && parts.length === 1) return { view: 'home', feed: 'following' };
  if (parts[0] === 'search') return { view: 'search', query: new URLSearchParams(query).get('q') || '' };
  if (parts[0] === 'notifications') return { view: 'notifications' };
  if (parts[0] === 'bookmarks' && parts.length === 1) return { view: 'bookmarks' };
  if (parts[0] === 'post' && parts[1] && parts.length === 2) {
    try { return { view: 'post', id: decodeURIComponent(parts[1]) }; } catch { return { view: 'home' }; }
  }
  if (parts[0] === 'post' && parts[1] && parts.length === 3 && parts[2] === 'likes') {
    try { return { view: 'likes', id: decodeURIComponent(parts[1]) }; } catch { return { view: 'home' }; }
  }
  // A 引用 ReCAW link: #/q/<short id> (or #/qo/<short id>) opens the quoted post (quote.mjs).
  if ((parts[0] === 'q' || parts[0] === 'qo') && parts.length === 2 && /^[1-9A-HJ-NP-Za-km-z]{11}$/.test(parts[1])) return { view: 'post', id: null, short: parts[1] };
  if (parts[0] === 'mint' && parts.length === 1) return { view: 'mint' };
  if (parts[0] === 'login' && parts.length === 1) return { view: 'login' };
  if (parts[0] === 'settings' && parts.length === 1) return { view: 'settings' };
  if (parts[0] === 'key' && parts.length === 1) return { view: 'key' };
  if (parts[0] === 'key' && parts[1] === 'permit' && parts.length === 4 && /^\d{1,78}$/.test(parts[2]) && /^0x[0-9a-fA-F]{40}$/.test(parts[3])) {
    return { view: 'key-permit', tokenId: String(BigInt(parts[2])), key: parts[3] };
  }
  return { view: 'home' };
}

/** An account's page; with `query`, only its posts containing that text. */
export function accountHref(id, query = '') {
  return '#/u/' + encodeURIComponent(id) + (query ? '?' + new URLSearchParams({ q: query }) : '');
}

export function routeHref(view, value = '', list = 'following') {
  if (view === 'account') return '#/u/' + encodeURIComponent(value);
  if (view === 'follows') return '#/u/' + encodeURIComponent(value) + '/' + (FOLLOW_LISTS.includes(list) ? list : 'following');
  if (view === 'search') return '#/search' + (value ? '?' + new URLSearchParams({ q: value }) : '');
  if (view === 'notifications') return '#/notifications';
  if (view === 'post') return '#/post/' + encodeURIComponent(value);
  if (view === 'likes') return '#/post/' + encodeURIComponent(value) + '/likes';
  if (view === 'mint') return '#/mint';
  if (view === 'login') return '#/login';
  if (view === 'settings') return '#/settings';
  if (view === 'key') return '#/key';
  if (view === 'following') return '#/following';
  return '#/';
}
