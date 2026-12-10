// SPDX-License-Identifier: AGPL-3.0-or-later
// Disposable trial schema only. No chain access, no HTTP route, no production
// writer. The mode and chain checks deliberately reject Infinite Drive data.
export class D1TrialError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new D1TrialError(code); };
const MAX_POSTS = 25, MAX_ROW_BYTES = 128 * 1024;
const fingerprintPattern = /^[0-9a-f]{64}$/i, blockHashPattern = /^0x[0-9a-f]{64}$/i;
const accountPattern = /^cawdbp:eip155:31337:0x[0-9a-f]{40}:(0|[1-9][0-9]{0,77})$/;
const postPattern = /^0x[0-9a-f]{64}$/i;
const accountIsValid = account => {
  if (typeof account !== 'string' || !accountPattern.test(account)) return false;
  return BigInt(account.slice(account.lastIndexOf(':') + 1)) < 2n ** 256n;
};
const byteLength = value => new TextEncoder().encode(value).byteLength;

/** Accepts synthetic local-chain data only; callers still must not expose this. */
export async function publishTrialSnapshot(db, { fingerprint, chainId, blockNumber, blockHash, posts }) {
  if (!fingerprintPattern.test(fingerprint || '') || chainId !== '31337' ||
      !Number.isSafeInteger(blockNumber) || blockNumber < 0 || !blockHashPattern.test(blockHash || '') ||
      !Array.isArray(posts) || posts.length > MAX_POSTS) fail('INVALID_TRIAL_SNAPSHOT');
  const statements = [];
  for (const post of posts) {
    if (!post || typeof post !== 'object' || Array.isArray(post) || !accountIsValid(post.accountRef) ||
        !postPattern.test(post.postId || '') || typeof post.text !== 'string' || typeof post.deleted !== 'boolean') {
      fail('INVALID_TRIAL_POST');
    }
    let data;
    try { data = JSON.stringify(post); } catch { fail('INVALID_TRIAL_POST'); }
    if (byteLength(data) > MAX_ROW_BYTES) fail('TRIAL_POST_TOO_LARGE');
    statements.push(db.prepare('INSERT INTO cawdbp_trial_posts_v2 (account_ref,post_id,deleted,data) VALUES (?,?,?,?)')
      .bind(post.accountRef, post.postId.toLowerCase(), post.deleted ? 1 : 0, data));
  }
  try {
    // All changes, including clearing the old test view, are one D1 transaction.
    const result = await db.batch([
      db.prepare('DELETE FROM cawdbp_trial_posts_v2'), ...statements,
      db.prepare(`INSERT INTO cawdbp_trial_meta_v2 (id,mode,status,fingerprint,chain_id,block_number,block_hash)
        VALUES (1,'SIMULATED','TRIAL_READY',?,'31337',?,?)
        ON CONFLICT(id) DO UPDATE SET mode=excluded.mode,status=excluded.status,fingerprint=excluded.fingerprint,
          chain_id=excluded.chain_id,block_number=excluded.block_number,block_hash=excluded.block_hash`)
        .bind(fingerprint.toLowerCase(), blockNumber, blockHash.toLowerCase())
    ]);
    if (!Array.isArray(result) || result.some(item => !item?.success)) fail('TRIAL_WRITE_FAILED');
  } catch (error) { if (error instanceof D1TrialError) throw error; fail('TRIAL_WRITE_FAILED'); }
  return { mode: 'SIMULATED', chainId: '31337', blockNumber, postCount: posts.length };
}

export async function readTrialAccount(db, { fingerprint, accountRef }) {
  if (!fingerprintPattern.test(fingerprint || '') || !accountIsValid(accountRef)) fail('INVALID_TRIAL_ACCOUNT');
  let batch;
  try {
    batch = await db.batch([
      db.prepare('SELECT mode,status,fingerprint,chain_id,block_number,block_hash FROM cawdbp_trial_meta_v2 WHERE id=1'),
      db.prepare('SELECT post_id,data FROM cawdbp_trial_posts_v2 WHERE account_ref=? AND deleted=0 ORDER BY post_id LIMIT 26').bind(accountRef)
    ]);
  } catch { fail('TRIAL_DATABASE_UNAVAILABLE'); }
  if (!Array.isArray(batch) || batch.length !== 2 || batch.some(item => !item?.success || !Array.isArray(item.results))) fail('TRIAL_DATABASE_UNAVAILABLE');
  const meta = batch[0].results[0], rows = batch[1].results;
  if (batch[0].results.length !== 1 || !meta || meta.mode !== 'SIMULATED' || meta.status !== 'TRIAL_READY' ||
      meta.chain_id !== '31337' || meta.fingerprint !== fingerprint.toLowerCase() ||
      !Number.isSafeInteger(meta.block_number) || meta.block_number < 0 || !blockHashPattern.test(meta.block_hash || '') || rows.length > MAX_POSTS) {
    fail('TRIAL_NOT_READY');
  }
  const records = rows.map(row => {
    let data;
    try { data = JSON.parse(row.data); } catch { fail('INVALID_TRIAL_RECORD'); }
    if (!data || data.accountRef !== accountRef || typeof data.postId !== 'string' ||
        data.postId.toLowerCase() !== row.post_id || data.deleted !== false || typeof data.text !== 'string') fail('INVALID_TRIAL_RECORD');
    return data;
  });
  return { mode:'SIMULATED', chainId:'31337', blockNumber:meta.block_number, blockHash:meta.block_hash, records };
}

