// SPDX-License-Identifier: AGPL-3.0-or-later
// The words of the mint screen on Infinite Drive (#/mint), for the trials,
// which burn testCAW (no value), for the 42 Chain Testnet (testCAW too, and
// TEST42 for the fee), and for production, which burns real CAW
// (`contracts.practiceToken`). Kept apart from main.mjs so they can be tested.
import { formatCaw, wholeCaw } from './caw-names.mjs';
import { CHAINS } from './chains.mjs';
import { T } from './i18n/index.mjs';

/** The contracts are the 42 Chain Testnet's (chains.mjs), not 42 Chain's. */
const onTestnet = (contracts) => contracts?.chainId === CHAINS.testnet.id;

/** The notice above the mint screen: { head, text }. nameKind: "CAW NAME TEST", "CAW NAME". */
export function mintNotice(contracts, nameKind) {
  if (contracts?.practiceToken === false) {
    return { head: T('本番'), text: T(' ここでミントする CAW NAME は、42 Chain の {nameKind} に記録され、取引ごとに手数料（42）がかかります。燃やすのは本物の CAW です。燃やした CAW は戻りません。CAW NAME はあとから変えられません。送信のたびに、内容の確認と MetaMask での確認が出ます。高リスクの警告が出たら拒否してください。', { nameKind }) };
  }
  // The testnet: TestCAWFaucet gives 10,000,000 a day, and a name of 8 or more
  // characters costs 1,000,000 (caw-names.mjs), so a newcomer can mint and Deposit the same day.
  if (onTestnet(contracts)) {
    return { head: T('テストネット'), text: T(' ここでミントする CAW NAME は、42 Chain Testnet の {nameKind} に記録されます（本番の 42 Chain の CAW NAME とは別です）。手数料は TEST42、燃やすのは testCAW（tCAW）で、どちらも価値はありません。この画面の「CAW」は testCAW のことです。testCAW は「CAW Deposit」の「testCAW をもらう」で、1 日 1 回 10,000,000 もらえます。8 文字以上の CAW NAME は 1,000,000 なので、その日のうちにミントして、残りを Deposit できます（7 文字は 10,000,000、6 文字は 20,000,000）。CAW NAME はあとから変えられません。送信のたびに、内容の確認と MetaMask での確認が出ます。高リスクの警告が出たら拒否してください。', { nameKind }) };
  }
  return { head: T('本番チェーン'), text: T(' ここでミントする CAW NAME は、42 Chain の本番チェーンにある試験用の {nameKind} に記録され、取引ごとに手数料がかかります。燃やすのは価値のない試験用の testCAW（tCAW）で、本物の CAW は使いません。この画面の「CAW」は testCAW のことです。CAW NAME はあとから変えられません。送信のたびに、内容の確認と MetaMask での確認が出ます。高リスクの警告が出たら拒否してください。', { nameKind }) };
}

/** The question asked before anything is sent. price: in 18-decimal units. */
export function mintConfirmText({ contracts, handle, price, approve }) {
  const amount = formatCaw(wholeCaw(price));
  if (contracts?.practiceToken === false) {
    return T('{handle} をミントします。', { handle }) + '\n\n' +
      T('燃やす CAW：{amount} CAW（本物の CAW です。0x…dEaD に送られ、戻りません）', { amount }) + '\n' +
      T('CAW NAME はあとから変えられません。') + '\n' +
      T('42 Chain に記録され、手数料（42）がかかります。') + '\n' +
      (approve ? T('このあと MetaMask の確認が2回出ます。\n1回目：CAW を使ってよいという許可（この金額だけ）\n2回目：ミント') :
        T('このあと MetaMask の確認が1回出ます（ミント）。'));
  }
  return T('{handle} をミントします。', { handle }) + '\n\n' +
    T('燃やす testCAW：{amount} tCAW（価値のない試験用。戻りません）', { amount }) + '\n' +
    T('CAW NAME はあとから変えられません。') + '\n' +
    (onTestnet(contracts) ? T('42 Chain Testnet に記録され、手数料（TEST42、価値なし）がかかります。') :
      T('42 Chain の本番チェーンに記録され、手数料がかかります。')) + '\n' +
    (approve ? T('このあと MetaMask の確認が2回出ます。\n1回目：testCAW を使ってよいという許可（この金額だけ）\n2回目：ミント') :
      T('このあと MetaMask の確認が1回出ます（ミント）。'));
}
