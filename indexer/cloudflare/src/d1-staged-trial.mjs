// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic local-chain experiment only. Not a verifier, Indexer, or public API.
export class StagedTrialError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new StagedTrialError(code); };
const generationPattern = /^[0-9a-f]{32}$/;
const fingerprintPattern = /^[0-9a-f]{64}$/;
const hashPattern = /^0x[0-9a-f]{64}$/;
const accountPattern = /^cawdbp:eip155:31337:0x[0-9a-f]{40}:(0|[1-9][0-9]{0,77})$/;
const accountValid = x => typeof x === 'string' && accountPattern.test(x) && BigInt(x.slice(x.lastIndexOf(':')+1)) < 2n ** 256n;
const uint = n => Number.isSafeInteger(n) && n >= 0;
const bytes = text => new TextEncoder().encode(text).byteLength;
const MAX_CHUNK = 20, MAX_ROWS = 100000, MAX_ROW_BYTES = 128 * 1024;
async function executeBatch(db, statements, errorCode) {
  try {
    const result = await db.batch(statements);
    if (!Array.isArray(result) || result.length !== statements.length || result.some(x => !x?.success)) fail(errorCode);
    return result;
  } catch (e) { if (e instanceof StagedTrialError) throw e; fail(errorCode); }
}

export async function beginTrialGeneration(db, input) {
  const { generationId, fingerprint, chainId, blockNumber, blockHash, expectedRows, expectedChunks } = input || {};
  if (!generationPattern.test(generationId || '') || !fingerprintPattern.test(fingerprint || '') ||
      chainId !== '31337' || !uint(blockNumber) || !hashPattern.test(blockHash || '') ||
      !uint(expectedRows) || expectedRows > MAX_ROWS || !uint(expectedChunks) ||
      (expectedRows === 0 ? expectedChunks !== 0 : expectedChunks < 1 || expectedChunks > expectedRows || expectedRows > expectedChunks * MAX_CHUNK)) {
    fail('INVALID_TRIAL_GENERATION');
  }
  await executeBatch(db,[db.prepare(`INSERT INTO cawdbp_trial_generations_v3
    (generation_id,mode,chain_id,fingerprint,block_number,block_hash,expected_rows,expected_chunks,status)
    VALUES (?,'SIMULATED','31337',?,?,?,?,?,'STAGING')`)
    .bind(generationId,fingerprint,blockNumber,blockHash,expectedRows,expectedChunks)],'TRIAL_BEGIN_FAILED');
  return { mode:'SIMULATED', generationId, status:'STAGING' };
}

export async function appendTrialChunk(db, { generationId, chunkNumber, posts }) {
  if (!generationPattern.test(generationId || '') || !uint(chunkNumber) || !Array.isArray(posts) || posts.length < 1 || posts.length > MAX_CHUNK) fail('INVALID_TRIAL_CHUNK');
  const items = posts.map(p => {
    if (!p || typeof p !== 'object' || Array.isArray(p) || !accountValid(p.accountRef) ||
        typeof p.postId !== 'string' || !hashPattern.test(p.postId) || typeof p.text !== 'string' || typeof p.deleted !== 'boolean') fail('INVALID_TRIAL_POST');
    let data;
    try { data = JSON.stringify(p); } catch { fail('INVALID_TRIAL_POST'); }
    if (bytes(data) > MAX_ROW_BYTES) fail('TRIAL_POST_TOO_LARGE');
    return db.prepare('INSERT INTO cawdbp_trial_posts_v3 (generation_id,account_ref,post_id,deleted,data) VALUES (?,?,?,?,?)')
      .bind(generationId,p.accountRef,p.postId,p.deleted ? 1 : 0,data);
  });
  // A failed guard inserts NULL into a NOT NULL column, aborting the whole batch.
  await executeBatch(db,[
    db.prepare(`INSERT INTO cawdbp_trial_chunks_v3 (generation_id,chunk_number) VALUES
      ((SELECT generation_id FROM cawdbp_trial_generations_v3 WHERE generation_id=? AND status='STAGING'
      AND next_chunk=? AND next_chunk<expected_chunks AND written_rows+?<=expected_rows),?)`)
      .bind(generationId,chunkNumber,posts.length,chunkNumber),
    ...items,
    db.prepare('UPDATE cawdbp_trial_generations_v3 SET next_chunk=next_chunk+1,written_rows=written_rows+? WHERE generation_id=?')
      .bind(posts.length,generationId)
  ],'TRIAL_CHUNK_FAILED');
  return { mode:'SIMULATED', generationId, chunkNumber, written:posts.length };
}

export async function publishTrialGeneration(db, { generationId }) {
  if (!generationPattern.test(generationId || '')) fail('INVALID_TRIAL_GENERATION');
  // Check completeness, profile and strictly increasing checkpoint inside the
  // same transaction as switching the pointer. A failed guard aborts it all.
  await executeBatch(db,[
    db.prepare(`INSERT INTO cawdbp_trial_commits_v3 (generation_id) VALUES ((SELECT g.generation_id
      FROM cawdbp_trial_generations_v3 g WHERE g.generation_id=? AND g.status='STAGING'
      AND g.next_chunk=g.expected_chunks AND g.written_rows=g.expected_rows
      AND (NOT EXISTS (SELECT 1 FROM cawdbp_trial_active_v3) OR EXISTS (
        SELECT 1 FROM cawdbp_trial_active_v3 a JOIN cawdbp_trial_generations_v3 old ON old.generation_id=a.generation_id
        WHERE old.status='ACTIVE' AND old.fingerprint=g.fingerprint AND old.block_number<g.block_number))))`).bind(generationId),
    db.prepare("UPDATE cawdbp_trial_generations_v3 SET status='RETIRED' WHERE generation_id=(SELECT generation_id FROM cawdbp_trial_active_v3 WHERE id=1) AND status='ACTIVE'"),
    db.prepare("UPDATE cawdbp_trial_generations_v3 SET status='ACTIVE' WHERE generation_id=? AND status='STAGING'").bind(generationId),
    db.prepare('INSERT INTO cawdbp_trial_active_v3 (id,generation_id) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET generation_id=excluded.generation_id').bind(generationId)
  ],'TRIAL_PUBLISH_FAILED');
  return { mode:'SIMULATED', generationId, status:'ACTIVE' };
}

export async function readStagedTrialAccount(db, { fingerprint, accountRef, limit=20, cursor=null }) {
  if (!fingerprintPattern.test(fingerprint || '') || !accountValid(accountRef) || !Number.isSafeInteger(limit) || limit<1 || limit>20 ||
      (cursor !== null && (!cursor || typeof cursor !== 'object' || !generationPattern.test(cursor.generationId || '') ||
      !hashPattern.test(cursor.after || '') || cursor.accountRef !== accountRef))) fail('INVALID_TRIAL_QUERY');
  const result=await executeBatch(db,[
    db.prepare(`SELECT g.generation_id,g.mode,g.chain_id,g.fingerprint,g.block_number,g.block_hash,g.status
      FROM cawdbp_trial_active_v3 a JOIN cawdbp_trial_generations_v3 g ON g.generation_id=a.generation_id WHERE a.id=1`),
    db.prepare(`SELECT p.post_id,p.data FROM cawdbp_trial_active_v3 a JOIN cawdbp_trial_posts_v3 p
      ON p.generation_id=a.generation_id WHERE a.id=1 AND p.account_ref=? AND p.deleted=0 AND p.post_id>?
      ORDER BY p.post_id LIMIT ?`).bind(accountRef,cursor?.after || '',limit+1)
  ],'TRIAL_READ_FAILED');
  const metadata=result[0].results, rows=result[1].results;
  if (!Array.isArray(metadata) || metadata.length!==1 || !Array.isArray(rows)) fail('TRIAL_NOT_READY');
  const meta=metadata[0];
  if (meta.mode!=='SIMULATED' || meta.chain_id!=='31337' || meta.status!=='ACTIVE' || meta.fingerprint!==fingerprint ||
      !generationPattern.test(meta.generation_id || '') || !uint(meta.block_number) || !hashPattern.test(meta.block_hash || '')) fail('TRIAL_NOT_READY');
  if (cursor && cursor.generationId!==meta.generation_id) fail('TRIAL_CURSOR_STALE');
  const hasMore=rows.length>limit;
  const records=rows.slice(0,limit).map(row=>{
    let p; try { p=JSON.parse(row.data); } catch { fail('INVALID_TRIAL_RECORD'); }
    if (!p || p.accountRef!==accountRef || p.postId!==row.post_id || !hashPattern.test(p.postId || '') || p.deleted!==false || typeof p.text!=='string') fail('INVALID_TRIAL_RECORD');
    return p;
  });
  return { mode:'SIMULATED', chainId:'31337', generationId:meta.generation_id, blockNumber:meta.block_number,
    blockHash:meta.block_hash, records, cursor:hasMore ? {generationId:meta.generation_id,accountRef,after:records.at(-1).postId} : null };
}

