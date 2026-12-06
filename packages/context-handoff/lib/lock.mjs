/**
 * Session lock: `.adlc/handoffs/<session_id>.lock`
 * Reclaim only when PID is dead (or PID-reused via start-time mismatch) AND the
 * lock belongs to this host AND quarantine-verified before unlink.
 */

import { unlinkSync, existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, linkSync, lstatSync } from 'node:fs';
import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { procStartTimeOf } from '@adlc/core';
import { lockPath } from './paths.mjs';
import { readJsonFile, writeJsonAtomic } from './atomic-json.mjs';

/**
 * @param {number} pid
 * @param {{ kill?: (pid: number, signal: number) => void }} [deps]
 * @returns {boolean} true if the process appears alive
 */
export function isPidAlive(pid, { kill = (p, sig) => process.kill(p, sig) } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to another user — alive.
    return err?.code === 'EPERM';
  }
}

/**
 * Check whether the process that created `lock` is still the same live process.
 * Combines PID liveness with process start-time comparison to defeat PID reuse.
 */
export function isLockOwnerAlive(lock, { alive = isPidAlive, procStartTime = procStartTimeOf } = {}) {
  const pid = Number(lock?.pid);
  if (!alive(pid)) return false;
  const recordedStart = lock?.pid_start_time;
  if (recordedStart != null && String(recordedStart).length > 0 && typeof procStartTime === 'function') {
    const liveStart = procStartTime(pid);
    if (liveStart != null && String(liveStart).length > 0 && String(liveStart) !== String(recordedStart)) {
      return false;
    }
  }
  return true;
}

function isUnsafeLockTarget(path, fs) {
  if (typeof fs?.lstatSync !== 'function') return false;
  try {
    const st = fs.lstatSync(path);
    return st.isSymbolicLink() || !st.isFile();
  } catch {
    return false;
  }
}

function lstatOrNull(path, fs) {
  if (typeof fs?.lstatSync !== 'function') return null;
  try {
    return fs.lstatSync(path);
  } catch {
    return null;
  }
}

function lockMatchesIdentity(candidate, expected) {
  if (!candidate || typeof candidate !== 'object') return false;
  return (
    Number(candidate.pid) === Number(expected.pid) &&
    String(candidate.started_at) === String(expected.started_at) &&
    String(candidate.host) === String(expected.host) &&
    String(candidate.nonce) === String(expected.nonce)
  );
}

/**
 * Restore a quarantined lock back to `path` without overwriting any newer lock.
 * Uses kernel-atomic `linkSync` (fails with EEXIST if another winner exists) + `unlinkSync`.
 */
function restoreQuarantinedLock(quarantine, path, fs) {
  if (typeof fs.linkSync === 'function') {
    try {
      fs.linkSync(quarantine, path);
      try { fs.unlinkSync(quarantine); } catch { /* best effort cleanup of quarantine alias */ }
      return;
    } catch (err) {
      if (err?.code === 'EEXIST') {
        // Another lock now occupies `path`; do not overwrite it, remove stale quarantine file.
        try { fs.unlinkSync(quarantine); } catch { /* best effort */ }
        return;
      }
      // Fall through to rename fallback on filesystems lacking hard links (e.g. FAT/virtual fs).
    }
  }
  try {
    if (!fs.existsSync(path)) fs.renameSync(quarantine, path);
  } catch { /* a newer lock appeared in the meantime */ }
}

/**
 * Quarantine-rename a lock file, re-verify its inode and nonce/identity after moving,
 * atomically restore via linkSync if a concurrent winner replaced it, and unlink only our verified match.
 */
function quarantineAndUnlink(path, expectedLock, fs) {
  const preStat = lstatOrNull(path, fs);
  if (preStat && (preStat.isSymbolicLink() || !preStat.isFile())) {
    return { ok: false, error: 'symlink_lock', exitCode: 2 };
  }
  const judgedIno = preStat?.ino ?? null;
  if (typeof fs.renameSync !== 'function') {
    const current = readJsonFile(path, { fs });
    if (!current.ok || !lockMatchesIdentity(current.value, expectedLock)) {
      return { ok: false, error: 'lock_replaced_by_racer', exitCode: 2 };
    }
    try {
      fs.unlinkSync(path);
      return { ok: true };
    } catch (err) {
      if (err?.code === 'ENOENT') return { ok: true };
      return { ok: false, error: err?.code || err?.message || 'lock_unlink_failed', exitCode: 1 };
    }
  }
  const quarantine = `${path}.reclaim-${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    fs.renameSync(path, quarantine);
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: true };
    return { ok: false, error: err?.code || err?.message || 'lock_rename_failed', exitCode: 1 };
  }
  const movedStat = lstatOrNull(quarantine, fs);
  const inoOk = judgedIno === null || (movedStat !== null && movedStat.ino === judgedIno);
  const moved = readJsonFile(quarantine, { fs });
  if (!inoOk || !moved.ok || !lockMatchesIdentity(moved.value, expectedLock)) {
    restoreQuarantinedLock(quarantine, path, fs);
    return { ok: false, error: 'lock_replaced_by_racer', exitCode: 2 };
  }
  try {
    fs.unlinkSync(quarantine);
    return { ok: true };
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: true };
    return { ok: false, error: err?.code || err?.message || 'lock_unlink_failed', exitCode: 1 };
  }
}

/**
 * @returns {{ ok: true, lock: object } | { ok: false, error: string }}
 */
export function loadLock(root, sessionId, opts = {}) {
  const path = lockPath(root, sessionId);
  if (isUnsafeLockTarget(path, opts.fs ?? { lstatSync })) {
    return { ok: false, error: 'symlink_lock' };
  }
  const got = readJsonFile(path, opts);
  if (!got.ok) return { ok: false, error: got.error };
  return { ok: true, lock: got.value };
}

export function writeLock(root, sessionId, lock, opts = {}) {
  return writeJsonAtomic(lockPath(root, sessionId), lock, opts);
}

/** Lock schema written by acquireSessionLock; `unlock` matches on its fields. */
export const LOCK_SCHEMA = 1;

/** Hex byte count for lock nonces (load-bearing for hollow coverage). */
export const NONCE_HEX_BYTES = 8;

/**
 * Take a session's lock exclusively via O_EXCL. Reclaims a dead or PID-reused
 * lock from this host using quarantine-rename + identity re-verification so a
 * concurrent racer cannot unlink a winner's newly acquired lock.
 */
export function acquireSessionLock(
  root,
  sessionId,
  {
    pid = process.pid,
    startedAt = new Date().toISOString(),
    host = hostname(),
    nonce = randomBytes(NONCE_HEX_BYTES).toString('hex'),
    pidStartTime = undefined,
  } = {},
  {
    fs = { mkdirSync, writeFileSync, existsSync, readFileSync, unlinkSync, renameSync, linkSync, lstatSync },
    alive = isPidAlive,
    procStartTime = procStartTimeOf,
  } = {},
) {
  const path = lockPath(root, sessionId);
  const recordedStart =
    pidStartTime !== undefined
      ? pidStartTime
      : (typeof procStartTime === 'function' ? procStartTime(pid) : null);
  const lock = {
    schema: LOCK_SCHEMA,
    session_id: sessionId,
    pid,
    pid_start_time: recordedStart != null ? String(recordedStart) : null,
    started_at: startedAt,
    host,
    nonce,
  };
  const body = `${JSON.stringify(lock, null, 2)}\n`;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (isUnsafeLockTarget(path, fs)) {
      return { ok: false, error: `session ${sessionId} lock is a symlink — refusing`, exitCode: 2 };
    }
    try {
      fs.mkdirSync(dirname(path), { recursive: true });
      fs.writeFileSync(path, body, { encoding: 'utf8', flag: 'wx' });
      return { ok: true, lock, path };
    } catch (err) {
      if (err?.code !== 'EEXIST') {
        return { ok: false, error: err?.code || err?.message || 'lock_write_failed', exitCode: 1 };
      }
    }
    if (isUnsafeLockTarget(path, fs)) {
      return { ok: false, error: `session ${sessionId} lock is a symlink — refusing`, exitCode: 2 };
    }
    const held = loadLock(root, sessionId, { fs });
    if (!held.ok) {
      return {
        ok: false,
        error: `session ${sessionId} is locked and the lock is unreadable (${held.error})`,
        exitCode: 2,
      };
    }
    if (String(held.lock.host) !== String(host)) {
      return {
        ok: false,
        error: `session ${sessionId} is locked by host "${held.lock.host}" — run there or reclaim it`,
        exitCode: 2,
      };
    }
    if (isLockOwnerAlive(held.lock, { alive, procStartTime })) {
      return {
        ok: false,
        error: `session ${sessionId} is locked by live pid ${held.lock.pid}`,
        exitCode: 2,
      };
    }
    const reclaimed = quarantineAndUnlink(path, held.lock, fs);
    if (!reclaimed.ok) {
      return {
        ok: false,
        error: reclaimed.error === 'lock_replaced_by_racer'
          ? `session ${sessionId} lock is contended`
          : reclaimed.error,
        exitCode: reclaimed.exitCode,
      };
    }
  }
  return { ok: false, error: `session ${sessionId} lock is contended`, exitCode: 2 };
}

/**
 * Drop a lock this process holds. Uses quarantine-rename + nonce re-verification
 * so a delayed release cannot delete another winner's lock.
 * @returns {boolean} true when our lock was removed
 */
export function releaseSessionLock(
  root,
  sessionId,
  nonce,
  { fs = { existsSync, readFileSync, unlinkSync, renameSync, linkSync, lstatSync } } = {},
) {
  const path = lockPath(root, sessionId);
  if (isUnsafeLockTarget(path, fs)) return false;
  const held = loadLock(root, sessionId, { fs });
  if (!held.ok) return false;
  if (String(held.lock.nonce) !== String(nonce)) return false;
  const removed = quarantineAndUnlink(path, held.lock, fs);
  return removed.ok;
}

/**
 * Attempt unlock: require full field match, a lock owned by this host, and a
 * dead (or PID-reused) PID. Uses quarantine-rename + re-verification before unlink.
 */
export function unlockSession(
  root,
  { sessionId, pid, startedAt, host, nonce, write = false },
  {
    fs = { existsSync, unlinkSync, readFileSync, renameSync, linkSync, lstatSync },
    alive = isPidAlive,
    procStartTime = procStartTimeOf,
    localHost = hostname(),
  } = {},
) {
  const path = lockPath(root, sessionId);
  if (isUnsafeLockTarget(path, fs)) {
    return { ok: false, error: 'lock is a symlink', exitCode: 2 };
  }
  const loaded = loadLock(root, sessionId, { fs });
  if (!loaded.ok) {
    return { ok: false, error: `lock ${loaded.error}`, exitCode: 1 };
  }
  const lock = loaded.lock;
  const expected = {
    pid: Number(pid),
    started_at: String(startedAt),
    host: String(host),
    nonce: String(nonce),
  };
  if (!lockMatchesIdentity(lock, expected)) {
    return { ok: false, error: 'lock field mismatch', exitCode: 2 };
  }
  if (String(lock.host) !== String(localHost)) {
    return {
      ok: false,
      error: `lock host "${lock.host}" is not this host "${localHost}" — reclaim on the owning host`,
      exitCode: 2,
    };
  }
  if (isLockOwnerAlive(lock, { alive, procStartTime })) {
    return { ok: false, error: 'pid still alive', exitCode: 2 };
  }
  if (!write) {
    return { ok: true, dryRun: true, lock };
  }
  const removed = quarantineAndUnlink(path, lock, fs);
  if (!removed.ok) {
    return { ok: false, error: removed.error, exitCode: removed.exitCode };
  }
  return { ok: true, lock };
}
