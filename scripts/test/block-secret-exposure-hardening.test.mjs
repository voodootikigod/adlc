import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import { extractSubstitutions, violations } from '../block-secret-exposure.mjs';

const HOOK = fileURLToPath(new URL('../block-secret-exposure.mjs', import.meta.url));

function runHook(command, scriptPath = HOOK) {
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command } });
  const out = execFileSync(process.execPath, [scriptPath], { input, encoding: 'utf8' });
  return out.trim() ? JSON.parse(out) : null;
}

const decisionFor = (command, scriptPath = HOOK) =>
  runHook(command, scriptPath)?.hookSpecificOutput?.permissionDecision ?? 'allow';

test('blocks expanded secret file classes and input redirections', () => {
  for (const cmd of [
    'set -x; cat .envrc',
    'set -x; cat .npmrc',
    'set -x; cat .netrc',
    'set -x; cat ~/.ssh/id_ed25519',
    'set -x; cat ~/.ssh/id_ecdsa',
    'set -x; cat admin.key',
    'set -x; cat cert.p12',
    'set -x; cat cert.pfx',
    'env $(<.env.local) node tool.mjs',
    'env $(cat .envrc) node tool.mjs',
    'set -x; node tool.mjs $ADLC_MANIFEST_KEY',
  ]) {
    assert.equal(decisionFor(cmd), 'deny', `expected deny for: ${cmd}`);
  }
});

test('blocks nested $(...) substitutions and case-pattern unbalanced parens', () => {
  for (const cmd of [
    'env $(echo $(true) && cat .env.local) node tool.mjs',
    'env $(case x in x) cat .env.local ;; esac) node tool.mjs',
    'node tool.mjs "$(cat .env.local"',
    'node tool.mjs "`cat .env.local"',
    'node tool.mjs "$(echo $ADLC_MANIFEST_KEY)"',
  ]) {
    assert.equal(decisionFor(cmd), 'deny', `expected deny for: ${cmd}`);
  }
});

test('blocks direct printing of secret env vars or full environment', () => {
  for (const cmd of [
    'echo $ADLC_MANIFEST_KEY',
    'echo "${ADLC_MANIFEST_PRIVATE_KEY}"',
    "printf '%s\\n' \"$ADLC_ADMIN_KEY\"",
    'printf "%s" ${GITHUB_TOKEN}',
    'printenv',
    'printenv -0',
    'printenv ADLC_MANIFEST_KEY',
    'printenv GITHUB_TOKEN',
    'env',
    'env -0',
    'env | grep ADLC',
    'command env',
    '(env)',
    'echo $(printenv)',
    'echo $(env)',
    'echo $(echo $(printenv))',
    'export -p',
    'export',
    'declare -p',
    'declare -px',
    'declare -p ADLC_MANIFEST_KEY',
    'typeset -p ADLC_SIGNING_KEY',
  ]) {
    assert.equal(decisionFor(cmd), 'deny', `expected deny for: ${cmd}`);
  }
});

test('permits benign developer commands without false positives', () => {
  for (const cmd of [
    'echo "hello $USER"',
    'echo "ADLC_MANIFEST_KEY is set"',
    'printf "%s\\n" "$HOME"',
    'printenv HOME',
    'env FOO=bar node x.mjs',
    'env -u FOO node x.mjs',
    'env -C packages node x.mjs',
    'export FOO=bar',
    'declare -a arr=(1 2 3)',
    'declare -p HOME',
    'cat .environment',
    'set -x; cat .environment',
  ]) {
    assert.equal(decisionFor(cmd), 'allow', `expected allow for benign command: ${cmd}`);
  }
});

test('direct-entry guard executes when invoked via symlink', (t) => {
  const dir = tmp(t, 'adlc-block-secret-link-');
  const link = join(dir, 'block-secret-link.mjs');
  symlinkSync(HOOK, link);
  assert.equal(decisionFor('echo $ADLC_MANIFEST_KEY', link), 'deny');
});

test('linear O(N) performance on 150KB deeply nested $(...) input', () => {
  const huge = 'echo ' + '$('.repeat(75_000) + 'cat .env.local';
  const start = performance.now();
  const { chunks } = extractSubstitutions(huge);
  const found = violations(huge);
  const elapsed = performance.now() - start;
  assert.ok(chunks.length >= 1);
  assert.ok(found.length >= 1, 'unclosed nested substitution with .env.local must fail closed');
  assert.ok(elapsed < 500, `expected < 500ms linear runtime, took ${elapsed.toFixed(1)}ms`);
});

test('blocks space-separated redirection targets, compound keywords, wrapper flags, and xtrace variants (M5-I2-02)', () => {
  for (const cmd of [
    'env > /tmp/out',
    'env 1> /tmp/out',
    'env 2> /dev/null',
    'env > /dev/stdout',
    'env &> /tmp/out',
    'env >| /tmp/out',
    'env 2>&1',
    '> /tmp/out env',
    'printenv > /tmp/out',
    'printenv 2> /dev/null',
    'printenv -0 1> /tmp/out',
    'export > /tmp/out',
    'declare -p > /tmp/out',
    'if true; then printenv; fi',
    'if true; then echo $ADLC_MANIFEST_KEY; fi',
    'for i in 1; do env; done',
    'if false; then true; else printenv; fi',
    'command -p env',
    'command -- env',
    'command -p printenv',
    'exec -a fake env',
    'time -p env',
    'set -e -x; cat .env.local',
    'set -o pipefail -x; cat .env.local',
    'dash -x -c "cat .env.local"',
    'bash -o xtrace -c "cat .env.local"',
    'sh -o xtrace -c "cat .env.local"',
  ]) {
    assert.equal(decisionFor(cmd), 'deny', `expected deny for: ${cmd}`);
  }
});

test('permits benign redirection, compound keyword, wrapper, and disabled-xtrace controls (M5-I2-02)', () => {
  for (const cmd of [
    'env FOO=bar node x.mjs > /tmp/out',
    'env 2>&1 node x.mjs',
    'env 2>&1 node x.mjs | cat',
    'printenv HOME > /tmp/out',
    'export FOO=bar > /dev/null',
    'declare -p HOME > /tmp/out',
    'if true; then echo "hello $USER"; fi',
    'if true; then env FOO=bar node x.mjs; fi',
    'command -p env FOO=bar node x.mjs',
    'set +x; env $(echo A=1) node x.mjs',
    'set +o xtrace; cat .env.local',
    'bash script.sh -x',
  ]) {
    assert.equal(decisionFor(cmd), 'allow', `expected allow for benign command: ${cmd}`);
  }
});

test('linear O(N) performance on 40KB space/brace trim and 50KB set -e stress inputs (M5-I2-01)', () => {
  for (const [label, input, budgetMs] of [
    ['40KB spaces between tokens', 'a' + ' '.repeat(40_000) + 'b', 500],
    ['40KB echo spaces', 'echo ' + ' '.repeat(40_000) + 'x', 500],
    ['40KB closing braces', 'a' + '}'.repeat(40_000) + 'b', 500],
    ['50KB set -e flags', 'set ' + '-e '.repeat(50_000), 500],
  ]) {
    const start = performance.now();
    const found = violations(input);
    const elapsed = performance.now() - start;
    assert.deepEqual(found, [], `${label} should be benign`);
    assert.ok(elapsed < budgetMs, `${label}: expected < ${budgetMs}ms, took ${elapsed.toFixed(1)}ms`);
  }
});

