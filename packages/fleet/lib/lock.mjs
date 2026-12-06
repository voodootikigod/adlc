// Single-instance repo lock with atomic staging-dir publish, UUID owner tokens,
// inode+token verified release, symlink rejection, and PID-reuse-proof stale recovery.

import { mkdirSync, writeFileSync, readFileSync, rmSync, renameSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { heartbeat as coreHeartbeat } from '@adlc/core';

export const LOCK_DIR = 'fleet.lock';

/** The fs surface `acquireLock` reclaims and publishes through (injectable so a test can interleave a racer). */
export const LOCK_FS = Object.freeze({ mkdirSync, writeFileSync, rmSync, renameSync, lstatSync });
const OWNER_FILE = 'owner.json';
const DEFAULT_EMPTY_STALE_MS = 5000;

/** Per-process map of live lock handles keyed by resolved `.adlc` dir. */
const heldLocks = new Map();

function lockDirPath(dir) {
  return join(dir, LOCK_DIR);
}

function lstatOrNull(p, fsx = LOCK_FS) {
  try {
    return (fsx.lstatSync ?? lstatSync)(p);
  } catch {
    return null;
  }
}

/** Read the current lock owner metadata, or null if unlocked/unreadable/symlinked. */
export function readLockOwner(dir) {
  return readOwnerIn(lockDirPath(dir));
}

/** Symlink-safe read of owner metadata inside `lockDir`, or null if absent/symlinked. */
function readOwnerIn(lockDir) {
  const dirStat = lstatOrNull(lockDir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
  const p = join(lockDir, OWNER_FILE);
  const fileStat = lstatOrNull(p);
  if (!fileStat || fileStat.isSymbolicLink() || !fileStat.isFile()) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return { pid: null, host: null, corrupt: true };
  }
}

/**
 * Is the lock held by a genuinely-live orchestrator? PURE given the probes.
 * Accepts both fleet (`host`, `procStartTime`) and @adlc/core (`hostname`, `pidStartTime`) schemas.
 */
export function isLockLive(owner, { host, pidAlive, procStartTimeOf }) {
  if (!owner || owner.corrupt) return false;
  const ownerHost = owner.host ?? owner.hostname;
  if (ownerHost !== host) return false;
  if (typeof owner.pid !== 'number') return false;
  if (!pidAlive(owner.pid)) return false;
  const ownerStart = owner.procStartTime ?? owner.pidStartTime;
  const liveStart = procStartTimeOf(owner.pid);
  if (ownerStart && liveStart && String(liveStart) !== String(ownerStart)) return false;
  return true;
}

/** True when two owner readings describe the same lock (field for field). */
function sameOwner(a, b) {
  return a != null && b != null && JSON.stringify(a) === JSON.stringify(b);
}

function isSymlinkedLock(lockDir, fsx) {
  const dirStat = lstatOrNull(lockDir, fsx);
  if (!dirStat) return false;
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return true;
  const ownerStat = lstatOrNull(join(lockDir, OWNER_FILE), fsx);
  return Boolean(ownerStat && (ownerStat.isSymbolicLink() || !ownerStat.isFile()));
}

/**
 * Try to acquire the lock atomically via a staging directory rename.
 * Reclaims stale locks (dead pid, PID reuse, corrupt, or aged empty dirs) using
 * unique quarantine names and inode+owner re-verification before deletion.
 */
export function acquireLock(dir, self, probes, fsImpl = {}) {
  const fsx = { ...LOCK_FS, ...fsImpl };
  const lockDir = lockDirPath(dir);
  const emptyStaleMs = fsImpl.emptyStaleMs ?? probes?.emptyStaleMs ?? DEFAULT_EMPTY_STALE_MS;
  const nowFn = fsImpl.now ?? probes?.now ?? Date.now;

  // Fail closed on symlinked lock dir or symlinked owner.json (never follow or delete).
  if (isSymlinkedLock(lockDir, fsx)) {
    return { acquired: false, refused: true, owner: null };
  }

  const existingStat = lstatOrNull(lockDir, fsx);
  const existing = existingStat ? readOwnerIn(lockDir) : null;

  if (existing) {
    if (isLockLive(existing, probes)) {
      return { acquired: false, refused: true, owner: existing };
    }
    const judgedIno = existingStat.ino;
    const quarantine = `${lockDir}.stale-${self?.pid ?? process.pid}-${randomUUID()}`;
    let moved = true;
    try {
      fsx.renameSync(lockDir, quarantine);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      moved = false;
    }
    if (moved) {
      const qStat = lstatOrNull(quarantine, fsx);
      const took = readOwnerIn(quarantine);
      const inoMatches = qStat != null && qStat.ino === judgedIno;
      if (!inoMatches || !sameOwner(took, existing)) {
        try {
          if (!lstatOrNull(lockDir, fsx)) fsx.renameSync(quarantine, lockDir);
        } catch { /* a newer lock appeared meanwhile; leave it */ }
        return { acquired: false, refused: true, owner: took ?? readLockOwner(dir) };
      }
      fsx.rmSync(quarantine, { recursive: true, force: true });
    }
  } else if (existingStat && existingStat.isDirectory()) {
    // Empty lock directory without owner.json (e.g. legacy crash mid-acquire).
    // Preserve fresh empty dirs (may be an active legacy race), reclaim aged orphans.
    const ageMs = nowFn() - existingStat.mtimeMs;
    if (ageMs <= emptyStaleMs) {
      return { acquired: false, refused: true, owner: null };
    }
    const judgedIno = existingStat.ino;
    const quarantine = `${lockDir}.stale-${self?.pid ?? process.pid}-${randomUUID()}`;
    let moved = true;
    try {
      fsx.renameSync(lockDir, quarantine);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      moved = false;
    }
    if (moved) {
      const qStat = lstatOrNull(quarantine, fsx);
      const ownerAppeared = lstatOrNull(join(quarantine, OWNER_FILE), fsx);
      if (!qStat || qStat.ino !== judgedIno || ownerAppeared) {
        try {
          if (!lstatOrNull(lockDir, fsx)) fsx.renameSync(quarantine, lockDir);
        } catch { /* newer lock appeared */ }
        return { acquired: false, refused: true, owner: readOwnerIn(quarantine) ?? readLockOwner(dir) };
      }
      fsx.rmSync(quarantine, { recursive: true, force: true });
    }
  }

  // Stage owner.json inside a private directory and publish via atomic rename so
  // no reader ever observes an empty lock directory.
  const token = self?.token ?? randomUUID();
  const ownerRecord = {
    ...self,
    hostname: self?.host ?? self?.hostname,
    pidStartTime: self?.procStartTime ?? self?.pidStartTime ?? null,
    token,
    createdAt: self?.createdAt ?? nowFn(),
  };

  const stageDir = `${lockDir}.stage-${self?.pid ?? process.pid}-${randomUUID()}`;
  try {
    fsx.mkdirSync(stageDir, { mode: 0o700 });
    fsx.writeFileSync(join(stageDir, OWNER_FILE), JSON.stringify(ownerRecord, null, 2) + '\n', { mode: 0o600 });
    // Guard POSIX rename(2) replacing an existing empty directory at `lockDir`.
    if (lstatOrNull(lockDir, fsx)) {
      fsx.rmSync(stageDir, { recursive: true, force: true });
      return { acquired: false, refused: true, owner: readLockOwner(dir) };
    }
    fsx.renameSync(stageDir, lockDir);
  } catch (e) {
    try { fsx.rmSync(stageDir, { recursive: true, force: true }); } catch { /* best effort */ }
    if (e.code === 'EEXIST' || e.code === 'ENOTEMPTY' || e.code === 'EPERM' || e.code === 'ENOTDIR') {
      return { acquired: false, refused: true, owner: readLockOwner(dir) };
    }
    throw e;
  }

  const publishedStat = lstatOrNull(lockDir, fsx);
  const ino = publishedStat?.ino ?? null;
  heldLocks.set(resolve(dir), { lockDir, token, ino });

  return {
    acquired: true,
    refused: false,
    owner: ownerRecord,
    token,
    release: () => releaseLock(dir, token),
    heartbeat: () => coreHeartbeat(lockDir, token),
  };
}

/**
 * Release the lock ONLY if this process holds the matching owner token and inode.
 * Quarantines before deleting and restores if a concurrent racer replaced the lock.
 */
export function releaseLock(dir, expectedToken) {
  const key = resolve(dir);
  const handle = heldLocks.get(key);
  const token = expectedToken ?? handle?.token;
  if (!token) return false;
  if (handle && expectedToken && handle.token !== expectedToken) return false;

  const lockDir = lockDirPath(dir);
  const st = lstatOrNull(lockDir);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) {
    heldLocks.delete(key);
    return false;
  }
  if (handle?.ino != null && st.ino !== handle.ino) {
    heldLocks.delete(key);
    return false;
  }
  const current = readOwnerIn(lockDir);
  if (!current || current.token !== token) {
    heldLocks.delete(key);
    return false;
  }

  const releaseDir = `${lockDir}.release-${process.pid}-${randomUUID()}`;
  try {
    renameSync(lockDir, releaseDir);
  } catch {
    heldLocks.delete(key);
    return false;
  }

  const movedStat = lstatOrNull(releaseDir);
  const movedOwner = readOwnerIn(releaseDir);
  const inoOk = handle?.ino == null || (movedStat != null && movedStat.ino === handle.ino);
  if (!inoOk || !movedOwner || movedOwner.token !== token) {
    try {
      if (!lstatOrNull(lockDir)) renameSync(releaseDir, lockDir);
    } catch { /* newer lock exists */ }
    heldLocks.delete(key);
    return false;
  }

  rmSync(releaseDir, { recursive: true, force: true });
  heldLocks.delete(key);
  return true;
}

/** Refresh heartbeat timestamp on an owned fleet lock using @adlc/core's heartbeat primitive. */
export function heartbeatLock(dir, token, options = {}) {
  const resolvedToken = token ?? heldLocks.get(resolve(dir))?.token;
  if (!resolvedToken) return false;
  return coreHeartbeat(lockDirPath(dir), resolvedToken, options);
}

/** Force-remove a lock (the guarded `fleet unlock [--force]` operator path). */
export function forceUnlock(dir) {
  const owner = readLockOwner(dir);
  heldLocks.delete(resolve(dir));
  rmSync(lockDirPath(dir), { recursive: true, force: true });
  return owner;
}
