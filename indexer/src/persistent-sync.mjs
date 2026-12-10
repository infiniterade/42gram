// SPDX-License-Identifier: AGPL-3.0-or-later
// The PC Indexer: syncs a node:sqlite database (database.mjs). The sync itself is
// in sync-core.mjs, shared with the Cloudflare Indexer (D1).
import {
  appendEvidenceBatch, assertDatabaseProfile, countRecordsAfter, loadHeaders, loadRecords,
  publishDatabaseSnapshot, readDatabaseStatus, readStoredSnapshot, setDatabaseSyncing
} from './database.mjs';
import { syncWithStore } from './sync-core.mjs';

export { REPLAY_REVISION } from './sync-core.mjs';

/** The sync-core store for a node:sqlite database opened with openIndexDatabase(). */
export function nodeStore(db) {
  return {
    assertProfile: (profile) => assertDatabaseProfile(db, profile),
    status: () => readDatabaseStatus(db),
    setSyncing: () => setDatabaseSyncing(db),
    append: (headers, records) => appendEvidenceBatch(db, headers, records),
    loadRecords: () => loadRecords(db),
    loadHeaders: (numbers) => loadHeaders(db, numbers),
    storedSnapshot: () => readStoredSnapshot(db),
    recordsAfter: (blockNumber) => countRecordsAfter(db, blockNumber),
    publish: (snapshot) => publishDatabaseSnapshot(db, snapshot)
  };
}

// A single invocation processes at most maxBlockCount new blocks. Every batch
// commits its raw evidence and checkpoint atomically; a restart resumes there.
// The stored database is trusted local state and is NOT an independent chain proof.
export function syncDatabase(db, profile, rpc) {
  return syncWithStore(nodeStore(db), profile, rpc);
}
