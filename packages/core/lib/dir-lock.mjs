// Advisory directory locking with atomic staging-dir rename, heartbeat,
// and TOCTOU-safe stale-lock quarantine + verification before removal.

import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFileAtomic as ticketsWriteFileAtomic } from '@adlc/tickets/lib/durability.mjs';
import { pidAlive, procStartTimeOf, thisHost } from './proc.mjs';

function sleepSync(ms) {
  if (Number.isFinite(ms) && ms > 0) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  }
}

/**
 * Refresh the heartbeat timestamp of a held directory lock if the token still matches.
 *
 * @param {string} lockDir
 * @param {string} token
 * @param {{ now?: () => number }} [options]
 * @returns {boolean} true if updated, false if the lock is no longer owned by `token`
 */
export function heartbeat(lockDir, token, options = {}) {
  const now = options.now ?? Date.now;
  const ownerPath = join(lockDir, 'owner.json');
  try {
    const ownerStat = lstatSync(ownerPath);
    if (ownerStat.isSymbolicLink() || !ownerStat.isFile()) return false;
    const current = JSON.parse(readFileSync(ownerPath, 'utf8'));
    if (!current || current.token !== token) return false;
    const ts = now();
    const updated = { ...current, createdAt: ts, heartbeatAt: ts };
    ticketsWriteFileAtomic(ownerPath, JSON.stringify(updated), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

function matchesQuarantinedLock(staleDir, judged) {
  let movedStat;
  try {
    movedStat = lstatSync(staleDir);
  } catch {
    return false;
  }
  if (!movedStat.isDirectory() || movedStat.ino !== judged.ino) return false;

  const movedOwnerPath = join(staleDir, 'owner.json');
  if (judged.kind === 'empty') {
    try {
      lstatSync(movedOwnerPath);
      return false; // owner.json appeared before rename — concurrent acquisition won
    } catch (err) {
      return err?.code === 'ENOENT';
    }
  }

  let movedOwnerStat;
  try {
    movedOwnerStat = lstatSync(movedOwnerPath);
  } catch {
    return false;
  }
  if (movedOwnerStat.isSymbolicLink() || !movedOwnerStat.isFile()) return false;

  let movedOwner;
  try {
    movedOwner = JSON.parse(readFileSync(movedOwnerPath, 'utf8'));
  } catch {
    return false;
  }
  if (!movedOwner || typeof movedOwner !== 'object') return false;
  return (
    movedOwner.token === judged.token &&
    movedOwner.pid === judged.pid &&
    movedOwner.createdAt === judged.createdAt &&
    movedOwner.heartbeatAt === judged.heartbeatAt
  );
}

function restoreQuarantinedLock(staleDir, lockDir) {
  try {
    lstatSync(lockDir);
    return; // A newer lock already occupies lockDir — never overwrite it.
  } catch (err) {
    if (err?.code !== 'ENOENT') return;
  }
  try {
    renameSync(staleDir, lockDir);
  } catch {}
}

/**
 * Acquire an advisory directory lock using atomic staging-dir rename, with
 * optional bounded retry and stale-lock recovery. A live same-host owner is
 * never evicted on age alone, and a quarantined lock is re-verified against the
 * judged inode and owner metadata before deletion.
 */
export function acquireDirLock(lockDir, options = {}) {
  const now = options.now ?? Date.now;
  const isPidAlive = options.isPidAlive ?? pidAlive;
  const procStartTime = options.procStartTime ?? procStartTimeOf;
  const currentHost = options.host ?? thisHost();
  const retries = Number.isInteger(options.retries) && options.retries > 0 ? options.retries : 0;
  const delayMs = typeof options.delayMs === 'number' && Number.isFinite(options.delayMs) && options.delayMs >= 0
    ? options.delayMs
    : 10;

  const tryAcquire = () => {
    const owner = {
      pid: process.pid,
      pidStartTime: procStartTime(process.pid),
      hostname: currentHost,
      token: randomUUID(),
      createdAt: now(),
    };
    const stageDir = `${lockDir}.stage-${process.pid}-${randomUUID()}`;
    mkdirSync(stageDir, { mode: 0o700 });
    try {
      writeFileSync(join(stageDir, 'owner.json'), JSON.stringify(owner), { encoding: 'utf8', mode: 0o600 });
      // POSIX rename(2) overwrites an empty destination directory; reject any
      // pre-existing lockDir (even empty) with EEXIST so stale checks run cleanly.
      let alreadyExists = false;
      try {
        lstatSync(lockDir);
        alreadyExists = true;
      } catch (statErr) {
        if (statErr.code !== 'ENOENT') throw statErr;
      }
      if (alreadyExists) {
        const existErr = new Error(`EEXIST: file already exists, mkdir '${lockDir}'`);
        existErr.code = 'EEXIST';
        throw existErr;
      }
      renameSync(stageDir, lockDir);
    } catch (err) {
      try {
        rmSync(stageDir, { recursive: true, force: true });
      } catch {}
      if (err.code === 'ENOTEMPTY' || err.code === 'EPERM') {
        const existErr = new Error(`EEXIST: file already exists, mkdir '${lockDir}'`);
        existErr.code = 'EEXIST';
        throw existErr;
      }
      throw err;
    }

    const ownerPath = join(lockDir, 'owner.json');
    const { ino } = lstatSync(lockDir);
    const release = () => {
      try {
        if (lstatSync(lockDir).ino !== ino) return;
        const current = JSON.parse(readFileSync(ownerPath, 'utf8'));
        if (current && current.token === owner.token) {
          try { unlinkSync(ownerPath); } catch {}
          try { rmdirSync(lockDir); } catch {}
        }
      } catch {}
    };
    release.token = owner.token;
    release.heartbeat = () => heartbeat(lockDir, owner.token, { now });
    return release;
  };

  const checkStaleAndRecover = () => {
    if (typeof options.staleMs !== 'number' || !Number.isFinite(options.staleMs)) return false;

    let dirStat;
    try {
      dirStat = lstatSync(lockDir);
    } catch {
      return false;
    }
    if (!dirStat.isDirectory()) return false;

    const ownerPath = join(lockDir, 'owner.json');
    let judged = null;

    let ownerStat = null;
    try {
      ownerStat = lstatSync(ownerPath);
    } catch (statErr) {
      if (statErr?.code !== 'ENOENT') return false;
      if (now() - dirStat.mtimeMs > options.staleMs) {
        judged = { kind: 'empty', ino: dirStat.ino };
      } else {
        return false;
      }
    }

    if (ownerStat !== null) {
      // Refuse dangling or live symlinks and non-regular owner.json entries.
      if (ownerStat.isSymbolicLink() || !ownerStat.isFile()) return false;
      let owner;
      try {
        owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
      } catch {
        return false;
      }
      if (!owner || typeof owner !== 'object') return false;

      const timestamp = typeof owner.heartbeatAt === 'number' ? owner.heartbeatAt : owner.createdAt;
      const ageExceeded = typeof timestamp === 'number' && now() - timestamp > options.staleMs;
      if (!ageExceeded) return false;

      let stale = false;
      const sameHost = !owner.hostname || owner.hostname === currentHost;
      if (sameHost && typeof owner.pid === 'number') {
        if (!isPidAlive(owner.pid)) {
          stale = true;
        } else if (owner.pidStartTime != null) {
          const liveStart = procStartTime(owner.pid);
          if (liveStart != null && String(liveStart) !== String(owner.pidStartTime)) {
            stale = true;
          }
        }
      } else if (!sameHost) {
        stale = true;
      }
      if (!stale) return false;

      judged = {
        kind: 'owner',
        ino: dirStat.ino,
        token: owner.token,
        pid: owner.pid,
        createdAt: owner.createdAt,
        heartbeatAt: owner.heartbeatAt,
      };
    }

    if (!judged) return false;

    const staleDir = `${lockDir}.stale-${process.pid}-${randomUUID()}`;
    try {
      renameSync(lockDir, staleDir);
    } catch {
      return false;
    }

    if (!matchesQuarantinedLock(staleDir, judged)) {
      restoreQuarantinedLock(staleDir, lockDir);
      return false;
    }

    try {
      rmSync(staleDir, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  };

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return tryAcquire();
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (checkStaleAndRecover()) {
        try {
          return tryAcquire();
        } catch (retryErr) {
          if (retryErr.code !== 'EEXIST' || attempt >= retries) throw retryErr;
        }
      } else if (attempt >= retries) {
        throw err;
      }
      sleepSync(delayMs);
    }
  }
}

/**
 * Execute `fn` while holding an advisory directory lock, guaranteeing release
 * on synchronous completion/throw and async Promise or custom thenable settlement.
 */
export function withDirLock(lockDir, fn, options = {}) {
  const release = acquireDirLock(lockDir, options);
  try {
    const result = fn({ release, heartbeat: release.heartbeat });
    if (result !== null && (typeof result === 'object' || typeof result === 'function') && typeof result.then === 'function') {
      return Promise.resolve(result).finally(() => release());
    }
    release();
    return result;
  } catch (err) {
    release();
    throw err;
  }
}
