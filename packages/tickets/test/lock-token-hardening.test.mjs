import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import {
  LOCK_DIRECTORY,
  acquireTicketLock,
  readTicketLock,
  releaseTicketLock,
  withTicketLock,
} from '../index.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

test('F05: acquireTicketLock writes UUID token + inode atomically with zero staging leftovers', (t) => {
  const root = tmp(t, 'f05-lock-token-');
  const fixedNow = () => 1_700_000_000_000;

  const lock1 = acquireTicketLock(root, { retries: 0, command: 'cmd-1', now: fixedNow });
  assert.match(lock1.token, UUID_RE);
  assert.equal(lock1.metadata.token, lock1.token);
  assert.equal(typeof lock1.ino, 'number');
  assert.equal(lock1.ino, lstatSync(lock1.path).ino);
  assert.equal(readTicketLock(root)?.token, lock1.token);

  // Zero .stage-* leftovers in .adlc/
  const adlcEntries = readdirSync(join(root, '.adlc'));
  assert.equal(adlcEntries.some((n) => n.includes('.stage-')), false);

  // Contention also leaves zero .stage-* leftovers
  assert.throws(
    () => acquireTicketLock(root, { retries: 2, delayMs: 0, command: 'contender', now: fixedNow }),
    (err) => err.code === 'LOCK_TIMEOUT',
  );
  assert.equal(readdirSync(join(root, '.adlc')).some((n) => n.includes('.stage-')), false);

  assert.deepEqual(releaseTicketLock(lock1), { released: true });

  // Second acquisition in same PID and identical millisecond gets a distinct UUID token
  const lock2 = acquireTicketLock(root, { retries: 0, command: 'cmd-2', now: fixedNow });
  assert.notEqual(lock2.token, lock1.token);
  assert.deepEqual(releaseTicketLock(lock2), { released: true });
});

test('F05: releaseTicketLock refuses foreign token or mismatched inode even with identical pid/startedAt/hostname', (t) => {
  const root = tmp(t, 'f05-lock-foreign-');
  const fixedNow = () => 1_700_000_000_000;

  // 1. Foreign token with identical pid, startedAt, hostname
  const staleHandle = acquireTicketLock(root, { retries: 0, command: 'holder-a', now: fixedNow });
  assert.deepEqual(releaseTicketLock(staleHandle), { released: true });
  const liveWinner = acquireTicketLock(root, { retries: 0, command: 'holder-b', now: fixedNow });
  assert.equal(staleHandle.metadata.pid, liveWinner.metadata.pid);
  assert.equal(staleHandle.metadata.startedAt, liveWinner.metadata.startedAt);
  assert.equal(staleHandle.metadata.hostname, liveWinner.metadata.hostname);
  assert.notEqual(staleHandle.token, liveWinner.token);

  // Even with forged matching ino, mismatched token MUST refuse
  const badTokenOutcome = releaseTicketLock({ ...staleHandle, ino: liveWinner.ino });
  assert.equal(badTokenOutcome.released, false);
  assert.equal(badTokenOutcome.reason, 'not-ours');
  assert.ok(existsSync(liveWinner.path), 'foreign lock must remain intact');

  // 2. Mismatched inode with identical token MUST refuse
  const badInoOutcome = releaseTicketLock({ ...liveWinner, ino: liveWinner.ino + 999_999 });
  assert.equal(badInoOutcome.released, false);
  assert.equal(badInoOutcome.reason, 'not-ours');
  assert.ok(existsSync(liveWinner.path), 'mismatched-inode lock must remain intact');

  assert.deepEqual(releaseTicketLock(liveWinner), { released: true });
});

test('F05: releaseTicketLock restores concurrent winner on release-time TOCTOU race', (t) => {
  const root = tmp(t, 'f05-lock-release-race-');
  const original = acquireTicketLock(root, { retries: 0, command: 'original' });
  let winner = null;

  const outcome = releaseTicketLock(original, {
    renameLock: (from, to) => {
      // Simulate lock being replaced by a concurrent winner in the window before renameSync
      rmSync(from, { recursive: true, force: true });
      winner = acquireTicketLock(root, { retries: 0, command: 'winner' });
      renameSync(from, to);
    },
  });

  assert.equal(outcome.released, false);
  assert.equal(outcome.reason, 'not-ours');
  assert.ok(existsSync(winner.path), 'winner lock must be restored to lock.path');
  assert.equal(readTicketLock(root)?.token, winner.token);
  assert.deepEqual(releaseTicketLock(winner), { released: true });
});

test('F05: stale quarantine reclaim verifies inode+token and restores concurrent winner on race', (t) => {
  const root = tmp(t, 'f05-lock-stale-race-');
  const lockDir = join(root, LOCK_DIRECTORY);
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(
    join(lockDir, 'owner.json'),
    JSON.stringify({
      version: 1,
      pid: 999_991,
      hostname: hostname(),
      startedAt: new Date(1_000).toISOString(),
      command: 'dead-holder',
      transactionId: null,
      token: 'stale-token-1111',
    }),
  );

  let concurrentWinner = null;
  let swapped = false;
  assert.throws(
    () => acquireTicketLock(root, {
      retries: 0,
      staleMs: 500,
      now: () => 999_999,
      isPidAlive: () => false,
      renameLock: (from, to) => {
        if (!swapped && to.includes('.stale-')) {
          swapped = true;
          // Another process reclaimed the stale lock and acquired a fresh live lock before our rename!
          rmSync(from, { recursive: true, force: true });
          concurrentWinner = acquireTicketLock(root, { retries: 0, command: 'live-winner', now: () => 999_999 });
        }
        renameSync(from, to);
      },
    }),
    (err) => err.code === 'LOCK_TIMEOUT',
  );

  assert.ok(concurrentWinner, 'race simulation must have run');
  assert.ok(existsSync(concurrentWinner.path), 'live winner lock must be restored, not deleted');
  assert.equal(readTicketLock(root)?.token, concurrentWinner.token);
  assert.deepEqual(releaseTicketLock(concurrentWinner), { released: true });
});

test('F05: stale recovery succeeds with retries: 0 on dead, reused, remote, and aged ownerless locks; refuses corrupt or young ownerless', (t) => {
  const root = tmp(t, 'f05-lock-retries0-');
  const lockDir = join(root, LOCK_DIRECTORY);

  // 1. Dead same-host lock with retries: 0
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({
    version: 1, pid: 888_881, hostname: hostname(), startedAt: new Date(1_000).toISOString(), command: 'dead', transactionId: null, token: 'tok-dead',
  }));
  const l1 = acquireTicketLock(root, { retries: 0, staleMs: 500, now: () => 999_999, isPidAlive: () => false });
  assert.equal(l1.metadata.pid, process.pid);
  assert.deepEqual(releaseTicketLock(l1), { released: true });

  // 2. Remote-host stale lock with retries: 0
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({
    version: 1, pid: 123, hostname: 'other-host.invalid', startedAt: new Date(1_000).toISOString(), command: 'remote', transactionId: null, token: 'tok-remote',
  }));
  const l2 = acquireTicketLock(root, { retries: 0, staleMs: 500, now: () => 999_999 });
  assert.deepEqual(releaseTicketLock(l2), { released: true });

  // 3. Young ownerless directory -> NOT reclaimed (fails with LOCK_TIMEOUT)
  mkdirSync(lockDir, { recursive: true });
  assert.throws(
    () => acquireTicketLock(root, { retries: 0, staleMs: 60_000 }),
    (err) => err.code === 'LOCK_TIMEOUT',
  );

  // 4. Aged ownerless directory -> reclaimed in retries: 0
  const oldTime = new Date(Date.now() - 120_000);
  utimesSync(lockDir, oldTime, oldTime);
  const l3 = acquireTicketLock(root, { retries: 0, staleMs: 5_000 });
  assert.deepEqual(releaseTicketLock(l3), { released: true });

  // 5. Malformed owner.json -> never reclaimed (fail-closed)
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, 'owner.json'), '{not-json');
  utimesSync(lockDir, oldTime, oldTime);
  assert.throws(
    () => acquireTicketLock(root, { retries: 0, staleMs: 5_000 }),
    (err) => err.code === 'LOCK_TIMEOUT',
  );
  rmSync(lockDir, { recursive: true, force: true });
});

test('F05: symlinked lock directory and symlinked owner.json are never followed or deleted', (t) => {
  const root = tmp(t, 'f05-lock-symlink-');
  const outside = tmp(t, 'f05-lock-outside-');
  writeFileSync(join(outside, 'sentinel.txt'), 'do-not-delete');
  writeFileSync(join(outside, 'owner.json'), JSON.stringify({
    version: 1, pid: process.pid, hostname: hostname(), startedAt: new Date(1_000).toISOString(), command: 'decoy', transactionId: null, token: 'decoy-tok',
  }));

  mkdirSync(join(root, '.adlc'), { recursive: true });
  const lockDir = join(root, LOCK_DIRECTORY);
  symlinkSync(outside, lockDir);

  assert.equal(readTicketLock(root), null, 'readTicketLock must ignore symlinked lock dir');
  assert.throws(
    () => acquireTicketLock(root, { retries: 0, staleMs: 1, now: () => 999_999, isPidAlive: () => false }),
    (err) => err.code === 'LOCK_TIMEOUT',
  );
  const rel = releaseTicketLock({
    path: lockDir,
    token: 'decoy-tok',
    metadata: { pid: process.pid, hostname: hostname(), startedAt: new Date(1_000).toISOString(), token: 'decoy-tok' },
  });
  assert.equal(rel.released, false);
  assert.equal(rel.reason, 'not-ours');
  assert.ok(existsSync(join(outside, 'sentinel.txt')), 'outside target must be untouched');

  // Symlinked owner.json inside real lock directory
  rmSync(lockDir, { force: true });
  mkdirSync(lockDir, { recursive: true });
  symlinkSync(join(outside, 'owner.json'), join(lockDir, 'owner.json'));
  assert.equal(readTicketLock(root), null, 'readTicketLock must ignore symlinked owner.json');
  rmSync(lockDir, { recursive: true, force: true });
});

test('F05: withTicketLock releases on sync return, sync throw, async resolve, and async reject', async (t) => {
  const root = tmp(t, 'f05-with-lock-');
  const lockPath = join(root, LOCK_DIRECTORY);

  const syncVal = withTicketLock(root, (lock) => {
    assert.ok(existsSync(lockPath));
    assert.match(lock.token, UUID_RE);
    return 42;
  }, { retries: 0 });
  assert.equal(syncVal, 42);
  assert.equal(existsSync(lockPath), false);

  assert.throws(
    () => withTicketLock(root, () => { throw new Error('sync boom'); }, { retries: 0 }),
    /sync boom/,
  );
  assert.equal(existsSync(lockPath), false);

  const asyncVal = await withTicketLock(root, async (lock) => {
    assert.ok(existsSync(lockPath));
    await Promise.resolve();
    return lock.token;
  }, { retries: 0 });
  assert.match(asyncVal, UUID_RE);
  assert.equal(existsSync(lockPath), false);

  await assert.rejects(
    () => withTicketLock(root, async () => {
      await Promise.resolve();
      throw new Error('async boom');
    }, { retries: 0 }),
    /async boom/,
  );
  assert.equal(existsSync(lockPath), false);
});
