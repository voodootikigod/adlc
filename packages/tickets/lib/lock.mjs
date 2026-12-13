import {
  closeSync, constants as fsConstants, existsSync, lstatSync, mkdirSync,
  openSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { LOCK_DIRECTORY } from './constants.mjs';
import { conflict, invalid, operational } from './errors.mjs';

const sleep = (milliseconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);

function defaultPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function defaultProcStartTimeOf(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || process.platform !== 'linux') return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const closeParen = stat.lastIndexOf(')');
    if (closeParen < 0) return null;
    const fields = stat.slice(closeParen + 2).trim().split(/\s+/);
    return fields[19] ?? null;
  } catch {
    return null;
  }
}

function isStaleTicketLock(owner, { staleMs, now, isPidAlive, procStartTime, host }) {
  if (!owner || staleMs === undefined) return false;
  const startedAtMs = Date.parse(owner.startedAt);
  if (!Number.isFinite(startedAtMs) || now() - startedAtMs <= staleMs) return false;
  if (owner.hostname === host) {
    if (!isPidAlive(owner.pid)) return true;
    if (owner.pidStartTime != null) {
      const liveStart = procStartTime(owner.pid);
      if (liveStart != null && String(liveStart) !== String(owner.pidStartTime)) return true;
    }
    return false;
  }
  return true;
}

function ownerMatchesLock(owner, lock) {
  const hasTopToken = lock.token !== undefined;
  const hasMetaToken = lock.metadata?.token !== undefined;
  if (owner.token !== undefined || hasTopToken || hasMetaToken) {
    if (!hasTopToken && !hasMetaToken) return false;
    if (hasTopToken && owner.token !== lock.token) return false;
    if (hasMetaToken && owner.token !== lock.metadata.token) return false;
  }
  if (owner.pid !== lock.metadata?.pid || owner.startedAt !== lock.metadata?.startedAt) return false;
  if (lock.metadata?.hostname !== undefined && owner.hostname !== lock.metadata.hostname) return false;
  return true;
}

function sameStaleOwner(movedOwner, judgedOwner) {
  return movedOwner !== null
    && movedOwner.token === judgedOwner.token
    && movedOwner.pid === judgedOwner.pid
    && movedOwner.pidStartTime === judgedOwner.pidStartTime
    && movedOwner.startedAt === judgedOwner.startedAt
    && movedOwner.hostname === judgedOwner.hostname;
}

function tryReclaimStaleLock(path, { staleMs, now, isPidAlive, procStartTime, host, removeLock, renameLock }) {
  let st;
  try { st = lstatSync(path); } catch (err) { return err?.code === 'ENOENT'; }
  if (st.isSymbolicLink() || !st.isDirectory()) return false;
  const judgedIno = st.ino;
  const ownerPath = join(path, 'owner.json');
  let judgedOwner = null;
  let ownerStat = null;
  try { ownerStat = lstatSync(ownerPath); } catch (err) { if (err?.code !== 'ENOENT') return false; }
  if (ownerStat === null) {
    if (now() - st.mtimeMs <= staleMs) return false;
  } else {
    judgedOwner = readLockMetadata(ownerPath);
    if (!judgedOwner) return false;
    try { if (lstatSync(path).ino !== judgedIno) return false; } catch { return false; }
    if (!isStaleTicketLock(judgedOwner, { staleMs, now, isPidAlive, procStartTime, host })) return false;
  }

  const staleDir = `${path}.stale-${process.pid}-${randomUUID()}`;
  try { renameLock(path, staleDir); } catch { return false; }

  let sameLock = false;
  try {
    const movedStat = lstatSync(staleDir);
    if (judgedOwner === null) {
      let ownerMissing = false;
      try { lstatSync(join(staleDir, 'owner.json')); }
      catch (err) { ownerMissing = err?.code === 'ENOENT'; }
      sameLock = movedStat.ino === judgedIno && ownerMissing;
    } else {
      const movedOwner = readLockMetadata(join(staleDir, 'owner.json'));
      sameLock = movedStat.ino === judgedIno && sameStaleOwner(movedOwner, judgedOwner);
    }
  } catch { sameLock = false; }

  if (!sameLock) {
    try { renameSync(staleDir, path); } catch {}
    return false;
  }
  try { removeLock(staleDir, { recursive: true, force: true }); } catch {}
  return true;
}

/**
 * `writeOwner`, `removeLock`, `makeLockDirectory`, and `renameLock` are
 * fault-injection / race-testing seams defaulting to node:fs primitives.
 * Acquisition builds `owner.json` inside a unique staging directory and
 * publishes it atomically via `renameSync` (guarded by an explicit `lstatSync`
 * check so POSIX `rename(2)` never overwrites an empty existing lock directory).
 */
export function acquireTicketLock(root = '.', {
  retries = 50, delayMs = 20, command = process.argv.join(' '), transactionId = null,
  staleMs, now = Date.now, isPidAlive = defaultPidAlive, procStartTime = defaultProcStartTimeOf, host = hostname(),
  writeOwner = writeFileSync, removeLock = rmSync,
  makeLockDirectory = (dir) => mkdirSync(dir, { mode: 0o700 }),
  renameLock = renameSync,
} = {}) {
  const path = join(root, LOCK_DIRECTORY);
  if (!isLockMetadata({ version: 1, pid: process.pid, hostname: '', startedAt: '', command, transactionId })) {
    throw invalid('INVALID_LOCK_OPTIONS', 'acquireTicketLock requires a string command and a string-or-null transactionId; a lock written from other values could not be released by its own owner.');
  }
  if (staleMs !== undefined && (typeof staleMs !== 'number' || !Number.isFinite(staleMs) || staleMs < 0)) {
    throw invalid('INVALID_LOCK_OPTIONS', 'acquireTicketLock requires staleMs to be undefined or a finite number >= 0.');
  }
  mkdirSync(dirname(path), { recursive: true });

  const tryAcquireOnce = () => {
    const pidStartTime = procStartTime(process.pid);
    const token = randomUUID();
    const metadata = {
      version: 1,
      pid: process.pid,
      ...(pidStartTime != null ? { pidStartTime } : {}),
      hostname: host,
      startedAt: new Date(now()).toISOString(),
      command,
      transactionId,
      token,
    };
    const serialized = `${JSON.stringify(metadata, null, 2)}\n`;
    const stageDir = `${path}.stage-${process.pid}-${randomUUID()}`;
    let stageCreated = false;
    try {
      makeLockDirectory(stageDir);
      stageCreated = true;
      writeOwner(join(stageDir, 'owner.json'), serialized, { flag: 'wx', mode: 0o600 });
      let stageIno;
      try { stageIno = lstatSync(stageDir).ino; } catch { stageIno = undefined; }
      let existing = null;
      try {
        existing = lstatSync(path);
      } catch (statErr) {
        if (statErr?.code !== 'ENOENT') throw statErr;
      }
      if (existing !== null) {
        const existsErr = new Error(`EEXIST: lock directory already exists at ${path}`);
        existsErr.code = 'EEXIST';
        throw existsErr;
      }
      try {
        renameLock(stageDir, path);
      } catch (renameErr) {
        if (
          renameErr?.code === 'ENOTEMPTY'
          || renameErr?.code === 'EPERM'
          || renameErr?.code === 'EEXIST'
          || renameErr?.code === 'ENOTDIR'
          || (process.platform === 'win32' && renameErr?.code === 'EACCES' && existsSync(path))
        ) {
          const existsErr = new Error(renameErr.message);
          existsErr.code = 'EEXIST';
          throw existsErr;
        }
        throw renameErr;
      }
      stageCreated = false;
      const ino = stageIno !== undefined ? stageIno : lstatSync(path).ino;
      return { path, metadata, token, ino };
    } catch (error) {
      if (stageCreated) {
        try {
          removeLock(stageDir, { recursive: true, force: true });
        } catch (cleanupError) {
          if (error?.code !== 'EEXIST') {
            throw operational(
              'LOCK_STRANDED',
              `could not acquire the ticket lock (${error.message}), and could not remove the partial lock at ${stageDir} `
              + `(${cleanupError.message}). Remove that directory to unblock later ticket writers.`,
            );
          }
        }
      }
      throw error;
    }
  };

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return tryAcquireOnce();
    } catch (error) {
      if (error?.code === 'LOCK_STRANDED') throw error;
      if (error?.code !== 'EEXIST') {
        throw operational('LOCK_FAILED', `cannot acquire ticket lock: ${error.message}`);
      }
      if (staleMs !== undefined) {
        const reclaimed = tryReclaimStaleLock(path, {
          staleMs, now, isPidAlive, procStartTime, host, removeLock, renameLock,
        });
        if (reclaimed) {
          try {
            return tryAcquireOnce();
          } catch (retryErr) {
            if (retryErr?.code === 'LOCK_STRANDED') throw retryErr;
            if (retryErr?.code !== 'EEXIST') {
              throw operational('LOCK_FAILED', `cannot acquire ticket lock: ${retryErr.message}`);
            }
          }
        }
      }
      if (attempt < retries) sleep(delayMs);
    }
  }
  throw conflict('LOCK_TIMEOUT', `could not acquire ${LOCK_DIRECTORY}; another ticket writer is running`, readTicketLock(root));
}

/**
 * The single definition of a well-formed lock owner.
 * `token` and `pidStartTime` remain optional on read for legacy v1 fixtures,
 * while newly acquired locks always write a unique UUID `token`.
 */
function isLockMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.version !== 1) return false;
  if (!Number.isInteger(value.pid)) return false;
  if (typeof value.hostname !== 'string' || typeof value.startedAt !== 'string') return false;
  if (typeof value.command !== 'string') return false;
  if (value.transactionId !== null && typeof value.transactionId !== 'string') return false;
  if (value.token !== undefined && (typeof value.token !== 'string' || value.token.length === 0)) return false;
  if (value.pidStartTime !== undefined && value.pidStartTime !== null && typeof value.pidStartTime !== 'string') return false;
  return true;
}

/** Parse and validate an owner file without following symlinks. Never throws. */
function readLockMetadata(path) {
  try {
    const parentStat = lstatSync(dirname(path));
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) return null;
    const fileStat = lstatSync(path);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) return null;
  } catch {
    return null;
  }
  let fd;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(fd, 'utf8'));
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
  return isLockMetadata(parsed) ? parsed : null;
}

/** The lock owner's metadata, or null when unlocked, unreadable or malformed. */
export function readTicketLock(root = '.') {
  return readLockMetadata(join(root, LOCK_DIRECTORY, 'owner.json'));
}

/**
 * Release the lock, but only if we still own it (verified by inode, UUID token,
 * pid, startedAt, and hostname). Never throws.
 */
export function releaseTicketLock(lock, { removeLock = rmSync, renameLock = renameSync } = {}) {
  if (!lock?.path) return { released: false, reason: 'no-lock' };
  let st;
  try {
    st = lstatSync(lock.path);
  } catch (cause) {
    if (cause?.code === 'ENOENT') return { released: false, reason: 'no-lock' };
    return { released: false, reason: 'unverifiable', code: 'LOCK_STRANDED', path: lock.path, cause };
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    return { released: false, reason: 'not-ours', path: lock.path };
  }
  if (lock.ino !== undefined && st.ino !== lock.ino) {
    return { released: false, reason: 'not-ours', path: lock.path };
  }
  const owner = readLockMetadata(join(lock.path, 'owner.json'));
  if (!owner) return { released: false, reason: 'unverifiable', code: 'LOCK_STRANDED', path: lock.path };
  if (!ownerMatchesLock(owner, lock)) {
    return { released: false, reason: 'not-ours', path: lock.path };
  }

  if (removeLock !== rmSync) {
    try {
      removeLock(lock.path, { recursive: true, force: true });
      return { released: true };
    } catch (cause) {
      return { released: false, reason: 'remove-failed', code: 'LOCK_STRANDED', path: lock.path, cause };
    }
  }

  const releaseDir = `${lock.path}.release-${process.pid}-${randomUUID()}`;
  try {
    renameLock(lock.path, releaseDir);
  } catch (cause) {
    if (cause?.code === 'ENOENT') return { released: false, reason: 'no-lock' };
    return { released: false, reason: 'remove-failed', code: 'LOCK_STRANDED', path: lock.path, cause };
  }

  let stillOurs = false;
  try {
    const movedStat = lstatSync(releaseDir);
    const movedOwner = readLockMetadata(join(releaseDir, 'owner.json'));
    stillOurs = !movedStat.isSymbolicLink()
      && movedStat.isDirectory()
      && (lock.ino === undefined || movedStat.ino === lock.ino)
      && movedOwner !== null
      && ownerMatchesLock(movedOwner, lock);
  } catch {
    stillOurs = false;
  }

  if (!stillOurs) {
    try { renameSync(releaseDir, lock.path); } catch {}
    return { released: false, reason: 'not-ours', path: lock.path };
  }

  try {
    rmSync(releaseDir, { recursive: true, force: true });
    return { released: true };
  } catch (cause) {
    return { released: false, reason: 'remove-failed', code: 'LOCK_STRANDED', path: releaseDir, cause };
  }
}

/** Acquire the ticket lock, run `fn(lock)` (sync or async), and always release. */
export function withTicketLock(root, fn, options = {}) {
  const lock = acquireTicketLock(root, options);
  const releaseOpts = {
    ...(options?.removeLock ? { removeLock: options.removeLock } : {}),
    ...(options?.renameLock ? { renameLock: options.renameLock } : {}),
  };
  let settledAsync = false;
  try {
    const result = fn(lock);
    if (result && (typeof result === 'object' || typeof result === 'function') && typeof result.then === 'function') {
      const wrapped = Promise.resolve(result).finally(() => { releaseTicketLock(lock, releaseOpts); });
      settledAsync = true;
      return wrapped;
    }
    return result;
  } finally {
    if (!settledAsync) releaseTicketLock(lock, releaseOpts);
  }
}
