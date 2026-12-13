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
