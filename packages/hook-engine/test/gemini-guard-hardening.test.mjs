import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runFromStdin } from '../lib/gemini-guard.mjs';
import { resolveTrustedAdlcCommand } from '../lib/entry.mjs';
import {
  DEFAULT_DEPTH_THRESHOLD,
  MANIFEST_PATHS,
  deriveRiskSignals,
} from '../lib/session-tracker.mjs';

test('runFromStdin ignores non-object or array envArg.env and honours options-bag env', () => {
  const stringEnvBypass = runFromStdin('', { env: '1', ADLC_P4_ENFORCEMENT: '1' });
  assert.equal(stringEnvBypass.decision, 'deny');

  const arrayEnvBypass = runFromStdin('', { env: ['1'], ADLC_P4_ENFORCEMENT: '1' });
  assert.equal(arrayEnvBypass.decision, 'deny');

  const optionsBag = runFromStdin('', { env: { ADLC_P4_ENFORCEMENT: '1' } });
  assert.equal(optionsBag.decision, 'deny');

  const optionsBagInactive = runFromStdin('', { env: { ADLC_P4_ENFORCEMENT: '0' } });
  assert.equal(optionsBagInactive.decision, 'pass');
});

test('resolveTrustedAdlcCommand validates override paths strictly', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-entry-validate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const validFile = join(dir, 'adlc');
  writeFileSync(validFile, '#!/bin/sh\nexit 0\n', 'utf8');
  chmodSync(validFile, 0o755);

  const subDir = join(dir, 'subdir');
  mkdirSync(subDir);

  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: validFile } }), validFile);
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: `  ${validFile}  ` } }), validFile);
  assert.equal(resolveTrustedAdlcCommand({ explicitCommand: validFile, env: { ADLC_CLI_COMMAND: 'relative/adlc' } }), validFile);

  // Relative paths rejected
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: 'adlc' } }), null);
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: './adlc' } }), null);

  // Control characters rejected
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: `${validFile}\0` } }), null);
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: `${validFile}\r` } }), null);
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: `${validFile}\n` } }), null);

  // Parent traversal segments rejected
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: `${dir}/subdir/../adlc` } }), null);
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: `${dir}\\..\\adlc` } }), null);

  // Existing directory rejected (must be a file)
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: subDir } }), null);

  // Non-directory parent (ENOTDIR) rejected
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: `${validFile}/child` } }), null);

  // Non-existent absolute path without traversal passes validation
  const missingFile = join(dir, 'nonexistent-adlc');
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: missingFile } }), missingFile);
});

test('session-tracker sets depth threshold 40, includes manifest.d, and matches risk globs bidirectionally', () => {
  assert.equal(DEFAULT_DEPTH_THRESHOLD, 40);
  assert.deepEqual(MANIFEST_PATHS, ['.adlc/manifest.jsonl', '.adlc/manifest.d/**']);

  // Exact match
  assert.ok(deriveRiskSignals({ scope: ['.adlc/manifest.jsonl'] }).includes('mutates-manifest'));
  assert.ok(deriveRiskSignals({ rails: ['.adlc/manifest.d/**'] }).includes('mutates-manifest'));

  // Forward direction: glob covers manifest path
  assert.ok(deriveRiskSignals({ scope: ['.adlc/**'] }).includes('mutates-manifest'));

  // Reverse direction: manifest.d/** pattern matches concrete segment path in scope/rails
  assert.ok(deriveRiskSignals({ scope: ['.adlc/manifest.d/seg-001.jsonl'] }).includes('mutates-manifest'));
  assert.ok(deriveRiskSignals({ rails: ['.adlc/manifest.d/2026-01.jsonl'] }).includes('mutates-manifest'));

  // Unrelated path stays clean
  assert.ok(!deriveRiskSignals({ scope: ['src/index.mjs'], rails: ['test/index.test.mjs'] }).includes('mutates-manifest'));
});
