/**
 * Exclusive apply-transaction locking for `backlog-groom`, backed by
 * `@adlc/core`'s atomic staging-dir, UUID owner-token `acquireDirLock`.
 */

import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  acquireDirLock,
  withDirLock,
  pidAlive as corePidAlive,
  procStartTimeOf,
} from '@adlc/core';

/** How long an owner-less lock may sit before it is presumed abandoned. */
export const STALE_LOCK_MS = 60 * 60 * 1000;

export { withDirLock };

/**
 * Whether `pid` is a running process.
 *
 * Signal 0 checks without delivering anything. EPERM means the process EXISTS
 * but belongs to another user — alive. Reading it as dead would recover a live
 * lock and put two writers in one transaction.
 */
export function pidAlive(pid, kill) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (kill === undefined) return corePidAlive(pid);
  try {
    kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Take an exclusive lock for the apply transaction, or throw.
 *
 * Delegates to `@adlc/core`'s atomic staging-dir, UUID owner-token
 * `acquireDirLock` so lock creation is atomic, non-EEXIST errors surface
 * cleanly, stale recovery is TOCTOU-verified by inode and token, and
 * release never deletes another run's lock.
 */
export function acquireApplyLock(path, opts = {}) {
  const {
    staleMs = STALE_LOCK_MS,
    retries = 0,
    delayMs = 10,
    now = Date.now,
    isPidAlive = opts.alive ?? corePidAlive,
    procStartTime = procStartTimeOf,
    host,
  } = opts;
  try {
    return acquireDirLock(path, {
      staleMs,
      retries,
      delayMs,
      now,
      isPidAlive,
      procStartTime,
      ...(host !== undefined ? { host } : {}),
    });
  } catch (err) {
    if (err?.code === 'EEXIST') {
      let ownerDetail = '';
      try {
        const ownerPath = join(path, 'owner.json');
        const st = lstatSync(ownerPath);
        if (!st.isSymbolicLink() && st.isFile()) {
          const owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
          if (owner && typeof owner === 'object' && typeof owner.pid === 'number') {
            const since = owner.startedAt
              ?? (typeof owner.createdAt === 'number' ? new Date(owner.createdAt).toISOString() : null);
            ownerDetail = since ? ` (pid ${owner.pid}, since ${since})` : ` (pid ${owner.pid})`;
          }
        }
      } catch { /* unreadable owner — still report contention */ }
      throw Object.assign(
        new Error(
          `backlog-groom: another apply run holds the lock at ${path}${ownerDetail} — refusing to run two write transactions against one ledger`,
        ),
        { isOpError: true, code: 'EEXIST', cause: err },
      );
    }
    throw Object.assign(
      new Error(`backlog-groom: could not acquire apply lock at ${path} (${err?.code ?? err?.message ?? err})`),
      { isOpError: true, code: err?.code, cause: err },
    );
  }
}
