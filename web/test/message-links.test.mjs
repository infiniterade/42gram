// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { messageParts } from '../src/message-links.mjs';

test('message links: the named pages become links, the rest stays text', () => {
  assert.deepEqual(messageParts('最新の状態を読み込みました。'), ['最新の状態を読み込みました。']);
  assert.deepEqual(messageParts('このウォレットは CAW NAME を持っていません。「CAW NAME をミントする」から作れます。'), [
    'このウォレットは CAW NAME を持っていません。「', { label: 'CAW NAME をミントする', href: '#/mint' }, '」から作れます。'
  ]);
  assert.deepEqual(messageParts('この CAW NAME は持ち物ではありません。「CAW NAME を切り替える」から選んでください。「CAW NAME をミントする」'), [
    'この CAW NAME は持ち物ではありません。「', { label: 'CAW NAME を切り替える', href: '#/login' }, '」から選んでください。「',
    { label: 'CAW NAME をミントする', href: '#/mint' }, '」'
  ]);
  // The not-enough-Deposit message: 「CAW Deposit」 links to the deposit box.
  assert.deepEqual(messageParts('この CAW NAME に Deposit した CAW が足りません（必要 15,500 CAW、残高 0 CAW）。「CAW Deposit」で Deposit してから、もう一度お試しください。何も送信していません。'), [
    'この CAW NAME に Deposit した CAW が足りません（必要 15,500 CAW、残高 0 CAW）。「', { label: 'CAW Deposit', href: '#deposit-box' },
    '」で Deposit してから、もう一度お試しください。何も送信していません。'
  ]);
  // Phones without a wallet: 「MetaMask アプリで開く」 links to that button in the side panel.
  assert.deepEqual(messageParts('このブラウザーにはウォレットがありません。スマホでは「MetaMask アプリで開く」を押して、MetaMask アプリの中で使ってください。'), [
    'このブラウザーにはウォレットがありません。スマホでは「', { label: 'MetaMask アプリで開く', href: '#metamask-app-link' },
    '」を押して、MetaMask アプリの中で使ってください。'
  ]);
  // Without the 「」 it is just words.
  assert.deepEqual(messageParts('CAW NAME をミントする'), ['CAW NAME をミントする']);
  assert.deepEqual(messageParts(null), []);
});

test('message links: on the real-CAW site, "CAW が足りません" ends with the link 「CAW 購入ガイド」', async () => {
  const { BUY_GUIDE_LINK, needsBuyGuide } = await import('../src/message-links.mjs');
  const guide = { label: 'CAW 購入ガイド', href: '/buy/' };
  assert.deepEqual(BUY_GUIDE_LINK, guide);
  const on = { buyGuide: true };
  // Mint: the wallet is short.
  assert.deepEqual(messageParts('CAW が足りません。', undefined, on), ['CAW が足りません。 ', guide]);
  // Deposit: the name's Deposit is short — its own link stays too.
  assert.deepEqual(messageParts('この CAW NAME に Deposit した CAW が足りません（残高 0 CAW）。「CAW Deposit」で Deposit してから、もう一度お試しください。', undefined, on), [
    'この CAW NAME に Deposit した CAW が足りません（残高 0 CAW）。「', { label: 'CAW Deposit', href: '#deposit-box' },
    '」で Deposit してから、もう一度お試しください。 ', guide
  ]);
  assert.deepEqual(messageParts('ウォレットの CAW が足りません（ウォレットに 5 CAW）。', undefined, on), ['ウォレットの CAW が足りません（ウォレットに 5 CAW）。 ', guide]);
  // Written again from the shown text: still one link.
  assert.deepEqual(messageParts('CAW が足りません。 CAW 購入ガイド', undefined, on), ['CAW が足りません。 ', guide]);
  // Not for testCAW or other messages, and not on the testCAW rehearsal.
  assert.equal(needsBuyGuide('ウォレットの testCAW が足りません。'), false);
  assert.deepEqual(messageParts('送信しました。', undefined, on), ['送信しました。']);
  assert.deepEqual(messageParts('CAW が足りません。'), ['CAW が足りません。']);
});

test('message links: the buying guide shows on the real-CAW site only, also under a name on the mint screen', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../src/main.mjs', import.meta.url), 'utf8');
  const views = readFileSync(new URL('../src/name-views.mjs', import.meta.url), 'utf8');
  assert.match(main, /buyGuide: MODE\.site === 'production'/);
  assert.match(main, /buyGuideHref: MODE\.site === 'production' \? BUY_GUIDE_LINK\.href : null/);
  assert.match(views, /short && adapter\.buyGuideHref/);
});
