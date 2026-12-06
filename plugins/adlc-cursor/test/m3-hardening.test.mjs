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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { decide } from '../hooks/adlc-rails-guard.mjs';
import { adviseShell } from '../hooks/adlc-shell-advisory.mjs';
import { stopAudit } from '../hooks/adlc-stop.mjs';
import { preflightOnce } from '../hooks/adlc-preflight.mjs';
import { resolveAdlcMcpSpawn } from '../lib/mcp-spawn.mjs';
import { spawnHook } from './helpers/run-hook.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK_GUARD = join(HERE, '..', 'hooks', 'adlc-rails-guard.mjs');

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

test('Cursor rails-guard wires NON_FS_UI_TOOL_NAMES, extended path keys, ** fix, canonical trust roots, and symlink entry', (t) => {
  const repo = makeTmp(t, 'adlc-cur-m3-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['**/*.test.mjs', 'frozen/**'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  const en = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };

  // NON_FS_UI_TOOL_NAMES genuinely wired: unbound & no root -> allow; unknown tool & no root -> deny
  assert.equal(
    decide({ tool_name: 'update_steps', tool_input: { steps: [] } }, { env: { ADLC_P4_ENFORCEMENT: '1' } }).permission,
    'allow',
  );
  assert.equal(
    decide({ tool_name: 'frobnicate_unknown', tool_input: {} }, { env: { ADLC_P4_ENFORCEMENT: '1' } }).permission,
    'deny',
  );
  // UI tool smuggling a frozen file path or workdir is denied!
  assert.equal(
    decide({ tool_name: 'todo_write', tool_input: { file_path: 'src/auth.test.mjs' } }, { root: repo, env: en }).permission,
    'deny',
  );
  assert.equal(
    decide({ tool_name: 'update_steps', tool_input: { workdir: repo } }, { env: { ADLC_P4_ENFORCEMENT: '1' } }).permission,
    'deny',
  );

  // ** rail allows sibling file, denies matching test file; delete_file checks ancestor dir
  assert.equal(decide({ tool_name: 'edit_file', tool_input: { file_path: 'src/app.mjs' } }, { root: repo, env: en }).permission, 'allow');
  assert.equal(decide({ tool_name: 'edit_file', tool_input: { file_path: 'src/auth.test.mjs' } }, { root: repo, env: en }).permission, 'deny');
  assert.equal(decide({ tool_name: 'delete_file', tool_input: { path: 'frozen' } }, { root: repo, env: en }).permission, 'deny');

  // Extended path keys & file:// URI
  assert.equal(decide({ tool_name: 'rename_file', tool_input: { old_path: 'src/a.mjs', new_path: 'src/b.test.mjs' } }, { root: repo, env: en }).permission, 'deny');
  assert.equal(decide({ tool_name: 'edit_file', tool_input: { file_path: pathToFileURL(join(repo, 'src/b.test.mjs')).href } }, { root: repo, env: en }).permission, 'deny');

  // Canonical trust roots denied
  for (const tr of [
    '.adlc/manifest.jsonl',
    '.adlc/manifest.d/seg.jsonl',
    '.adlc/admin.pub',
    '.adlc/config.json',
    '.gitattributes',
  ]) {
    assert.equal(
      decide({ tool_name: 'write_file', tool_input: { file_path: tr } }, { root: repo, env: en }).permission,
      'deny',
      `trust root ${tr} must be denied`,
    );
  }

  // Symlinked adlc-rails-guard.mjs runs main() and emits deny JSON
  const linkDir = makeTmp(t, 'adlc-cur-link-');
  const linkPath = join(linkDir, 'cursor-guard-link.mjs');
  symlinkSync(HOOK_GUARD, linkPath);
  const r = spawnHook([linkPath], {
    cwd: repo,
    input: JSON.stringify({ tool_name: 'write_file', tool_input: { file_path: join(repo, 'src/b.test.mjs') }, workspace_roots: [repo] }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' },
    timeout: 10_000,
  });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).permission, 'deny');
});

test('Cursor shell-advisory advises on unsafe M1B shell, canonical trust roots, and linked worktree rails (never denies)', (t) => {
  const primary = makeTmp(t, 'adlc-cur-xwt-main-');
  const wtSibling = makeTmp(t, 'adlc-cur-xwt-wt-');
  rmSync(wtSibling, { recursive: true, force: true });
  initGitRepo(primary);
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'cur-wt', wtSibling], { cwd: primary, encoding: 'utf8' }).status, 0);
  t.after(() => rmSync(wtSibling, { recursive: true, force: true }));

  mkdirSync(join(wtSibling, '.adlc'), { recursive: true });
  writeFileSync(join(wtSibling, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'WT1', title: 'wt', rails: ['frozen/secret.mjs'] }],
  }));
  writeFileSync(join(wtSibling, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));

  const vUnsafe = adviseShell({ command: 'ls $(./evil.sh)' }, { root: primary, env: {} });
  assert.equal(vUnsafe.permission, 'allow');
  assert.match(vUnsafe.agent_message ?? '', /ADVISORY|linked worktree/i);

  const vManifest = adviseShell({ command: 'echo bad > .adlc/manifest.jsonl' }, { root: wtSibling, env: { ADLC_TICKET: 'WT1' } });
  assert.equal(vManifest.permission, 'allow');
  assert.match(vManifest.agent_message ?? '', /manifest\.jsonl/);
});

test('Cursor stopAudit, preflightOnce, and resolveAdlcMcpSpawn refuse untrusted PATH and scrub all 4 secret env vars', (t) => {
  const repo = makeTmp(t, 'adlc-cur-spawns-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T1', title: 't', rails: [] }] }));
  writeFileSync(join(repo, '.adlc', 'manifest.jsonl'), '{"gate":"prosecute"}\n');

  const secretEnv = {
    PATH: '',
    ADLC_MANIFEST_KEY: 's1',
    ADLC_MANIFEST_PRIVATE_KEY: 's2',
    ADLC_ADMIN_KEY: 's3',
    ADLC_SIGNING_KEY: 's4',
  };

  const stopCalls = [];
  stopAudit(repo, {
    spawnImpl: (bin, args, opts) => {
      stopCalls.push({ bin, args, env: opts?.env });
      return { status: 0, stdout: '', stderr: '' };
    },
    resolveTrustedBinaryImpl: () => null,
    env: secretEnv,
  });
  assert.ok(stopCalls.every((c) => c.bin === 'git'), 'stopAudit must not spawn bare adlc when untrusted');
  for (const c of stopCalls) {
    assert.equal(c.env?.ADLC_MANIFEST_KEY, undefined);
    assert.equal(c.env?.ADLC_MANIFEST_PRIVATE_KEY, undefined);
    assert.equal(c.env?.ADLC_ADMIN_KEY, undefined);
    assert.equal(c.env?.ADLC_SIGNING_KEY, undefined);
  }

  const preCalls = [];
  const preRes = preflightOnce(repo, {
    spawnImpl: (bin, args, opts) => {
      preCalls.push({ bin, args, opts });
      return { status: 0, stdout: '{}', stderr: '' };
    },
    resolveTrustedBinaryImpl: () => null,
    env: secretEnv,
  });
  assert.equal(preCalls.length, 0, 'preflightOnce must not spawn bare adlc when untrusted');
  assert.ok(preRes.notices.some((n) => n.includes('not on PATH')));

  const mcpSpawn = resolveAdlcMcpSpawn(
    { PATH: '' },
    'linux',
    { execPath: '/nonexistent/bin/node', isFile: () => false, resolveTrustedBinaryImpl: () => null },
  );
  assert.equal(mcpSpawn.command, null, 'resolveAdlcMcpSpawn must not fall back to bare adlc when untrusted');
});
