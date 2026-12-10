// SPDX-License-Identifier: AGPL-3.0-or-later
import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { beginTrialGeneration, appendTrialChunk, publishTrialGeneration, readStagedTrialAccount } from '../src/d1-staged-trial.mjs';

const fingerprint='b'.repeat(64), hash='0x'+'ab'.repeat(32), gid=n=>n.toString(16).padStart(32,'0');
const nft='0x'+'12'.repeat(20), account=`cawdbp:eip155:31337:${nft}:8`, other=`cawdbp:eip155:31337:${nft}:9`;
const id=n=>'0x'+n.toString(16).padStart(64,'0');
const post=(n,text=`post ${n}`,accountRef=account,deleted=false)=>({accountRef,postId:id(n),text,deleted});
const generation=(n,blockNumber,expectedRows,expectedChunks)=>({generationId:gid(n),fingerprint,chainId:'31337',blockNumber,blockHash:hash,expectedRows,expectedChunks});
const query=extra=>({fingerprint,accountRef:account,...extra});
let mf,db;
before(async()=>{
  const source=await readFile(new URL('../src/d1-staged-trial.mjs',import.meta.url),'utf8');
  const worker=`${source}\nexport default { async fetch(request,env) {
    try {const x=await request.json(); const functions={begin:beginTrialGeneration,append:appendTrialChunk,publish:publishTrialGeneration,read:readStagedTrialAccount};
      return Response.json(await functions[x.action](env.DB,x.value));}
    catch(e){return Response.json({error:e.code||'INTERNAL_ERROR'},{status:503});}
  }};`;
  mf=new Miniflare({modules:true,compatibilityDate:'2025-01-01',cf:false,script:worker,
    d1Databases:{DB:'00000000-0000-0000-0000-000000000003'}});
  db=await mf.getD1Database('DB');
  const schema=(await readFile(new URL('../trial-schema-v3.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
  await db.batch(schema.split(';').map(x=>x.trim()).filter(Boolean).map(x=>db.prepare(x)));
});
after(async()=>{await mf?.dispose();});
beforeEach(async()=>{await db.batch([
  db.prepare('DELETE FROM cawdbp_trial_active_v3'),db.prepare('DELETE FROM cawdbp_trial_commits_v3'),
  db.prepare('DELETE FROM cawdbp_trial_posts_v3'),db.prepare('DELETE FROM cawdbp_trial_chunks_v3'),
  db.prepare('DELETE FROM cawdbp_trial_generations_v3')
]);});
async function create(n,block,posts){
  const chunks=[];for(let i=0;i<posts.length;i+=20)chunks.push(posts.slice(i,i+20));
  await beginTrialGeneration(db,generation(n,block,posts.length,chunks.length));
  for(let i=0;i<chunks.length;i++)await appendTrialChunk(db,{generationId:gid(n),chunkNumber:i,posts:chunks[i]});
  await publishTrialGeneration(db,{generationId:gid(n)});
}

test('stages more than 25 posts in chunks and paginates by NFT account',async()=>{
  const posts=Array.from({length:52},(_,i)=>post(i+1));posts.push(post(100,'other account',other),post(101,'deleted',account,true));
  await create(1,10,posts);
  let cursor=null,records=[];
  do {const page=await readStagedTrialAccount(db,query({limit:13,cursor}));assert.equal(page.mode,'SIMULATED');records.push(...page.records);cursor=page.cursor;} while(cursor);
  assert.equal(records.length,52);assert.equal(records[0].text,'post 1');
  const otherPage=await readStagedTrialAccount(db,query({accountRef:other}));
  assert.deepEqual(otherPage.records.map(x=>x.text),['other account']);
});

test('incomplete generation is invisible and can be resumed',async()=>{
  await create(1,10,[post(1,'old')]);
  await beginTrialGeneration(db,generation(2,11,2,2));
  await appendTrialChunk(db,{generationId:gid(2),chunkNumber:0,posts:[post(1,'new')]});
  await assert.rejects(publishTrialGeneration(db,{generationId:gid(2)}),e=>e.code==='TRIAL_PUBLISH_FAILED');
  let view=await readStagedTrialAccount(db,query());assert.equal(view.blockNumber,10);assert.equal(view.records[0].text,'old');
  await appendTrialChunk(db,{generationId:gid(2),chunkNumber:1,posts:[post(2,'newer')]});
  await publishTrialGeneration(db,{generationId:gid(2)});
  view=await readStagedTrialAccount(db,query());assert.equal(view.blockNumber,11);assert.deepEqual(view.records.map(x=>x.text),['new','newer']);
});

test('failed and duplicate chunks roll back without moving the progress marker',async()=>{
  await beginTrialGeneration(db,generation(1,10,2,2));
  await assert.rejects(appendTrialChunk(db,{generationId:gid(1),chunkNumber:1,posts:[post(1)]}),e=>e.code==='TRIAL_CHUNK_FAILED');
  await appendTrialChunk(db,{generationId:gid(1),chunkNumber:0,posts:[post(1)]});
  await assert.rejects(appendTrialChunk(db,{generationId:gid(1),chunkNumber:0,posts:[post(2)]}),e=>e.code==='TRIAL_CHUNK_FAILED');
  await assert.rejects(appendTrialChunk(db,{generationId:gid(1),chunkNumber:1,posts:[post(1)]}),e=>e.code==='TRIAL_CHUNK_FAILED');
  const progress=await db.prepare('SELECT next_chunk,written_rows FROM cawdbp_trial_generations_v3 WHERE generation_id=?').bind(gid(1)).first();
  assert.deepEqual({...progress},{next_chunk:1,written_rows:1});
  await appendTrialChunk(db,{generationId:gid(1),chunkNumber:1,posts:[post(2)]});
  await publishTrialGeneration(db,{generationId:gid(1)});
  assert.equal((await readStagedTrialAccount(db,query())).records.length,2);
});

test('refuses stale, same-height and wrong-profile replacements',async()=>{
  await create(1,10,[post(1,'old')]);
  for(const [n,block,fp] of [[2,9,fingerprint],[3,10,fingerprint],[4,11,'c'.repeat(64)]]){
    await beginTrialGeneration(db,{...generation(n,block,0,0),fingerprint:fp});
    await assert.rejects(publishTrialGeneration(db,{generationId:gid(n)}),e=>e.code==='TRIAL_PUBLISH_FAILED');
  }
  const view=await readStagedTrialAccount(db,query());assert.equal(view.blockNumber,10);assert.equal(view.records[0].text,'old');
});

test('a page cursor cannot cross accounts or a snapshot change',async()=>{
  await create(1,10,[post(1),post(2)]);
  const first=await readStagedTrialAccount(db,query({limit:1}));assert(first.cursor);
  await assert.rejects(readStagedTrialAccount(db,query({accountRef:other,cursor:first.cursor})),e=>e.code==='INVALID_TRIAL_QUERY');
  await create(2,11,[post(1),post(2)]);
  await assert.rejects(readStagedTrialAccount(db,query({cursor:first.cursor})),e=>e.code==='TRIAL_CURSOR_STALE');
});

test('rejects real-chain and invalid inputs',async()=>{
  await assert.rejects(beginTrialGeneration(db,{...generation(1,10,1,1),chainId:'421018'}),e=>e.code==='INVALID_TRIAL_GENERATION');
  await assert.rejects(beginTrialGeneration(db,generation(1,10,21,1)),e=>e.code==='INVALID_TRIAL_GENERATION');
  await beginTrialGeneration(db,generation(1,10,1,1));
  await assert.rejects(appendTrialChunk(db,{generationId:gid(1),chunkNumber:0,posts:[post(1,'x'.repeat(129*1024))]}),e=>e.code==='TRIAL_POST_TOO_LARGE');
  await assert.rejects(readStagedTrialAccount(db,query()),e=>e.code==='TRIAL_NOT_READY');
});

test('concurrent retries cannot both apply the same chunk',async()=>{
  await beginTrialGeneration(db,generation(1,10,1,1));
  const attempts=await Promise.allSettled([0,1].map(()=>appendTrialChunk(db,{generationId:gid(1),chunkNumber:0,posts:[post(1)]})));
  assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
  await publishTrialGeneration(db,{generationId:gid(1)});
  assert.equal((await readStagedTrialAccount(db,query())).records.length,1);
});

test('executes the complete staged flow inside a local Workers runtime',async()=>{
  async function call(action,value){return mf.dispatchFetch('http://local.test/',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,value})});}
  assert.equal((await call('begin',generation(1,10,1,1))).status,200);
  assert.equal((await call('append',{generationId:gid(1),chunkNumber:0,posts:[post(1,'模擬投稿')]})).status,200);
  assert.equal((await call('publish',{generationId:gid(1)})).status,200);
  const response=await call('read',query());assert.equal(response.status,200);
  const result=await response.json();assert.equal(result.mode,'SIMULATED');assert.equal(result.records[0].text,'模擬投稿');
});

test('concurrent read and promotion never mix records with another checkpoint',async()=>{
  await create(1,10,[post(1,'old')]);
  await beginTrialGeneration(db,generation(2,11,1,1));
  await appendTrialChunk(db,{generationId:gid(2),chunkNumber:0,posts:[post(1,'new')]});
  const [view]=await Promise.all([readStagedTrialAccount(db,query()),publishTrialGeneration(db,{generationId:gid(2)})]);
  assert([10,11].includes(view.blockNumber));assert.equal(view.records[0].text,view.blockNumber===10?'old':'new');
});

