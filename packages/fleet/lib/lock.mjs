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
  const token = typeof self?.token === 'string' && self.token.length > 0 ? self.token : randomUUID();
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

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function parseExpectedOwner(expected) {
  if (expected === undefined) {
    return { hasExplicit: false, token: null, ownerFilter: null };
  }
  if (typeof expected === 'string') {
    return expected.length > 0 ? { hasExplicit: true, token: expected, ownerFilter: null } : null;
  }
  if (isPlainObject(expected)) {
    const hasTop = expected.token !== undefined;
    const nestedOwner = isPlainObject(expected.owner) ? expected.owner : null;
    const hasNested = nestedOwner?.token !== undefined;
    if (!hasTop && !hasNested) return null;
    if (hasTop && (typeof expected.token !== 'string' || expected.token.length === 0)) return null;
    if (hasNested && (typeof nestedOwner.token !== 'string' || nestedOwner.token.length === 0)) return null;
    if (hasTop && hasNested && expected.token !== nestedOwner.token) return null;
    const token = hasTop ? expected.token : nestedOwner.token;
    return { hasExplicit: true, token, ownerFilter: nestedOwner ?? expected };
  }
  return null;
}

function ownerMatchesFilter(owner, filter) {
  if (!filter) return true;
  if (filter.pid !== undefined && owner.pid !== filter.pid) return false;
  if (filter.runId !== undefined && owner.runId !== filter.runId) return false;
  if (filter.startedAt !== undefined && owner.startedAt !== filter.startedAt) return false;
  const expHost = filter.host ?? filter.hostname;
  if (expHost !== undefined && (owner.host ?? owner.hostname) !== expHost) return false;
  const expStart = filter.procStartTime ?? filter.pidStartTime;
  if (expStart !== undefined && (owner.procStartTime ?? owner.pidStartTime) !== expStart) return false;
  return true;
}

/**
 * Release the lock ONLY if the current on-disk lock matches the expected owner
 * token (and owner metadata when an owner object is supplied) and inode.
 * Accepts omitted 2nd arg (uses process-held handle), a non-empty string token,
 * or an owner/acquire-result object carrying a non-empty string `.token`.
 * Quarantines before deleting and restores if a concurrent racer replaced the lock.
 */
export function releaseLock(dir, expected) {
  const parsed = parseExpectedOwner(expected);
  if (!parsed) return false;

  const key = resolve(dir);
  const handle = heldLocks.get(key);
  const token = parsed.hasExplicit ? parsed.token : handle?.token;
  if (!token) return false;
  const handleMatches = Boolean(handle && handle.token === token);

  const lockDir = lockDirPath(dir);
  const st = lstatOrNull(lockDir);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) {
    if (handleMatches) heldLocks.delete(key);
    return false;
  }
  if (handleMatches && handle.ino != null && st.ino !== handle.ino) {
    heldLocks.delete(key);
    return false;
  }
  const expectedIno = handleMatches && handle.ino != null ? handle.ino : st.ino;
  const current = readOwnerIn(lockDir);
  if (!current || current.token !== token) {
    if (handleMatches) heldLocks.delete(key);
    return false;
  }
  if (!ownerMatchesFilter(current, parsed.ownerFilter)) {
    return false;
  }

  const releaseDir = `${lockDir}.release-${process.pid}-${randomUUID()}`;
  try {
    renameSync(lockDir, releaseDir);
  } catch {
    if (handleMatches) heldLocks.delete(key);
    return false;
  }

  const movedStat = lstatOrNull(releaseDir);
  const movedOwner = readOwnerIn(releaseDir);
  const inoOk = movedStat != null && movedStat.ino === expectedIno;
  const tokenOk = Boolean(movedOwner && movedOwner.token === token);
  if (!inoOk || !tokenOk || !ownerMatchesFilter(movedOwner, parsed.ownerFilter)) {
    try {
      if (!lstatOrNull(lockDir)) renameSync(releaseDir, lockDir);
    } catch { /* newer lock exists */ }
    if (handleMatches && (!inoOk || !tokenOk)) heldLocks.delete(key);
    return false;
  }

  rmSync(releaseDir, { recursive: true, force: true });
  if (handle && (handleMatches || handle.ino === st.ino)) heldLocks.delete(key);
  return true;
}

/** Refresh heartbeat timestamp on an owned fleet lock using @adlc/core's heartbeat primitive. */
export function heartbeatLock(dir, expected, options = {}) {
  const parsed = parseExpectedOwner(expected);
  if (!parsed) return false;
  const resolvedToken = parsed.hasExplicit ? parsed.token : heldLocks.get(resolve(dir))?.token;
  if (!resolvedToken) return false;
  if (parsed.ownerFilter) {
    const current = readOwnerIn(lockDirPath(dir));
    if (!current || current.token !== resolvedToken || !ownerMatchesFilter(current, parsed.ownerFilter)) {
      return false;
    }
  }
  return coreHeartbeat(lockDirPath(dir), resolvedToken, options);
}

/** Force-remove a lock (the guarded `fleet unlock [--force]` operator path). */
export function forceUnlock(dir) {
  const owner = readLockOwner(dir);
  heldLocks.delete(resolve(dir));
  rmSync(lockDirPath(dir), { recursive: true, force: true });
  return owner;
}
