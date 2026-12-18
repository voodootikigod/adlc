// apply-lock-ownership.test.mjs — liveness and ownership of the apply lock.
//
// LIVENESS: signal 0 to a process owned by another user throws EPERM, and that
// process is alive. Reading EPERM as "dead" recovers a live lock and puts two
// writers in one transaction.
//
// OWNERSHIP: a release removes the lock only while it is still this run's lock.
// A recoverer that loses the claim race hands the lock back; if a third run
// took the path in that window, an unconditional release by the original
// holder would delete the third run's live lock.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireApplyLock, pidAlive, STALE_LOCK_MS } from '../lib/io.mjs';

// ---- liveness --------------------------------------------------------------

test('pidAlive: a process we may not signal (EPERM) is alive', () => {
  const kill = () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
  assert.equal(pidAlive(1, kill), true);
});

test('pidAlive: a process that does not exist (ESRCH) is dead', () => {
  const kill = () => { throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); };
  assert.equal(pidAlive(4242, kill), false);
});

test('pidAlive: a process we can signal is alive, and signal 0 is what is sent', () => {
  const seen = [];
  assert.equal(pidAlive(7, (pid, sig) => { seen.push([pid, sig]); return true; }), true);
  assert.deepEqual(seen, [[7, 0]]);
});

test('the default liveness probe treats another user\'s live process as a holder', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-own-pid1-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  mkdirSync(lockPath);
  writeFileSync(
    join(lockPath, 'owner.json'),
    JSON.stringify({ pid: 1, hostname: hostname(), token: 'init-tok', createdAt: Date.now() - STALE_LOCK_MS - 5000 }),
  );
  assert.throws(
    () => acquireApplyLock(lockPath),
    (err) => err.isOpError === true && /another apply run holds the lock/.test(err.message),
  );
  assert.equal(JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8')).pid, 1, 'the live holder\'s lock is untouched');
});

// ---- ownership -------------------------------------------------------------

test('a release removes this run\'s own lock', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-own-rel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  const release = acquireApplyLock(lockPath);
  assert.equal(JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8')).pid, process.pid);
  release();
  assert.equal(existsSync(lockPath), false);
});

test('a release does not remove a lock another run now holds', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-own-other-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  const release = acquireApplyLock(lockPath);
  // Replace lockPath with a different run's lock (different inode and token).
  rmSync(lockPath, { recursive: true, force: true });
  mkdirSync(lockPath);
  writeFileSync(
    join(lockPath, 'owner.json'),
    JSON.stringify({ pid: 444, hostname: hostname(), token: 'other-run-token', createdAt: Date.now() }),
  );
  release();
  assert.equal(JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8')).token, 'other-run-token');
});

test('stale lock with mismatched pidStartTime (PID reuse) is recovered cleanly', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-own-reuse-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  mkdirSync(lockPath);
  writeFileSync(
    join(lockPath, 'owner.json'),
    JSON.stringify({
      pid: process.pid,
      pidStartTime: '111111111',
      hostname: hostname(),
      token: 'old-reused-pid-tok',
      createdAt: Date.now() - STALE_LOCK_MS - 5000,
    }),
  );
  const release = acquireApplyLock(lockPath, {
    isPidAlive: () => true,
    procStartTime: () => '999999999',
  });
  const owner = JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8'));
  assert.notEqual(owner.token, 'old-reused-pid-tok');
  release();
  assert.equal(existsSync(lockPath), false);
});

test('remote-host expired lock is recovered while fresh remote-host lock is respected', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-own-remote-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  mkdirSync(lockPath);
  writeFileSync(
    join(lockPath, 'owner.json'),
    JSON.stringify({
      pid: 999,
      hostname: 'other-host.example',
      token: 'remote-fresh',
      createdAt: Date.now(),
    }),
  );
  assert.throws(() => acquireApplyLock(lockPath), (err) => err.isOpError === true && err.code === 'EEXIST');

  writeFileSync(
    join(lockPath, 'owner.json'),
    JSON.stringify({
      pid: 999,
      hostname: 'other-host.example',
      token: 'remote-stale',
      createdAt: Date.now() - STALE_LOCK_MS - 5000,
    }),
  );
  const release = acquireApplyLock(lockPath);
  assert.notEqual(JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8')).token, 'remote-stale');
  release();
  assert.equal(existsSync(lockPath), false);
});
