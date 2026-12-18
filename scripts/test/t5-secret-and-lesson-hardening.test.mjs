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

test('T5-C3-01: blocks env -S/--split-string, env tracing wrappers, and quoted-delimiter echo/printf while permitting benign controls', () => {
  for (const blocked of [
    // Sub-defect A: env -S / --split-string / combined short flags / escapes
    'env -S "printenv" ADLC_MANIFEST_KEY',
    'env --split-string="printenv" ADLC_MANIFEST_KEY',
    'env --split-string "printenv" ADLC_MANIFEST_KEY',
    'env -S"printenv" ADLC_MANIFEST_KEY',
    'env -iS "printenv" ADLC_MANIFEST_KEY',
    'env -iS"printenv" ADLC_MANIFEST_KEY',
    'env -vS "printenv" ADLC_MANIFEST_KEY',
    'env -S "printenv ADLC_MANIFEST_KEY" ignored',
    'env -S "echo \\${ADLC_MANIFEST_KEY}" x',
    'env -S "echo \\$ADLC_MANIFEST_KEY" x',
    "env -S 'echo ${ADLC_MANIFEST_KEY}' x",
    'env -S "sh -e -x" -c "set -a; . ./.env.local; set +a"',
    'env -S ""',
    'env -S "   "',
    'env -S',
    'env --split-string',
    'env --split-string=',
    'env -iS',
    'env -S "FOO=1"',
    'env -S "-v"',
    'env -S "-u BAR printenv" ADLC_MANIFEST_KEY',
    'env -S "printenv\\_ADLC_MANIFEST_KEY"',
    "env -S 'printenv\\_ADLC_MANIFEST_KEY'",
    "env -S '#comment' printenv ADLC_MANIFEST_KEY",
    "env -S 'printenv\\cignored' ADLC_MANIFEST_KEY",
    'env -S "\\"printenv\\"" ADLC_MANIFEST_KEY',
    "env -S \"env -S 'printenv' ADLC_MANIFEST_KEY\"",
    'env -S "sh -e" -x -c "cat .env.local"',
    'env -S "bash -e -o" xtrace -c "cat .env.local"',
    'env -iu FOO printenv ADLC_MANIFEST_KEY',
    'env -iC /tmp printenv ADLC_MANIFEST_KEY',
    'env -uS printenv ADLC_MANIFEST_KEY',
    'env -C/tmp printenv ADLC_MANIFEST_KEY',
    'env -u "" echo "$ADLC_MANIFEST_KEY"',
    'env -C /tmp',
    'env --unset FOO',
    'env --chdir /tmp',
    `env ${'-S "FOO=1" '.repeat(9)}node x.mjs`,
    // Sub-defect B: segmentHasTracing unwraps env
    'env sh -e -x -c "set -a; . ./.env.local; set +a; true"',
    'env bash -e -o xtrace -c "set -a; . ./.env.local; set +a; true"',
    'env -- sh -e -x -c "cat .env.local"',
    'env FOO=1 command env bash -e -x -c "cat .env.local"',
    '/usr/bin/env /bin/sh -e -x -c "cat .env.local"',
    '\\env \\sh -e -x -c "cat .env.local"',
    'true $(env -S "FOO=a;b" sh -e -x -c "true"); cat .env.local',
    // Sub-defect C: quote-aware segment splitting alongside linear splitting
    'echo ";" "$ADLC_MANIFEST_KEY"',
    'printf "val:%s;\\n" "$ADLC_MANIFEST_KEY"',
    'printf "a|b %s" "$ADLC_MANIFEST_KEY"',
    "echo '&' \"$ADLC_MANIFEST_KEY\"",
    'echo "a\nb" "$ADLC_MANIFEST_KEY"',
    'echo \\; "$ADLC_MANIFEST_KEY"',
    'echo "\\";" "$ADLC_MANIFEST_KEY"',
    "echo '\\'; echo ';' \"$ADLC_MANIFEST_KEY\"",
    "echo $'\\';' \"$ADLC_MANIFEST_KEY\"",
    'true "a"; echo ";" "$ADLC_MANIFEST_KEY"',
    'echo "note; set -e -x; cat .env.local"',
    "env -S 'echo ; ${ADLC_MANIFEST_KEY}'",
    'env -iS "printenv ADLC_MANIFEST_KEY"',
    'env -iS "printenv ADLC_MANIFEST_KEY" ignored',
    'env -S "FOO=1\\_printenv"',
    'printen\\v',
    'env -S "sh" -x -c "cat .env.local"',
    'env sh -o nounset -x -c "cat .env.local"',
    'true;printenv',
    'true\nprintenv',
    'true|printenv',
    'true&printenv',
    'true&&printenv',
    'true||printenv',
    'env"; true"',
    ';env"; true"',
    'true "a";echo ";" "$ADLC_MANIFEST_KEY"',
    'true "\\""; echo ";" "$ADLC_MANIFEST_KEY"',
    'true \\a; echo ";" "$ADLC_MANIFEST_KEY"',
    'env -S "FOO=a#b #comment" printenv ADLC_MANIFEST_KEY',
  ]) {
    assert.ok(violations(blocked).length > 0, `expected violation for: ${blocked}`);
  }

  // Cap overflow must fail closed on BOTH tracing (with secret file) and direct print
  const cappedWithSecret = `env ${'-S "FOO=1" '.repeat(9)}node x.mjs; cat .env.local`;
  assert.equal(violations(cappedWithSecret).length, 2);

  for (const allowed of [
    'env -S "node -e 1"',
    'env -S "node x.mjs"',
    'env -S "FOO=1 node x.mjs"',
    'env -S "-u FOO node x.mjs"',
    "env -S \"node -e 'const x = 1; console.log(x)'\"",
    'env -S "sh -e" -c "node x.mjs"',
    'env -S"x" printenv ADLC_MANIFEST_KEY',
    'env X_Sprintenv ADLC_MANIFEST_KEY',
    'env -uS node x.mjs',
    'env -C/tmp node x.mjs',
    'env -iu FOO node x.mjs',
    'env -iC /tmp node x.mjs',
    'env -iv node x.mjs',
    'env -u printenv node x.mjs',
    'env -C printenv node x.mjs',
    'env --unset printenv node x.mjs',
    'env --chdir printenv node x.mjs',
    'env sh -e -c "node x.mjs"',
    'env sh -e -c "set -a; . ./.env.local; set +a; node x.mjs"',
    'env sh +o xtrace -c "cat .env.local"',
    `env ${'-S "FOO=1" '.repeat(8)}node x.mjs`,
    'FOO=1; cat .env.local',
    'printenv\\c',
    'printenv\\_ADLC_MANIFEST_KEY',
    'echo ";" "$HOME"',
    'printf "val:%s;\\n" "$USER"',
    'printf "a|b %s" "hello"',
    "echo '&' \"ok\"",
    'set ""',
    'env &> /tmp/out node x.mjs',
    'env <&3 node x.mjs',
    'env >| /tmp/out node x.mjs',
    'env -S "node foo#bar"',
    'env -S "printenv#foo" ADLC_MANIFEST_KEY',
    'env -S "node \\_x.mjs"',
  ]) {
    assert.deepEqual(violations(allowed), [], `expected allow for benign command: ${allowed}`);
  }

  // Live PreToolUse CLI hook end-to-end checks across all 3 sub-defects
  assert.equal(hookDecision('env -S "printenv" ADLC_MANIFEST_KEY'), 'deny');
  assert.equal(hookDecision('env sh -e -x -c "set -a; . ./.env.local; set +a; true"'), 'deny');
  assert.equal(hookDecision('echo ";" "$ADLC_MANIFEST_KEY"'), 'deny');
  assert.equal(hookDecision('env -S "node -e 1"'), 'allow');
});

test('T5-B8 & T5-C3-01: unwrapping chained env, env -S bombs, and 100KB quoted strings execute in strict O(N) linear time', () => {
  const cases = [
    ['25K env chain allow', `${'env '.repeat(25_000)}node x.mjs`, false],
    ['25K env chain deny', `${'env '.repeat(25_000)}printenv`, true],
    ['10K env -S bomb (110KB)', `env ${'-S "FOO=1" '.repeat(10_000)}node x.mjs`, true],
    ['100KB quoted delimiters echo', `echo "${';'.repeat(100_000)}" "$ADLC_MANIFEST_KEY"`, true],
    ['100KB benign quoted string', `echo "${'a'.repeat(100_000)}" "$HOME"`, false],
    ['100KB single env -S payload', `env -S "node ${'a '.repeat(50_000)}"`, false],
  ];
  const t0 = performance.now();
  for (const [label, input, expectBlock] of cases) {
    const found = violations(input);
    assert.equal(found.length > 0, expectBlock, `unexpected result for ${label}`);
  }
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 2000, `expected strict O(N) < 2000ms total across 6x 100KB inputs, took ${elapsed.toFixed(1)}ms`);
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
