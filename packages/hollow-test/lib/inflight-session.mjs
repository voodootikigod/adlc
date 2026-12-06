// hollow-test/lib/inflight-session.mjs
// Per-worktree exclusive lock, fail-closed in-flight recovery, and SIGINT restore
// for hollow-test's in-place mutation loop.

import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { acquireDirLock, opError } from '@adlc/core';
import {
  ownerStateFor, isWellFormed, decideRecovery, writeRecord, readRecord,
  clearRecord, clearRecordIfOwned, resolveTarget, recordPathFor,
  writeFileAtomic, sweepStaleTemps,
} from './inflight.mjs';

export const LOCK_DIRNAME = 'adlc-hollow-test.lock';

function recoverInflightRecord({ inflightPath, root }) {
  if (inflightPath === null) return null;
  const record = readRecord(inflightPath);
  if (record === null) return null;
  if (!isWellFormed(record)) {
    clearRecord(inflightPath);
    return null;
  }

  const ownerState = ownerStateFor(record.pid, process.pid);
  if (ownerState !== 'dead') {
    const decision = decideRecovery({ ownerState, currentContent: null, record });
    // Fail closed rather than warning and proceeding: continuing would clobber
    // an active run's mutated file and overwrite its in-flight recovery record,
    // even if the named target path is temporarily missing or unreadable.
    opError(
      `refusing to mutate while an active in-flight record exists for ${record.file} — ` +
      `${decision.reason}. Wait for the other hollow-test run to finish, or inspect ${inflightPath}.`
    );
  }

  const target = resolveTarget(root, record.file);
  if (target === null) {
    console.warn(
      `hollow-test: ignoring an in-flight record naming ${record.file}, which does ` +
      'not resolve to a regular file inside this repository'
    );
    return null;
  }

  sweepStaleTemps(target);

  let current;
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    return null;
  }

  const decision = decideRecovery({ ownerState, currentContent: current, record });

  if (decision.action === 'none') {
    clearRecord(inflightPath);
    return null;
  }
  if (decision.action === 'conflict') {
    opError(
      `${record.file} ${decision.reason}, so it was not restored. A previous run was ` +
      `interrupted while mutating it, and the file has changed since. The original ` +
      `bytes are preserved in ${inflightPath}: compare them with the file, keep ` +
      `whichever is correct, then delete that record to continue.`
    );
  }

  try {
    writeFileAtomic(target, record.original);
  } catch (err) {
    opError(
      `could not restore ${record.file} from the in-flight record: ${err.message}. ` +
      `The original bytes are preserved in ${inflightPath}`
    );
  }
  clearRecord(inflightPath);
  return { file: record.file, pid: record.pid ?? null };
}

/**
 * Acquire the per-worktree lock in `gitDir`, register synchronous exit cleanup,
 * and run fail-closed in-flight recovery before any dirty-tree check or mutation.
 */
export function beginInflightSession({ gitDir, root, useJson }) {
  const lockDir = join(gitDir, LOCK_DIRNAME);
  let rawRelease;
  try {
    // staleMs: -1 never evicts a live same-host owner, while immediately reclaiming
    // a lock left behind by a SIGKILLed same-host run.
    rawRelease = acquireDirLock(lockDir, { staleMs: -1, retries: 0 });
  } catch (err) {
    if (err?.code === 'EEXIST') {
      opError(
        'another hollow-test run is already in progress in this worktree — ' +
        'wait for it to finish before running again'
      );
    }
    opError(`could not acquire hollow-test worktree lock (${lockDir}): ${err.message}`);
  }

  let released = false;
  const releaseLock = () => {
    if (released) return;
    released = true;
    try { rawRelease(); } catch { /* best-effort on exit */ }
  };
  process.on('exit', releaseLock);

  const token = rawRelease.token;
  const inflightPath = recordPathFor(gitDir);
  const recoveredInflight = recoverInflightRecord({ inflightPath, root });
  if (recoveredInflight !== null && !useJson) {
    console.warn(
      `hollow-test: restored ${recoveredInflight.file} from an interrupted run ` +
      `(pid ${recoveredInflight.pid}) — that edit was a mutant, not your work`,
    );
  }

  let currentFilePath = null;
  let currentOriginal = null;
  let shuttingDown = false;
  let sigintInstalled = false;

  const clearOwnedInflight = () => {
    if (inflightPath !== null) clearRecordIfOwned(inflightPath, token);
  };

  const beforeWrite = ({ absolutePath, file, original, mutated }) => {
    currentFilePath = absolutePath;
    currentOriginal = original;
    if (inflightPath !== null) {
      try {
        writeRecord(inflightPath, {
          pid: process.pid,
          relFile: relative(root, absolutePath),
          original,
          mutated,
          token,
        });
      } catch (err) {
        opError(
          `could not write the in-flight record (${err.message}) — refusing to mutate ` +
          `${file}, because a run interrupted now could not be recovered`
        );
      }
    }
  };

  const afterRestore = () => {
    currentFilePath = null;
    currentOriginal = null;
    clearOwnedInflight();
  };

  const emergencyRestore = () => {
    let restored = true;
    if (currentFilePath !== null && currentOriginal !== null) {
      try {
        writeFileAtomic(currentFilePath, currentOriginal);
      } catch {
        restored = false;
      }
    }
    if (restored) clearOwnedInflight();
    releaseLock();
  };

  const installSigintHandler = () => {
    if (sigintInstalled) return;
    sigintInstalled = true;
    process.on('SIGINT', () => {
      if (shuttingDown) return;
      shuttingDown = true;
      emergencyRestore();
      process.exit(1);
    });
  };

  return {
    lockDir,
    inflightPath,
    token,
    recoveredInflight,
    beforeWrite,
    afterRestore,
    installSigintHandler,
    release: releaseLock,
  };
}
