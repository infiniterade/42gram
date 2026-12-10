// SPDX-License-Identifier: AGPL-3.0-or-later
// 送り役（バリデーター）のウォレットで、CAW NAME TEST の名前を1つミントします。
// Anchor V4 では、チップはこの名前の残高に入ります（送り役のウォレットが持つ名前）。
//
//   node scripts/mint-name.mjs validator.names-v4.json <名前>
//
// - 鍵は server.mjs と同じファイル（ホームフォルダーの idgram-validator\validator-key.txt）から読みます。
//   鍵は画面に出しません。
// - 先に、名前の値段の testCAW を送り役のウォレットに入れておいてください
//   （/v4/ の「testCAW を作る」。8文字以上の名前なら 1,000,000 tCAW）。
// - 送る前に内容を表示し、「y」と入力したときだけ送ります（testCAW の使用許可とミントの2回。手数料は送り役の 42）。
// - もう一度実行しても、その名前がすでに送り役のものなら、何も送らずに番号を表示します。
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Contract, JsonRpcProvider, Wallet, formatEther, getAddress } from 'ethers';

const NAMES_ABI = [
  'function caw() view returns (address)',
  'function isValidName(string) view returns (bool)',
  'function idOf(string) view returns (uint256)',
  'function priceOf(uint256) view returns (uint256)',
  'function ownerOf(uint256) view returns (address)',
  'function mint(string) returns (uint256)',
  'event NameMinted(uint256 indexed tokenId, address indexed owner, string name, uint256 burnedCaw)'
];
const TOKEN_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)'
];
const stop = (message) => { console.error(message); process.exit(1); };
const caw = (wei) => (wei / 10n ** 18n).toLocaleString('en-US');

const [file, name] = process.argv.slice(2);
if (!file || !name) stop('使い方: node scripts/mint-name.mjs validator.names-v4.json <名前>');
if (!/^[a-z0-9]{1,32}$/.test(name)) stop('名前は a-z と 0-9 の 1〜32 文字です。');
const settings = JSON.parse(readFileSync(file, 'utf8'));
if (Object.keys(settings).some((key) => /PRIVATE|SECRET/i.test(key))) stop('設定ファイルに秘密鍵を書かないでください。');
// VALIDATOR_KEY_FILE may start with ~/ (the home folder), as in validator.rehearsal.example.json.
const keyFile = settings.VALIDATOR_KEY_FILE ? String(settings.VALIDATOR_KEY_FILE).replace(/^~(?=[\\/])/, homedir())
  : join(homedir(), 'idgram-validator', 'validator-key.txt');
const key = existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : '';
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) stop('送り役の鍵が見つかりません（' + keyFile + '）。');
const chainId = Number(settings.CHAIN_ID);
const provider = new JsonRpcProvider(settings.RPC_URL, chainId, { staticNetwork: true, batchMaxCount: 1 });
const wallet = new Wallet(key, provider);
const namesAddress = getAddress(String(settings.COLLECTIONS).split(',')[0].trim());

if (Number((await provider.getNetwork()).chainId) !== chainId) stop('チェーンが設定と違います。何も送っていません。');
const names = new Contract(namesAddress, NAMES_ABI, wallet);
if (!(await names.isValidName(name))) stop('この名前は使えません（a-z と 0-9 の 1〜32 文字）。');
const existing = await names.idOf(name);
if (existing !== 0n) {
  const owner = await names.ownerOf(existing);
  if (owner.toLowerCase() === wallet.address.toLowerCase()) {
    console.log('@' + name + ' は、すでに送り役の名前です（何も送っていません）。');
    console.log('名前の番号（VALIDATOR_TOKEN_ID）: ' + existing);
    process.exit(0);
  }
  stop('@' + name + ' は、ほかのウォレットがすでに持っています。別の名前にしてください。何も送っていません。');
}
const token = new Contract(await names.caw(), TOKEN_ABI, wallet);
const price = await names.priceOf(name.length);
const [held, allowed, gas42] = await Promise.all([token.balanceOf(wallet.address), token.allowance(wallet.address, namesAddress),
  provider.getBalance(wallet.address)]);
console.log('送り役のウォレット: ' + wallet.address);
console.log('ミントする名前: @' + name + '（CAW NAME TEST）');
console.log('燃やす testCAW: ' + caw(price) + ' tCAW（送り役のウォレットにある testCAW: ' + caw(held) + ' tCAW）');
console.log('送り役の 42: ' + formatEther(gas42) + ' 42（手数料に使います）');
if (held < price) stop('送り役のウォレットの testCAW が足りません。42GRAM の「testCAW をもらう」でもらい、MetaMask から送り役の住所へ送ってください。何も送っていません。');
const steps = allowed < price ? 2 : 1;
const rl = createInterface({ input: process.stdin, output: process.stdout });
const chainName = chainId === 421018001 ? '42 Chain Testnet' : chainId === 421018 ? '42 Chain（本番）' : 'チェーン ' + chainId;
const answer = (await rl.question(chainName + ' に ' + steps + ' 回送ります（' +
  (steps === 2 ? 'testCAW の使用許可と、ミント' : 'ミント') + '）。続けますか？ (y/N) ')).trim().toLowerCase();
rl.close();
if (answer !== 'y') stop('やめました。何も送っていません。');
if (allowed < price) {
  const tx = await token.approve(namesAddress, price);
  console.log('testCAW の使用許可を送りました: ' + tx.hash);
  const receipt = await tx.wait(1, 180000);
  if (receipt?.status !== 1) stop('使用許可が失敗しました。もう一度実行する前に、取引を確かめてください。');
}
const tx = await names.mint(name);
console.log('ミントを送りました: ' + tx.hash);
const receipt = await tx.wait(1, 180000);
if (receipt?.status !== 1) stop('ミントが失敗しました。もう一度実行すると、いまの状態を確かめます。');
const minted = receipt.logs.map((log) => { try { return names.interface.parseLog(log); } catch { return null; } })
  .find((x) => x?.name === 'NameMinted');
console.log('@' + name + ' をミントしました。');
console.log('名前の番号（VALIDATOR_TOKEN_ID）: ' + (minted ? minted.args.tokenId : await names.idOf(name)));
