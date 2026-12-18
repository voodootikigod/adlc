import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import { acquireDirLock, withDirLock } from '../lib/primitives.mjs';

test('acquireDirLock restores lockDir instead of deleting when a concurrent winner swaps lockDir before quarantine', (t) => {
  const dir = tmp(t, 'lock-race-winner-');
  const lockDir = join(dir, 'state.lock');
  mkdirSync(lockDir);
  writeFileSync(
    join(lockDir, 'owner.json'),
    JSON.stringify({ pid: 999999, token: 'stale-token', createdAt: 1000 }),
  );

  let swapped = false;
  assert.throws(
    () =>
      acquireDirLock(lockDir, {
        staleMs: 500,
        now: () => 5000,
        isPidAlive: () => {
          if (!swapped) {
            swapped = true;
            // Concurrent winner claims lockDir with a new inode and live owner
            const displaced = join(dir, 'displaced-stale');
            renameSync(lockDir, displaced);
            mkdirSync(lockDir);
            writeFileSync(
              join(lockDir, 'owner.json'),
              JSON.stringify({ pid: process.pid, token: 'winner-token', createdAt: 5000 }),
            );
          }
          return false;
        },
      }),
    (err) => err?.code === 'EEXIST',
  );

  assert.equal(existsSync(lockDir), true, 'winner lockDir must be restored');
  const surviving = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8'));
  assert.equal(surviving.token, 'winner-token');
});

test('acquireDirLock restores lockDir when heartbeat updates the same inode in flight', (t) => {
  const dir = tmp(t, 'lock-race-heartbeat-');
  const lockDir = join(dir, 'state.lock');
  mkdirSync(lockDir);
  const ownerPath = join(lockDir, 'owner.json');
  writeFileSync(
    ownerPath,
    JSON.stringify({ pid: 999998, token: 'same-token', createdAt: 1000, heartbeatAt: 1000 }),
  );

  let bumped = false;
  assert.throws(
    () =>
      acquireDirLock(lockDir, {
        staleMs: 500,
        now: () => 5000,
        isPidAlive: () => {
          if (!bumped) {
            bumped = true;
            writeFileSync(
              ownerPath,
              JSON.stringify({ pid: 999998, token: 'same-token', createdAt: 1000, heartbeatAt: 5000 }),
            );
          }
          return false;
        },
      }),
    (err) => err?.code === 'EEXIST',
  );

  assert.equal(existsSync(lockDir), true);
  const surviving = JSON.parse(readFileSync(ownerPath, 'utf8'));
  assert.equal(surviving.heartbeatAt, 5000);
});

test('acquireDirLock restores empty lockDir if owner.json appears before quarantine', (t) => {
  const dir = tmp(t, 'lock-race-empty-');
  const lockDir = join(dir, 'state.lock');
  mkdirSync(lockDir);

  let createdOwner = false;
  assert.throws(
    () =>
      acquireDirLock(lockDir, {
        staleMs: -1000,
        now: () => {
          if (!createdOwner) {
            createdOwner = true;
            writeFileSync(
              join(lockDir, 'owner.json'),
              JSON.stringify({ pid: process.pid, token: 'appeared-owner', createdAt: Date.now() }),
            );
          }
          return Date.now() + 10_000;
        },
      }),
    (err) => err?.code === 'EEXIST',
  );

  assert.equal(existsSync(lockDir), true);
  const surviving = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8'));
  assert.equal(surviving.token, 'appeared-owner');
});

test('acquireDirLock fails closed on dangling symlink owner.json and non-finite staleMs values', (t) => {
  const dir = tmp(t, 'lock-symlink-owner-');
  const lockDir = join(dir, 'state.lock');
  mkdirSync(lockDir);
  symlinkSync(join(dir, 'does-not-exist'), join(lockDir, 'owner.json'));

  assert.throws(
    () => acquireDirLock(lockDir, { staleMs: -1000 }),
    (err) => err?.code === 'EEXIST',
  );
  assert.equal(existsSync(lockDir), true, 'dangling symlink lockDir must not be evicted');

  const lockDir2 = join(dir, 'stale-edge.lock');
  mkdirSync(lockDir2);
  for (const staleMs of [NaN, null, Infinity, -Infinity, '1000']) {
    assert.throws(
      () => acquireDirLock(lockDir2, { staleMs }),
      (err) => err?.code === 'EEXIST',
      `staleMs=${String(staleMs)} must refuse recovery`,
    );
  }
  assert.equal(existsSync(lockDir2), true);
});

test('withDirLock supports Promises/A+ custom thenables without .finally on both resolve and reject', async (t) => {
  const dir = tmp(t, 'lock-thenable-');
  const lockDir = join(dir, 'thenable.lock');

  let resolveHolder = null;
  const resolvingThenable = {
    then(onFulfilled) {
      resolveHolder = () => onFulfilled('ok-value');
    },
  };

  const pending = withDirLock(lockDir, () => resolvingThenable);
  await Promise.resolve();
  assert.equal(existsSync(lockDir), true, 'lock must remain held while custom thenable is pending');
  resolveHolder();
  assert.equal(await pending, 'ok-value');
  assert.equal(existsSync(lockDir), false, 'lock must be released after custom thenable fulfills');

  let rejectHolder = null;
  const rejectingThenable = {
    then(_onFulfilled, onRejected) {
      rejectHolder = () => onRejected(new Error('thenable-boom'));
    },
  };

  const failing = withDirLock(lockDir, () => rejectingThenable);
  await Promise.resolve();
  assert.equal(existsSync(lockDir), true, 'lock must remain held before custom thenable rejects');
  rejectHolder();
  await assert.rejects(failing, /thenable-boom/);
  assert.equal(existsSync(lockDir), false, 'lock must be released after custom thenable rejects');
});

test('acquireDirLock rejects non-finite delayMs values without deadlocking on retry', (t) => {
  const dir = tmp(t, 'lock-delay-finite-');
  const lockDir = join(dir, 'held.lock');
  const release = acquireDirLock(lockDir);
  try {
    for (const delayMs of [Infinity, -Infinity, NaN, -5]) {
      const started = Date.now();
      assert.throws(
        () => acquireDirLock(lockDir, { retries: 1, delayMs }),
        (err) => err?.code === 'EEXIST',
      );
      assert.ok(Date.now() - started < 1000, `delayMs=${String(delayMs)} must not hang`);
    }
  } finally {
    release();
  }
});
