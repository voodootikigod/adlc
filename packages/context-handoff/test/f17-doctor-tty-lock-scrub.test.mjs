// F17 regression tests for context-handoff: doctor empty sentinel unlink,
// supervise-runtime TTY vs non-TTY detached behavior, lock PID-reuse & quarantine-rename,
// and secret-scrub / supervise CHILD_SECRET_ENV_VARS unification onto @adlc/core.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import { doctorClear, ORPHAN_MIN_AGE_MS } from '../lib/doctor.mjs';
import { ensureDenyMarker, loadDenyRecords } from '../lib/deny-marker.mjs';
import { nodeSpawner } from '../lib/supervise-runtime.mjs';
import { acquireSessionLock, isLockOwnerAlive, releaseSessionLock, unlockSession } from '../lib/lock.mjs';
import { lockPath } from '../lib/paths.mjs';
import { HOOK_SECRET_ENV_VARS, scrubHookSecrets } from '../lib/secret-scrub.mjs';
import { CHILD_SECRET_ENV_VARS, superviseChildEnv } from '../lib/supervise.mjs';
import { HOOK_SECRET_ENV_VARS as CORE_HOOK_SECRET_ENV_VARS } from '@adlc/core';

test('doctorClear unlinks .adlc/.deny-store when last orphan is cleared and never creates it on clean repo', (t) => {
  const cleanRoot = tmp(t, 'handoff-doc-clean-');
  const key = 'd'.repeat(64);
  const cleanRes = doctorClear(cleanRoot, { key, dir: join(cleanRoot, '.adlc') });
  assert.equal(cleanRes.ok, true);
  assert.deepEqual(cleanRes.cleared, []);
  assert.equal(existsSync(join(cleanRoot, '.adlc', '.deny-store')), false, 'clean repo must not gain .deny-store');

  const orphanRoot = tmp(t, 'handoff-doc-orphan-');
  ensureDenyMarker(
    orphanRoot,
    { sessionId: 'orphan-only', host: 'pi' },
    { now: () => new Date(Date.now() - 2 * ORPHAN_MIN_AGE_MS).toISOString() },
  );
  assert.equal(existsSync(join(orphanRoot, '.adlc', '.deny-store')), true);
  const clearRes = doctorClear(orphanRoot, { key, dir: join(orphanRoot, '.adlc') });
  assert.equal(clearRes.ok, true);
  assert.deepEqual(clearRes.cleared, ['orphan-only']);
  assert.equal(existsSync(join(orphanRoot, '.adlc', '.deny-store')), false, 'empty .deny-store must be unlinked');
  assert.equal(loadDenyRecords(orphanRoot).records.length, 0);
});

test('nodeSpawner omits detached under interactive TTY and retains detached in non-TTY contexts', () => {
  const calls = [];
  const makeFakeChild = () => {
    const c = new EventEmitter();
    c.pid = 999999;
    c.killedSignals = [];
    c.kill = (sig) => { c.killedSignals.push(sig); return true; };
    return c;
  };
  const fakeSpawn = (cmd, args, opts) => {
    const child = makeFakeChild();
    calls.push({ cmd, args, opts, child });
    return child;
  };

  // Interactive TTY -> NOT detached (stays in foreground terminal pgrp)
  const ttySpawn = nodeSpawner({ command: 'claude', cwd: '/repo', env: {}, spawnFn: fakeSpawn, isTty: true });
  const hTty = ttySpawn({ sessionId: 's-tty', prompt: null });
  assert.equal(calls[0].opts.detached, undefined, 'TTY spawn must not pass detached:true');
  assert.equal(hTty.kill('SIGINT'), true);
  assert.deepEqual(calls[0].child.killedSignals, ['SIGINT']);

  // Non-TTY (CI/headless/pipe) -> detached: true on POSIX
  const nonTtySpawn = nodeSpawner({ command: 'claude', cwd: '/repo', env: {}, spawnFn: fakeSpawn, isTty: false });
  nonTtySpawn({ sessionId: 's-bg', prompt: null });
  if (process.platform !== 'win32') {
    assert.equal(calls[1].opts.detached, true, 'non-TTY POSIX spawn must preserve detached:true');
  }
});

test('session lock records pid_start_time, reclaims PID reuse, rejects symlinks, and blocks racer unlink', async (t) => {
  const root = tmp(t, 'handoff-lock-f17-');

  // 1. PID reuse: alive() returns true, but procStartTime differs -> reclaimed!
  const first = acquireSessionLock(
    root,
    's-reuse',
    { host: 'h1', pid: 4242, pidStartTime: 'start-old' },
    { alive: () => true, procStartTime: () => 'start-old' },
  );
  assert.equal(first.ok, true);
  assert.equal(first.lock.pid_start_time, 'start-old');

  // Same start time -> live -> refused
  const blocked = acquireSessionLock(
    root,
    's-reuse',
    { host: 'h1', pid: 5000, pidStartTime: 'start-5000' },
    { alive: () => true, procStartTime: () => 'start-old' },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.exitCode, 2);

  // Different start time -> PID reused -> reclaimed!
  const reclaimed = acquireSessionLock(
    root,
    's-reuse',
    { host: 'h1', pid: 5000, pidStartTime: 'start-5000' },
    { alive: () => true, procStartTime: () => 'start-reused-new' },
  );
  assert.equal(reclaimed.ok, true);
  assert.equal(reclaimed.lock.pid, 5000);
  assert.equal(reclaimed.lock.pid_start_time, 'start-5000');

  // unlockSession also allows PID reuse reclaim
  const unlocked = unlockSession(
    root,
    {
      sessionId: 's-reuse',
      pid: 5000,
      startedAt: reclaimed.lock.started_at,
      host: 'h1',
      nonce: reclaimed.lock.nonce,
      write: true,
    },
    { alive: () => true, procStartTime: () => 'different-boot', localHost: 'h1' },
  );
  assert.equal(unlocked.ok, true);
  assert.equal(existsSync(lockPath(root, 's-reuse')), false);

  // 2. Symlink lock file is refused fail-closed without deleting target
  const targetFile = join(root, 'important.json');
  writeFileSync(targetFile, '{"keep":true}\n');
  mkdirSync(join(root, '.adlc', 'handoffs'), { recursive: true });
  symlinkSync(targetFile, lockPath(root, 's-sym'));
  const symRes = acquireSessionLock(root, 's-sym', { host: 'h1' }, { alive: () => false });
  assert.equal(symRes.ok, false);
  assert.equal(symRes.exitCode, 2);
  assert.equal(existsSync(targetFile), true);

  // 3. Wrong nonce release cannot delete winner's lock
  const win = acquireSessionLock(root, 's-race', { host: 'h1', pid: 10 }, { alive: () => true });
  assert.equal(releaseSessionLock(root, 's-race', 'stale-nonce'), false);
  assert.equal(existsSync(lockPath(root, 's-race')), true);
  assert.equal(releaseSessionLock(root, 's-race', win.lock.nonce), true);
  assert.equal(existsSync(lockPath(root, 's-race')), false);

  // 4. Simulated reclaim race: winner replaces dead lock before contender B renames it ->
  //    contender B detects mismatch, restores winner atomically via linkSync, and fails closed.
  const fsMod = await import('node:fs');
  const racePath = lockPath(root, 's-toctou');
  const deadLock = {
    schema: 1,
    session_id: 's-toctou',
    pid: 1111,
    pid_start_time: 'old',
    started_at: '2026-01-01T00:00:00.000Z',
    host: 'h1',
    nonce: 'deadbeef00000001',
  };
  const winnerLock = {
    schema: 1,
    session_id: 's-toctou',
    pid: 2222,
    pid_start_time: 'live',
    started_at: '2026-01-01T00:01:00.000Z',
    host: 'h1',
    nonce: 'cafebabe00000002',
  };
  fsMod.mkdirSync(join(root, '.adlc', 'handoffs'), { recursive: true });
  fsMod.writeFileSync(racePath, `${JSON.stringify(deadLock, null, 2)}\n`, 'utf8');

  let linkCalls = 0;
  let injectedRace = false;
  const racingFs = {
    mkdirSync: fsMod.mkdirSync,
    writeFileSync: fsMod.writeFileSync,
    existsSync: fsMod.existsSync,
    readFileSync: fsMod.readFileSync,
    unlinkSync: fsMod.unlinkSync,
    lstatSync: fsMod.lstatSync,
    linkSync: (src, dst) => { linkCalls++; return fsMod.linkSync(src, dst); },
    renameSync: (src, dst) => {
      if (!injectedRace && src === racePath) {
        injectedRace = true;
        // Winner A atomically replaces dead lock right before Loser B's rename executes
        fsMod.unlinkSync(racePath);
        fsMod.writeFileSync(racePath, `${JSON.stringify(winnerLock, null, 2)}\n`, 'utf8');
      }
      return fsMod.renameSync(src, dst);
    },
  };
  const loser = acquireSessionLock(
    root,
    's-toctou',
    { host: 'h1', pid: 3333, pidStartTime: 'loser' },
    { fs: racingFs, alive: () => false },
  );
  assert.equal(loser.ok, false);
  assert.equal(loser.exitCode, 2);
  assert.equal(linkCalls, 1, 'restore must use atomic linkSync');
  const surviving = JSON.parse(readFileSync(racePath, 'utf8'));
  assert.equal(surviving.nonce, winnerLock.nonce, 'winner lock must survive intact after race');
});

test('secret-scrub and superviseChildEnv share @adlc/core HOOK_SECRET_ENV_VARS including ADLC_MANIFEST_PRIVATE_KEY', () => {
  assert.deepEqual([...HOOK_SECRET_ENV_VARS], [...CORE_HOOK_SECRET_ENV_VARS]);
  assert.deepEqual([...CHILD_SECRET_ENV_VARS], [...CORE_HOOK_SECRET_ENV_VARS]);
  assert.ok(HOOK_SECRET_ENV_VARS.includes('ADLC_MANIFEST_PRIVATE_KEY'));
  assert.ok(HOOK_SECRET_ENV_VARS.includes('ADLC_SIGNING_KEY'));

  const env = {
    PATH: '/usr/bin',
    ADLC_MANIFEST_KEY: 'k1',
    ADLC_MANIFEST_PRIVATE_KEY: 'pem',
    ADLC_ADMIN_KEY: 'k2',
    ADLC_SIGNING_KEY: 'k3',
    CLAUDECODE: '1',
  };
  const childEnv = superviseChildEnv(env);
  for (const k of CORE_HOOK_SECRET_ENV_VARS) {
    assert.equal(Object.hasOwn(childEnv, k), false, `superviseChildEnv must strip ${k}`);
  }
  assert.equal(childEnv.PATH, '/usr/bin');

  const removed = scrubHookSecrets(env);
  assert.deepEqual(removed.sort(), [...CORE_HOOK_SECRET_ENV_VARS].sort());
  for (const k of CORE_HOOK_SECRET_ENV_VARS) {
    assert.equal(env[k], undefined);
  }
});

test('isLockOwnerAlive compares pid_start_time via String coercion consistently across string and numeric values', () => {
  assert.equal(
    isLockOwnerAlive({ pid: 42, pid_start_time: '1001' }, { alive: () => true, procStartTime: () => 1001 }),
    true,
  );
  assert.equal(
    isLockOwnerAlive({ pid: 42, pid_start_time: '1001' }, { alive: () => true, procStartTime: () => 2002 }),
    false,
  );
  assert.equal(
    isLockOwnerAlive({ pid: 42, pid_start_time: 1001 }, { alive: () => true, procStartTime: () => '2002' }),
    false,
  );
  assert.equal(
    isLockOwnerAlive({ pid: 42, pid_start_time: '1001' }, { alive: () => true, procStartTime: () => null }),
    true,
  );
});

test('nodeSpawner treats either stdin.isTTY or stdout.isTTY as interactive when isTty is omitted', () => {
  if (process.platform === 'win32') return;
  const origIn = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const origOut = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  const restore = (obj, prop, desc) => {
    if (desc) Object.defineProperty(obj, prop, desc);
    else delete obj[prop];
  };
  const runCase = (stdinTty, stdoutTty) => {
    Object.defineProperty(process.stdin, 'isTTY', { value: stdinTty, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: stdoutTty, configurable: true });
    const calls = [];
    const fakeSpawn = (cmd, args, opts) => {
      const c = new EventEmitter();
      c.pid = 999998;
      c.kill = () => true;
      calls.push({ cmd, args, opts });
      return c;
    };
    const sp = nodeSpawner({ command: 'claude', cwd: '/repo', env: {}, spawnFn: fakeSpawn });
    sp({ sessionId: 's-default-tty', prompt: null });
    return calls[0].opts.detached;
  };

  try {
    assert.equal(runCase(true, false), undefined, 'stdin.isTTY alone keeps process in foreground group');
    assert.equal(runCase(false, true), undefined, 'stdout.isTTY alone keeps process in foreground group');
    assert.equal(runCase(false, false), true, 'neither TTY detaches child on POSIX');
  } finally {
    restore(process.stdin, 'isTTY', origIn);
    restore(process.stdout, 'isTTY', origOut);
  }
});

