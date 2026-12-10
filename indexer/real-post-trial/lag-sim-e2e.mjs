// SPDX-License-Identifier: AGPL-3.0-or-later
// LOCAL SIMULATION ONLY. Runs the trial page's script against a fresh, disposable
// Anvil (never a fork, never a remote endpoint) while the chain keeps moving, to
// check two things the frozen-fork tests cannot show:
//   1. a few new blocks between the Indexer sync and the page's check are accepted
//      only when the NFT and the Anchor were silent in between;
//   2. a send whose result is unknown can be checked and released safely.
// The contracts are local mocks, so a TEST COPY of the bundle gets their addresses
// and code hashes substituted in memory. Nothing is written to action.js.
//
//   forge build && node indexer/real-post-trial/lag-sim-e2e.mjs      (needs anvil on PATH)
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { randomBytes, webcrypto } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContractFactory, HDNodeWallet, JsonRpcProvider, NonceManager, getBytes, hexlify, keccak256, toBeHex, zeroPadValue } from 'ethers';
import { encode } from '@ipld/dag-cbor';
import { createRpc } from '../src/node.mjs';
import { openIndexDatabase, readDatabaseSnapshot } from '../src/database.mjs';
import { syncDatabase } from '../src/persistent-sync.mjs';
import { EVENT_TYPES, createBody, deriveWriteContext } from '../../web/src/protocol.mjs';
import { TRIAL_ANCHOR, TRIAL_NFT } from '../../web/src/mainnet-trial-signature.mjs';
import { MAX_LAG, SETTLE_SECONDS } from '../../web/src/trial-guards.mjs';

const PORT = 18547, endpoint = 'http://127.0.0.1:' + PORT, CHAIN = 421018;
const anvil = spawn('anvil', ['--port', String(PORT), '--chain-id', String(CHAIN), '--hardfork', 'cancun', '--silent'], { stdio: 'ignore' });
const p = new JsonRpcProvider(endpoint, CHAIN, { staticNetwork: true, cacheTimeout: -1 });
const dir = mkdtempSync(join(tmpdir(), 'trial-lag-sim-'));
let db;
try {
  for (let i = 0; ; i++) {
    try { if (/^anvil\//i.test(await p.send('web3_clientVersion', []))) break; } catch { /* not up yet */ }
    assert(i < 100, 'Anvil did not start'); await new Promise((r) => setTimeout(r, 100));
  }
  // A fresh local chain, not a copy of Infinite Drive: the real contracts are absent.
  assert.equal(BigInt(await p.send('eth_chainId', [])), BigInt(CHAIN));
  assert.equal(await p.getCode(TRIAL_NFT), '0x');
  assert.equal(await p.getCode(TRIAL_ANCHOR), '0x');

  const phrase = 'test test test test test test test test test test test junk';
  const me = HDNodeWallet.fromPhrase(phrase, undefined, "m/44'/60'/0'/0/0").connect(p);       // the page's wallet
  const otherWallet = HDNodeWallet.fromPhrase(phrase, undefined, "m/44'/60'/0'/0/1").connect(p);
  const other = new NonceManager(otherWallet);                                               // everyone else
  const artifact = async (name) => JSON.parse(await readFile(new URL('../../out/' + name + '.sol/' + name + '.json', import.meta.url), 'utf8'));
  const nftJson = await artifact('MockIIDPNFT'), anchorJson = await artifact('CAWDBPAnchorV2');
  const nft = await new ContractFactory(nftJson.abi, nftJson.bytecode.object, other).deploy();
  const nftTx = await nft.deploymentTransaction().wait();
  const nftAddress = await nft.getAddress();
  const anchor = await new ContractFactory(anchorJson.abi, anchorJson.bytecode.object, other).deploy([nftAddress]);
  const anchorTx = await anchor.deploymentTransaction().wait();
  const anchorAddress = await anchor.getAddress();
  await (await nft.mint(me.address, 2n)).wait();
  await (await nft.mint(otherWallet.address, 5n)).wait();
  const profile = {
    chainId: CHAIN, genesisBlockHash: (await p.getBlock(0)).hash,
    anchorAddress, anchorDeploymentBlock: anchorTx.blockNumber, anchorRuntimeCodeHash: keccak256(await p.getCode(anchorAddress)),
    collections: [{ address: nftAddress, deploymentBlock: nftTx.blockNumber, runtimeCodeHash: keccak256(await p.getCode(nftAddress)) }],
    chunkSize: 25, maxBlockCount: 2000, confirmations: 0
  };
  db = openIndexDatabase(join(dir, 'observation.sqlite'), profile);
  const rpc = createRpc(endpoint);
  const sync = async () => { const r = await syncDatabase(db, profile, rpc); assert.equal(r.status, 'READY'); return r; };
  const publishAsOther = async (kind, fields) => {
    const snapshot = readDatabaseSnapshot(db), at = await p.getBlock(snapshot.asOfBlockNumber);
    const ctx = deriveWriteContext({ snapshot, chainId: CHAIN, nftContract: nftAddress, tokenId: 5n, owner: otherWallet.address, chainHead: snapshot.asOfBlockNumber });
    // The app's own signer only signs for the local 31337 chain, so the other
    // account's events for this simulated chain are signed here, the same way.
    const body = createBody(kind, { ...fields, createdAt: at.timestamp });
    const typed = { chainId: BigInt(CHAIN), nftContract: nftAddress, tokenId: 5n, transferRevision: ctx.revision,
      ownershipBlock: BigInt(at.number), ownershipBlockHash: at.hash, owner: otherWallet.address, sequence: ctx.sequence,
      previousEventDigest: ctx.previousEventDigest, nonce: hexlify(randomBytes(32)), expiresAt: BigInt(at.timestamp) + 900n,
      bodyDigest: keccak256(encode(body)) };
    const sig = await otherWallet.signTypedData({ name: 'CAWDBProtocol', version: '1', chainId: BigInt(CHAIN), verifyingContract: anchorAddress }, EVENT_TYPES, typed);
    const auth = { chainId: CHAIN, nftContract: getBytes(nftAddress), tokenId: getBytes(zeroPadValue(toBeHex(5n), 32)),
      transferRevision: Number(typed.transferRevision), ownershipBlock: at.number, ownershipBlockHash: getBytes(at.hash),
      owner: getBytes(otherWallet.address), sequence: Number(typed.sequence), previousEventDigest: getBytes(typed.previousEventDigest),
      nonce: getBytes(typed.nonce), expiresAt: at.timestamp + 900, bodyDigest: getBytes(typed.bodyDigest) };
    const bytes = encode({ v: 1, body, auth, sig: getBytes(sig) });
    const index = await anchor.nextCommitIndex(nftAddress, 5n);
    await (await anchor.publishEvent(nftAddress, 5n, index, keccak256(bytes), hexlify(bytes))).wait();
  };
  await sync();
  await publishAsOther('post.create', { text: 'Hello, world', replyTo: null, media: [] });
  await sync();
  const target = readDatabaseSnapshot(db).posts.find((x) => x.text === 'Hello, world').postId;

  // The reviewed source, bundled as for action.js, with only the local mock addresses and code hashes swapped in.
  const esbuild = createRequire(import.meta.url)('../../web/node_modules/esbuild');
  const built = await esbuild.build({ entryPoints: [fileURLToPath(new URL('../../web/src/mainnet-recaw-trial.mjs', import.meta.url))],
    bundle: true, format: 'esm', write: false, logLevel: 'silent' });
  let code = built.outputFiles[0].text;
  const swap = (from, to, times) => { const parts = code.split(from); assert.equal(parts.length - 1, times, 'unexpected bundle: ' + from); code = parts.join(to); };
  swap(TRIAL_NFT, nftAddress, 2);
  swap(TRIAL_ANCHOR, anchorAddress, 2);
  const mainnet = JSON.parse(await readFile(new URL('./mainnet-readonly-data/profile.json', import.meta.url), 'utf8').catch(() => 'null'));
  swap(mainnet?.collections[0].runtimeCodeHash ?? '0x12258f4022cf46a3d46c28e87c23c501707688e70f6e0934f1c1c517f361fe12', profile.collections[0].runtimeCodeHash, 1);
  swap(mainnet?.anchorRuntimeCodeHash ?? '0xa65a39727930f65f0baef63e93ab902fcbb63a016bac666dc4b0831965d7a050', profile.anchorRuntimeCodeHash, 1);

  class Element {
    constructor(id = '') { this.id = id; this.value = ''; this.checked = false; this.disabled = false; this.options = []; this.events = {}; this.children = []; this.textContent = ''; }
    addEventListener(name, fn) { this.events[name] = fn; }
    replaceChildren() { this.options = []; this.children = []; this.value = ''; }
    append(item) { this.children.push(item); if ('value' in item && item.value) { this.options.push(item); if (!this.value) this.value = item.value; } }
    async click() { assert(this.events.click, 'missing click handler ' + this.id); return this.events.click({ target: this }); }
  }
  const ids = ['switch-network', 'connect', 'prepare', 'send', 'check-pending', 'post', 'trial-token', 'ack', 'action-status', 'transaction'];
  const els = Object.fromEntries(ids.map((id) => [id, new Element(id)]));
  els.post.value = target;
  const store = new Map();
  const wallet = { signatures: 0, sends: 0, onSend: null };
  const ethereum = {
    on() {},
    async request({ method, params = [] }) {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [me.address];
      if (method === 'eth_signTypedData_v4') {
        wallet.signatures += 1;
        const data = JSON.parse(params[1]); delete data.types.EIP712Domain;
        return me.signTypedData(data.domain, data.types, data.message);
      }
      if (method === 'eth_sendTransaction') {
        wallet.sends += 1;
        if (wallet.onSend) return wallet.onSend(() => p.send(method, params));
      }
      return p.send(method, params);
    }
  };
  let afterSync = async () => {};
  const fakeFetch = async (url, options = {}) => {
    if (url === '/api/sync') {
      assert.equal(options.method, 'POST');
      const result = await syncDatabase(db, profile, rpc);
      await afterSync();          // the chain moves on right after the Indexer finished
      return new Response(JSON.stringify(result), { status: result.status === 'READY' ? 200 : 503, headers: { 'content-type': 'application/json' } });
    }
    if (url === '/api/snapshot') return new Response(JSON.stringify(readDatabaseSnapshot(db)), { status: 200, headers: { 'content-type': 'application/json' } });
    throw Error('Unexpected fetch ' + url);
  };
  const ctx = { window: { ethereum, confirm: () => true }, document: { getElementById: (id) => els[id], createElement: () => new Element() },
    crypto: webcrypto, localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    fetch: fakeFetch, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, Buffer, URL, Response, console, setTimeout, clearTimeout };
  vm.runInNewContext(code, ctx, { timeout: 5000 });

  const status = () => els['action-status'].textContent;
  const recaws = () => readDatabaseSnapshot(db).recaws.filter((x) => x.postId.toLowerCase() === target.toLowerCase()).length;
  const mine = (n) => p.send('anvil_mine', ['0x' + n.toString(16)]);
  const lockKey = () => [...store.keys()][0];
  const pass = (name) => console.log(JSON.stringify({ check: name, result: 'PASS_LOCAL_SIMULATION_ONLY' }));

  await els.connect.click();
  assert.equal(els['trial-token'].value, '2', status());

  // 1. Two new blocks appear after every sync; nothing relevant happens in them.
  afterSync = () => mine(2);
  for (const [label, expected] of [['ReCAWする', 1], ['ReCAWを取り消す', 0]]) {
    const before = wallet.signatures;
    await els.prepare.click();
    assert.equal(els.send.disabled, false, 'prepare stopped: ' + status());
    assert.match(status(), new RegExp(label));
    assert.equal(wallet.signatures, before + 1);
    els.ack.checked = true;
    await els.send.click();
    assert.match(status(), /記録と読み取りを確認しました/);
    await sync();
    assert.equal(recaws(), expected);
    assert.equal(store.size, 0);
  }
  pass('moving chain, quiet gap: ReCAW and undo recorded');

  // 2. Something the Indexer reads happens in the gap: stop before any signature.
  const stops = async (name, gap, pattern) => {
    afterSync = gap;
    const signed = wallet.signatures, sent = wallet.sends;
    await els.prepare.click();
    assert.match(status(), pattern, name);
    assert.equal(els.send.disabled, true, name);
    assert.deepEqual([wallet.signatures, wallet.sends], [signed, sent], name + ': nothing may be signed or sent');
    afterSync = async () => {}; await sync();
    pass(name);
  };
  await stops('Anchor event in the gap', () => publishAsOther('post.like', { target }), /新しい記録がありました/);
  await stops('NFT transfer in the gap', async () => { await (await nft.mint(otherWallet.address, 9n)).wait(); }, /新しい記録がありました/);
  await stops('too many blocks behind', () => mine(MAX_LAG + 1), /最新ブロックに追いついていません/);

  // 3. The same event in the gap between signing and sending: stop before the wallet is asked.
  afterSync = async () => {};
  await els.prepare.click();
  assert.equal(els.send.disabled, false, status());
  els.ack.checked = true;
  afterSync = () => publishAsOther('post.unlike', { target });
  let sent = wallet.sends;
  await els.send.click();
  assert.match(status(), /新しい記録がありました/);
  assert.equal(wallet.sends, sent);
  assert.equal(store.size, 0, 'nothing was asked of the wallet, so nothing is locked');
  afterSync = async () => {}; await sync();
  pass('event in the gap before sending');

  // 4. Rejected in the wallet: no lock.
  await els.prepare.click(); els.ack.checked = true;
  wallet.onSend = async () => { throw Object.assign(new Error('User denied transaction signature.'), { code: 4001 }); };
  await els.send.click();
  assert.equal(store.size, 0, status());
  assert.equal(recaws(), 0);
  pass('rejected in the wallet');

  // 5. The wallet sent it but the answer was lost: locked, then confirmed and released.
  await els.prepare.click(); els.ack.checked = true;
  wallet.onSend = async (reallySend) => { await reallySend(); throw new Error('network connection lost'); };
  await els.send.click();
  assert.equal(store.size, 1);
  assert.match(status(), /前の送信結果を確認/);
  wallet.onSend = null;
  sent = wallet.sends;
  const signedBefore = wallet.signatures;
  await els.prepare.click();
  assert.match(status(), /再送しないでください/);
  assert.equal(els.send.disabled, true);
  assert.equal(wallet.signatures, signedBefore, 'no new signature while a result is unknown');
  await els['check-pending'].click();
  assert.match(status(), /Indexerでも確認できました/);
  assert.equal(store.size, 0);
  assert.equal(recaws(), 1);
  assert.equal(wallet.sends, sent, 'checking never sends');
  pass('lost answer after a real send: confirmed, released');

  // 6. Nothing was sent at all: stays locked while fresh, released once it is certain.
  await els.prepare.click(); els.ack.checked = true;
  assert.match(status(), /ReCAWを取り消す/);
  wallet.onSend = async () => { throw new Error('wallet crashed'); };
  await els.send.click();
  wallet.onSend = null;
  assert.equal(store.size, 1);
  await els['check-pending'].click();
  assert.match(status(), /まだ確定していません/);
  assert.equal(store.size, 1);
  const lock = JSON.parse(store.get(lockKey()));
  store.set(lockKey(), JSON.stringify({ ...lock, sentAt: lock.sentAt - (SETTLE_SECONDS + 5) * 1000 }));
  await els['check-pending'].click();
  assert.match(status(), /チェーンに届いていませんでした/);
  assert.equal(store.size, 0);
  assert.equal(recaws(), 1);
  pass('never sent: released only after the waiting time');

  // 7. Afterwards the undo still works normally.
  afterSync = () => mine(1);
  await els.prepare.click(); els.ack.checked = true;
  await els.send.click();
  assert.match(status(), /記録と読み取りを確認しました/);
  afterSync = async () => {}; await sync();
  assert.equal(recaws(), 0);
  assert.equal(store.size, 0);
  pass('undo after recovery');
} finally {
  try { db?.close(); } catch { /* already closed */ }
  p.destroy();
  anvil.kill();
  rmSync(dir, { recursive: true, force: true });
}
