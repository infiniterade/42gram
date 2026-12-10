// SPDX-License-Identifier: AGPL-3.0-or-later
import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { publishTrialSnapshot, readTrialAccount } from '../src/d1-trial-v2.mjs';

const fingerprint = 'f'.repeat(64), nft = '0x' + '12'.repeat(20);
const account = `cawdbp:eip155:31337:${nft}:8`, other = `cawdbp:eip155:31337:${nft}:9`;
const hash = '0x' + 'ab'.repeat(32), id = n => '0x' + n.toString(16).padStart(64, '0');
const post = (accountRef, n, text, deleted = false) => ({ accountRef, postId:id(n), text, deleted });
const snapshot = posts => ({ fingerprint, chainId:'31337', blockNumber:10, blockHash:hash, posts });
let mf, db;
before(async () => {
  const source = await readFile(new URL('../src/d1-trial-v2.mjs', import.meta.url), 'utf8');
  const worker = `${source}\nexport default { async fetch(request, env) {
    try { const input=await request.json(); const data=input.action==='write' ? await publishTrialSnapshot(env.DB,input.value) : await readTrialAccount(env.DB,input.value); return Response.json(data); }
    catch (error) { return Response.json({error:error.code || 'INTERNAL_ERROR'},{status:503}); }
  } };`;
  mf = new Miniflare({ modules:true, compatibilityDate:'2025-01-01', cf:false, script:worker,
    d1Databases:{ DB:'00000000-0000-0000-0000-000000000002' } });
  db = await mf.getD1Database('DB');
  const schema = (await readFile(new URL('../trial-schema-v2.sql', import.meta.url), 'utf8')).replace(/^--.*$/gm,'');
  await db.batch(schema.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
});
after(async () => { await mf?.dispose(); });
beforeEach(async () => { await db.batch([db.prepare('DELETE FROM cawdbp_trial_posts_v2'), db.prepare('DELETE FROM cawdbp_trial_meta_v2')]); });

test('stores and reads mock NFT posts separately without storing a whole snapshot row', async () => {
  const result = await publishTrialSnapshot(db, snapshot([post(account,1,'こんにちは 🎁'),post(account,2,'hidden',true),post(other,3,'other')]));
  assert.equal(result.mode,'SIMULATED');
  const read = await readTrialAccount(db,{fingerprint,accountRef:account});
  assert.equal(read.mode,'SIMULATED'); assert.equal(read.blockNumber,10);
  assert.deepEqual(read.records.map(x=>x.text),['こんにちは 🎁']);
  assert.deepEqual((await readTrialAccount(db,{fingerprint,accountRef:other})).records.map(x=>x.text),['other']);
});

test('a failed replacement rolls back both previous posts and checkpoint', async () => {
  await publishTrialSnapshot(db,snapshot([post(account,1,'safe')]));
  const duplicate = post(account,2,'duplicate');
  await assert.rejects(publishTrialSnapshot(db,{...snapshot([duplicate,duplicate]),blockNumber:11}),e=>e.code==='TRIAL_WRITE_FAILED');
  const read=await readTrialAccount(db,{fingerprint,accountRef:account});
  assert.equal(read.blockNumber,10); assert.equal(read.records[0].text,'safe');
});

test('rejects real-chain input and unsafe post values before writing', async () => {
  await assert.rejects(publishTrialSnapshot(db,{...snapshot([]),chainId:'421018'}),e=>e.code==='INVALID_TRIAL_SNAPSHOT');
  await assert.rejects(publishTrialSnapshot(db,snapshot(Array.from({length:26},(_,i)=>post(account,i,'x')))),e=>e.code==='INVALID_TRIAL_SNAPSHOT');
  await assert.rejects(publishTrialSnapshot(db,snapshot([post('bad-account',1,'x')])),e=>e.code==='INVALID_TRIAL_POST');
  await assert.rejects(publishTrialSnapshot(db,snapshot([post(account,1,'x'.repeat(129*1024))])),e=>e.code==='TRIAL_POST_TOO_LARGE');
  await assert.rejects(readTrialAccount(db,{fingerprint,accountRef:account}),e=>e.code==='TRIAL_NOT_READY');
});

test('never returns a corrupt or wrong-profile trial record', async () => {
  await publishTrialSnapshot(db,snapshot([post(account,1,'safe')]));
  await assert.rejects(readTrialAccount(db,{fingerprint:'a'.repeat(64),accountRef:account}),e=>e.code==='TRIAL_NOT_READY');
  await db.prepare('UPDATE cawdbp_trial_posts_v2 SET data=? WHERE post_id=?').bind(JSON.stringify(post(other,1,'tampered')),id(1)).run();
  await assert.rejects(readTrialAccount(db,{fingerprint,accountRef:account}),e=>e.code==='INVALID_TRIAL_RECORD');
});

test('keeps aggregate synthetic data above 2 MB in separate bounded rows', async () => {
  const rows=Array.from({length:25},(_,i)=>post(account,i+1,'x'.repeat(85000)));
  await publishTrialSnapshot(db,snapshot(rows));
  const size=await db.prepare('SELECT SUM(length(data)) AS total, MAX(length(data)) AS largest FROM cawdbp_trial_posts_v2').first();
  assert(size.total>2_000_000); assert(size.largest<128*1024);
  assert.equal((await readTrialAccount(db,{fingerprint,accountRef:account})).records.length,25);
});

test('runs the synthetic-only writer and reader in the Workers runtime', async () => {
  async function call(action,value){ return mf.dispatchFetch('http://local.test/',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,value})}); }
  assert.equal((await call('write',snapshot([post(account,1,'模擬投稿')]))).status,200);
  const result=await call('read',{fingerprint,accountRef:account});
  assert.equal(result.status,200); const json=await result.json();
  assert.equal(json.mode,'SIMULATED'); assert.equal(json.records[0].text,'模擬投稿');
  const denied=await call('write',{...snapshot([]),chainId:'421018'});
  assert.equal(denied.status,503); assert.equal((await denied.json()).error,'INVALID_TRIAL_SNAPSHOT');
});

test('concurrent trial writes and reads cannot mix checkpoints and posts', async () => {
  for(let i=0;i<6;i++){
    await publishTrialSnapshot(db,snapshot([post(account,1,'before')]));
    const [read]=await Promise.all([
      readTrialAccount(db,{fingerprint,accountRef:account}),
      publishTrialSnapshot(db,{...snapshot([post(account,1,'after')]),blockNumber:11})
    ]);
    assert([10,11].includes(read.blockNumber));
    assert.equal(read.records[0].text,read.blockNumber===10?'before':'after');
  }
});

