// SPDX-License-Identifier: AGPL-3.0-or-later
// CAW Deposit in a window on the board (2026-12-02): the board only shows the window; the
// sending is 42GRAM's own deposit box (caw-deposit.mjs), so there is one way CAW is moved.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const source = (name) => readFile(new URL('../src/' + name, import.meta.url), 'utf8');

test('the board deposits through 42GRAM\'s deposit box, and only where the Deposit is placed', async () => {
  const chain = await source('bbs-chain.mjs');
  assert.match(chain, /import \{[^}]*createDepositBox[^}]*\} from '\.\/caw-deposit\.mjs'/);
  assert.match(chain, /createDepositBox\(\{ ethereum: win\.ethereum, writer, contracts: MODE\.contracts \}\)/);
  assert.match(chain, /const canDeposit = Boolean\(depositBox\?\.placed\)/);
  assert.match(chain, /deposit: canDeposit \? depositTo : null/);
  // The same questions as 42GRAM's (the confirm text, the soft cap) before anything is sent.
  assert.match(chain, /depositConfirmText\(/);
  assert.match(chain, /softCapWarningText\(/);
  // No transaction of its own: no approve / deposit / withdraw call data, no sending.
  for (const banned of [/encodeFunctionData\(/, /sendUncheckedTransaction/, /sendTransaction/, /withdraw\(/i, /'approve'/]) {
    assert.doesNotMatch(chain, banned);
  }
});

test('the window: opened from the bar and from 「CAW Deposit」 in a message; Withdraw stays on 42GRAM', async () => {
  const board = await source('bbs.mjs');
  assert.match(board, /button\('bbs-balance', T\('Deposit \{balance\} CAW', \{ balance \}\), \(\) => openDeposit\(\)\)/);
  assert.match(board, /const DEPOSIT_MARK = \/\(\[「“\]\)\(CAW Deposit\)\(\[」”\]\)\//);
  assert.match(board, /status\.replaceChildren\(\.\.\.messageNodes\(text\)\)/);
  assert.match(board, /toSocial\(backend\.links\.deposit, 'bbs-deposit-withdraw', T\('Withdraw は 42GRAM で'\)\)/);
  assert.doesNotMatch(board, /backend\.withdraw/);
  // The message the board links is the one the writer gives when CAW is short.
  const writer = await source('trial-writer.mjs');
  assert.match(writer, /「CAW Deposit」で Deposit してから、もう一度お試しください。何も送信していません。/);
});

test('「42GRAM に投稿する」: why it stopped stays in the window (the text check does not wipe it)', async () => {
  const board = await source('bbs.mjs');
  const post = board.slice(board.indexOf('async function sharePostClick()'), board.indexOf('// CAW Deposit (2026-12-02'));
  // The failure goes to its own line (shareProgress), which updateShare (the text check) never writes.
  assert.match(post, /catch \(error\) \{\s*shareSay\(error\.shortMessage \|\| error\.message/);
  assert.match(post, /state\.echo = shareProgress;/);
  const check = board.slice(board.indexOf('const updateShare = () => {'), board.indexOf("shareArea.addEventListener('input', updateShare);"));
  assert.doesNotMatch(check, /shareProgress|shareSay/);
  assert.match(board, /shareArea\.dataset\.write = '';/);
  // 「写真 0 枚も付ける」 is hidden for real (its display: flex would show it).
  assert.match(await source('bbs.css'), /\.bbs-share \[hidden\] \{ display: none !important; \}/);
});

test('閉じる does not close the share or Deposit window while sending (audit 2026-12-02)', async () => {
  const board = await source('bbs.mjs');
  // As Esc (cancel) and a tap outside: a failure after the window closed would go unseen.
  assert.match(board, /const shareClose = button\('bbs-button quiet', T\('閉じる'\), \(\) => \{ if \(!state\.busy\) share\.close\(\); \}, \{ write: true \}\);/);
  assert.match(board, /const depClose = button\('bbs-button quiet', T\('閉じる'\), \(\) => \{ if \(!state\.busy\) dep\.close\(\); \}, \{ write: true \}\);/);
  assert.match(board, /share\.addEventListener\('cancel', \(event\) => \{ if \(state\.busy\) event\.preventDefault\(\); \}\);/);
  assert.match(board, /dep\.addEventListener\('cancel', \(event\) => \{ if \(state\.busy\) event\.preventDefault\(\); \}\);/);
  assert.match(board, /closeOnOutsideTap\(share, \{ canClose: \(\) => !state\.busy \}\);/);
  assert.match(board, /closeOnOutsideTap\(dep, \{ canClose: \(\) => !state\.busy \}\);/);
});

test('the Deposit window: an older read that answers late does not write over a newer one (audit 2026-12-02)', async () => {
  const board = await source('bbs.mjs');
  const fill = board.slice(board.indexOf('async function fillDeposit()'), board.indexOf('function openDeposit()'));
  assert.match(fill, /const mine = \+\+depositRead;/);
  // Both the answer and the failure are dropped when a newer read has started.
  assert.equal((fill.match(/if \(mine !== depositRead\) return;/g) || []).length, 2);
  assert.ok(fill.indexOf('if (mine !== depositRead) return;') < fill.indexOf('depLead.textContent = info.lead;'));
});
