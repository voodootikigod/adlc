// T5-B8 & T5-CB2 regression tests:
// - block-secret-exposure.mjs unwraps `env <cmd>` in strict O(N) and blocks bare `set`
// - scripts/run-tests.mjs scrubs ADLC_ADMIN_KEY & ADLC_SIGNING_KEY
// - scripts/run-lesson-checks.mjs CLI enforces minimalChildEnv() (does not leak GITHUB_TOKEN/ANTHROPIC_API_KEY)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import { violations } from '../block-secret-exposure.mjs';
import { buildSegmentEnv } from '../run-tests.mjs';

const BLOCK_HOOK = fileURLToPath(new URL('../block-secret-exposure.mjs', import.meta.url));
const LESSON_SCRIPT = fileURLToPath(new URL('../run-lesson-checks.mjs', import.meta.url));

function hookDecision(command) {
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command } });
  const out = execFileSync(process.execPath, [BLOCK_HOOK], { input, encoding: 'utf8' });
  return out.trim() ? JSON.parse(out)?.hookSpecificOutput?.permissionDecision ?? 'allow' : 'allow';
}

test('T5-B8: blocks env <cmd> wrapper bypasses, bare set, export/declare/printenv/echo/printf while permitting benign forms', () => {
  for (const blocked of [
    'env printenv',
    'env printenv ADLC_MANIFEST_KEY',
    'env echo "$ADLC_MANIFEST_KEY"',
    'env printf "%s\\n" "$ADLC_MANIFEST_KEY"',
    'env -- printenv',
    'env -u FOO printenv',
    'env --unset=FOO printenv',
    'env -C /tmp printenv',
    'env FOO=1 env',
    'env -i PATH=$PATH /usr/bin/printenv',
    'command env printenv',
    'env',
    'env -0',
    'env FOO=1',
    'env --',
    'env -u FOO',
    'set',
    'command set',
    'env FOO=1 set',
    'export',
    'export -p',
    'declare -p',
    'declare -p ADLC_MANIFEST_KEY',
    'typeset -p ADLC_SIGNING_KEY',
    'printenv',
    'printenv -0 ADLC_MANIFEST_KEY',
    'set -x; cat .env.local',
    'set -e -o xtrace; cat .env.local',
  ]) {
    assert.ok(violations(blocked).length > 0, `expected violation for: ${blocked}`);
  }

  for (const allowed of [
    'env FOO=bar node x.mjs',
    'env FOO=1 node printenv',
    'env -u FOO node x.mjs',
    'env -u FOO node printenv',
    'env -C packages node x.mjs',
    'env -- node x.mjs',
    'env -- node printenv',
    'env $(echo A=1) node x.mjs',
    'set -e',
    'set -a',
    'set +a',
    'set -euo pipefail',
    'set -- foo bar',
    'export FOO=bar',
    'declare -a arr=(1 2)',
    'declare -p HOME',
    'typeset -p HOME',
    'printenv HOME',
    'echo "hello $USER"',
    'printf "%s" "$HOME"',
    'command',
    '   ',
  ]) {
    assert.deepEqual(violations(allowed), [], `expected allow for benign command: ${allowed}`);
  }

  // End-to-end CLI hook smoke checks
  assert.equal(hookDecision('env printenv ADLC_MANIFEST_KEY'), 'deny');
  assert.equal(hookDecision('set'), 'deny');
  assert.equal(hookDecision('env FOO=bar node x.mjs'), 'allow');
});

test('T5-B8: unwrapping chained env prefixes executes in strict O(N) linear time', () => {
  const hugeAllow = 'env '.repeat(25_000) + 'node x.mjs';
  const hugeDeny = 'env '.repeat(25_000) + 'printenv';
  const t0 = performance.now();
  assert.deepEqual(violations(hugeAllow), []);
  assert.ok(violations(hugeDeny).length > 0);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 1000, `expected strict O(N) < 1000ms, took ${elapsed.toFixed(1)}ms`);
});

test('T5-CB2: run-tests buildSegmentEnv scrubs ADLC_ADMIN_KEY and ADLC_SIGNING_KEY on posix and win32', () => {
  const posix = buildSegmentEnv({
    PATH: '/usr/bin',
    ADLC_ADMIN_KEY: 'synth-admin',
    ADLC_SIGNING_KEY: 'synth-signing',
    SAFE: 'ok',
  }, { platform: 'linux' });
  assert.equal(Object.hasOwn(posix.env, 'ADLC_ADMIN_KEY'), false);
  assert.equal(Object.hasOwn(posix.env, 'ADLC_SIGNING_KEY'), false);
  assert.deepEqual([...posix.scrubbed].sort(), ['ADLC_ADMIN_KEY', 'ADLC_SIGNING_KEY']);
  assert.equal(posix.env.SAFE, 'ok');

  const win = buildSegmentEnv({
    PATH: 'C:\\bin',
    adlc_admin_key: 'synth-admin',
    adlc_signing_key: '',
  }, { platform: 'win32' });
  assert.equal(Object.hasOwn(win.env, 'adlc_admin_key'), false);
  assert.equal(Object.hasOwn(win.env, 'adlc_signing_key'), false);
});

test('T5-CB2: run-lesson-checks CLI uses minimalChildEnv and scrubs ADLC keys plus GITHUB_TOKEN/ANTHROPIC_API_KEY', (t) => {
  const repo = tmp(t, 'adlc-lessons-t5-cli-');
  const lessons = join(repo, '.adlc', 'lessons');
  mkdirSync(lessons, { recursive: true });
  writeFileSync(
    join(lessons, 'check-secrets.mjs'),
    `process.stdout.write(JSON.stringify({
      hasPath: Boolean(process.env.PATH),
      manifest: process.env.ADLC_MANIFEST_KEY !== undefined,
      priv: process.env.ADLC_MANIFEST_PRIVATE_KEY !== undefined,
      admin: process.env.ADLC_ADMIN_KEY !== undefined,
      signing: process.env.ADLC_SIGNING_KEY !== undefined,
      gh: process.env.GITHUB_TOKEN !== undefined,
      ant: process.env.ANTHROPIC_API_KEY !== undefined,
    }));`,
  );

  const res = spawnSync(process.execPath, [LESSON_SCRIPT, '--root', repo, '--json'], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: repo,
      ADLC_MANIFEST_KEY: 'synth-m',
      ADLC_MANIFEST_PRIVATE_KEY: 'synth-p',
      ADLC_ADMIN_KEY: 'synth-a',
      ADLC_SIGNING_KEY: 'synth-s',
      GITHUB_TOKEN: 'synth-gh',
      ANTHROPIC_API_KEY: 'synth-ant',
    },
  });
  assert.equal(res.status, 0, res.stderr);
  const verdict = JSON.parse(res.stdout);
  const seen = JSON.parse(verdict.results[0].stdout);
  assert.deepEqual(seen, {
    hasPath: true,
    manifest: false,
    priv: false,
    admin: false,
    signing: false,
    gh: false,
    ant: false,
  });
});
