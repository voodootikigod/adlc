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
import { scrubSecrets } from '../adlc-handoff-gate.mjs';
import { spawnHook } from './helpers/run-hook.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = join(HERE, '..');
const RAILS_GUARD = join(HOOKS_DIR, 'adlc-rails-guard.mjs');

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

function runGuard(payload, { cwd, env = {}, scriptPath = RAILS_GUARD } = {}) {
  return spawnHook([scriptPath], {
    cwd,
    input: JSON.stringify(payload),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    timeout: 15_000,
  });
}

test('Codex adlc-rails-guard fixes ** over-block, protects canonical trust roots, enforces M1B shell ladder, and runs via symlink', (t) => {
  const repo = makeTmp(t, 'adlc-cx-m3-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['**/*.test.mjs'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  // ** rail allows sibling file and blocks test file
  assert.equal(
    runGuard({ tool_name: 'write_file', tool_input: { file_path: join(repo, 'src/app.mjs') } }, { cwd: repo }).status,
    0,
  );
  assert.equal(
    runGuard({ tool_name: 'write_file', tool_input: { file_path: join(repo, 'src/auth.test.mjs') } }, { cwd: repo }).status,
    2,
  );

  // Canonical trust roots denied
  for (const tr of [
    '.adlc/manifest.jsonl',
    '.adlc/manifest.d/seg.jsonl',
    '.adlc/admin.pub',
    '.adlc/config.json',
    '.gitattributes',
  ]) {
    assert.equal(
      runGuard({ tool_name: 'write_file', tool_input: { file_path: join(repo, tr) } }, { cwd: repo }).status,
      2,
      `trust root ${tr} must deny`,
    );
  }

  // M1B shell vectors denied BEFORE readOnly
  for (const cmd of [
    'ls $(./evil.sh)',
    'cat <(bash evil.sh)',
    'CI=1!(a) rm src/auth.test.mjs',
    "rm src/app.mjs; echo 'unclosed",
  ]) {
    assert.equal(
      runGuard({ tool_name: 'bash', tool_input: { command: cmd } }, { cwd: repo }).status,
      2,
      `M1B shell vector must deny: ${cmd}`,
    );
  }

  // Symlinked entrypoint works (previously crashed with ReferenceError: realpathSync is not defined!)
  const linkDir = makeTmp(t, 'adlc-cx-link-');
  const linkPath = join(linkDir, 'rails-guard-link.mjs');
  symlinkSync(RAILS_GUARD, linkPath);
  const symRes = runGuard(
    { tool_name: 'write_file', tool_input: { file_path: join(repo, 'src/auth.test.mjs') } },
    { cwd: repo, scriptPath: linkPath },
  );
  assert.equal(symRes.status, 2);
  assert.doesNotMatch(symRes.stderr, /ReferenceError/);
});

test('Codex adlc-rails-guard XWT denies unsafe shell from inactive primary when linked git worktree has active rails', (t) => {
  const primary = makeTmp(t, 'adlc-cx-xwt-main-');
  const wtSibling = makeTmp(t, 'adlc-cx-xwt-wt-');
  rmSync(wtSibling, { recursive: true, force: true });
  initGitRepo(primary);
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'cx-wt', wtSibling], { cwd: primary, encoding: 'utf8' }).status, 0);
  t.after(() => rmSync(wtSibling, { recursive: true, force: true }));

  mkdirSync(join(wtSibling, '.adlc'), { recursive: true });
  writeFileSync(join(wtSibling, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'WT1', title: 'wt', rails: ['frozen/secret.mjs'] }],
  }));
  writeFileSync(join(wtSibling, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));

  assert.equal(
    runGuard({ tool_name: 'bash', tool_input: { command: 'ls $(./evil.sh)' } }, { cwd: primary }).status,
    2,
  );
  assert.equal(
    runGuard({ tool_name: 'bash', tool_input: { command: 'git status' } }, { cwd: primary }).status,
    0,
  );
});

test('Codex adlc-lifecycle stopReview supports manifest.d, scrubs secrets, refuses untrusted PATH, and handoff scrubs all 4 keys', (t) => {
  const envCopy = {
    ADLC_MANIFEST_KEY: 'k1',
    ADLC_MANIFEST_PRIVATE_KEY: 'k2',
    ADLC_ADMIN_KEY: 'k3',
    ADLC_SIGNING_KEY: 'k4',
    SAFE: 'ok',
  };
  const removed = scrubSecrets(envCopy);
  assert.deepEqual(removed.sort(), ['ADLC_ADMIN_KEY', 'ADLC_MANIFEST_KEY', 'ADLC_MANIFEST_PRIVATE_KEY', 'ADLC_SIGNING_KEY']);
  assert.equal(envCopy.SAFE, 'ok');

  const repo = makeTmp(t, 'adlc-cx-lifecycle-');
  mkdirSync(join(repo, '.adlc', 'manifest.d'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'manifest.d', 'seg-01.jsonl'), '{"gate":"adversarial-review"}\n');

  const seenCalls = [];
  const fakeSpawn = (bin, args, opts) => {
    seenCalls.push({ bin, args, env: opts?.env });
    if (bin === 'git' && args[0] === 'status') return { status: 0, stdout: ' M src/auth/login.mjs\0', stderr: '' };
    if (bin === 'git') return { status: 0, stdout: '', stderr: '' };
    return { status: 0, stdout: JSON.stringify({ entries: [{ gate: 'adversarial-review', ticket: 'T1' }] }), stderr: '' };
  };

  // Untrusted binary resolver returns null -> must NOT invoke bare 'adlc'
  const untrustedRes = stopReview(repo, {
    spawnImpl: fakeSpawn,
    resolveTrustedBinaryImpl: () => null,
    env: {
      PATH: '',
      ADLC_MANIFEST_KEY: 'secret-hmac',
      ADLC_MANIFEST_PRIVATE_KEY: 'secret-ed25519',
      ADLC_ADMIN_KEY: 'secret-admin',
      ADLC_SIGNING_KEY: 'secret-sign',
    },
  });
  assert.ok(untrustedRes.warning, 'must still warn when adlc binary is untrusted/absent');
  assert.ok(seenCalls.every((c) => c.bin === 'git'), 'must never spawn bare adlc when resolveTrustedBinary returns null');
  for (const call of seenCalls) {
    assert.equal(call.env?.ADLC_MANIFEST_KEY, undefined);
    assert.equal(call.env?.ADLC_MANIFEST_PRIVATE_KEY, undefined);
    assert.equal(call.env?.ADLC_ADMIN_KEY, undefined);
    assert.equal(call.env?.ADLC_SIGNING_KEY, undefined);
  }
});
