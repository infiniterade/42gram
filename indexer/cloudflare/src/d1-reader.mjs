// SPDX-License-Identifier: AGPL-3.0-or-later
// Experimental read-only D1 adapter. This is not an HTTP endpoint, a sync
// service, or an independent proof of chain history.
export class D1ReadError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new D1ReadError(code); };
const hashPattern = /^0x[0-9a-f]{64}$/i;
const accountPattern = /^0x[0-9a-f]{40}$/i;
const b64url = value => btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function parseCursor(value, account) {
  if (typeof value !== 'string' || value.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(value)) fail('INVALID_CURSOR');
  let cursor;
  try { cursor = JSON.parse(atob(value.replace(/-/g, '+').replace(/_/g, '/'))); }
  catch { fail('INVALID_CURSOR'); }
  if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor) || cursor.v !== 1 ||
      typeof cursor.account !== 'string' || !hashPattern.test(cursor.asOfBlockHash || '') ||
      !Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > 10_000_000) fail('INVALID_CURSOR');
  if (cursor.account !== account) fail('CURSOR_REORGED');
  return cursor;
}

/** Caller must supply a locally trusted network-profile fingerprint. */
export async function readAccountPosts(db, { expectedFingerprint, chainId, nftContract, tokenId, limit = 50, cursor = null }) {
  if (!/^[0-9a-f]{64}$/i.test(expectedFingerprint || '')) fail('INVALID_PROFILE');
  if (typeof chainId !== 'string' || !/^\d{1,20}$/.test(chainId) || BigInt(chainId) < 1n || BigInt(chainId) >= 2n ** 64n ||
      typeof tokenId !== 'string' || !/^\d{1,78}$/.test(tokenId) || BigInt(tokenId) >= 2n ** 256n ||
      !accountPattern.test(nftContract || '')) fail('INVALID_ACCOUNT');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail('INVALID_LIMIT');
  const chain = BigInt(chainId).toString(), token = BigInt(tokenId).toString();
  const account = `cawdbp:eip155:${chain}:${nftContract.toLowerCase()}:${token}`;
  const page = cursor === null ? null : parseCursor(cursor, account);
  const offset = page?.offset || 0;
  let results;
  try {
    // D1 batch is one transaction: checkpoint and rows share the same version.
    results = await db.batch([
      db.prepare(`SELECT fingerprint,status,checkpoint,checkpoint_hash,
        json_extract(snapshot,'$.chainId') AS chain_id,
        json_extract(snapshot,'$.asOfBlockNumber') AS as_of_block,
        json_extract(snapshot,'$.asOfBlockHash') AS as_of_hash,
        json_extract(snapshot,'$.trustLevel') AS trust_level,
        json_extract(snapshot,'$.finality') AS finality FROM metadata WHERE id=1`),
      db.prepare('SELECT post_id,data FROM posts WHERE account_ref=? AND deleted=0 ORDER BY post_id LIMIT ? OFFSET ?')
        .bind(account, limit + 1, offset)
    ]);
  } catch { fail('DATABASE_UNAVAILABLE'); }
  if (!Array.isArray(results) || results.length !== 2 || results.some(r => !r?.success || !Array.isArray(r.results))) fail('DATABASE_UNAVAILABLE');
  const meta = results[0].results[0];
  if (!meta || results[0].results.length !== 1 || meta.status !== 'READY') fail('DATABASE_NOT_READY');
  if (String(meta.fingerprint).toLowerCase() !== expectedFingerprint.toLowerCase()) fail('DATABASE_PROFILE_MISMATCH');
  if (String(meta.chain_id) !== chain) fail('ACCOUNT_NOT_FOUND');
  if (!Number.isSafeInteger(meta.checkpoint) || meta.checkpoint < 0 || meta.as_of_block !== meta.checkpoint ||
      !hashPattern.test(meta.checkpoint_hash || '') || typeof meta.as_of_hash !== 'string' ||
      meta.as_of_hash.toLowerCase() !== meta.checkpoint_hash.toLowerCase() ||
      meta.trust_level !== 'UNVERIFIED_RPC' || meta.finality !== 'FINALITY_UNKNOWN') fail('INVALID_DATABASE_SNAPSHOT');
  if (page && page.asOfBlockHash.toLowerCase() !== meta.as_of_hash.toLowerCase()) fail('CURSOR_REORGED');
  const rows = results[1].results;
  const records = rows.slice(0, limit).map(row => {
    let record;
    try { record = JSON.parse(row.data); } catch { fail('INVALID_DATABASE_RECORD'); }
    if (!record || typeof record !== 'object' || Array.isArray(record) || record.accountRef !== account ||
        record.postId !== row.post_id || record.deleted !== false || typeof record.text !== 'string') fail('INVALID_DATABASE_RECORD');
    return record;
  });
  const nextCursor = rows.length > limit ? b64url(JSON.stringify({ v: 1, account,
    asOfBlockHash: meta.as_of_hash, offset: offset + limit })) : null;
  return { accountRef: account, asOfBlockNumber: meta.as_of_block, asOfBlockHash: meta.as_of_hash,
    trustLevel: meta.trust_level, finality: meta.finality, records, nextCursor };
}
