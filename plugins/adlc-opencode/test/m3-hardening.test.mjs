import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkShellCall, checkToolCall } from '../rails-checker.mjs';
import { handleFileEdited, createWatcherState } from '../lib/watcher.mjs';
import { checkCommandOrder } from '../lib/command-gate.mjs';
import { checkPreflight, auditGateManifest, auditAdversarialReview } from '../lib/session-hooks.mjs';
import { runGate } from '../lib/gate-tool.mjs';
import { captureDiff } from '../lib/prosecute-tool.mjs';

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

test('OpenCode rails-checker protects canonical trust roots, enforces M1B shell ladder, preserves adlc_gate ledger writes, and enforces XWT', (t) => {
  const repo = makeTmp(t, 'adlc-oc-m3-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['test/**'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  const env = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };

  // Canonical trust roots denied on direct edit/write, .adlc/notes.json allowed
  for (const tr of [
    '.adlc/manifest.jsonl',
    '.adlc/manifest.d/seg-01.jsonl',
    '.adlc/admin.pub',
    '.adlc/config.json',
    '.gitattributes',
  ]) {
    assert.equal(
      checkToolCall({ tool: 'write', args: { filePath: tr }, root: repo, env }).decision,
      'deny',
      `trust root ${tr} must be denied`,
    );
  }
  assert.equal(checkToolCall({ tool: 'write', args: { filePath: '.adlc/notes.json' }, root: repo, env }).decision, 'allow');

  // Legitimate adlc_gate gate-manifest write still allowed when manifest is not in ticket.rails
  assert.equal(
    checkToolCall({ tool: 'adlc_gate', args: { gate: 'gate-manifest', args: ['show', '--json'] }, root: repo, env }).decision,
    'allow',
  );

  // Strict M1B shell ladder
  for (const cmd of [
    'ls $(./evil.sh)',
    'cat <(bash evil.sh)',
    'CI=1!(a) rm test/auth.test.mjs',
    "rm src/app.mjs; echo 'unclosed",
  ]) {
    assert.equal(checkShellCall({ command: cmd, root: repo, env }).decision, 'deny', `M1B vector must deny: ${cmd}`);
  }

  // Real git worktree XWT: inactive primary + active linked worktree
  const primary = makeTmp(t, 'adlc-oc-xwt-main-');
  const wtSibling = makeTmp(t, 'adlc-oc-xwt-wt-');
  rmSync(wtSibling, { recursive: true, force: true });
  initGitRepo(primary);
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'oc-wt', wtSibling], { cwd: primary, encoding: 'utf8' }).status, 0);
  t.after(() => rmSync(wtSibling, { recursive: true, force: true }));

  mkdirSync(join(wtSibling, '.adlc'), { recursive: true });
  writeFileSync(join(wtSibling, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'WT1', title: 'wt', rails: ['frozen/secret.mjs'] }],
  }));
  writeFileSync(join(wtSibling, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));

  assert.equal(checkShellCall({ command: 'ls $(./evil.sh)', root: primary, env: {} }).decision, 'deny');
  assert.equal(checkShellCall({ command: 'git status', root: primary, env: {} }).decision, 'allow');
});

test('OpenCode watcher restores concrete file path (not glob pattern) on trust-root conflict edit', (t) => {
  const repo = makeTmp(t, 'adlc-oc-watcher-');
  initGitRepo(repo);
  mkdirSync(join(repo, '.adlc', 'tickets'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets', '.store.json'), JSON.stringify({ schemaVersion: 1, backend: 'directory' }));
  writeFileSync(join(repo, '.adlc', 'tickets', 'T1.json'), JSON.stringify({ id: 'T1', title: 'orig', rails: ['test/**'] }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'ADLC Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'ADLC Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  spawnSync('git', ['add', '-f', '.adlc/tickets/.store.json', '.adlc/tickets/T1.json', '.adlc/current-ticket.json'], { cwd: repo, env: gitEnv });
  spawnSync('git', ['commit', '-m', 'add store'], { cwd: repo, env: gitEnv });

  // Mutate shard while creating a conflict (ADLC_TICKET=T2 vs pointer T1)
  writeFileSync(join(repo, '.adlc', 'tickets', 'T1.json'), JSON.stringify({ id: 'T1', title: 'TAMPERED', rails: [] }));
  const res = handleFileEdited({
    file: join(repo, '.adlc', 'tickets', 'T1.json'),
    root: repo,
    env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T2' },
    state: createWatcherState(),
  });
  assert.equal(res.actions.length, 1);
  assert.equal(res.actions[0].action, 'restored');
  assert.equal(JSON.parse(readFileSync(join(repo, '.adlc', 'tickets', 'T1.json'), 'utf8')).title, 'orig');
});

test('OpenCode command-gate checkCommandOrder rejects failing/revoked prerequisite verdicts', (t) => {
  const repo = makeTmp(t, 'adlc-oc-cmdgate-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  // Failing verdict for coldstart -> must still warn on /adlc-prosecute
  writeFileSync(join(repo, '.adlc', 'manifest.jsonl'), [
    JSON.stringify({ gate: 'coldstart', ticket: 'T1', data: { verdict: 'fail', pass: false } }),
    JSON.stringify({ gate: 'merge-forecast', ticket: 'T1', data: { verdict: 'approve' } }),
  ].join('\n') + '\n');
  assert.ok(checkCommandOrder('/adlc-prosecute', repo, {}).warn, 'failing coldstart must not satisfy /adlc-prosecute');

  // Revoked verdict on same revision -> must still warn
  writeFileSync(join(repo, '.adlc', 'manifest.jsonl'), [
    JSON.stringify({ gate: 'coldstart', ticket: 'T1', data: { revision: 'r1', verdict: 'approve' } }),
    JSON.stringify({ gate: 'coldstart', ticket: 'T1', data: { revision: 'r1', verdict: 'revoked' } }),
    JSON.stringify({ gate: 'merge-forecast', ticket: 'T1', data: { revision: 'r1', verdict: 'approve' } }),
  ].join('\n') + '\n');
  assert.ok(checkCommandOrder('/adlc-prosecute', repo, {}).warn, 'revoked coldstart must not satisfy /adlc-prosecute');

  // Clean passing entries -> no warning
  writeFileSync(join(repo, '.adlc', 'manifest.jsonl'), [
    JSON.stringify({ gate: 'coldstart', ticket: 'T1', data: { revision: 'r2', verdict: 'approve' } }),
    JSON.stringify({ gate: 'merge-forecast', ticket: 'T1', data: { revision: 'r2', verdict: 'approve' } }),
  ].join('\n') + '\n');
  assert.equal(checkCommandOrder('/adlc-prosecute', repo, {}).warn, null);
});

test('OpenCode session-hooks, gate-tool, and prosecute-tool refuse untrusted adlc and scrub all 4 secret env vars', (t) => {
  const repo = makeTmp(t, 'adlc-oc-spawns-');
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

  const preCalls = [];
  const pre = checkPreflight(repo, {
    spawnImpl: (bin, args, opts) => { preCalls.push({ bin, opts }); return { status: 0, stdout: '', stderr: '' }; },
    resolveTrustedBinaryImpl: () => null,
    env: secretEnv,
  });
  assert.ok(preCalls.every((c) => c.bin === 'git'));
  assert.ok(pre.warnings.some((w) => w.includes('not on PATH')));

  const auditCalls = [];
  auditGateManifest(repo, {
    spawnImpl: (bin, args, opts) => { auditCalls.push({ bin, opts }); return { status: 0, stdout: '', stderr: '' }; },
    resolveTrustedBinaryImpl: () => null,
    env: secretEnv,
  });
  assert.equal(auditCalls.length, 0);

  const reviewCalls = [];
  auditAdversarialReview(repo, {
    spawnImpl: (bin, args, opts) => {
      reviewCalls.push({ bin, opts });
      if (bin === 'git' && args[0] === 'status') return { status: 0, stdout: ' M src/auth/login.mjs\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
    resolveTrustedBinaryImpl: () => null,
    env: secretEnv,
  });
  assert.ok(reviewCalls.every((c) => c.bin === 'git'));

  const gateRes = runGate({
    gate: 'spec-lint',
    args: ['--json'],
    spawnImpl: () => { throw new Error('must not spawn when untrusted'); },
    resolveTrustedBinaryImpl: () => null,
    cwd: repo,
    env: secretEnv,
  });
  assert.equal(gateRes.metadata.error, 'spawn-failed');

  let diffOpts = null;
  captureDiff({
    base: 'main',
    cwd: repo,
    env: secretEnv,
    spawnImpl: (_bin, _args, opts) => { diffOpts = opts; return ''; },
  });
  assert.equal(diffOpts.env.ADLC_MANIFEST_KEY, undefined);
  assert.equal(diffOpts.env.ADLC_MANIFEST_PRIVATE_KEY, undefined);
  assert.equal(diffOpts.env.ADLC_ADMIN_KEY, undefined);
  assert.equal(diffOpts.env.ADLC_SIGNING_KEY, undefined);
  assert.equal(diffOpts.killSignal, 'SIGKILL');
});
