// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The pieces shared by the demo and the local SNS for follow lists:
 * 「フォロー中 N　フォロワー N」 as links, and the two tabs on the list page.
 */
import { routeHref } from './router.mjs';
import { T } from './i18n/index.mjs';

const LABELS = { following: T('フォロー中'), followers: T('フォロワー') };

function make(doc, tag, cls, text) {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 「フォロー中 3　フォロワー 5」; each part opens that list. */
export function followSummary({ id, following, followers, doc = document }) {
  const summary = make(doc, 'p', 'follow-summary');
  for (const [list, count] of [['following', following], ['followers', followers]]) {
    const link = make(doc, 'a', 'follow-count');
    link.href = routeHref('follows', id, list);
    link.dataset.list = list;
    link.append(make(doc, 'b', '', String(count)), ' ' + LABELS[list]);
    summary.append(link);
  }
  return summary;
}

/** The tabs at the top of a follow list, with a way back to the profile. */
export function followTabs({ id, list, name, doc = document }) {
  const wrap = make(doc, 'div', 'follow-top');
  const back = make(doc, 'a', 'back-link', T('← プロフィールに戻る'));
  back.setAttribute('aria-label', T('{name} のプロフィールに戻る', { name }));
  back.href = routeHref('account', id);
  const tabs = make(doc, 'nav', 'follow-tabs');
  tabs.setAttribute('aria-label', T('フォローの一覧'));
  for (const key of ['following', 'followers']) {
    const tab = make(doc, 'a', 'follow-tab' + (key === list ? ' selected' : ''), LABELS[key]);
    tab.href = routeHref('follows', id, key);
    if (key === list) tab.setAttribute('aria-current', 'page');
    tabs.append(tab);
  }
  wrap.append(back, tabs);
  return wrap;
}

/** What an empty list says. */
export function emptyFollowText(list, self = false) {
  if (list === 'following') {
    return self ? T('まだ誰もフォローしていません。\n気になるアカウントの「フォローする」から始められます。') : T('まだ誰もフォローしていません。');
  }
  return T('まだフォロワーはいません。');
}
