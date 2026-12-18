// F17 regression tests for context-handoff CLI: refactored <400L modules,
// doctor subcommand parseArgs (--help, --json, unknown flag -> exit 1, bad --dir -> exit 1).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import { ensureDenyMarker } from '../lib/deny-marker.mjs';
import { ORPHAN_MIN_AGE_MS } from '../lib/doctor.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_DIR = join(HERE, '..');
const BIN = join(PKG_DIR, 'bin', 'handoff.mjs');

function runHandoff(args, { cwd, env = {} } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: cwd, ADLC_MANIFEST_KEY: '', ...env },
  });
}

test('handoff --help lists doctor, and doctor supports --help, --json, strict flag parsing, and --dir validation', (t) => {
  const root = tmp(t, 'handoff-cli-doc-');
  const adlcDir = join(root, '.adlc');

  const mainHelp = runHandoff(['--help'], { cwd: root });
  assert.equal(mainHelp.status, 0);
  assert.match(mainHelp.stdout, /\bdoctor\b/);

  const docHelp = runHandoff(['doctor', '--help'], { cwd: root });
  assert.equal(docHelp.status, 0, docHelp.stderr);
  assert.match(docHelp.stdout, /handoff doctor/);

  const docHelpShort = runHandoff(['doctor', '-h'], { cwd: root });
  assert.equal(docHelpShort.status, 0, docHelpShort.stderr);
  assert.match(docHelpShort.stdout, /handoff doctor/);

  // Unknown flag fails cleanly with exit 1
  const unknown = runHandoff(['doctor', '--bogus-flag'], { cwd: root });
  assert.equal(unknown.status, 1);

  // Bad --dir (not ending in .adlc) fails cleanly via commonOrExit with exit 1
  const badDir = runHandoff(['doctor', '--dir', join(root, 'not-adlc')], { cwd: root });
  assert.equal(badDir.status, 1);

  // Clean store --json exits 0
  const cleanJson = runHandoff(['doctor', '--dir', adlcDir, '--json'], { cwd: root });
  assert.equal(cleanJson.status, 0, cleanJson.stderr);
  const cleanDoc = JSON.parse(cleanJson.stdout);
  assert.equal(cleanDoc.command, 'doctor');
  assert.equal(cleanDoc.dryRun, true);
  assert.deepEqual(cleanDoc.orphans, []);

  // Store with one orphan -> --json exits 2; --clear --write --json clears and exits 0 without leaving .deny-store
  ensureDenyMarker(
    root,
    { sessionId: 'orph-cli', host: 'local' },
    { now: () => new Date(Date.now() - 2 * ORPHAN_MIN_AGE_MS).toISOString() },
  );
  const dirtyJson = runHandoff(['doctor', '--dir', adlcDir, '--json'], { cwd: root });
  assert.equal(dirtyJson.status, 2);
  const dirtyDoc = JSON.parse(dirtyJson.stdout);
  assert.equal(dirtyDoc.orphans.length, 1);

  const clearedJson = runHandoff(
    ['doctor', '--dir', adlcDir, '--clear', '--write', '--json'],
    { cwd: root, env: { ADLC_MANIFEST_KEY: 'a'.repeat(64) } },
  );
  assert.equal(clearedJson.status, 0, clearedJson.stderr);
  const clearedDoc = JSON.parse(clearedJson.stdout);
  assert.equal(clearedDoc.dryRun, false);
  assert.deepEqual(clearedDoc.cleared, ['orph-cli']);
  assert.equal(clearedDoc.remainingOpen, 0);
  assert.equal(existsSync(join(adlcDir, '.deny-store')), false);

  // Follow-up doctor --json must remain clean (exit 0, not bricked by empty .deny-store)
  const afterClear = runHandoff(['doctor', '--dir', adlcDir, '--json'], { cwd: root });
  assert.equal(afterClear.status, 0, afterClear.stderr);
  const afterDoc = JSON.parse(afterClear.stdout);
  assert.deepEqual(afterDoc.orphans, []);
  assert.deepEqual(afterDoc.open, []);
});

test('all F17 refactored context-handoff CLI modules are strictly under 400 lines', () => {
  const files = [
    'bin/handoff.mjs',
    'lib/cli-write-resume.mjs',
    'lib/cli-continue.mjs',
    'lib/cli-supervise.mjs',
    'lib/cli-bypass-repair.mjs',
    'lib/cli-unlock-doctor.mjs',
    'lib/doctor.mjs',
    'lib/lock.mjs',
    'lib/secret-scrub.mjs',
    'lib/supervise-runtime.mjs',
  ];
  for (const rel of files) {
    const lines = readFileSync(join(PKG_DIR, rel), 'utf8').split('\n').length;
    assert.ok(lines < 400, `${rel} must be < 400 lines, got ${lines}`);
  }
});
