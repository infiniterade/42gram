// SPDX-License-Identifier: AGPL-3.0-or-later
import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { readFile } from 'node:fs/promises';
import { readAccountPosts } from '../src/d1-reader.mjs';

const fingerprint = 'a'.repeat(64), nft = '0x' + '12'.repeat(20);
const blockHash = '0x' + 'ab'.repeat(32), account = `cawdbp:eip155:31337:${nft}:8`;
const other = `cawdbp:eip155:31337:${nft}:9`;
const input = { expectedFingerprint: fingerprint, chainId: '31337', nftContract: nft, tokenId: '8' };
let mf, db;
const record = (accountRef, postId, text, deleted = false) => ({ accountRef, postId, text, deleted, media: [], replyTo: null });

before(async () => {
  const readerSource = await readFile(new URL('../src/d1-reader.mjs', import.meta.url), 'utf8');
  // Local test harness only; no network route or deployable production Worker.
  const worker = `${readerSource}\nexport default { async fetch(request, env) {
    try { return Response.json(await readAccountPosts(env.DB, await request.json())); }
    catch (error) { return Response.json({ error: error.code || 'INTERNAL_ERROR' }, { status: 503 }); }
  } };`;
  mf = new Miniflare({ modules: true, compatibilityDate: '2025-01-01', cf: false,
    script: worker,
    d1Databases: { DB: '00000000-0000-0000-0000-000000000001' } });
  db = await mf.getD1Database('DB');
  await db.exec('CREATE TABLE metadata (id INTEGER PRIMARY KEY, fingerprint TEXT, status TEXT, checkpoint INTEGER, checkpoint_hash TEXT, snapshot TEXT);\nCREATE TABLE posts (account_ref TEXT, post_id TEXT, text TEXT, deleted INTEGER, data TEXT, PRIMARY KEY(account_ref,post_id));');
});
after(async () => { await mf?.dispose(); });
beforeEach(async () => {
  const snapshot = JSON.stringify({ chainId: '31337', asOfBlockNumber: 12, asOfBlockHash: blockHash,
    trustLevel: 'UNVERIFIED_RPC', finality: 'FINALITY_UNKNOWN' });
  const rows = [record(account, '01', 'はじめの投稿 🎁'), record(account, '02', 'next'),
    record(account, '03', 'deleted', true), record(other, '04', 'other account')];
  await db.batch([
    db.prepare('DELETE FROM metadata'), db.prepare('DELETE FROM posts'),
    db.prepare('INSERT INTO metadata VALUES (1,?,?,?,?,?)').bind(fingerprint, 'READY', 12, blockHash, snapshot),
    ...rows.map(row => db.prepare('INSERT INTO posts VALUES (?,?,?,?,?)')
      .bind(row.accountRef, row.postId, row.text, row.deleted ? 1 : 0, JSON.stringify(row)))
  ]);
});

test('reads only one NFT account, excludes deleted posts, and paginates', async () => {
  const first = await readAccountPosts(db, { ...input, limit: 1 });
  assert.equal(first.records[0].text, 'はじめの投稿 🎁');
  assert.equal(first.trustLevel, 'UNVERIFIED_RPC');
  assert.equal(first.finality, 'FINALITY_UNKNOWN');
  assert.ok(first.nextCursor);
  const second = await readAccountPosts(db, { ...input, limit: 1, cursor: first.nextCursor });
  assert.deepEqual(second.records.map(item => item.text), ['next']);
  assert.equal(second.nextCursor, null);
});

test('refuses incomplete, importing and wrong-profile databases', async () => {
  for (const status of ['EMPTY', 'SYNCING', 'IMPORTING']) {
    await db.prepare('UPDATE metadata SET status=? WHERE id=1').bind(status).run();
    await assert.rejects(readAccountPosts(db, input), e => e.code === 'DATABASE_NOT_READY');
  }
  await db.prepare("UPDATE metadata SET status='READY' WHERE id=1").run();
  await assert.rejects(readAccountPosts(db, { ...input, expectedFingerprint: 'b'.repeat(64) }), e => e.code === 'DATABASE_PROFILE_MISMATCH');
});

test('cursor cannot cross accounts or survive a changed checkpoint hash', async () => {
  const first = await readAccountPosts(db, { ...input, limit: 1 });
  await assert.rejects(readAccountPosts(db, { ...input, tokenId: '9', cursor: first.nextCursor }), e => e.code === 'CURSOR_REORGED');
  const newHash = '0x' + 'cd'.repeat(32);
  await db.prepare("UPDATE metadata SET checkpoint_hash=?, snapshot=json_set(snapshot,'$.asOfBlockHash',?) WHERE id=1").bind(newHash, newHash).run();
  await assert.rejects(readAccountPosts(db, { ...input, cursor: first.nextCursor }), e => e.code === 'CURSOR_REORGED');
});

test('rejects inconsistent checkpoints and mismatched record identities', async () => {
  await db.prepare('UPDATE metadata SET checkpoint=13 WHERE id=1').run();
  await assert.rejects(readAccountPosts(db, input), e => e.code === 'INVALID_DATABASE_SNAPSHOT');
  await db.prepare('UPDATE metadata SET checkpoint=12 WHERE id=1').run();
  await db.prepare('UPDATE posts SET data=? WHERE post_id=?').bind(JSON.stringify(record(other, '01', 'tampered')), '01').run();
  await assert.rejects(readAccountPosts(db, input), e => e.code === 'INVALID_DATABASE_RECORD');
});

test('rejects malformed and out-of-range input', async () => {
  await assert.rejects(readAccountPosts(db, { ...input, tokenId: (2n ** 256n).toString() }), e => e.code === 'INVALID_ACCOUNT');
  await assert.rejects(readAccountPosts(db, { ...input, nftContract: 'not-an-address' }), e => e.code === 'INVALID_ACCOUNT');
  await assert.rejects(readAccountPosts(db, { ...input, limit: 101 }), e => e.code === 'INVALID_LIMIT');
  await assert.rejects(readAccountPosts(db, { ...input, cursor: '$not-base64' }), e => e.code === 'INVALID_CURSOR');
});

test('runs inside the Workers runtime and refuses unready D1 data', async () => {
  async function call(options = input) {
    return mf.dispatchFetch('http://local.test/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(options) });
  }
  const ready = await call({ ...input, limit: 1 });
  assert.equal(ready.status, 200);
  const first = await ready.json();
  assert.equal(first.records[0].text, 'はじめの投稿 🎁');
  const next = await call({ ...input, limit: 1, cursor: first.nextCursor });
  assert.equal(next.status, 200);
  assert.equal((await next.json()).records[0].text, 'next');
  await db.prepare("UPDATE metadata SET status='SYNCING' WHERE id=1").run();
  const pending = await call();
  assert.equal(pending.status, 503);
  assert.equal((await pending.json()).error, 'DATABASE_NOT_READY');
});

test('a concurrent snapshot update cannot mix its checkpoint and post rows', async () => {
  const nextHash = '0x' + 'cd'.repeat(32), beforePost = record(account, '01', 'before'), afterPost = record(account, '01', 'after');
  for (let i = 0; i < 8; i++) {
    await db.batch([
      db.prepare("UPDATE metadata SET checkpoint=12, checkpoint_hash=?, snapshot=json_set(snapshot,'$.asOfBlockNumber',12,'$.asOfBlockHash',?) WHERE id=1").bind(blockHash, blockHash),
      db.prepare('UPDATE posts SET data=? WHERE account_ref=? AND post_id=?').bind(JSON.stringify(beforePost), account, '01')
    ]);
    const [read] = await Promise.all([
      readAccountPosts(db, input),
      db.batch([
        db.prepare("UPDATE metadata SET checkpoint=13, checkpoint_hash=?, snapshot=json_set(snapshot,'$.asOfBlockNumber',13,'$.asOfBlockHash',?) WHERE id=1").bind(nextHash, nextHash),
        db.prepare('UPDATE posts SET data=? WHERE account_ref=? AND post_id=?').bind(JSON.stringify(afterPost), account, '01')
      ])
    ]);
    assert.equal(read.records[0].text, read.asOfBlockNumber === 12 ? 'before' : 'after');
    assert([12, 13].includes(read.asOfBlockNumber));
  }
});
