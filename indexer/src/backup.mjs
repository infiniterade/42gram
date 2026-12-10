// SPDX-License-Identifier: AGPL-3.0-or-later
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, constants, copyFileSync, linkSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { assertDatabaseProfile, readDatabaseStatus } from './database.mjs';
import { VerificationError } from './core.mjs';

/** Create a consistent portable SQLite backup without overwriting a file. */
export function backupDatabase(db, profile, destination) {
  assertDatabaseProfile(db, profile);
  if (typeof destination !== 'string' || !destination.trim() || destination === ':memory:') {
    throw new VerificationError('INVALID_BACKUP_PATH');
  }
  const target = resolve(destination);
  // A private temporary directory in the target directory ensures the final
  // hard link is atomic and never replaces an existing destination.
  const temporaryDirectory = mkdtempSync(join(dirname(target), '.cawdbp-backup-'));
  const temporaryFile = join(temporaryDirectory, 'snapshot.sqlite');
  try {
    db.prepare('VACUUM INTO ?').run(temporaryFile);
    chmodSync(temporaryFile, 0o600);
    const copy = new DatabaseSync(temporaryFile, { readOnly: true });
    let status;
    try {
      const integrity = copy.prepare('PRAGMA quick_check').all();
      if (integrity.length !== 1 || integrity[0].quick_check !== 'ok') {
        throw new VerificationError('BACKUP_INTEGRITY_FAILED');
      }
      assertDatabaseProfile(copy, profile);
      status = readDatabaseStatus(copy);
    } finally { copy.close(); }
    let atomic = true;
    try {
      linkSync(temporaryFile, target); // EEXIST leaves the old file untouched.
    } catch (error) {
      if (!['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP'].includes(error.code)) throw error;
      // Some filesystems disallow hard links. COPYFILE_EXCL still prevents
      // overwriting, but an interrupted copy must not be used as a backup.
      copyFileSync(temporaryFile, target, constants.COPYFILE_EXCL);
      atomic = false;
    }
    return { path: target, atomic, ...status };
  } finally {
    for (const suffix of ['', '-journal', '-wal', '-shm']) rmSync(temporaryFile + suffix, { force: true });
    rmdirSync(temporaryDirectory);
  }
}
