// SPDX-License-Identifier: AGPL-3.0-or-later
// 写真サーバーを Cloudflare に置く（CAW NAME TEST の IDGRAM 画面の試験用）。
//
// Puts the photo server for the IDGRAM screen of the names trial on the
// owner's own Cloudflare account: an R2 bucket (the photos), a D1 database
// (which photos are stored) and the profiles Worker, all named
// idgram-trial-photos. Run on this PC by the owner, in the repository folder:
//
//   node profiles/scripts/deploy-trial.mjs
//
// The same Worker keeps the shared profiles of that screen (display names,
// icons: an uploaded image or an NFT on Infinite Drive, whose image it relays).
// Logging in to Cloudflare happens in the browser (wrangler login); this
// script never sees a password or a token. It writes profiles/wrangler.trial.toml
// and indexer/real-post-trial/names-trial-photos.json (the Worker's address,
// read by compare-server.mjs at start). Running it again is safe: what exists
// is reused and the Worker is updated.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';

const WRANGLER = 'wrangler@4.161.0';
const NAME = 'idgram-trial-photos';
// CAW NAME TEST on Infinite Drive (web/src/names-trial-contracts.mjs).
const COLLECTION = '0x2c18e5b70723C345E02aB5937F8CF75d54DAe556';
const PAGE_ORIGIN = 'http://127.0.0.1:8797';
// The published trial page (web/vite.trial.config.mjs) asks the Worker itself.
const PUBLISHED_ORIGIN = 'https://idgram-trial.pages.dev';
const profiles = fileURLToPath(new URL('..', import.meta.url));
const trialDir = fileURLToPath(new URL('../../indexer/real-post-trial/', import.meta.url));

const say = (text) => console.log('\n' + text);
function stop(text) { console.error('\n止めました：' + text); process.exit(1); }

/** Runs wrangler (downloaded by npx the first time). capture: keep the output instead of showing it. */
function wrangler(args, { capture = false, env = {} } = {}) {
  const result = spawnSync('npx', ['--yes', WRANGLER, ...args], {
    cwd: profiles, shell: process.platform === 'win32', encoding: 'utf8',
    stdio: capture ? ['inherit', 'pipe', 'pipe'] : 'inherit',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', ...env }
  });
  return { ok: result.status === 0, out: (result.stdout || '') + '\n' + (result.stderr || '') };
}
/**
 * One argument with spaces (an SQL statement). With shell: true (Windows), the
 * arguments are joined into one command line, so it needs its own quotes there.
 */
const spaced = (value) => (process.platform === 'win32' ? '"' + value + '"' : value);
/** The first JSON value in wrangler's output (it may print notices around it). */
function jsonIn(text) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{' && text[i] !== '[') continue;
    for (let j = text.length; j > i; j--) {
      if (text[j - 1] !== '}' && text[j - 1] !== ']') continue;
      try { return JSON.parse(text.slice(i, j)); } catch { /* keep looking */ }
    }
  }
  return null;
}

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) stop('Node.js 22.12 以上が必要です（いまは ' + process.versions.node + '）。');
// Always deploy the Worker built from this checkout (an older dist/ would put an older Worker).
try {
  const { buildWorker } = await import('./build.mjs');
  await buildWorker();
} catch (error) {
  stop('写真サーバーのプログラムを組み立てられませんでした。profiles フォルダーで npm ci を実行してから、もう一度お試しください。\n' + error.message);
}
if (!existsSync(join(profiles, 'dist', 'worker.mjs'))) stop('profiles\\dist\\worker.mjs がありません。');
if (!existsSync(join(profiles, 'schema.sql'))) stop('profiles\\schema.sql がありません。');

say('① Cloudflare にログインしているか確かめます…');
let me = jsonIn(wrangler(['whoami', '--json'], { capture: true }).out);
if (!me?.loggedIn) {
  say('ブラウザーに Cloudflare のログイン画面が出ます。ログインして「Allow（許可）」を押してください。');
  if (!wrangler(['login']).ok) stop('Cloudflare にログインできませんでした。');
  me = jsonIn(wrangler(['whoami', '--json'], { capture: true }).out);
  if (!me?.loggedIn) stop('Cloudflare にログインできませんでした。');
}
const accounts = Array.isArray(me.accounts) ? me.accounts.filter((a) => /^[0-9a-f]{32}$/.test(a?.id || '')) : [];
if (!accounts.length) stop('Cloudflare のアカウントが見つかりません。');
let account = accounts[0];
if (accounts.length > 1) {
  accounts.forEach((a, i) => console.log(`  ${i + 1}: ${a.name}`));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const pick = Number(await rl.question('使うアカウントの番号を入力して Enter を押してください：'));
  rl.close();
  account = accounts[pick - 1];
  if (!account) stop('番号が正しくありません。');
}
say('アカウント：' + account.name);
const env = { CLOUDFLARE_ACCOUNT_ID: account.id };

say('② 写真の置き場（R2 バケット ' + NAME + '）を用意します…');
const buckets = wrangler(['r2', 'bucket', 'list'], { capture: true, env });
if (!buckets.ok) {
  if (/10042|enable R2|R2 (is )?not enabled|purchase/i.test(buckets.out)) {
    stop('このアカウントでは、まだ R2 が使えません。Cloudflare の画面で R2 を有効にしてから、もう一度実行してください（支払い方法の登録を求められることがあります。無料枠の中なら請求はありません）。');
  }
  stop('R2 の置き場の一覧を読めませんでした。\n' + buckets.out.slice(-600));
}
if (new RegExp('name:\\s+' + NAME + '\\b').test(buckets.out)) say('もうあります。そのまま使います。');
else if (!wrangler(['r2', 'bucket', 'create', NAME], { env }).ok) {
  stop('R2 の置き場を作れませんでした。R2 が有効か、Cloudflare の画面で確かめてください（支払い方法の登録を求められることがあります）。');
}

say('③ 写真の記録帳（D1 データベース ' + NAME + '）を用意します…');
const findDatabase = () => {
  const listed = wrangler(['d1', 'list', '--json'], { capture: true, env });
  const list = jsonIn(listed.out);
  if (!listed.ok || !Array.isArray(list)) stop('D1 の一覧を読めませんでした。\n' + listed.out.slice(-600));
  return list.find((d) => d?.name === NAME && /^[0-9a-f-]{36}$/.test(d.uuid || ''));
};
let database = findDatabase();
if (database) say('もうあります。そのまま使います。');
else {
  if (!wrangler(['d1', 'create', NAME], { env }).ok) stop('D1 データベースを作れませんでした。');
  database = findDatabase();
  if (!database) stop('作った D1 データベースが見つかりません。');
}

writeFileSync(join(profiles, 'wrangler.trial.toml'), `# Written by scripts/deploy-trial.mjs: the photo server for the IDGRAM screen
# of the names trial (CAW NAME TEST on Infinite Drive). Not for production.
name = "${NAME}"
main = "dist/worker.mjs"
compatibility_date = "2025-01-01"
no_bundle = true
workers_dev = true
account_id = "${account.id}"

[[d1_databases]]
binding = "DB"
database_name = "${NAME}"
database_id = "${database.uuid}"

[[r2_buckets]]
binding = "MEDIA"
bucket_name = "${NAME}"

[vars]
CHAIN_ID = "421018"
ACCOUNT_COLLECTIONS = "${COLLECTION}"
ALLOWED_ORIGINS = "${PAGE_ORIGIN},${PUBLISHED_ORIGIN}"
RPC_URL = "https://evm-rpc.infinitedrive.xyz"
NFT_EXPLORER_API = "https://scan.infinitedrive.xyz"
IPFS_GATEWAY = "https://ipfs.filebase.io/ipfs/"
MEDIA_UPLOADS_PER_HOUR = "30"
MEDIA_MAX_TOTAL_MB = "8000"
`);

say('④ 記録帳に表を作ります（もうあれば、そのままです）…');
if (!wrangler(['d1', 'execute', NAME, '--remote', '--file', 'schema.sql', '--yes', '-c', 'wrangler.trial.toml'], { env }).ok) {
  stop('記録帳に表を作れませんでした。');
}
// A database made before uploaded icons gets their column once.
const columns = wrangler(['d1', 'execute', NAME, '--remote', '--json', '-c', 'wrangler.trial.toml', '--command',
  spaced("SELECT name FROM pragma_table_info('profiles')")], { capture: true, env });
const columnNames = (jsonIn(columns.out) || []).flatMap((r) => (Array.isArray(r?.results) ? r.results : [])).map((c) => c?.name);
if (!columns.ok || !columnNames.includes('account_ref')) stop('記録帳の表を確かめられませんでした。\n' + columns.out.slice(-600));
if (!columnNames.includes('avatar_cid')) {
  say('記録帳に「アイコンの画像」の欄を足します…');
  if (!wrangler(['d1', 'execute', NAME, '--remote', '--file', 'migrations/0002_avatar_cid.sql', '--yes', '-c', 'wrangler.trial.toml'], { env }).ok) {
    stop('記録帳に欄を足せませんでした。');
  }
}
// Header photos (2026-11-22): the new server reads this column, so it comes before the server is placed.
if (!columnNames.includes('header_cid')) {
  say('記録帳に「ヘッダー画像」の欄を足します…');
  if (!wrangler(['d1', 'execute', NAME, '--remote', '--file', 'migrations/0005_header_cid.sql', '--yes', '-c', 'wrangler.trial.toml'], { env }).ok) {
    stop('記録帳に欄を足せませんでした。');
  }
}
// A database made before the release mark (round 2, new 6) gets its column once:
// the new server reads it, so this comes before the server is placed.
const mediaColumns = wrangler(['d1', 'execute', NAME, '--remote', '--json', '-c', 'wrangler.trial.toml', '--command',
  spaced("SELECT name FROM pragma_table_info('media')")], { capture: true, env });
const mediaNames = (jsonIn(mediaColumns.out) || []).flatMap((r) => (Array.isArray(r?.results) ? r.results : [])).map((c) => c?.name);
if (!mediaColumns.ok || !mediaNames.includes('cid')) stop('記録帳の写真の表を確かめられませんでした。\n' + mediaColumns.out.slice(-600));
if (!mediaNames.includes('releasing_at')) {
  say('記録帳に「写真を消す確認中」の欄を足します…');
  if (!wrangler(['d1', 'execute', NAME, '--remote', '--file', 'migrations/0003_media_releasing.sql', '--yes', '-c', 'wrangler.trial.toml'], { env }).ok) {
    stop('記録帳に欄を足せませんでした。');
  }
}

say('⑤ 写真サーバーを置きます（workers.dev のアドレスを登録するか聞かれたら、y を押してください）…');
const outputFile = join(mkdtempSync(join(tmpdir(), 'idgram-deploy-')), 'out.json');
if (!wrangler(['deploy', '-c', 'wrangler.trial.toml'], { env: { ...env, WRANGLER_OUTPUT_FILE_PATH: outputFile } }).ok) {
  stop('写真サーバーを置けませんでした。');
}
const entries = existsSync(outputFile) ? readFileSync(outputFile, 'utf8').split('\n').filter(Boolean).map((line) => {
  try { return JSON.parse(line); } catch { return null; }
}) : [];
const target = entries.flatMap((e) => (e?.type === 'deploy' && Array.isArray(e.targets) ? e.targets : []))
  .find((t) => /^https:\/\/[a-z0-9.-]+\.workers\.dev\/?$/.test(t));
if (!target) stop('置いた写真サーバーのアドレスが分かりませんでした。');
const workerUrl = new URL(target).origin;

say('⑥ 写真サーバーが動いているか確かめます…（新しいアドレスは、使えるまで1〜2分かかることがあります）');
let healthy = false;
for (let i = 0; i < 12 && !healthy; i++) {
  try {
    const response = await fetch(workerUrl + '/health', { signal: AbortSignal.timeout(10000) });
    const body = await response.json();
    healthy = response.ok && body.status === 'OK' && body.chainId === '421018';
  } catch { /* not yet */ }
  if (!healthy) await new Promise((done) => setTimeout(done, 10000));
}
if (!healthy) stop('写真サーバーの応答を確かめられませんでした。数分待って、もう一度このコマンドを実行してください。');

writeFileSync(join(trialDir, 'names-trial-photos.json'), JSON.stringify({ workerUrl }, null, 2) + '\n');
say('完了しました。写真サーバー：' + workerUrl);
say('PowerShell で試験用サーバー（compare-server.mjs）を再起動すると、IDGRAM の画面で写真と、表示名・アイコンの設定が使えるようになります。');
