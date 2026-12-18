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

test('F05 Iter 2 (A8a, A8b, A8c, A3c, A7b): staleMs validation, pre-rename ino, dangling symlink owner, ENOTDIR retry, and custom thenable release', async (t) => {
  const root = tmp(t, 'f05-iter2-lock-');
  const lockPath = join(root, LOCK_DIRECTORY);

  // 1. A8a: Invalid staleMs values fail fast with INVALID_LOCK_OPTIONS without touching disk or stealing locks
  for (const badStaleMs of [NaN, -1, Infinity, -Infinity, '500', null]) {
    assert.throws(
      () => acquireTicketLock(root, { retries: 0, staleMs: badStaleMs }),
      (err) => err.code === 'INVALID_LOCK_OPTIONS',
      `staleMs=${String(badStaleMs)} must throw INVALID_LOCK_OPTIONS`,
    );
  }
  assert.equal(existsSync(lockPath), false);

  // 2. A8c: Pre-rename stageDir inode capture prevents adopting a foreign directory's inode on post-rename swap
  const movedAside = join(root, '.original-moved-aside');
  let capturedStageIno = null;
  let swappedForeignLock = null;
  const acquired = acquireTicketLock(root, {
    retries: 0,
    command: 'original',
    renameLock: (from, to) => {
      capturedStageIno = lstatSync(from).ino;
      renameSync(from, to);
      // Move the original directory aside instead of deleting it so ext4 cannot
      // immediately reuse capturedStageIno for the foreign replacement lock.
      renameSync(to, movedAside);
      swappedForeignLock = acquireTicketLock(root, { retries: 0, command: 'foreign-incumbent' });
    },
  });
  assert.equal(acquired.ino, capturedStageIno, 'acquireTicketLock must record its own stageDir inode, not the foreign replacement');
  assert.notEqual(acquired.ino, swappedForeignLock.ino);
  const relOrig = releaseTicketLock(acquired);
  assert.equal(relOrig.released, false);
  assert.equal(relOrig.reason, 'not-ours');
  assert.equal(readTicketLock(root)?.token, swappedForeignLock.token);
  assert.deepEqual(releaseTicketLock(swappedForeignLock), { released: true });
  rmSync(movedAside, { recursive: true, force: true });

  // 3. A8b: Aged ownerless dir with dangling symlink owner.json planted before quarantine rename must NOT be deleted
  mkdirSync(lockPath, { recursive: true });
  const oldTime = new Date(Date.now() - 120_000);
  utimesSync(lockPath, oldTime, oldTime);
  let plantedDangling = false;
  assert.throws(
    () => acquireTicketLock(root, {
      retries: 0,
      staleMs: 5_000,
      renameLock: (from, to) => {
        if (!plantedDangling && to.includes('.stale-')) {
          plantedDangling = true;
          symlinkSync(join(root, 'nonexistent-target.json'), join(from, 'owner.json'));
        }
        renameSync(from, to);
      },
    }),
    (err) => err.code === 'LOCK_TIMEOUT',
  );
  assert.equal(plantedDangling, true);
  assert.equal(lstatSync(join(lockPath, 'owner.json')).isSymbolicLink(), true, 'directory with dangling symlink owner.json must be restored, not deleted');
  rmSync(lockPath, { recursive: true, force: true });

  // 4. A3c: ENOTDIR from renameLock normalizes to EEXIST -> LOCK_TIMEOUT on all platforms;
  // on POSIX also verify real-FS dir-over-file rename raises ENOTDIR, and on win32 verify
  // real-FS concurrent non-empty directory contention normalizes to LOCK_TIMEOUT.
  assert.throws(
    () => acquireTicketLock(root, {
      retries: 0,
      renameLock: () => {
        const err = new Error('ENOTDIR: not a directory');
        err.code = 'ENOTDIR';
        throw err;
      },
    }),
    (err) => err.code === 'LOCK_TIMEOUT',
  );
  if (process.platform === 'win32') {
    assert.throws(
      () => acquireTicketLock(root, {
        retries: 0,
        renameLock: (from, to) => {
          mkdirSync(to, { recursive: true });
          writeFileSync(join(to, 'owner.json'), '{}');
          renameSync(from, to);
        },
      }),
      (err) => err.code === 'LOCK_TIMEOUT',
    );
    rmSync(lockPath, { recursive: true, force: true });
  } else {
    assert.throws(
      () => acquireTicketLock(root, {
        retries: 0,
        renameLock: (from, to) => {
          writeFileSync(to, 'planted-file');
          renameSync(from, to);
        },
      }),
      (err) => err.code === 'LOCK_TIMEOUT',
    );
    rmSync(lockPath, { force: true });
  }

  // 5. A7b: withTicketLock releases lock on custom non-Promise thenables (lacking .finally) & forwards release options
  let customRenameCalls = 0;
  const thenableVal = await withTicketLock(root, () => ({
    then(onFulfilled) {
      queueMicrotask(() => onFulfilled('thenable-ok'));
    },
  }), {
    retries: 0,
    renameLock: (from, to) => {
      customRenameCalls += 1;
      renameSync(from, to);
    },
  });
  assert.equal(thenableVal, 'thenable-ok');
  assert.equal(existsSync(lockPath), false, 'custom thenable must not leak lock');
  assert.equal(customRenameCalls, 2, 'withTicketLock must forward renameLock to releaseTicketLock');

  await assert.rejects(
    () => withTicketLock(root, () => ({
      then(_onFulfilled, onRejected) {
        queueMicrotask(() => onRejected(new Error('thenable-boom')));
      },
    }), { retries: 0 }),
    /thenable-boom/,
  );
  assert.equal(existsSync(lockPath), false, 'rejected custom thenable must not leak lock');
});

test('F05: releaseTicketLock rejects forged metadata.token, forged top token, null tokens, and stripped tokens', (t) => {
  const root = tmp(t, 'f05-forged-token-');
  const lock = acquireTicketLock(root, { retries: 0, command: 'holder' });
  const fakeUuid = '00000000-0000-0000-0000-000000000000';

  // Forged metadata.token while top-level token matches
  const forgedMeta = releaseTicketLock({
    ...lock,
    metadata: { ...lock.metadata, token: fakeUuid },
  });
  assert.equal(forgedMeta.released, false);
  assert.equal(forgedMeta.reason, 'not-ours');
  assert.equal(existsSync(lock.path), true);

  // Forged top-level token while metadata.token matches
  const forgedTop = releaseTicketLock({
    ...lock,
    token: fakeUuid,
  });
  assert.equal(forgedTop.released, false);
  assert.equal(forgedTop.reason, 'not-ours');
  assert.equal(existsSync(lock.path), true);

  // Null tokens must fail closed
  const nullTop = releaseTicketLock({ ...lock, token: null });
  assert.equal(nullTop.released, false);
  assert.equal(nullTop.reason, 'not-ours');
  const nullMeta = releaseTicketLock({ ...lock, metadata: { ...lock.metadata, token: null } });
  assert.equal(nullMeta.released, false);
  assert.equal(nullMeta.reason, 'not-ours');

  // Stripped tokens must fail closed when owner.json carries a token
  const { token: _dropTop, ...withoutTop } = lock;
  const { token: _dropMeta, ...metaWithoutToken } = lock.metadata;
  const stripped = releaseTicketLock({ ...withoutTop, metadata: metaWithoutToken });
  assert.equal(stripped.released, false);
  assert.equal(stripped.reason, 'not-ours');
  assert.equal(existsSync(lock.path), true);

  // Real owner handle still releases cleanly
  assert.deepEqual(releaseTicketLock(lock), { released: true });
  assert.equal(existsSync(lock.path), false);
});

test('F05: releaseTicketLock accepts owner handle carrying only top-level token or only metadata.token', (t) => {
  const root = tmp(t, 'f05-single-token-location-');

  // Top-level token only (metadata omits token)
  const topLock = acquireTicketLock(root, { retries: 0, command: 'top-token-only' });
  const { token: _dropMetaToken, ...metaWithoutToken } = topLock.metadata;
  assert.deepEqual(
    releaseTicketLock({
      path: topLock.path,
      ino: topLock.ino,
      token: topLock.token,
      metadata: metaWithoutToken,
    }),
    { released: true },
  );
  assert.equal(existsSync(topLock.path), false);

  // Metadata token only (handle omits top-level token)
  const metaLock = acquireTicketLock(root, { retries: 0, command: 'meta-token-only' });
  assert.deepEqual(
    releaseTicketLock({
      path: metaLock.path,
      ino: metaLock.ino,
      metadata: { ...metaLock.metadata },
    }),
    { released: true },
  );
  assert.equal(existsSync(metaLock.path), false);
});
