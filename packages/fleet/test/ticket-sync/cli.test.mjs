import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseFlags, syncFlow } from '../../bin/ticket-sync.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'ticket-sync.mjs');

test('parseFlags: dry-run is the default (write/force/allow-rail-narrowing/allow-unsigned all false)', () => {
  const f = parseFlags([]);
  assert.equal(f.write, false);
  assert.equal(f.force, false);
  assert.equal(f['allow-rail-narrowing'], false);
  assert.equal(f['allow-unsigned'], false);
  assert.equal(f.json, false);
  assert.equal(parseFlags(['--write']).write, true);
  assert.equal(parseFlags(['--force']).force, true);
  assert.equal(parseFlags(['--allow-rail-narrowing'])['allow-rail-narrowing'], true);
  assert.equal(parseFlags(['--allow-unsigned'])['allow-unsigned'], true);
});

// An operator meets the frozen-trust-root contract when a --write refuses, so the
// usage text has to name the flag that gets them past it and the exit codes they
// will see. A flag the CLI accepts but never documents may as well not exist.
test('usage documents every flag the CLI honours, and the exit-code legend', () => {
  const usage = execFileSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  for (const flag of ['--write', '--force', '--allow-rail-narrowing', '--allow-unsigned', '--json']) {
    assert.match(usage, new RegExp(flag.replace(/-/g, '\\-')), `usage must name ${flag}`);
  }
  // The subcommand list itself, not just the flags: it is the first thing the
  // usage line promises and the only place the four verbs are enumerated.
  assert.match(usage, /<pull\|push\|sync\|doctor>/);
  assert.match(usage, /Exit: 0 ok · 1 operational · 2 blocked\./);
  assert.match(usage, /ADLC_MANIFEST_KEY/, 'and the key the audited write needs');
});

test('syncFlow: a clean pull runs push and returns its exit code', async () => {
  let pushed = false;
  const r = await syncFlow(async () => ({ exitCode: 0, plan: [] }), async () => { pushed = true; return { exitCode: 0 }; });
  assert.equal(pushed, true, 'push runs after a clean pull');
  assert.equal(r.exitCode, 0);
});

test('syncFlow: a non-clean pull ABORTS before push (never push on an unreconciled pull)', async () => {
  let pushed = false;
  const r = await syncFlow(async () => ({ exitCode: 2, errors: ['conflict'] }), async () => { pushed = true; return { exitCode: 0 }; });
  assert.equal(pushed, false, 'push must NOT run when pull is non-clean');
  assert.equal(r.exitCode, 2, 'the pull exit code propagates');
  assert.equal(r.pushed, null);
});

test('syncFlow: push exit code propagates when pull is clean but push fails', async () => {
  const r = await syncFlow(async () => ({ exitCode: 0 }), async () => ({ exitCode: 1, errors: ['partial'] }));
  assert.equal(r.exitCode, 1);
});

/** Run the bin; return { code, stdout, stderr }. */
function run(args, cwd) {
  try {
    const stdout = execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' });
    return { code: 0, stdout, stderr: '' };
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

test('no subcommand → usage, exit 1', () => {
  const r = run([], process.cwd());
  assert.equal(r.code, 1);
  assert.match(r.stdout + r.stderr, /usage: adlc ticket/);
});

test('--help → exit 0 with usage', () => {
  const r = run(['--help'], process.cwd());
  assert.equal(r.code, 0);
  assert.match(r.stdout, /pull/);
});

test('unknown subcommand → exit 1', () => {
  const r = run(['frobnicate'], process.cwd());
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unknown subcommand/);
});

test('doctor runs read-only checks: exit 2 with a FAIL row when config is missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-cli-'));
  mkdirSync(join(dir, '.adlc'));
  try {
    const r = run(['doctor'], dir);
    assert.equal(r.code, 2, 'problems → exit 2');
    assert.match(r.stdout, /FAIL\tconfig-valid/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('doctor --json emits a machine-readable result', () => {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-cli-'));
  mkdirSync(join(dir, '.adlc'));
  try {
    const r = run(['doctor', '--json'], dir);
    const parsed = JSON.parse(r.stdout);
    assert.equal(typeof parsed.exitCode, 'number');
    assert.ok(Array.isArray(parsed.checks));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('push / sync with no .adlc/config.json → exit 1 (operational, before any network)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-cli-'));
  mkdirSync(join(dir, '.adlc'));
  try {
    for (const sub of ['push', 'sync']) {
      const r = run([sub], dir);
      assert.equal(r.code, 1, `${sub} should exit 1 without config`);
      assert.match(r.stdout + r.stderr, /config not found/);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('unknown flag → exit 1', () => {
  const r = run(['pull', '--bogus'], process.cwd());
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unknown flag/);
});

test('pull with no .adlc/config.json → exit 1 (operational, before any network)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-cli-'));
  mkdirSync(join(dir, '.adlc'));
  try {
    const r = run(['pull'], dir);
    assert.equal(r.code, 1);
    assert.match(r.stdout + r.stderr, /config not found/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invocation through a symlink (like npm .bin) executes main correctly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-symlink-'));
  const linkPath = join(dir, 'adlc-ticket-sync');
  symlinkSync(BIN, linkPath);
  try {
    const helpOut = execFileSync(process.execPath, [linkPath, '--help'], { encoding: 'utf8' });
    assert.match(helpOut, /usage: adlc ticket/);
    assert.match(helpOut, /pull\|push\|sync\|doctor/);

    const doctorRes = (() => {
      try {
        const stdout = execFileSync(process.execPath, [linkPath, 'doctor', '--json'], { cwd: dir, encoding: 'utf8' });
        return { code: 0, stdout };
      } catch (e) {
        return { code: e.status ?? 1, stdout: e.stdout ?? '' };
      }
    })();
    assert.notEqual(doctorRes.stdout.trim(), '', 'must not produce empty output through symlink');
    const parsed = JSON.parse(doctorRes.stdout);
    assert.equal(typeof parsed.exitCode, 'number');
    assert.ok(Array.isArray(parsed.checks));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


// The other side of the #786 guard: under `node -e` process.argv is [node]
// alone, so argv[1] is undefined. That must read as "not the entry point" — a
// guard that answered true there would run main() from a bare import (this
// file imports parseFlags/syncFlow from the bin), which prints usage and exits 1.
test('importing ticket-sync.mjs from a process with NO argv[1] (node -e) does NOT run main', () => {
  const r = spawnSync(process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(BIN).href)})`],
    { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '', 'a bare import must not print usage');
});

// `node -e <script> bogus` puts "bogus" at argv[1]; realpathSync on it throws.
// That must read as not-the-entry — neither dispatch nor a crash.
test('a NONEXISTENT argv[1] resolves to "not the entry" instead of dispatching or throwing', () => {
  const r = spawnSync(process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(BIN).href)})`, 'definitely-not-a-file'],
    { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '', 'a bare import must not print usage');
});

test("#792: README qualifies scripts/ticket-sync-smoke.mjs as living in the source repository and uses an absolute GitHub URL for docs/ticket-sync.md", async () => {
  const { readFileSync } = await import("node:fs");
  const readme = readFileSync(new URL("../../docs/ticket-sync.md", import.meta.url), "utf8");
  assert.match(readme, /`scripts\/ticket-sync-smoke\.mjs` in the source repository/);
  assert.doesNotMatch(readme, /\.\.\/\.\.\/docs\/ticket-sync\.md/);
  assert.match(readme, /https:\/\/github\.com\/voodootikigod\/adlc\/blob\/main\/docs\/ticket-sync\.md/);
});
