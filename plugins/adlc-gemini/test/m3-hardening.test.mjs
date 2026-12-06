import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnHook } from './helpers/run-hook.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHIM = join(HERE, '..', 'hooks', 'adlc-rails-guard.cjs');

function makeTmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runShim(payload, { cwd, env = {} } = {}) {
  const r = spawnHook([SHIM], {
    cwd,
    input: JSON.stringify(payload),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    timeout: 15_000,
  });
  assert.equal(r.status, 0, `gemini shim must exit 0, stderr=${r.stderr}`);
  return JSON.parse(r.stdout.trim());
}

test('adlc-gemini compiled bundle blocks .gitattributes, rg --pre / git -c readonly escapes, and fixes ** over-block', (t) => {
  const repo = makeTmp(t, 'adlc-gem-m3-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = 1;\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['**/*.test.mjs'], scope: ['src/**'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  const env = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };

  // .gitattributes denied on both file tool and shell tool (even without P4 enforcement)
  const attrFile = runShim(
    { tool_name: 'write_to_file', tool_input: { TargetFile: join(repo, '.gitattributes') }, cwd: repo },
    { cwd: repo, env: {} },
  );
  assert.equal(attrFile.decision, 'deny');

  const attrShell = runShim(
    { tool_name: 'run_command', tool_input: { CommandLine: 'echo "*.mjs -diff" > .gitattributes' }, cwd: repo },
    { cwd: repo, env: {} },
  );
  assert.equal(attrShell.decision, 'deny');

  // ** rail allows sibling file and denies matching test file
  const allowSibling = runShim(
    { tool_name: 'write_to_file', tool_input: { TargetFile: join(repo, 'src/app.mjs') }, cwd: repo },
    { cwd: repo, env },
  );
  assert.equal(allowSibling.decision, 'pass');

  const denyRail = runShim(
    { tool_name: 'write_to_file', tool_input: { TargetFile: join(repo, 'src/auth.test.mjs') }, cwd: repo },
    { cwd: repo, env },
  );
  assert.equal(denyRail.decision, 'deny');

  // Unsafe readonly-masquerading commands MUST hard-deny under real ADLC_HEADLESS=1
  for (const cmd of [
    'rg --pre sh pattern src/',
    'rg -0f/etc/passwd foo',
    'rg -.f/etc/passwd foo',
    'rg -0f patterns.txt foo',
    'rg -.f patterns.txt foo',
    'git -ccore.pager=sh status',
    'git branch --edit-description',
    'git --no-pager branch --edit-description',
    'git branch --create-reflog',
    'git branch --track',
    'git branch --no-track',
    'git branch -vD',
    'printf -v x hello',
    'ls $(./evil.sh)',
  ]) {
    const v = runShim(
      { tool_name: 'run_command', tool_input: { CommandLine: cmd }, cwd: repo },
      { cwd: repo, env: { ...env, ADLC_HEADLESS: '1' } },
    );
    assert.equal(v.decision, 'deny', `unsafe cmd must hard-deny under ADLC_HEADLESS=1: ${cmd}`);
    assert.equal(v.allow_tool, false, `unsafe cmd must set allow_tool=false: ${cmd}`);
  }

  // Positive read-only controls remain allowed
  for (const safeCmd of ['rg -F pattern src/', 'git branch --show-current', 'cat .gitattributes']) {
    const v = runShim(
      { tool_name: 'run_command', tool_input: { CommandLine: safeCmd }, cwd: repo },
      { cwd: repo, env: { ...env, ADLC_HEADLESS: '1' } },
    );
    assert.equal(v.decision, 'pass', `safe readonly cmd must pass: ${safeCmd}`);
  }

  // Quote/backslash-obfuscated .gitattributes mutations hard-deny in BOTH non-enforcing and enforcing modes (never force_ask)
  for (const obfCmd of [
    'echo "* -diff" > .git""attributes',
    "echo '* -diff' > .git''attributes",
    'echo "* -diff" > .git\\attributes',
  ]) {
    for (const testEnv of [{}, env]) {
      const v = runShim(
        { tool_name: 'run_command', tool_input: { CommandLine: obfCmd }, cwd: repo },
        { cwd: repo, env: testEnv },
      );
      assert.equal(v.decision, 'deny', `obfuscated .gitattributes must hard-deny (${JSON.stringify(testEnv)}): ${obfCmd}`);
      assert.equal(v.allow_tool, false);
    }
  }

  // Uppercase FILE:// URI on write_to_file must deny frozen rail
  const upperUriDeny = runShim(
    { tool_name: 'write_to_file', tool_input: { uri: `FILE://${join(repo, 'src', 'auth.test.mjs')}` }, cwd: repo },
    { cwd: repo, env },
  );
  assert.equal(upperUriDeny.decision, 'deny');
});
