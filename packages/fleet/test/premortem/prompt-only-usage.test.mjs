// A --prompt-only verdict is evidence that a model call HAPPENED (#spend-shape).
//
// The call is real and often expensive — the operator's harness makes it while
// answering the prompt this gate printed. The tool cannot see its tokens, so it
// must say "a call happened, unmeasured" rather than record nothing that the
// aggregator can count. Driven through the real CLI into a real ledger, because
// the claim is about what lands on disk.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { aggregateSpend } from '../../../gate-manifest/lib/spend.mjs';
import { readVerdictSource as coreReadVerdictSource } from '@adlc/core';
import { recordVerdict, readVerdictSource } from '../../lib/premortem/verdict.mjs';

// Every fixture the factories below mint; removed once this file's tests finish.
const fixtureDirs = new Set();
after(() => { for (const dir of fixtureDirs) rmSync(dir, { recursive: true, force: true }); });

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'premortem.mjs');

const SPEC = `# Spec: a thing

## Acceptance Criteria
- AC1: it works, verified by \`node --test test/\`
`;

function runVerdict() {
  const dir = mkdtempSync(join(tmpdir(), 'premortem-usage-'));
  fixtureDirs.add(dir);
  const specPath = join(dir, 'spec.md');
  writeFileSync(specPath, SPEC, 'utf8');
  const res = spawnSync(process.execPath, [CLI, specPath, '--prompt-only', '--record-verdict', '-', '--ticket', 'T1'], {
    cwd: dir, input: 'No failure modes found.\n', encoding: 'utf8',
  });
  const entries = readFileSync(join(dir, '.adlc', 'manifest.jsonl'), 'utf8')
    .trim().split('\n').map((l) => JSON.parse(l));
  return { dir, code: res.status, stderr: res.stderr, entries };
}

test('a prompt-only verdict records usageStatus "unreported" and NO usage key', () => {
  const { dir, code, stderr, entries } = runVerdict();
  try {
    assert.equal(code, 0, `expected exit 0, got ${code}\n${stderr}`);
    assert.equal(entries.length, 1);
    const [entry] = entries;
    assert.equal(entry.gate, 'premortem');
    assert.equal(entry.data.usageStatus, 'unreported');
    // Asserted by KEY ABSENCE, not by value: a zeroed usage object would book an
    // unmeasured call as a measured free one, which is the exact fabrication
    // T152's rule forbids.
    assert.equal('usage' in entry.data, false, 'no counters may be invented');
    assert.equal(entry.data.promptOnly, true, 'the existing marker is unchanged');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the recorded verdict is then COUNTED at P1 by aggregateSpend', () => {
  // The point of the status: before it, this ledger aggregated to nothing and
  // the operator was told "no recorded usage" after doing real P1 work.
  const { dir, entries } = runVerdict();
  try {
    const agg = aggregateSpend(entries);
    assert.ok(agg.byPhase.P1, 'premortem is a P1 gate and the call is visible there');
    assert.equal(agg.byPhase.P1.unmeasuredCalls, 1);
    assert.equal(agg.byPhase.P1.calls, 0, 'nothing was measured, so nothing is claimed to be');
    assert.equal(agg.byPhase.P1.inputTokens, 0);
    assert.equal(agg.unmeasuredCalls, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recordVerdict and readVerdictSource unit contract: re-exports core and enforces immutability', () => {
  assert.equal(readVerdictSource, coreReadVerdictSource, 'readVerdictSource must match @adlc/core');

  const dir = mkdtempSync(join(tmpdir(), 'premortem-unit-verdict-'));
  fixtureDirs.add(dir);
  const adlcDir = join(dir, '.adlc');

  const entry = recordVerdict({
    ticket: 'T-UNIT-1',
    verdict: 'honest verdict',
    extra: {
      promptOnly: false,
      usageStatus: 'measured',
      verdict: 'spoofed',
      customField: 'preserved',
    },
    dir: adlcDir,
    key: null,
  });

  const manifestPath = join(adlcDir, 'manifest.jsonl');
  const entries = readFileSync(manifestPath, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));

  assert.equal(entries.length, 1);
  const [diskEntry] = entries;
  assert.equal(diskEntry.gate, 'premortem');
  assert.equal(diskEntry.ticket, 'T-UNIT-1');
  assert.equal(diskEntry.data.promptOnly, true, 'promptOnly cannot be overridden');
  assert.equal(diskEntry.data.usageStatus, 'unreported', 'usageStatus cannot be overridden');
  assert.equal(diskEntry.data.verdict, 'honest verdict', 'verdict cannot be overridden');
  assert.equal(diskEntry.data.customField, 'preserved', 'customField is preserved');
  assert.equal('usage' in diskEntry.data, false);
});

test('#724: spec path containing a comma is hashed as a single file entry without comma-splitting', () => {
  const dir = mkdtempSync(join(tmpdir(), 'premortem-comma-spec-'));
  fixtureDirs.add(dir);
  const specPath = join(dir, 'a,b.md');
  writeFileSync(specPath, SPEC, 'utf8');
  const res = spawnSync(process.execPath, [CLI, specPath, '--prompt-only', '--record-verdict', '-', '--ticket', 'T-COMMA'], {
    cwd: dir, input: 'No failure modes found.\n', encoding: 'utf8',
  });
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}\n${res.stderr}`);
  const entries = readFileSync(join(dir, '.adlc', 'manifest.jsonl'), 'utf8')
    .trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(entries.length, 1);
  const [entry] = entries;
  assert.deepEqual(Object.keys(entry.files), [specPath]);
  assert.match(entry.files[specPath], /^[0-9a-f]{64}$/);
});

test('#724: recordVerdict throws when specPath cannot be hashed (nonexistent file)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'premortem-missing-spec-'));
  fixtureDirs.add(dir);
  const missingSpec = join(dir, 'does-not-exist,either.md');
  assert.throws(
    () => recordVerdict({
      ticket: 'T-MISSING',
      specPath: missingSpec,
      verdict: 'verdict text',
      dir: join(dir, '.adlc'),
      key: null,
    }),
    /cannot hash spec file/,
  );
});

test('#723: --record-verdict warns on stderr when signing key is unset and stays quiet when set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'premortem-warn-'));
  fixtureDirs.add(dir);
  const specPath = join(dir, 'spec.md');
  writeFileSync(specPath, SPEC, 'utf8');
  const envNoKey = { ...process.env };
  delete envNoKey['ADLC_MANIFEST_KEY'];
  const rUnsigned = spawnSync(process.execPath, [CLI, specPath, '--prompt-only', '--record-verdict', '-', '--ticket', 'T1'], {
    cwd: dir, input: 'No failure modes found.\n', encoding: 'utf8', env: envNoKey,
  });
  assert.equal(rUnsigned.status, 0, rUnsigned.stderr);
  assert.match(rUnsigned.stderr, /premortem: warning: recording UNSIGNED manifest entry/);

  const dir2 = mkdtempSync(join(tmpdir(), 'premortem-signed-'));
  fixtureDirs.add(dir2);
  const specPath2 = join(dir2, 'spec.md');
  writeFileSync(specPath2, SPEC, 'utf8');
  const envWithKey = { ...process.env, 'ADLC_MANIFEST_KEY': 'test-signing-key-723' };
  const rSigned = spawnSync(process.execPath, [CLI, specPath2, '--prompt-only', '--record-verdict', '-', '--ticket', 'T1'], {
    cwd: dir2, input: 'No failure modes found.\n', encoding: 'utf8', env: envWithKey,
  });
  assert.equal(rSigned.status, 0, rSigned.stderr);
  assert.doesNotMatch(rSigned.stderr, /recording UNSIGNED manifest entry/);
});

test('#723: --record-verdict routes ledger errors through opError (exit 1, no stack trace)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'premortem-broken-chain-'));
  fixtureDirs.add(dir);
  const specPath = join(dir, 'spec.md');
  writeFileSync(specPath, SPEC, 'utf8');
  const envWithKey = { ...process.env, 'ADLC_MANIFEST_KEY': 'test-signing-key-723' };
  const envNoKey = { ...process.env };
  delete envNoKey['ADLC_MANIFEST_KEY'];
  // Record #1 signed, Record #2 unsigned, Record #3 signed -> chain validation error
  spawnSync(process.execPath, [CLI, specPath, '--prompt-only', '--record-verdict', '-', '--ticket', 'T1'], {
    cwd: dir, input: 'First verdict.\n', encoding: 'utf8', env: envWithKey,
  });
  spawnSync(process.execPath, [CLI, specPath, '--prompt-only', '--record-verdict', '-', '--ticket', 'T1'], {
    cwd: dir, input: 'Second unsigned verdict.\n', encoding: 'utf8', env: envNoKey,
  });
  const res3 = spawnSync(process.execPath, [CLI, specPath, '--prompt-only', '--record-verdict', '-', '--ticket', 'T1'], {
    cwd: dir, input: 'Third signed verdict.\n', encoding: 'utf8', env: envWithKey,
  });
  assert.equal(res3.status, 1);
  assert.match(res3.stderr, /^error: could not record verdict to manifest ledger: /m);
  assert.doesNotMatch(res3.stderr, /\n\s+at /);
});
