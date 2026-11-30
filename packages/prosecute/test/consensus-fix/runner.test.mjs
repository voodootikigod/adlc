/**
 * Tests for runner.mjs logic — candidate validation, command running,
 * and end-to-end engine with injectable completeFn.
 * No network calls. Uses tmp dirs for file fixtures.
 *
 * Issue #279: candidates return hunks, not full file content. Every fixture
 * file here is a single line, so `{startLine: 1, endLine: 1, replacement: X}`
 * is the hunk-based equivalent of the old `{content: X}` full replace —
 * same semantics, same test intent, new wire shape.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import {
  DEFAULT_COMMAND_TIMEOUT_MS,
  DEFAULT_MAX_BUFFER_BYTES,
  runCommand,
  shellInvocation,
  validateCandidate,
  runConsensusFix,
} from '../../lib/consensus-fix/runner.mjs';

/** One full-line-replace hunk, for single-line fixture files. */
function replaceLine1(replacement) {
  return [{ startLine: 1, endLine: 1, replacement }];
}

/** JSON body for a single-file, single-hunk candidate response. */
function fixResponse(file, replacement) {
  return JSON.stringify({ changes: [{ file, hunks: replaceLine1(replacement) }] });
}

// ─── runCommand ──────────────────────────────────────────────────────────────

test('runCommand captures exit 0', async () => {
  const result = await runCommand('exit 0');
  assert.equal(result.exitCode, 0);
});

test('runCommand captures non-zero exit code', async () => {
  const result = await runCommand('exit 42');
  assert.equal(result.exitCode, 42);
});

test('runCommand captures stdout output', async () => {
  const result = await runCommand('echo hello_world');
  assert.ok(result.output.includes('hello_world'));
});

// ─── validateCandidate ───────────────────────────────────────────────────────

test('validateCandidate accepts valid candidate', () => {
  const result = validateCandidate(
    { changes: [{ file: 'src/a.mjs', hunks: replaceLine1('new content') }] },
    ['src/a.mjs']
  );
  assert.equal(result.valid, true);
  assert.equal(result.changes.length, 1);
});

test('validateCandidate rejects non-object', () => {
  const r = validateCandidate(null, ['a.mjs']);
  assert.equal(r.valid, false);
  assert.ok(r.reason.includes('not an object'));
});

test('validateCandidate rejects missing changes array', () => {
  const r = validateCandidate({ changes: 'oops' }, ['a.mjs']);
  assert.equal(r.valid, false);
  assert.ok(r.reason.includes('"changes"'));
});

test('validateCandidate rejects file not in allowed list', () => {
  const r = validateCandidate(
    { changes: [{ file: 'evil.mjs', hunks: replaceLine1('x') }] },
    ['allowed.mjs']
  );
  assert.equal(r.valid, false);
  assert.ok(r.reason.includes('not in the provided list'));
});

test('validateCandidate rejects change missing hunks', () => {
  const r = validateCandidate(
    { changes: [{ file: 'a.mjs' }] },
    ['a.mjs']
  );
  assert.equal(r.valid, false);
});

test('validateCandidate rejects a change with an empty hunks array', () => {
  const r = validateCandidate(
    { changes: [{ file: 'a.mjs', hunks: [] }] },
    ['a.mjs']
  );
  assert.equal(r.valid, false);
  assert.match(r.reason, /empty "hunks"/);
});

test('validateCandidate rejects a malformed hunk (non-integer startLine)', () => {
  const r = validateCandidate(
    { changes: [{ file: 'a.mjs', hunks: [{ startLine: 'one', endLine: 1, replacement: 'x' }] }] },
    ['a.mjs']
  );
  assert.equal(r.valid, false);
  assert.match(r.reason, /malformed hunk/);
});

test('validateCandidate rejects a malformed hunk (non-string replacement)', () => {
  const r = validateCandidate(
    { changes: [{ file: 'a.mjs', hunks: [{ startLine: 1, endLine: 1, replacement: 42 }] }] },
    ['a.mjs']
  );
  assert.equal(r.valid, false);
  assert.match(r.reason, /malformed hunk/);
});

test('validateCandidate rejects an empty changes array (issue #599: an empty changeset is a no-op, not a fix)', () => {
  const r = validateCandidate({ changes: [] }, ['a.mjs']);
  assert.equal(r.valid, false);
  assert.equal(r.reason, 'candidate proposes no changes');
});

// ─── runConsensusFix (full engine, no network) ────────────────────────────────

test('runConsensusFix throws when test already passes', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'target.mjs');
  writeFileSync(f, 'export const x = 1;');

  await assert.rejects(
    () => runConsensusFix({
      testCmd: 'exit 0',
      files: [f],
      n: 2,
      tier: 'mid',
      completeFn: async () => '{"changes": []}',
    }),
    (err) => {
      assert.ok(err.isOpError);
      assert.ok(err.message.includes('already passes'));
      return true;
    }
  );
});

test('runConsensusFix discards candidate with invalid JSON', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'target.mjs');
  writeFileSync(f, 'export const x = 1;');

  let callCount = 0;
  const result = await runConsensusFix({
    testCmd: 'exit 1',
    files: [f],
    n: 2,
    tier: 'mid',
    completeFn: async () => {
      callCount++;
      return 'not json at all';
    },
  });

  assert.equal(callCount, 2);
  assert.equal(result.discarded.length, 2);
  assert.equal(result.survivors.length, 0);
});

test('runConsensusFix discards candidate referencing file outside list', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'allowed.mjs');
  writeFileSync(f, 'export const x = 1;');

  const result = await runConsensusFix({
    testCmd: 'exit 1',
    files: [f],
    n: 1,
    tier: 'mid',
    completeFn: async () => fixResponse('/etc/passwd', 'bad'),
  });

  assert.equal(result.discarded.length, 1);
  assert.ok(result.discarded[0].reason.includes('not in the provided list'));
});

test('runConsensusFix discards a candidate whose hunk fails to apply cleanly — only that candidate, not the run', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'source.mjs');
  writeFileSync(f, 'original'); // 1 line

  let call = 0;
  const completeFn = async () => {
    call++;
    if (call === 1) {
      // endLine 9 is out of bounds for a 1-line file — must fail to apply.
      return JSON.stringify({ changes: [{ file: f, hunks: [{ startLine: 1, endLine: 9, replacement: 'x' }] }] });
    }
    return fixResponse(f, 'good fix');
  };

  const testCmd = `test "$(cat '${f}')" != "original"`;
  const result = await runConsensusFix({ testCmd, files: [f], n: 2, tier: 'mid', completeFn });

  assert.equal(result.discarded.length, 1);
  assert.match(result.discarded[0].reason, /hunk apply failed/);
  assert.equal(result.discarded[0].index, 0);
  // The OTHER candidate still ran normally and survived — one bad hunk
  // must not abort the whole run.
  assert.equal(result.survivors.length, 1);
  assert.equal(result.survivors[0].index, 1);

  assert.equal(readFileSync(f, 'utf8'), 'original', 'a failed apply must never leave the file mutated');
});

test('runConsensusFix: surviving candidate passes test, files restored after', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'broken.mjs');
  // File starts with broken content; fix makes test pass.
  writeFileSync(f, 'BROKEN');

  const sentinelFile = join(dir, 'sentinel.txt');
  writeFileSync(sentinelFile, 'no');

  // Test command: check if sentinel file contains 'yes'.
  const testCmd = `test "$(cat '${sentinelFile}')" = "yes"`;

  const result = await runConsensusFix({
    testCmd,
    files: [f],
    n: 1,
    tier: 'mid',
    completeFn: async () => {
      // The "fix" writes 'yes' to the sentinel via a side effect...
      // but we can't do that from changes (changes only affect listed files).
      // Instead: make the test always pass by writing the sentinel outside changes.
      writeFileSync(sentinelFile, 'yes');
      return fixResponse(f, 'FIXED');
    },
  });

  // After run, the snapshot should be restored.
  assert.equal(readFileSync(f, 'utf8'), 'BROKEN');
  // The fix candidate should have passed (sentinel was 'yes' during its run).
  // But sentinel gets restored? No — sentinel is not in the snapshot.
  // So the test will pass during the candidate run.
  assert.equal(result.survivors.length, 1);
  assert.equal(result.survivors[0].passed, true);
});

test('runConsensusFix restores files even when candidate test fails', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'file.mjs');
  writeFileSync(f, 'original content');

  const result = await runConsensusFix({
    testCmd: 'exit 1',  // always fails
    files: [f],
    n: 1,
    tier: 'mid',
    completeFn: async () => fixResponse(f, 'attempted fix'),
  });

  // File should be restored to original.
  assert.equal(readFileSync(f, 'utf8'), 'original content');
  assert.equal(result.failed.length, 1);
  assert.equal(result.survivors.length, 0);
});

test('runConsensusFix groups and selects winner across multiple candidates', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'source.mjs');
  writeFileSync(f, 'original');

  let call = 0;
  const completeFn = async () => {
    call++;
    // Candidates 1 and 3 return the same fix; candidate 2 returns different.
    if (call === 2) {
      return fixResponse(f, 'minority fix');
    }
    return fixResponse(f, 'majority fix');
  };

  // We need the test to pass.  We'll use a test that checks what's in the file.
  // The check: if file contains 'majority fix' or 'minority fix' → exit 0.
  const testCmd = `test "$(cat '${f}')" != "original"`;

  const result = await runConsensusFix({
    testCmd,
    files: [f],
    n: 3,
    tier: 'mid',
    completeFn,
  });

  assert.equal(result.survivors.length, 3);
  assert.equal(result.groups.size, 2);  // two distinct fix texts
  const sel = result.selectionResult;
  assert.ok(sel);
  assert.equal(sel.largestGroupSize, 2);
  // Winner should come from the majority group (indices 0 and 2).
  assert.ok([0, 2].includes(sel.winner.index));

  // Files restored.
  assert.equal(readFileSync(f, 'utf8'), 'original');
});

test('runConsensusFix all-divergent flag set correctly', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'source.mjs');
  writeFileSync(f, 'original');

  let call = 0;
  const completeFn = async () => {
    call++;
    // Every candidate returns a unique fix.
    return fixResponse(f, `fix${call}`);
  };

  const testCmd = `test "$(cat '${f}')" != "original"`;

  const result = await runConsensusFix({
    testCmd,
    files: [f],
    n: 3,
    tier: 'mid',
    completeFn,
  });

  assert.equal(result.survivors.length, 3);
  assert.equal(result.allDivergent, true);
});

// ─── rails (regression gate) ──────────────────────────────────────────────────

test('runConsensusFix: candidate passing test-cmd but failing rails is NOT a survivor', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'source.mjs');
  writeFileSync(f, 'original');

  // The repro gate (testCmd) passes whenever the file is no longer 'original'.
  const testCmd = `test "$(cat '${f}')" != "original"`;
  // The rails gate (railsCmd) passes ONLY when the file contains 'good fix'.
  // A candidate that writes anything else games the repro but reddens rails.
  const railsCmd = `test "$(cat '${f}')" = "good fix"`;

  let call = 0;
  const completeFn = async () => {
    call++;
    // Candidate 1: gaming fix — passes repro, fails rails.
    if (call === 1) {
      return fixResponse(f, 'gaming fix');
    }
    // Candidates 2 and 3: honest fix — passes both gates.
    return fixResponse(f, 'good fix');
  };

  const result = await runConsensusFix({
    testCmd,
    railsCmd,
    files: [f],
    n: 3,
    tier: 'mid',
    completeFn,
  });

  assert.equal(result.railsChecked, true);
  // Only the two honest candidates survive; the gaming one is rejected.
  assert.equal(result.survivors.length, 2);
  assert.ok(result.survivors.every((s) => s.index !== 0));

  // The gaming candidate passed the repro but failed the rails — it lands in
  // `failed`, not `survivors`.
  const gaming = result.failed.find((r) => r.index === 0);
  assert.ok(gaming, 'gaming candidate should be in failed');
  assert.equal(gaming.testPassed, true);
  assert.equal(gaming.railsPassed, false);
  assert.equal(gaming.passed, false);

  // The winner comes from the honest group (indices 1 or 2), never index 0.
  assert.ok(result.selectionResult);
  assert.notEqual(result.selectionResult.winner.index, 0);

  assert.equal(readFileSync(f, 'utf8'), 'original');
});

test('runConsensusFix: competing candidate that passes both gates wins over a smaller-diff gaming fix', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'source.mjs');
  writeFileSync(f, 'original');

  const testCmd = `test "$(cat '${f}')" != "original"`;
  const railsCmd = `grep -q RAILS_OK '${f}'`;

  let call = 0;
  const fn = async () => {
    call++;
    // Candidate 1: tiny diff that games the repro but lacks the rails token.
    if (call === 1) {
      return fixResponse(f, 'x');
    }
    // Candidate 2: larger diff that satisfies the rails gate.
    return fixResponse(f, 'RAILS_OK fix line one');
  };

  const result = await runConsensusFix({
    testCmd,
    railsCmd,
    files: [f],
    n: 2,
    tier: 'mid',
    completeFn: fn,
  });

  // Only the rails-passing candidate survives — even though the gaming fix
  // has the smaller diff, the smallest-diff tiebreaker never sees it.
  assert.equal(result.survivors.length, 1);
  assert.equal(result.survivors[0].index, 1);
  assert.equal(result.selectionResult.winner.index, 1);

  assert.equal(readFileSync(f, 'utf8'), 'original');
});

// ─── providerNames (--providers) ──────────────────────────────────────────────
// Issue #63: draw one candidate per requested provider family instead of N
// samples of one auto-detected provider. completeFn receives (prompt, providerName)
// so the injected fn can route to the right provider without a real network call.

test('runConsensusFix: providerNames issues exactly one completeFn call per named provider, in order', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'source.mjs');
  writeFileSync(f, 'original');
  const testCmd = `test "$(cat '${f}')" != "original"`;

  const seenProviders = [];
  const completeFn = async (_prompt, providerName) => {
    seenProviders.push(providerName);
    return fixResponse(f, `fix-from-${providerName}`);
  };

  const result = await runConsensusFix({
    testCmd,
    files: [f],
    n: 3, // --n is ignored/overridden when providerNames is supplied
    tier: 'mid',
    providerNames: ['anthropic', 'openai', 'gemini'],
    completeFn,
  });

  assert.deepEqual(seenProviders, ['anthropic', 'openai', 'gemini']);
  assert.equal(result.survivors.length, 3);
  // Each survivor's changeset is genuinely distinct (three different providers).
  assert.equal(result.groups.size, 3);
});

test('runConsensusFix: providerNames results record which provider produced which candidate', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'source.mjs');
  writeFileSync(f, 'original');
  const testCmd = `test "$(cat '${f}')" != "original"`;

  const completeFn = async (_prompt, providerName) => fixResponse(f, `fix-from-${providerName}`);

  const result = await runConsensusFix({
    testCmd,
    files: [f],
    providerNames: ['anthropic', 'openai'],
    tier: 'mid',
    completeFn,
  });

  assert.deepEqual(
    result.survivors.map((s) => s.provider).sort(),
    ['anthropic', 'openai']
  );
});

test('runConsensusFix: providerNames + a failing provider surfaces as a discarded candidate, not a thrown error', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'source.mjs');
  writeFileSync(f, 'original');
  const testCmd = `test "$(cat '${f}')" != "original"`;

  const completeFn = async (_prompt, providerName) => {
    if (providerName === 'openai') throw new Error('provider "openai" is not available');
    return fixResponse(f, `fix-from-${providerName}`);
  };

  const result = await runConsensusFix({
    testCmd,
    files: [f],
    providerNames: ['anthropic', 'openai'],
    tier: 'mid',
    completeFn,
  });

  assert.equal(result.discarded.length, 1);
  assert.match(result.discarded[0].reason, /openai/);
  assert.equal(result.survivors.length, 1);
  assert.equal(result.survivors[0].provider, 'anthropic');
});

test('runConsensusFix: without providerNames, behavior is unchanged (n resamples, no provider field)', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'source.mjs');
  writeFileSync(f, 'original');
  const testCmd = `test "$(cat '${f}')" != "original"`;

  let callCount = 0;
  const completeFn = async (_prompt, providerName) => {
    callCount++;
    assert.equal(providerName, undefined, 'no per-invocation provider override by default');
    return fixResponse(f, 'same fix');
  };

  const result = await runConsensusFix({
    testCmd,
    files: [f],
    n: 2,
    tier: 'mid',
    completeFn,
  });

  assert.equal(callCount, 2);
  assert.equal(result.survivors.length, 2);
  assert.ok(result.survivors.every((s) => s.provider === undefined));
});

test('runConsensusFix: without --rails, emits a warning and survivors are repro-only', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'source.mjs');
  writeFileSync(f, 'original');

  const testCmd = `test "$(cat '${f}')" != "original"`;

  const messages = [];
  const result = await runConsensusFix({
    testCmd,
    // no railsCmd
    files: [f],
    n: 1,
    tier: 'mid',
    completeFn: async () => fixResponse(f, 'any fix'),
    onProgress: (m) => messages.push(m),
  });

  assert.equal(result.railsChecked, false);
  // A warning about the missing rails gate is surfaced (no silent caps).
  assert.ok(
    messages.some((m) => /WARNING/.test(m) && /--rails/.test(m)),
    'expected a WARNING mentioning --rails'
  );
  // The candidate still survives on the repro gate alone.
  assert.equal(result.survivors.length, 1);
  assert.equal(result.survivors[0].railsPassed, true);
  assert.equal(result.survivors[0].railsChecked, false);

  assert.equal(readFileSync(f, 'utf8'), 'original');
});

test('runConsensusFix: unanimous empty-changeset candidates do not win consensus on an environmentally-flaky test (issue #599)', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'source.mjs');
  writeFileSync(f, 'original');

  // A test that is red on its FIRST invocation for a purely environmental
  // reason (a marker/fixture the first run itself creates) and green on
  // every invocation after — with the source file completely untouched.
  // This is the exact shape the issue names: nothing about the code
  // changed between the red and green runs.
  const marker = join(dir, 'MARKER');
  const testCmd = `test -f '${marker}' || { touch '${marker}'; exit 1; }`;

  const result = await runConsensusFix({
    testCmd,
    files: [f],
    n: 3,
    tier: 'mid',
    // Every candidate proposes changing nothing.
    completeFn: async () => '{"changes": []}',
  });

  // The initial confirm-failure run consumes the first (red) invocation;
  // every candidate's post-apply run then sees the marker and passes —
  // purely because the test itself is flaky, not because of any fix.
  assert.equal(result.survivors.length, 0, 'an empty changeset must never survive as a candidate');
  assert.equal(result.discarded.length, 3);
  for (const d of result.discarded) {
    assert.equal(d.reason, 'validation failed: candidate proposes no changes');
  }
  // No winner is ever selected from zero survivors.
  assert.equal(result.selectionResult, null);
  assert.equal(result.groups.size, 0);
  // Vacuously all-divergent (no group has more than one member) — the CLI
  // reads this as "nothing to apply, escalate" rather than declaring a
  // false unanimous consensus.
  assert.equal(result.allDivergent, true);

  assert.equal(readFileSync(f, 'utf8'), 'original', 'source must be untouched');
});

test("validateCandidate rejects null or non-object entry in changes array (#602)", () => {
  for (const bad of [null, undefined, "str", 42, true]) {
    const r = validateCandidate({ changes: [bad] }, ["a.mjs"]);
    assert.equal(r.valid, false);
    assert.equal(r.reason, "each change must be an object");
  }
});

test("runConsensusFix discards candidate with null entry in changes array without aborting the run (#602)", async (t) => {
  const dir = tmp(t, "consensus-fix-null-change-");
  const f = join(dir, "source.mjs");
  writeFileSync(f, "original");
  let call = 0;
  const completeFn = async () => {
    call++;
    if (call === 1) return JSON.stringify({ changes: [null] });
    return fixResponse(f, "fixed");
  };
  const testCmd = `test "$(cat '${f}')" != "original"`;
  const result = await runConsensusFix({ testCmd, files: [f], n: 2, tier: "mid", completeFn });
  assert.equal(result.discarded.length, 1);
  assert.equal(result.discarded[0].reason, "validation failed: each change must be an object");
  assert.equal(result.survivors.length, 1);
  assert.equal(result.survivors[0].index, 1);
});

test('shellInvocation selects cmd /d /s /c on win32 and sh -c on POSIX (#605)', () => {
  assert.deepEqual(shellInvocation('npm test', 'win32'), { file: 'cmd', args: ['/d', '/s', '/c', 'npm test'] });
  assert.deepEqual(shellInvocation('npm test', 'linux'), { file: 'sh', args: ['-c', 'npm test'] });
  assert.deepEqual(shellInvocation('npm test', 'darwin'), { file: 'sh', args: ['-c', 'npm test'] });
});

test('runCommand records spawnError when the child emits an error event (#605)', async () => {
  const fakeSpawn = () => {
    const handlers = {};
    const child = {
      pid: 99999,
      stdout: { on: () => {} },
      stderr: { on: () => {} },
      on: (ev, fn) => { handlers[ev] = fn; },
    };
    queueMicrotask(() => {
      const err = new Error('spawn sh ENOENT');
      err.code = 'ENOENT';
      handlers.error?.(err);
    });
    return child;
  };
  const res = await runCommand('echo hi', { spawnFn: fakeSpawn });
  assert.equal(res.exitCode, 127);
  assert.equal(res.spawnError, 'ENOENT');
  assert.match(res.output, /ENOENT/);
});

test('runCommand falls back to err.message when err.code is absent on spawn error (#605)', async () => {
  const fakeSpawn = () => {
    const handlers = {};
    const child = {
      pid: 99999,
      stdout: { on: () => {} },
      stderr: { on: () => {} },
      on: (ev, fn) => { handlers[ev] = fn; },
    };
    queueMicrotask(() => {
      handlers.error?.(new Error('custom spawn failure'));
    });
    return child;
  };
  const res = await runCommand('echo hi', { spawnFn: fakeSpawn });
  assert.equal(res.exitCode, 127);
  assert.equal(res.spawnError, 'custom spawn failure');
});

test('runConsensusFix throws isOpError before fanning LLM calls when initial testCmd fails to spawn (#605)', async () => {
  let llmCalls = 0;
  await assert.rejects(
    () => runConsensusFix({
      testCmd: 'npm test',
      files: [],
      n: 3,
      tier: 'cheap',
      completeFn: async () => { llmCalls++; return '{}'; },
      runCommandFn: async () => ({ exitCode: 127, output: 'spawn sh ENOENT', spawnError: 'ENOENT' }),
    }),
    (err) => {
      assert.equal(err.isOpError, true);
      assert.match(err.message, /failed to run test command: spawn sh ENOENT/);
      return true;
    }
  );
  assert.equal(llmCalls, 0, 'must not burn any LLM calls when test runner fails to spawn');
});

test('runConsensusFix uses spawnError in message when output is empty on spawn failure (#605)', async () => {
  await assert.rejects(
    () => runConsensusFix({
      testCmd: 'npm test',
      files: [],
      n: 1,
      tier: 'cheap',
      completeFn: async () => '{}',
      runCommandFn: async () => ({ exitCode: 127, output: '', spawnError: 'ENOENT' }),
    }),
    (err) => {
      assert.equal(err.isOpError, true);
      assert.match(err.message, /failed to run test command: ENOENT/);
      return true;
    }
  );
});

test('#604: runConsensusFix returns effective fanWidth for both --n and --providers', async (t) => {
  const dir = tmp(t, 'consensus-fix-runner-test-');
  const f = join(dir, 'a.mjs');
  writeFileSync(f, 'export const x = 1;\n');
  let call = 0;
  const res = await runConsensusFix({
    testCmd: "exit 1",
    files: [f],
    n: 3,
    providerNames: ["anthropic", "openai"],
    tier: "mid",
    completeFn: async (_p, prov) => fixResponse(f, `export const x = ${prov === "anthropic" ? 2 : 3};`),
    runCommandFn: async () => ({ exitCode: call++ === 0 ? 1 : 0, output: "fail" }),
  });
  assert.equal(res.fanWidth, 2);
  assert.equal(res.allDivergent, false);
});

test('runCommand enforces timeoutMs and maxBuffer bounds (T-P18)', async () => {
  assert.equal(DEFAULT_COMMAND_TIMEOUT_MS, 300_000);
  assert.equal(DEFAULT_MAX_BUFFER_BYTES, 16 * 1024 * 1024);

  const timed = await runCommand('sleep 5', { timeoutMs: 80 });
  assert.equal(timed.exitCode, 124);
  assert.equal(timed.timedOut, true);

  const bounded = await runCommand('node -e "process.stdout.write(\'x\'.repeat(2000))"', { maxBuffer: 64 });
  assert.equal(bounded.exitCode, 0);
  assert.equal(bounded.truncated, true);
  assert.equal(Buffer.byteLength(bounded.output, 'utf8'), 64);

  await assert.rejects(
    () => runConsensusFix({
      testCmd: 'npm test',
      files: [],
      n: 1,
      tier: 'cheap',
      completeFn: async () => '{}',
      runCommandFn: async () => ({ exitCode: 124, output: '', timedOut: true }),
    }),
    (err) => err.isOpError === true && /timed out/.test(err.message),
  );
});
