import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stopReview } from '../adlc-lifecycle.mjs';
import { spawnHook } from './helpers/run-hook.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = join(HERE, '..');
const RAILS_GUARD = join(HOOKS_DIR, 'adlc-rails-guard.mjs');
const LIFECYCLE = join(HOOKS_DIR, 'adlc-lifecycle.mjs');

function makeTmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function initGitRepo(dir) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'ADLC Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'ADLC Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  const git = (args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env, timeout: 10_000 });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  };
  git(['init', '-b', 'main']);
  writeFileSync(join(dir, 'README.md'), 'init\n');
  git(['add', 'README.md']);
  git(['commit', '-m', 'init']);
}

function runCopilotGuard(toolName, toolArgs, { cwd, env = {}, scriptPath = RAILS_GUARD } = {}) {
  const res = spawnHook([scriptPath], {
    cwd,
    input: JSON.stringify({ toolName, toolArgs: JSON.stringify(toolArgs), cwd }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    timeout: 15_000,
  });
  assert.equal(res.status, 0, `Copilot guard must always exit 0, stderr=${res.stderr}`);
  const trimmed = res.stdout.trim();
  return trimmed ? JSON.parse(trimmed) : null;
}

test('Copilot adlc-rails-guard fixes ** over-block, protects canonical trust roots, enforces M1B shell ladder, and runs via symlink', (t) => {
  const repo = makeTmp(t, 'adlc-cp-m3-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['**/*.test.mjs'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  // ** rail allows sibling file and blocks test file
  assert.equal(runCopilotGuard('edit', { file_path: join(repo, 'src/app.mjs') }, { cwd: repo }), null);
  const hit = runCopilotGuard('edit', { file_path: join(repo, 'src/auth.test.mjs') }, { cwd: repo });
  assert.ok(hit && typeof hit.reason === 'string', 'matching ** test rail must deny with { reason }');

  // Canonical trust roots denied
  for (const tr of [
    '.adlc/manifest.jsonl',
    '.adlc/manifest.d/seg.jsonl',
    '.adlc/admin.pub',
    '.adlc/config.json',
    '.gitattributes',
  ]) {
    const res = runCopilotGuard('edit', { file_path: join(repo, tr) }, { cwd: repo });
    assert.ok(res && typeof res.reason === 'string', `trust root ${tr} must deny`);
  }

  // M1B shell vectors denied BEFORE readOnly
  for (const cmd of [
    'ls $(./evil.sh)',
    'cat <(bash evil.sh)',
    'CI=1!(a) rm src/auth.test.mjs',
    "rm src/app.mjs; echo 'unclosed",
  ]) {
    const res = runCopilotGuard('bash', { command: cmd }, { cwd: repo });
    assert.ok(res && typeof res.reason === 'string', `M1B shell vector must deny: ${cmd}`);
  }

  // Symlinked entrypoint executes and denies
  const linkDir = makeTmp(t, 'adlc-cp-link-');
  const linkPath = join(linkDir, 'rails-guard-link.mjs');
  symlinkSync(RAILS_GUARD, linkPath);
  const symRes = runCopilotGuard('edit', { file_path: join(repo, 'src/auth.test.mjs') }, { cwd: repo, scriptPath: linkPath });
  assert.ok(symRes && typeof symRes.reason === 'string');
});

test('Copilot adlc-rails-guard XWT denies unsafe shell from inactive primary when linked git worktree has active rails', (t) => {
  const primary = makeTmp(t, 'adlc-cp-xwt-main-');
  const wtSibling = makeTmp(t, 'adlc-cp-xwt-wt-');
  rmSync(wtSibling, { recursive: true, force: true });
  initGitRepo(primary);
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'cp-wt', wtSibling], { cwd: primary, encoding: 'utf8' }).status, 0);
  t.after(() => rmSync(wtSibling, { recursive: true, force: true }));

  mkdirSync(join(wtSibling, '.adlc'), { recursive: true });
  writeFileSync(join(wtSibling, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'WT1', title: 'wt', rails: ['frozen/secret.mjs'] }],
  }));
  writeFileSync(join(wtSibling, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));

  const unsafeRes = runCopilotGuard('bash', { command: 'ls $(./evil.sh)' }, { cwd: primary });
  assert.ok(unsafeRes && typeof unsafeRes.reason === 'string');
  assert.equal(runCopilotGuard('bash', { command: 'git status' }, { cwd: primary }), null);
});

test('Copilot adlc-lifecycle emits { additionalContext } (never systemMessage) across flail/verify/review/error and hardens spawns', (t) => {
  const repo = makeTmp(t, 'adlc-cp-lifecycle-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T1', title: 't', rails: [] }] }));

  // 1. flail mode (3 identical failures -> additionalContext, no systemMessage)
  const dataRoot = makeTmp(t, 'adlc-cp-pdata-');
  let flailOut = '';
  for (let i = 0; i < 3; i += 1) {
    const r = spawnHook([LIFECYCLE, 'flail'], {
      cwd: repo,
      input: JSON.stringify({ cwd: repo, toolName: 'bash', toolResult: 'Error: test failed exit code 1' }),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, PLUGIN_DATA: dataRoot },
      timeout: 10_000,
    });
    assert.equal(r.status, 0);
    flailOut = r.stdout.trim();
  }
  const flailParsed = JSON.parse(flailOut);
  assert.equal(flailParsed.systemMessage, undefined);
  assert.match(flailParsed.additionalContext, /ADLC flail advisory/);

  // 2. verify mode with empty PATH (no trusted adlc) -> additionalContext, no systemMessage
  const verifyRes = spawnHook([LIFECYCLE, 'verify'], {
    cwd: repo,
    input: JSON.stringify({ cwd: repo }),
    env: { PATH: '', HOME: process.env.HOME },
    timeout: 10_000,
  });
  assert.equal(verifyRes.status, 0);
  const verifyParsed = JSON.parse(verifyRes.stdout.trim());
  assert.equal(verifyParsed.systemMessage, undefined);
  assert.match(verifyParsed.additionalContext, /ADLC evidence advisory/);

  // 3. stopReview refuses bare 'adlc' when resolveTrustedBinary returns null and scrubs 4 secrets
  mkdirSync(join(repo, '.adlc', 'manifest.d'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'manifest.d', 'seg.jsonl'), '{"gate":"adversarial-review"}\n');
  const seenCalls = [];
  const res = stopReview(repo, {
    spawnImpl: (bin, args, opts) => {
      seenCalls.push({ bin, args, env: opts?.env });
      if (bin === 'git' && args[0] === 'status') return { status: 0, stdout: ' M src/auth/login.mjs\0', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
    resolveTrustedBinaryImpl: () => null,
    env: {
      PATH: '',
      ADLC_MANIFEST_KEY: 's1',
      ADLC_MANIFEST_PRIVATE_KEY: 's2',
      ADLC_ADMIN_KEY: 's3',
      ADLC_SIGNING_KEY: 's4',
    },
  });
  assert.ok(res.warning);
  assert.ok(seenCalls.every((c) => c.bin === 'git'));
  for (const call of seenCalls) {
    assert.equal(call.env?.ADLC_MANIFEST_KEY, undefined);
    assert.equal(call.env?.ADLC_MANIFEST_PRIVATE_KEY, undefined);
    assert.equal(call.env?.ADLC_ADMIN_KEY, undefined);
    assert.equal(call.env?.ADLC_SIGNING_KEY, undefined);
  }
});
