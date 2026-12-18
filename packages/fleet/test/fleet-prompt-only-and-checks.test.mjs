// F16 regression tests: adlc-fleet --prompt-only CLI mode (offline, zero locks/worktrees),
// <400L fleet CLI split, and zero timer.unref() / bare-Node beforeExit check in preflight/checks.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmp } from '@adlc/core/test-kit';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'bin', 'fleet.mjs');
const CHECKS_PATH = join(HERE, '..', 'lib', 'preflight', 'checks.mjs');

function runFleet(args, cwd) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 15_000,
    env: { PATH: process.env.PATH, HOME: cwd, ADLC_MANIFEST_KEY: '' },
  });
}

test('adlc-fleet run --prompt-only and adlc-fleet --prompt-only print prompts offline without locks/worktrees', (t) => {
  const dir = tmp(t, 'fleet-prompt-only-');
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(
    join(dir, '.adlc', 'tickets.json'),
    JSON.stringify({
      tickets: [
        { id: 'T1', title: 'First task', body: 'Implement first task', scope: ['src/a.mjs'], edges: [{ to: 'T2' }] },
        { id: 'T2', title: 'Dependent task', body: 'Waits on T1', scope: ['src/b.mjs'], edges: [] },
      ],
    }),
  );
  const charterPath = join(dir, 'addendum.md');
  writeFileSync(charterPath, 'EXTRA_CHARTER_MARKER\n');

  const r1 = runFleet(['run', '--prompt-only', '--charter-file', charterPath], dir);
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, /T1/);
  assert.match(r1.stdout, /Implement first task/);
  assert.match(r1.stdout, /EXTRA_CHARTER_MARKER/);
  assert.equal(existsSync(join(dir, '.adlc', 'fleet.lock')), false, 'must not create lock');
  assert.equal(existsSync(join(dir, '.worktrees')), false, 'must not create worktrees');

  const r2 = runFleet(['--prompt-only', '--json'], dir);
  assert.equal(r2.status, 0, r2.stderr);
  const doc = JSON.parse(r2.stdout);
  assert.equal(doc.promptOnly, true);
  assert.deepEqual(doc.readyNow, ['T1']);
  assert.deepEqual(doc.waitingOnDeps, ['T2']);
  assert.equal(doc.prompts.length, 1);
  assert.equal(doc.prompts[0].id, 'T1');
});

test('adlc-fleet --prompt-only emits template prompt when no ticket store exists, and rejects corrupt store', (t) => {
  const emptyDir = tmp(t, 'fleet-prompt-empty-');
  const rEmpty = runFleet(['--prompt-only', '--json'], emptyDir);
  assert.equal(rEmpty.status, 0, rEmpty.stderr);
  const doc = JSON.parse(rEmpty.stdout);
  assert.equal(doc.promptOnly, true);
  assert.equal(doc.template, true);
  assert.equal(doc.prompts.length, 1);
  assert.equal(doc.prompts[0].id, '<TICKET_ID>');

  // Corrupt store still fails closed
  mkdirSync(join(emptyDir, '.adlc'), { recursive: true });
  writeFileSync(join(emptyDir, '.adlc', 'tickets.json'), '{not-valid-json');
  const rCorrupt = runFleet(['run', '--prompt-only'], emptyDir);
  assert.equal(rCorrupt.status, 1);

  // --help documents --prompt-only
  const rHelp = runFleet(['--help'], emptyDir);
  assert.equal(rHelp.status, 0);
  assert.match(rHelp.stdout, /--prompt-only/);
});

test('fleet refactored bins and libs stay under 400 lines and have zero timer.unref()', () => {
  const files = [
    '../bin/fleet.mjs',
    '../bin/parallax.mjs',
    '../lib/cli-live.mjs',
    '../lib/parallax/modes.mjs',
    '../lib/parallax/providers.mjs',
    '../lib/parallax/live-manifest.mjs',
    '../lib/lock.mjs',
    '../lib/worktrees.mjs',
    '../lib/prosecutor-config.mjs',
    '../lib/preflight/checks.mjs',
  ];
  for (const rel of files) {
    const src = readFileSync(join(HERE, rel), 'utf8');
    const lines = src.split('\n').length;
    assert.ok(lines < 400, `${rel} must be < 400 lines, got ${lines}`);
    assert.doesNotMatch(src, /\.unref\s*\??\.\s*\(/, `${rel} must not call .unref()`);
  }
});

test('preflight/checks.mjs checkBash passes in bare Node without premature beforeExit or lingering timers', () => {
  const modUrl = pathToFileURL(CHECKS_PATH).href;
  const script = `
import { checkBash } from ${JSON.stringify(modUrl)};
let pending = true;
let prematureBeforeExit = false;
process.on('beforeExit', () => {
  if (pending) prematureBeforeExit = true;
});
const res = await checkBash({ PATH: process.env.PATH });
pending = false;
if (prematureBeforeExit) {
  console.error('PREMATURE_BEFORE_EXIT');
  process.exit(10);
}
if (res.status !== 'pass') {
  console.error('CHECK_BASH_FAILED', res);
  process.exit(11);
}
console.log('PREFLIGHT_BARE_NODE_OK');
`;
  const started = Date.now();
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 5000,
  });
  const elapsed = Date.now() - started;
  assert.equal(r.status, 0, `bare-Node checkBash failed: stdout=${r.stdout} stderr=${r.stderr}`);
  assert.match(r.stdout, /PREFLIGHT_BARE_NODE_OK/);
  assert.ok(elapsed < 4000, `cleared timeout timer should let Node exit promptly, took ${elapsed}ms`);
});
