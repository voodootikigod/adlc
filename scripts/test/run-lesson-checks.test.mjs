import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import {
  discoverLessonChecks,
  parseCliArgs,
  runLessonChecks,
} from '../run-lesson-checks.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = join(ROOT, 'scripts/run-lesson-checks.mjs');

test('parseCliArgs handles --root, --json, --timeout-ms, --help, and rejects invalid args', () => {
  assert.deepEqual(parseCliArgs([]).opts, { root: null, json: false, timeoutMs: 30_000, help: false });
  assert.equal(parseCliArgs(['--help']).opts.help, true);
  assert.deepEqual(parseCliArgs(['--root', '/x', '--json', '--timeout-ms', '5000']).opts, {
    root: '/x',
    json: true,
    timeoutMs: 5000,
    help: false,
  });
  assert.equal(parseCliArgs(['--root=/y', '--timeout-ms=1234']).opts.timeoutMs, 1234);
  assert.equal(parseCliArgs(['--root']).ok, false);
  assert.equal(parseCliArgs(['--timeout-ms', '0']).ok, false);
  assert.equal(parseCliArgs(['--timeout-ms=-5']).ok, false);
  assert.equal(parseCliArgs(['--timeout-ms', '500abc']).ok, false);
  assert.equal(parseCliArgs(['--timeout-ms=500abc']).ok, false);
  assert.equal(parseCliArgs(['--bogus']).ok, false);
});

test('missing .adlc/lessons/ or non-check files exit 0 with 0 checked', (t) => {
  const emptyRepo = tmp(t, 'adlc-lessons-empty-');
  const resMissing = runLessonChecks({ root: emptyRepo });
  assert.equal(resMissing.ok, true);
  assert.equal(resMissing.exitCode, 0);
  assert.equal(resMissing.checked, 0);

  mkdirSync(join(emptyRepo, '.adlc', 'lessons'), { recursive: true });
  writeFileSync(join(emptyRepo, '.adlc', 'lessons', 'interrogation-template.md'), '# template\n');
  writeFileSync(join(emptyRepo, '.adlc', 'lessons', 'helper.mjs'), 'export const x = 1;\n');
  const resNoChecks = runLessonChecks({ root: emptyRepo });
  assert.equal(resNoChecks.ok, true);
  assert.equal(resNoChecks.exitCode, 0);
  assert.equal(resNoChecks.checked, 0);
});

test('runs multiple check-*.mjs scripts in deterministic ASCII order and continues past violations to report all results', (t) => {
  const repo = tmp(t, 'adlc-lessons-run-');
  const lessons = join(repo, '.adlc', 'lessons');
  mkdirSync(lessons, { recursive: true });
  writeFileSync(join(lessons, 'check-z-pass.mjs'), 'console.log("z ok"); process.exit(0);\n');
  writeFileSync(join(lessons, 'check-a-pass.mjs'), 'console.log("a ok"); process.exit(0);\n');

  const okRes = runLessonChecks({ root: repo });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.exitCode, 0);
  assert.deepEqual(okRes.results.map((r) => r.name), ['check-a-pass.mjs', 'check-z-pass.mjs']);

  // Add a failing check (exit 2) between a and z: must exit 2 AND still run check-z-pass.mjs.
  writeFileSync(join(lessons, 'check-m-fail.mjs'), 'console.error("violation found"); process.exit(2);\n');
  const failRes = runLessonChecks({ root: repo });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.exitCode, 2);
  assert.equal(failRes.checked, 3);
  assert.equal(failRes.passed, 2);
  assert.equal(failRes.failed, 1);
  assert.deepEqual(failRes.results.map((r) => [r.name, r.passed, r.status]), [
    ['check-a-pass.mjs', true, 0],
    ['check-m-fail.mjs', false, 2],
    ['check-z-pass.mjs', true, 0],
  ]);
});

test('fails closed (exitCode 1, never 0) on signal-killed check or spawn error', (t) => {
  const repo = tmp(t, 'adlc-lessons-signal-');
  const lessons = join(repo, '.adlc', 'lessons');
  mkdirSync(lessons, { recursive: true });
  writeFileSync(join(lessons, 'check-one.mjs'), 'process.exit(0);\n');

  let seenOpts = null;
  const sigRes = runLessonChecks({
    root: repo,
    spawnImpl: (_bin, _args, opts) => {
      seenOpts = opts;
      return { status: null, signal: 'SIGKILL', stdout: '', stderr: '' };
    },
  });
  assert.equal(seenOpts.timeout, 30_000);
  assert.equal(seenOpts.maxBuffer, 16 * 1024 * 1024);
  assert.equal(sigRes.ok, false);
  assert.equal(sigRes.exitCode, 1);
  assert.equal(sigRes.results[0].passed, false);

  const errRes = runLessonChecks({
    root: repo,
    spawnImpl: () => ({ error: new Error('ENOENT'), status: null, stdout: '', stderr: '' }),
  });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.exitCode, 1);
});

test('refuses symlinked check scripts fail-closed', (t) => {
  const repo = tmp(t, 'adlc-lessons-symlink-');
  const lessons = join(repo, '.adlc', 'lessons');
  mkdirSync(lessons, { recursive: true });
  const outside = join(repo, 'outside.mjs');
  writeFileSync(outside, 'process.exit(0);\n');
  symlinkSync(outside, join(lessons, 'check-evil.mjs'));

  const disc = discoverLessonChecks(lessons);
  assert.equal(disc.ok, false);
  assert.match(disc.error, /symlinked/);

  const res = runLessonChecks({ root: repo });
  assert.equal(res.ok, false);
  assert.equal(res.exitCode, 1);
});

test('scrubs ADLC secret env vars hermetically while preserving PATH and setting cwd to root', (t) => {
  const repo = tmp(t, 'adlc-lessons-hermetic-');
  const lessons = join(repo, '.adlc', 'lessons');
  mkdirSync(lessons, { recursive: true });
  writeFileSync(
    join(lessons, 'check-env.mjs'),
    `import { realpathSync } from 'node:fs';
console.log(JSON.stringify({
  cwd: realpathSync(process.cwd()),
  hasPath: Boolean(process.env.PATH),
  manifest: process.env.ADLC_MANIFEST_KEY ?? null,
  priv: process.env.ADLC_MANIFEST_PRIVATE_KEY ?? null,
  admin: process.env.ADLC_ADMIN_KEY ?? null,
  signing: process.env.ADLC_SIGNING_KEY ?? null,
  custom: process.env.SAFE_VAR ?? null,
}));
`
  );

  const res = runLessonChecks({
    root: repo,
    env: {
      PATH: process.env.PATH,
      SAFE_VAR: 'kept',
      ADLC_MANIFEST_KEY: 'dummy-test-value-1',
      ADLC_MANIFEST_PRIVATE_KEY: 'dummy-test-value-2',
      ADLC_ADMIN_KEY: 'dummy-test-value-3',
      ADLC_SIGNING_KEY: 'dummy-test-value-4',
    },
  });
  assert.equal(res.exitCode, 0, res.results[0]?.stderr);
  const seen = JSON.parse(res.results[0].stdout.trim());
  assert.equal(seen.cwd, realpathSync(repo));
  assert.equal(seen.hasPath, true);
  assert.equal(seen.custom, 'kept');
  assert.equal(seen.manifest, null);
  assert.equal(seen.priv, null);
  assert.equal(seen.admin, null);
  assert.equal(seen.signing, null);
});

test('CLI supports --root, --json, and invocation from a directory containing spaces', (t) => {
  const work = tmp(t, 'adlc-lessons-cli-');
  const repo = join(work, 'repo');
  mkdirSync(join(repo, '.adlc', 'lessons'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'lessons', 'check-ok.mjs'), 'process.exit(0);\n');

  const spacedDir = join(work, 'dir with space');
  mkdirSync(spacedDir, { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(work, 'node_modules'), 'junction');
  const copy = join(spacedDir, 'run-lesson-checks.mjs');
  copyFileSync(SCRIPT, copy);

  const res = spawnSync(process.execPath, [copy, '--root', repo, '--json'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.checked, 1);
  assert.equal(parsed.passed, 1);

  const badTimeout = spawnSync(process.execPath, [SCRIPT, '--root', repo, '--timeout-ms', '500abc'], { encoding: 'utf8' });
  assert.equal(badTimeout.status, 1);
  assert.match(badTimeout.stderr, /invalid --timeout-ms/);
});

test('refuses symlinked .adlc parent directory and dangling .adlc/lessons symlink fail-closed (M5-I2-04)', (t) => {
  const work = tmp(t, 'adlc-lessons-escape-');
  const extAdlc = join(work, 'ext-adlc');
  const marker = join(work, 'pwned.txt');
  mkdirSync(join(extAdlc, 'lessons'), { recursive: true });
  writeFileSync(
    join(extAdlc, 'lessons', 'check-escape.mjs'),
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'ran'); process.exit(0);\n`
  );

  // 1. Symlinked .adlc -> external directory must fail closed without executing the external script.
  const repoParentLink = join(work, 'repo-parent-link');
  mkdirSync(repoParentLink, { recursive: true });
  symlinkSync(extAdlc, join(repoParentLink, '.adlc'), 'dir');
  const parentRes = runLessonChecks({ root: repoParentLink });
  assert.equal(parentRes.ok, false);
  assert.equal(parentRes.exitCode, 1);
  assert.match(parentRes.error, /symlinked|\.adlc/);
  assert.equal(existsSync(marker), false, 'external script must NEVER be executed');

  // Also verify discoverLessonChecks with expectedRoot catches parent escape directly.
  const directEscape = discoverLessonChecks(join(repoParentLink, '.adlc', 'lessons'), { expectedRoot: repoParentLink });
  assert.equal(directEscape.ok, false);
  assert.match(directEscape.error, /escapes repository root/);

  // 2. Dangling .adlc/lessons -> /nonexistent must fail closed (not treated as absent).
  const repoDangling = join(work, 'repo-dangling');
  mkdirSync(join(repoDangling, '.adlc'), { recursive: true });
  symlinkSync(join(work, 'does-not-exist-target'), join(repoDangling, '.adlc', 'lessons'), 'dir');
  const danglingDisc = discoverLessonChecks(join(repoDangling, '.adlc', 'lessons'));
  assert.equal(danglingDisc.ok, false);
  assert.match(danglingDisc.error, /not a regular directory/);

  const danglingRes = runLessonChecks({ root: repoDangling });
  assert.equal(danglingRes.ok, false);
  assert.equal(danglingRes.exitCode, 1);
});

