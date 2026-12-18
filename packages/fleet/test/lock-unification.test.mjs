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

test('fleet lock releaseLock/heartbeatLock accept owner/result objects, reject forged/invalid args, normalize empty token, and verify cross-process release', (t) => {
  // 1. Empty self.token is normalized to a generated non-empty UUID token
  const d0 = tmp(t, 'fleet-lock-empty-tok-');
  const a0 = acquireFleetLock(d0, { pid: 1000, host: HOST, runId: 'r0', token: '' }, DEAD);
  assert.equal(a0.acquired, true);
  assert.ok(typeof a0.token === 'string' && a0.token.length > 0);
  assert.equal(a0.owner.token, a0.token);
  assert.equal(releaseFleetLock(d0, a0), true); // acquire-result object form
  assert.equal(existsSync(join(d0, LOCK_DIR)), false);

  // 2. Owner-object release after heartbeatLock(dir, a1.owner) removes own lock
  const d1 = tmp(t, 'fleet-lock-owner-obj-');
  const a1 = acquireFleetLock(
    d1,
    { pid: 1001, host: HOST, runId: 'rA', startedAt: '2026-01-01T00:00:00Z', procStartTime: 'st-1', token: 'tok-A' },
    DEAD,
  );
  assert.equal(a1.acquired, true);
  assert.equal(heartbeatLock(d1, a1.owner), true);
  assert.equal(releaseFleetLock(d1, a1.owner), true);
  assert.equal(existsSync(join(d1, LOCK_DIR)), false);

  // 3. Re-acquire, test nested-only object, forged same-token metadata, and invalid args preserving heldLocks
  const a2 = acquireFleetLock(
    d1,
    { pid: 1002, host: HOST, runId: 'rA2', startedAt: '2026-01-01T00:00:01Z', procStartTime: 'st-2', token: 'tok-A2' },
    DEAD,
  );
  assert.equal(a2.acquired, true);

  // Forged same-token owner objects with mismatched metadata MUST fail closed on releaseLock & heartbeatLock
  for (const forged of [
    { ...a2.owner, pid: 9999 },
    { ...a2.owner, runId: 'r-forged' },
    { ...a2.owner, startedAt: '2099-01-01T00:00:00Z' },
    { ...a2.owner, host: 'other-host', hostname: 'other-host' },
    { ...a2.owner, procStartTime: 'st-other', pidStartTime: 'st-other' },
  ]) {
    assert.equal(heartbeatLock(d1, forged), false, `heartbeatLock must reject forged owner: ${JSON.stringify(forged)}`);
    assert.equal(releaseFleetLock(d1, forged), false, `releaseLock must reject forged owner: ${JSON.stringify(forged)}`);
    assert.equal(existsSync(join(d1, LOCK_DIR)), true);
  }

  // Explicit invalid / tokenless / dual-mismatch arguments MUST fail closed and NEVER clear heldLocks
  for (const bad of [
    '',
    null,
    123,
    ['tok-A2'],
    {},
    { pid: 1002 },
    { token: '' },
    { token: 123 },
    { owner: { token: '' } },
    { owner: { token: 123 } },
    { owner: [] },
    { token: 'tok-A2', owner: { token: 'tok-other' } },
  ]) {
    assert.equal(heartbeatLock(d1, bad), false, `heartbeatLock must reject invalid arg: ${JSON.stringify(bad)}`);
    assert.equal(releaseFleetLock(d1, bad), false, `releaseLock must reject invalid arg: ${JSON.stringify(bad)}`);
    assert.equal(existsSync(join(d1, LOCK_DIR)), true);
  }

  // Wrong-token explicit call also preserves heldLocks for the real holder
  assert.equal(releaseFleetLock(d1, 'wrong-token'), false);
  // Real 1-arg releaseLock(d1) STILL works because forged/invalid calls preserved heldLocks!
  assert.equal(releaseFleetLock(d1), true);
  assert.equal(existsSync(join(d1, LOCK_DIR)), false);

  // 4. Nested-only `{ owner: { token } }` form works cleanly
  const a3 = acquireFleetLock(d1, { pid: 1003, host: HOST, runId: 'rA3', token: 'tok-A3' }, DEAD);
  assert.equal(a3.acquired, true);
  assert.equal(heartbeatLock(d1, { owner: { token: 'tok-A3' } }), true);
  assert.equal(releaseFleetLock(d1, { owner: { token: 'tok-A3' } }), true);
  assert.equal(existsSync(join(d1, LOCK_DIR)), false);

  // 5. Overwriting owner.json with a new owner refuses stale releaseLock(dir, oldOwner) and allows cross-process releaseLock(dir, newOwner)
  const a4 = acquireFleetLock(d1, { pid: 1004, host: HOST, runId: 'rA4', token: 'tok-A4' }, DEAD);
  assert.equal(a4.acquired, true);
  const selfB = { pid: 2004, host: HOST, hostname: HOST, runId: 'rB', startedAt: '2026-01-01T00:00:10Z', token: 'tok-B' };
  writeFileSync(join(d1, LOCK_DIR, 'owner.json'), JSON.stringify(selfB, null, 2) + '\n');

  assert.equal(heartbeatLock(d1, a4.owner), false);
  assert.equal(releaseFleetLock(d1, a4.owner), false);
  assert.equal(existsSync(join(d1, LOCK_DIR)), true);
  assert.equal(readLockOwner(d1).runId, 'rB');

  // Cross-process release (no matching heldLocks handle) using selfB succeeds
  assert.equal(releaseFleetLock(d1, selfB), true);
  assert.equal(existsSync(join(d1, LOCK_DIR)), false);

  // 6. 1-character tokens are valid across acquire, string, owner-object, and nested forms;
  //    non-object `.owner` property does not shadow top-level owner metadata filter
  const a5 = acquireFleetLock(d1, { pid: 1005, host: HOST, runId: 'r5', token: 'x' }, DEAD);
  assert.equal(a5.acquired, true);
  assert.equal(a5.token, 'x');
  assert.equal(releaseFleetLock(d1, { token: 'x', runId: 'wrong', owner: 'not-an-object' }), false);
  assert.equal(heartbeatLock(d1, 'x'), true);
  assert.equal(heartbeatLock(d1, { token: 'x', owner: { token: 'x' } }), true);
  assert.equal(releaseFleetLock(d1, 'x'), true);
  assert.equal(existsSync(join(d1, LOCK_DIR)), false);

  // 7. Null-prototype plain objects are accepted (matching @adlc/core isPlainObject),
  //    while non-plain objects (Date, custom class instances) are rejected fail-closed.
  const a6 = acquireFleetLock(d1, { pid: 1006, host: HOST, runId: 'r6', token: 'tok-np' }, DEAD);
  assert.equal(a6.acquired, true);
  const nonPlain = Object.assign(new Date(), { token: 'tok-np' });
  assert.equal(heartbeatLock(d1, nonPlain), false);
  assert.equal(releaseFleetLock(d1, nonPlain), false);
  assert.equal(existsSync(join(d1, LOCK_DIR)), true);
  const nullProto = Object.assign(Object.create(null), { token: 'tok-np', runId: 'r6' });
  assert.equal(heartbeatLock(d1, nullProto), true);
  assert.equal(releaseFleetLock(d1, nullProto), true);
  assert.equal(existsSync(join(d1, LOCK_DIR)), false);
});

