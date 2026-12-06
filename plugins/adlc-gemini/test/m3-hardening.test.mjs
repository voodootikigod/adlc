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

  // Unsafe readonly-masquerading commands (rg --pre, git -c, printf -v, ls $(...)) are NOT auto-allowed in headless/enforced mode
  for (const cmd of [
    'rg --pre sh pattern src/',
    'git -ccore.pager=sh status',
    'printf -v x hello',
    'ls $(./evil.sh)',
  ]) {
    const v = runShim(
      { tool_name: 'run_command', tool_input: { CommandLine: cmd }, cwd: repo },
      { cwd: repo, env: { ...env, ADLC_GEMINI_HEADLESS: '1' } },
    );
    assert.notEqual(v.decision, 'pass', `unsafe cmd must not be auto-allowed: ${cmd}`);
  }
});
