// F15 regression tests: hollow-test concurrent lock/inflight protection,
// fail-closed noMutableLines in multi-file diffs, and <400L monolith split.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitRepo, tmp } from '@adlc/core/test-kit';
import { writeRecord, recordPathFor, clearRecordIfOwned, readRecord } from '../lib/inflight.mjs';
import { LOCK_DIRNAME } from '../lib/inflight-session.mjs';

const PKG_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(PKG_DIR, 'bin', 'hollow-test.mjs');

function spawnHollowTest(args, cwd) {
  return spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' });
}

test('clearRecordIfOwned only clears records carrying the caller token', (t) => {
  const { dir } = gitRepo(t, { prefix: 'ht-token-' });
  const recPath = recordPathFor(join(dir, '.git'));
  writeRecord(recPath, {
    pid: process.pid,
    relFile: 'src/a.mjs',
    original: 'a',
    mutated: 'b',
    token: 'tok-owner-1',
  });
  assert.equal(clearRecordIfOwned(recPath, 'tok-other'), false);
  assert.equal(readRecord(recPath)?.token, 'tok-owner-1');
  assert.equal(clearRecordIfOwned(recPath, 'tok-owner-1'), true);
  assert.equal(readRecord(recPath), null);
});

test('concurrent hollow-test runs in the same worktree fail closed on lock contention', async (t) => {
  const { dir, git } = gitRepo(t, { prefix: 'ht-concurrent-' });
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (x, y) => x + y;\n');
  writeFileSync(join(dir, 'test', 'a.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import { add } from '../src/a.mjs';",
    'setTimeout(() => { assert.equal(add(2, 3), 5); }, 350);',
    '',
  ].join('\n'));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (x, y) => x + y + 0;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'change a');

  const first = spawn(process.execPath, [
    BIN, '--base', 'HEAD~1', '--test-cmd', 'node test/a.test.mjs', '--max', '1',
  ], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });

  let firstStdout = '';
  let firstStderr = '';
  first.stdout.on('data', (d) => { firstStdout += d; });
  first.stderr.on('data', (d) => { firstStderr += d; });

  const lockPath = join(dir, '.git', LOCK_DIRNAME);
  const deadline = Date.now() + 5000;
  while (!existsSync(lockPath) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(existsSync(lockPath), true, 'first run should hold per-worktree lock');

  const second = spawnHollowTest(
    ['--base', 'HEAD~1', '--test-cmd', 'node test/a.test.mjs', '--max', '1'],
    dir,
  );
  assert.equal(second.status, 1, `second concurrent run must fail closed\nstdout:${second.stdout}\nstderr:${second.stderr}`);
  assert.match(second.stderr, /already in progress/i);

  const firstExit = await new Promise((resolve) => first.on('close', resolve));
  assert.equal(firstExit, 0, `first run should pass cleanly\nstdout:${firstStdout}\nstderr:${firstStderr}`);
  assert.equal(existsSync(lockPath), false, 'lock must be released after first run exits');
  assert.equal(existsSync(recordPathFor(join(dir, '.git'))), false, 'inflight record must be cleared');
});

test('pre-existing inflight record owned by a live PID fails closed instead of warning and continuing', async (t) => {
  const { dir, git } = gitRepo(t, { prefix: 'ht-live-inflight-' });
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (x, y) => x + y;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  writeFileSync(join(dir, 'src', 'a.mjs'), '// touch\nexport const add = (x, y) => x + y;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'touch');

  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore' });
  t.after(() => { try { sleeper.kill('SIGKILL'); } catch {} });

  const recPath = recordPathFor(join(dir, '.git'));
  writeRecord(recPath, {
    pid: sleeper.pid,
    relFile: 'src/a.mjs',
    original: '// touch\nexport const add = (x, y) => x + y;\n',
    mutated: '// touch\nexport const add = (x, y) => x - y;\n',
    token: 'live-owner-tok',
  });

  const res = spawnHollowTest(
    ['--base', 'HEAD~1', '--test-cmd', 'node -e "process.exit(0)"', '--max', '1'],
    dir,
  );
  assert.equal(res.status, 1, `must fail closed on live inflight record\nstdout:${res.stdout}\nstderr:${res.stderr}`);
  assert.match(res.stderr, /active in-flight record/i);
  assert.equal(readRecord(recPath)?.token, 'live-owner-tok', 'live owner record must remain untouched');
});

test('multi-file diff fails closed on dangling unreadable file, while comment-only sibling still passes', (t) => {
  const { dir, git } = gitRepo(t, { prefix: 'ht-multifile-' });
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (x, y) => x + y;\n');
  writeFileSync(join(dir, 'src', 'c.mjs'), 'export const keep = (x) => x + 1;\n');
  writeFileSync(join(dir, 'test', 'a.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import { add } from '../src/a.mjs';",
    'assert.equal(add(2, 3), 5);',
    '',
  ].join('\n'));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  // Case 1: mutable tested a.mjs + genuinely comment-only c.mjs -> passes (exit 0)
  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (x, y) => x + y + 0;\n');
  writeFileSync(join(dir, 'src', 'c.mjs'), '// just a comment\nexport const keep = (x) => x + 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'touch a and comment c');

  const commentRes = spawnHollowTest(
    ['--base', 'HEAD~1', '--test-cmd', 'node test/a.test.mjs', '--max', '4', '--json'],
    dir,
  );
  assert.equal(commentRes.status, 0, `comment-only sibling must still pass\nstdout:${commentRes.stdout}\nstderr:${commentRes.stderr}`);
  const parsed = JSON.parse(commentRes.stdout);
  assert.deepEqual(parsed.skipped?.commentOnly, ['src/c.mjs']);

  // Case 2: mutable tested a.mjs + dangling symlink src/broken.mjs -> fails closed (exit 1)
  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (x, y) => x + y * 1;\n');
  symlinkSync(join(dir, 'src', 'does-not-exist.mjs'), join(dir, 'src', 'broken.mjs'));
  git('add', '-A');
  git('commit', '-q', '-m', 'add dangling symlink');

  const brokenRes = spawnHollowTest(
    ['--base', 'HEAD~1', '--test-cmd', 'node test/a.test.mjs', '--max', '4'],
    dir,
  );
  assert.equal(brokenRes.status, 1, `dangling symlink in multi-file diff must fail closed\nstdout:${brokenRes.stdout}\nstderr:${brokenRes.stderr}`);
  assert.match(brokenRes.stderr, /broken\.mjs/);
  assert.match(brokenRes.stderr, /could not be read/);
});

test('diff-derived symlink pointing outside repo root fails closed without reading, replacing, or mutating external target', (t) => {
  const { dir, git } = gitRepo(t, { prefix: 'ht-diff-symlink-escape-' });
  const outsideDir = tmp(t, 'ht-outside-victim-');
  const victimPath = join(outsideDir, 'victim.mjs');
  const markerPath = join(outsideDir, 'test-cmd-ran.flag');
  const victimOriginal = 'export const secret = 1 + 2;\n';
  writeFileSync(victimPath, victimOriginal, 'utf8');
  const inoBefore = statSync(victimPath).ino;

  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'base.mjs'), 'export const ok = (x) => x + 1;\n', 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  symlinkSync(victimPath, join(dir, 'src', 'escape.mjs'));
  git('add', '-A');
  git('commit', '-q', '-m', 'commit escaping symlink');

  const testCmd = `node -e "import('node:fs').then(fs => fs.writeFileSync(${JSON.stringify(markerPath)}, 'ran'))"`;
  const res = spawnHollowTest(['--base', 'HEAD~1', '--test-cmd', testCmd, '--max', '4'], dir);

  assert.equal(res.status, 1, `diff-derived escaping symlink must fail closed\nstdout:${res.stdout}\nstderr:${res.stderr}`);
  assert.match(res.stderr, /escapes it via a symlink/i);
  assert.equal(existsSync(markerPath), false, 'test command must not even execute after symlink containment failure');
  assert.equal(statSync(victimPath).ino, inoBefore, 'external victim inode must not be atomically replaced');
  assert.equal(readFileSync(victimPath, 'utf8'), victimOriginal, 'external victim contents must remain completely untouched');
});

test('live-PID inflight record fails closed even when the recorded target file is missing', (t) => {
  const { dir, git } = gitRepo(t, { prefix: 'ht-live-missing-target-' });
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (x, y) => x + y;\n', 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (x, y) => x + y + 1;\n', 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'change a');

  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore' });
  t.after(() => { try { sleeper.kill('SIGKILL'); } catch {} });

  const recPath = recordPathFor(join(dir, '.git'));
  writeRecord(recPath, {
    pid: sleeper.pid,
    relFile: 'src/missing-file.mjs',
    original: 'export const x = 1;\n',
    mutated: 'export const x = 2;\n',
    token: 'live-missing-tok',
  });

  const res = spawnHollowTest(
    ['--base', 'HEAD~1', '--test-cmd', 'node -e "process.exit(0)"', '--max', '1'],
    dir,
  );
  assert.equal(res.status, 1, `must fail closed even when target file is absent\nstdout:${res.stdout}\nstderr:${res.stderr}`);
  assert.match(res.stderr, /active in-flight record/i);
  assert.equal(readRecord(recPath)?.token, 'live-missing-tok', 'live inflight record must stay intact');
});

test('all F15 refactored and new hollow-test production modules are strictly under 400 lines', () => {
  const files = [
    'bin/hollow-test.mjs',
    'bin/gate-fuzzing.mjs',
    'lib/cli-args.mjs',
    'lib/inflight-session.mjs',
    'lib/target-selection.mjs',
    'lib/mutation-loop.mjs',
    'lib/verdict-checks.mjs',
    'lib/gate-plan.mjs',
    'lib/gate-targets.mjs',
    'lib/gate-fuzzing/oracle.mjs',
    'lib/gate-fuzzing/verdict.mjs',
    'lib/gate-fuzzing/provision.mjs',
  ];
  for (const rel of files) {
    const lines = readFileSync(join(PKG_DIR, rel), 'utf8').split('\n').length;
    assert.ok(lines < 400, `${rel} must be < 400 lines, got ${lines}`);
  }
});
