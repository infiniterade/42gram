// SPDX-License-Identifier: AGPL-3.0-or-later
// 送り役（IDGRAM のバリデーター）専用のウォレットを、このパソコンの中で新しく作ります。
//
//   node real-post-trial/new-validator-wallet.mjs
//   node real-post-trial/new-validator-wallet.mjs rehearsal   （通し稽古の送り役: validator-key-rehearsal.txt）
//
// - 秘密鍵は画面に出さず、ホームフォルダーの idgram-validator\validator-key.txt に保存します。
//   作業フォルダー（GitHub に入るところ）には置きません。
// - 画面に出すのは住所（0x…、人に見せてよいもの）だけです。
// - すでに鍵のファイルがあるときは、上書きせずに、その住所を出して終わります。
// - あとで Cloudflare に置くときは、このファイルから直接渡します（画面やチャットを通しません）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Wallet } from 'ethers';

export const KEY_DIR = join(homedir(), 'idgram-validator');
export const KEY_FILE = join(KEY_DIR, 'validator-key.txt');
/** The key file of another validator wallet (a-z, 0-9 and -), e.g. 'rehearsal' → validator-key-rehearsal.txt. */
export function keyFileOf(name) {
  if (!name) return KEY_FILE;
  if (!/^[a-z0-9-]{1,32}$/.test(name)) throw new Error('名前は a-z・0-9・- の 1〜32 文字です: ' + name);
  return join(KEY_DIR, 'validator-key-' + name + '.txt');
}

/** The wallet in the key file, or null. Never prints the key. */
export function readValidatorWallet(file = KEY_FILE) {
  if (!existsSync(file)) return null;
  const key = readFileSync(file, 'utf8').trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('鍵のファイルの形が正しくありません: ' + file);
  return new Wallet(key);
}

// Run directly (Windows paths use \\): make or show the wallet.
if (String(process.argv[1] || '').replace(/\\/g, '/').endsWith('/new-validator-wallet.mjs')) {
  let file;
  try { file = keyFileOf(process.argv[2]); } catch (error) { console.error(error.message); process.exit(1); }
  const existing = readValidatorWallet(file);
  if (existing) {
    console.log('送り役のウォレットは、すでにあります（上書きしていません）。');
    console.log('住所: ' + existing.address);
    console.log('鍵のファイル: ' + file);
    console.log('【大事】このファイルの控え（USB メモリなど、ネットにつながない場所）はありますか？ なくすと、送り役の名前とチップを二度と動かせません。');
  } else {
    const wallet = Wallet.createRandom();
    mkdirSync(KEY_DIR, { recursive: true });
    // 'wx' = 作るだけ。同じ名前のファイルがあれば失敗して、上書きしません。
    writeFileSync(file, wallet.privateKey + '\n', { flag: 'wx', mode: 0o600 });
    console.log('送り役のウォレットを作りました。');
    console.log('住所: ' + wallet.address);
    console.log('');
    console.log('秘密鍵は、次のファイルに保存しました（画面には出していません）:');
    console.log('  ' + file);
    console.log('');
    console.log('【大事】このファイルが、送り役のウォレットのただ一つの鍵です。');
    console.log('  シークレットリカバリーフレーズはありません。Cloudflare に入れた鍵も、あとから読み出せません。');
    console.log('  なくすと、送り役の名前と、そこに貯まったチップを、二度と動かせなくなります。');
    console.log('  → いますぐ USB メモリなど、ネットにつながない場所に、このファイルの控えをコピーしてください。');
    console.log('    クラウド・メール・チャット・GitHub には置かないでください。');
    console.log('・このファイルは、必要なとき以外は開かないでください。');
    console.log('・この住所は、人に見せても大丈夫です。');
  }
}
