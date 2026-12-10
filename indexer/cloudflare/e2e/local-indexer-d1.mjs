// SPDX-License-Identifier: AGPL-3.0-or-later
// Test harness only: imports an existing Indexer snapshot into disposable D1.
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { beginTrialGeneration, appendTrialChunk, publishTrialGeneration, readStagedTrialAccount } from '../src/d1-staged-trial.mjs';

export async function createLocalTrialBridge() {
  const mf=new Miniflare({modules:true,compatibilityDate:'2025-01-01',cf:false,
    script:'export default {fetch(){return new Response("LOCAL TEST ONLY")}}',
    d1Databases:{DB:'00000000-0000-0000-0000-000000000004'}});
  try {
    const db=await mf.getD1Database('DB');
    for (const file of ['../trial-schema-v3.sql','../trial-auth-schema.sql']) {
      const schema=(await readFile(new URL(file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      await db.batch(schema.split(';').map(x=>x.trim()).filter(Boolean).map(x=>db.prepare(x)));
    }
    return {
      async importIndexedSnapshot(snapshot,fingerprint,ordinal) {
        if (snapshot.chainId!=='31337' || !Array.isArray(snapshot.posts) || snapshot.trustLevel!=='UNVERIFIED_RPC' || snapshot.finality!=='FINALITY_UNKNOWN') {
          throw new Error('Only local simulated Indexer snapshots are accepted');
        }
        const generationId=ordinal.toString(16).padStart(32,'0');
        const chunks=[];for(let i=0;i<snapshot.posts.length;i+=20)chunks.push(snapshot.posts.slice(i,i+20));
        await beginTrialGeneration(db,{generationId,fingerprint,chainId:'31337',blockNumber:snapshot.asOfBlockNumber,
          blockHash:snapshot.asOfBlockHash.toLowerCase(),expectedRows:snapshot.posts.length,expectedChunks:chunks.length});
        for(let i=0;i<chunks.length;i++)await appendTrialChunk(db,{generationId,chunkNumber:i,posts:chunks[i]});
        await publishTrialGeneration(db,{generationId});
      },
      async readAccount(fingerprint,accountRef){return readStagedTrialAccount(db,{fingerprint,accountRef});},
      sessionDatabase:db,
      async close(){await mf.dispose();}
    };
  } catch(error) { await mf.dispose(); throw error; }
}

