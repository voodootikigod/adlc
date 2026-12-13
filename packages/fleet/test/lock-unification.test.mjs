// F16 regression tests: unified owner-token locking in fleet/lib/lock.mjs
// and ticket-prune/store.mjs (no unconditional rmSync, symlink refusal, aged empty-dir recovery).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import {
  acquireLock as acquireFleetLock,
  releaseLock as releaseFleetLock,
  readLockOwner,
  isLockLive,
  heartbeatLock,
  LOCK_DIR,
} from '../lib/lock.mjs';
import {
  acquireLock as acquirePruneLock,
  releaseLock as releasePruneLock,
} from '../lib/ticket-prune/store.mjs';
import { acquireTicketLock, releaseTicketLock } from '@adlc/tickets/lib/lock.mjs';

const HOST = 'host-lock-test';
const DEAD = { host: HOST, pidAlive: () => false, procStartTimeOf: () => null };

test('fleet lock releaseLock verifies owner token & inode and refuses to delete another holder lock', (t) => {
  const dir = tmp(t, 'fleet-lock-token-');
  const first = acquireFleetLock(dir, { pid: 1001, host: HOST, procStartTime: 's1' }, DEAD);
  assert.equal(first.acquired, true);
  assert.ok(typeof first.token === 'string' && first.token.length > 0);
  assert.equal(readLockOwner(dir).token, first.token);

  // Wrong token cannot release
  assert.equal(releaseFleetLock(dir, 'wrong-token'), false);
  assert.equal(existsSync(join(dir, LOCK_DIR)), true);

  // Heartbeat refreshes owner timestamp
  assert.equal(heartbeatLock(dir, first.token), true);

  // Simulate stale reclaim by a second owner (first holder paused and wakes up later)
  const second = acquireFleetLock(dir, { pid: 2002, host: HOST, procStartTime: 's2' }, DEAD);
  assert.equal(second.acquired, true);
  assert.notEqual(second.token, first.token);

  // First holder's release callback MUST NOT delete second holder's lock!
  assert.equal(first.release(), false);
  assert.equal(existsSync(join(dir, LOCK_DIR)), true);
  assert.equal(readLockOwner(dir).token, second.token);

  // Second holder releases cleanly
  assert.equal(second.release(), true);
  assert.equal(existsSync(join(dir, LOCK_DIR)), false);
});

test('fleet lock handles aged vs fresh empty lock dir, symlinked owner, and @adlc/core schema', (t) => {
  const dir = tmp(t, 'fleet-lock-edge-');
  const lockDir = join(dir, LOCK_DIR);

  // Fresh empty dir is preserved (refused)
  mkdirSync(lockDir);
  const freshRes = acquireFleetLock(dir, { pid: 1001, host: HOST, procStartTime: 's1' }, DEAD);
  assert.equal(freshRes.acquired, false);
  assert.equal(freshRes.refused, true);

  // Aged empty dir (> 5s) is reclaimed cleanly
  const past = new Date(Date.now() - 20_000);
  utimesSync(lockDir, past, past);
  const agedRes = acquireFleetLock(dir, { pid: 1001, host: HOST, procStartTime: 's1' }, DEAD);
  assert.equal(agedRes.acquired, true);
  agedRes.release();

  // Symlinked owner.json is refused fail-closed without deleting target
  const secretFile = join(dir, 'secret.json');
  writeFileSync(secretFile, JSON.stringify({ pid: 99999, host: HOST }));
  mkdirSync(lockDir);
  symlinkSync(secretFile, join(lockDir, 'owner.json'));
  assert.equal(readLockOwner(dir), null);
  const symRes = acquireFleetLock(dir, { pid: 1001, host: HOST, procStartTime: 's1' }, DEAD);
  assert.equal(symRes.acquired, false);
  assert.equal(existsSync(secretFile), true);

  // isLockLive understands @adlc/core dir-lock fields (hostname, pidStartTime)
  assert.equal(
    isLockLive(
      { pid: 42, hostname: HOST, pidStartTime: 'boot-42' },
      { host: HOST, pidAlive: (p) => p === 42, procStartTimeOf: () => 'boot-42' },
    ),
    true,
  );
  assert.equal(
    isLockLive(
      { pid: 42, hostname: HOST, pidStartTime: 'boot-42' },
      { host: HOST, pidAlive: (p) => p === 42, procStartTimeOf: () => 'boot-reused' },
    ),
    false,
  );
});

test('ticket-prune/store releaseLock never removes a live lock owned by another handle', (t) => {
  const dir = tmp(t, 'prune-lock-owner-');
  mkdirSync(join(dir, '.adlc'), { recursive: true });

  // Another writer acquires .adlc/tickets.lock directly
  const foreign = acquireTicketLock(dir, { command: 'foreign-writer', retries: 0 });
  try {
    // Calling ticket-prune's releaseLock without owning the lock MUST refuse and leave foreign lock intact!
    assert.equal(releasePruneLock(dir), false);
    assert.equal(existsSync(join(dir, '.adlc', 'tickets.lock')), true);
  } finally {
    releaseTicketLock(foreign);
  }

  // Own acquire -> release works cleanly
  assert.equal(acquirePruneLock(dir, { retries: 0 }), true);
  assert.equal(existsSync(join(dir, '.adlc', 'tickets.lock')), true);
  assert.equal(releasePruneLock(dir), true);
  assert.equal(existsSync(join(dir, '.adlc', 'tickets.lock')), false);
});
