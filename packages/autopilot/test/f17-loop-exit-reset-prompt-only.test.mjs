// F17 regression tests for autopilot loop/CLI: iterate exit-code propagation,
// OPERATIONAL triage verdict handling, resetCommand cleanup + LockHeldError, and --prompt-only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp, gitRepo } from '@adlc/core/test-kit';
import { iterate, runResultExitCode, triageCommand, runOnce, resetCommand } from '../lib/loop.mjs';
import { acquireLock, selfIdentity, defaultProbes } from '../lib/lock.mjs';
import { triage, buildShapingPrompt } from '../lib/triage.mjs';
import { parseFlags } from '../bin/adlc-autopilot.mjs';
import { resolveOperatorLocal } from '../lib/config.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'bin', 'adlc-autopilot.mjs');

test('runResultExitCode maps operational and gate failure states accurately', () => {
  assert.equal(runResultExitCode({ state: 'pr-open' }), 0);
  assert.equal(runResultExitCode({ state: 'merged' }), 0);
  assert.equal(runResultExitCode({ state: 'failed' }), 1);
  assert.equal(runResultExitCode({ state: 'orphan' }), 1);
  assert.equal(runResultExitCode({ state: 'unchanged' }), 1);
  assert.equal(runResultExitCode({ state: 'blocked' }), 2);
  assert.equal(runResultExitCode({ state: 'oid-mismatch' }), 2);
  assert.equal(runResultExitCode({ state: 'ci-red' }), 2);
  assert.equal(runResultExitCode({ state: 'pr-open', exitCode: 2 }), 2);
});

test('iterate does not proceed to runIssue on OPERATIONAL triage verdict and exits 1', async () => {
  let runCalled = false;
  const ctx = {
    dryRun: false,
    iterationId: 'it-1',
    config: { autopilot: { maxOpenPrs: 3, restMinutes: 5 } },
    denylist: { globs: [], matches: () => false },
    records: { all: () => [], load: () => null },
    log: () => {},
  };
  const deps = {
    preflight: {
      phaseA: async () => {},
      resolveBaseline: async () => 'a'.repeat(40),
      phaseB: async () => ({ complete: true, incomplete: [], tokenShort: false }),
    },
    recover: { recover: async () => ({ actions: [] }) },
    maintain: { maintainOpenPrs: async () => {}, activePrCount: () => 0 },
    selection: {
      select: async () => ({
        picked: 42,
        issue: { number: 42, title: 'Test', body: 'Body' },
        authorization: { ok: true },
        revision: { titleSha256: 'x', bodySha256: 'y' },
        ranked: [],
      }),
    },
    triage: {
      triage: async () => ({ verdict: 'OPERATIONAL', reason: 'shaping-failed:exit-1' }),
      clarifyEffects: async () => { throw new Error('clarify must not be called on OPERATIONAL'); },
    },
    effects: { reconcilePendingEffects: async () => {} },
    digest: { postDigest: async () => {} },
    status: { write: () => {}, recordQuota: () => {}, incrementStarts: () => 2 },
    quota: { sample: async () => ({ ok: true }) },
    tokenRefresh: async () => ({ ok: true }),
    maintenanceDeps: () => ({}),
    cacheShapedTicket: async () => { runCalled = true; },
  };

  const out = await iterate({ ctx, deps });
  assert.equal(out.exitCode, 1);
  assert.equal(out.outcome, 'sleep:operational:shaping-failed:exit-1');
  assert.equal(out.document.error, 'shaping-failed:exit-1');
  assert.equal(runCalled, false, 'must not cache ticket or invoke runIssue on OPERATIONAL triage');
});

test('triage({ promptOnly: true }) runs redaction without invoking claude spawn or quota', async () => {
  let spawnCalls = 0;
  let preModelCalls = 0;
  const ctx = {
    gh: { host: 'github.com', repo: 'owner/repo' },
    redactor: { redact: (text) => ({ ok: true, text: text.replace(/SECRET_TOKEN/g, '[REDACTED]') }) },
    spawn: async () => { spawnCalls++; return { status: 0, stdout: '{}' }; },
  };
  const res = await triage({
    ctx,
    issue: { number: 9, title: 'Fix bug', body: 'Token is SECRET_TOKEN' },
    authorization: { ok: false },
    preModelCall: async () => { preModelCalls++; return { ok: true }; },
    promptOnly: true,
  });
  assert.equal(res.verdict, 'PROMPT_ONLY');
  assert.equal(res.mode, 'shaping-call');
  assert.equal(spawnCalls, 0);
  assert.equal(preModelCalls, 0);
  assert.match(res.prompt, /\[REDACTED\]/);
  assert.doesNotMatch(res.prompt, /SECRET_TOKEN/);
});

test('adlc-autopilot --prompt-only CLI prints shaping prompt offline and exits 0 without lock or API keys', (t) => {
  const dir = tmp(t, 'ap-prompt-only-');
  const r = spawnSync(process.execPath, [BIN, '--prompt-only'], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /You are shaping a GitHub issue/);
  assert.equal(existsSync(join(dir, '.adlc', 'autopilot.lock')), false);

  const rJson = spawnSync(process.execPath, [BIN, '--prompt-only', '--json'], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir },
  });
  assert.equal(rJson.status, 0, rJson.stderr);
  const doc = JSON.parse(rJson.stdout);
  assert.equal(doc.promptOnly, true);
  assert.equal(doc.ok, true);
  assert.match(doc.prompt, /=== ACCEPTANCE CRITERIA ===/);
});

test('resetCommand handles LockHeldError gracefully and always invokes cleanupIteration', async (t) => {
  const { dir } = gitRepo(t, { prefix: 'ap-reset-clean-' });
  const adlcDir = join(dir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: dir };
  let cleaned = 0;

  // 1. Live lock held -> returns structured lock-held exitCode 1 AND calls cleanupIteration
  const liveLock = acquireLock(adlcDir, { self: selfIdentity(), probes: defaultProbes(), now: Date.now });
  try {
    const heldRes = await resetCommand({
      flags: { issue: '12', attempts: true },
      env,
      cwd: dir,
      deps: {
        paths: { adlc: adlcDir },
        cleanupIteration: async () => { cleaned++; },
      },
    });
    assert.equal(heldRes.exitCode, 1);
    assert.equal(heldRes.document.code, 'lock-held');
    assert.equal(cleaned, 1, 'cleanupIteration must run even when lock is held');
  } finally {
    liveLock.release();
  }

  // 2. Normal reset run calls cleanupIteration and prints ok text when ok:true without explicit exitCode
  const okRes = await resetCommand({
    flags: { issue: '12', attempts: true },
    env,
    cwd: dir,
    deps: {
      paths: { adlc: adlcDir },
      cleanupIteration: async () => { cleaned++; },
      deps: { preflight: { phaseA: async () => {} } },
      modules: {
        reset: {
          resetCommand: async () => ({ ok: true, code: 'attempts-cleared', printed: [] }),
        },
      },
    },
  });
  assert.equal(okRes.exitCode, 0);
  assert.match(okRes.text, /reset 12: attempts-cleared/);
  assert.equal(cleaned, 2, 'cleanupIteration must run on normal reset exit');

  // Verify triageCommand --prompt-only works offline without --issue
  const tmplRes = await triageCommand({ flags: { promptOnly: true }, env, cwd: dir });
  assert.equal(tmplRes.exitCode, 0);
  assert.equal(tmplRes.document.promptOnly, true);
  assert.equal(tmplRes.document.mode, 'template');
  assert.match(tmplRes.text, /You are shaping a GitHub issue/);
  assert.equal(typeof runOnce, 'function');
});

test('parseFlags defaults boolean modes to false and enables them only when explicitly passed', () => {
  const dflt = parseFlags([]);
  assert.equal(dflt.promptOnly, false);
  assert.equal(dflt.force, false);
  assert.equal(dflt.dryRun, false);
  assert.equal(dflt.dryRunShape, false);

  const on = parseFlags(['--prompt-only', '--force', '--dry-run', '--dry-run-shape']);
  assert.equal(on.promptOnly, true);
  assert.equal(on.force, true);
  assert.equal(on.dryRun, true);
  assert.equal(on.dryRunShape, true);
});

test('resolveOperatorLocal defaults boolean flags to false and honors explicit true flags', () => {
  const dflt = resolveOperatorLocal({}, {});
  assert.equal(dflt.force, false);
  assert.equal(dflt.dryRun, false);
  assert.equal(dflt.dryRunShape, false);
  assert.equal(dflt.promptOnly, false);

  const on = resolveOperatorLocal({ force: true, dryRun: true, dryRunShape: true, promptOnly: true }, {});
  assert.equal(on.force, true);
  assert.equal(on.dryRun, true);
  assert.equal(on.dryRunShape, true);
  assert.equal(on.promptOnly, true);
});

test('buildShapingPrompt omits bodyOnly constraints by default and includes them when bodyOnly=true', () => {
  const full = buildShapingPrompt({
    issueUrl: 'https://github.com/o/r/issues/9',
    title: 'Fix bug',
    body: 'Details',
  });
  assert.doesNotMatch(full, /Additional constraints \(authoritative\):/);

  const bodyOnlyPrompt = buildShapingPrompt({
    issueUrl: 'https://github.com/o/r/issues/9',
    title: 'Fix bug',
    body: 'Details',
    bodyOnly: true,
  });
  assert.match(bodyOnlyPrompt, /Additional constraints \(authoritative\):/);
});

