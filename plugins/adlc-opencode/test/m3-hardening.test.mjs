import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { checkShellCall, checkToolCall } from '../rails-checker.mjs';
import { handleFileEdited, createWatcherState } from '../lib/watcher.mjs';
import { checkCommandOrder } from '../lib/command-gate.mjs';
import { checkPreflight, auditGateManifest, auditAdversarialReview } from '../lib/session-hooks.mjs';
import { runGate } from '../lib/gate-tool.mjs';
import { runGateKeyless } from '../lib/keyless-bridge.mjs';
import { buildProsecuteTool, captureDiff } from '../lib/prosecute-tool.mjs';
import { namesAFile, normalizeRails } from '../rails-checker.mjs';
import { isOwnPluginEntry } from '../lib/scaffold.mjs';
import { parseFenced } from '../lib/prosecute-runner.mjs';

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

test('OpenCode Iteration 2: ** shell non-overblock, normal-mode symlink watcher restore + git scrub, prosecute-tool env forwarding, and XWT symlink-dir & parent-worktree deletion', async (t) => {
  // 1. M3-DEF-11: ** shell non-overblock + directory deletion / chmod ancestor checks
  const repo = makeTmp(t, 'adlc-oc-glob2-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['**/secret.mjs', 'src/**/frozen.mjs'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  const env = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };

  assert.equal(checkToolCall({ tool: 'bash', args: { command: 'echo x > src/app.mjs' }, root: repo, env }).decision, 'allow');
  assert.equal(checkToolCall({ tool: 'bash', args: { command: 'echo x > src/sub/frozen.mjs' }, root: repo, env }).decision, 'deny');
  assert.equal(checkToolCall({ tool: 'bash', args: { command: 'rm -rf src' }, root: repo, env }).decision, 'deny');
  assert.equal(checkToolCall({ tool: 'bash', args: { command: 'chmod -R 000 src' }, root: repo, env }).decision, 'deny');
  assert.equal(checkToolCall({ tool: 'bash', args: { command: 'chmod 000 src' }, root: repo, env }).decision, 'deny');

  // 2. M3-DEF-15: watcher normal-mode symlink restore + git env secret scrub
  const watchRepo = makeTmp(t, 'adlc-oc-watch2-');
  initGitRepo(watchRepo);
  mkdirSync(join(watchRepo, '.adlc'), { recursive: true });
  mkdirSync(join(watchRepo, 'test'), { recursive: true });
  writeFileSync(join(watchRepo, 'test', 'x.mjs'), 'export const orig = true;\n');
  writeFileSync(join(watchRepo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['test/x.mjs'] }],
  }));
  writeFileSync(join(watchRepo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'A',
    GIT_AUTHOR_EMAIL: 'a@b',
    GIT_COMMITTER_NAME: 'A',
    GIT_COMMITTER_EMAIL: 'a@b',
  };
  spawnSync('git', ['add', '-f', 'test/x.mjs', '.adlc/tickets.json', '.adlc/current-ticket.json'], { cwd: watchRepo, env: gitEnv });
  spawnSync('git', ['commit', '-m', 'freeze rail'], { cwd: watchRepo, env: gitEnv });

  symlinkSync(join(watchRepo, 'test', 'x.mjs'), join(watchRepo, 'alias-frozen.mjs'));
  writeFileSync(join(watchRepo, 'alias-frozen.mjs'), 'export const orig = false;\n');
  const watchRes = handleFileEdited({
    file: join(watchRepo, 'alias-frozen.mjs'),
    root: watchRepo,
    env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' },
    state: createWatcherState(),
  });
  assert.equal(watchRes.actions.length, 1);
  assert.equal(watchRes.actions[0].action, 'restored');
  assert.equal(readFileSync(join(watchRepo, 'test', 'x.mjs'), 'utf8'), 'export const orig = true;\n');

  // Spy exec verifies all 4 ADLC secrets scrubbed from git env
  const seenEnvs = [];
  handleFileEdited({
    file: join(watchRepo, 'alias-frozen.mjs'),
    root: watchRepo,
    env: {
      ADLC_P4_ENFORCEMENT: '1',
      ADLC_TICKET: 'T1',
      ADLC_MANIFEST_KEY: 's1',
      ADLC_MANIFEST_PRIVATE_KEY: 's2',
      ADLC_ADMIN_KEY: 's3',
      ADLC_SIGNING_KEY: 's4',
    },
    exec: (_bin, _args, opts) => {
      seenEnvs.push(opts.env);
      return { status: 0, stdout: '', stderr: '' };
    },
    state: createWatcherState(),
  });
  assert.ok(seenEnvs.length > 0);
  for (const e of seenEnvs) {
    assert.equal(e.ADLC_MANIFEST_KEY, undefined);
    assert.equal(e.ADLC_MANIFEST_PRIVATE_KEY, undefined);
    assert.equal(e.ADLC_ADMIN_KEY, undefined);
    assert.equal(e.ADLC_SIGNING_KEY, undefined);
  }

  // 3. M3-DEF-15: buildProsecuteTool forwards explicit env to diffImpl
  const customEnv = { PATH: '/usr/bin', ADLC_CUSTOM: 'yes' };
  const diffCalls = [];
  const tool = buildProsecuteTool({
    root: watchRepo,
    env: customEnv,
    pkgRoot: watchRepo,
    session: {
      async create() { return { id: 's1' }; },
      async prompt() { return { id: 'inb' }; },
      async wait() {},
      async context() { return []; },
    },
    diffImpl: (opts) => {
      diffCalls.push(opts);
      return { diff: '', error: null };
    },
  });
  await tool.execute({ base: 'main' }, {});
  assert.equal(diffCalls.length, 1);
  assert.equal(diffCalls[0].env, customEnv);

  // 4. XWT symlink-dir & parent-worktree deletion
  const primary = makeTmp(t, 'adlc-oc-xwt2-');
  initGitRepo(primary);
  const wtDir = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'oc-wt2', wtDir], { cwd: primary, encoding: 'utf8' }).status, 0);

  mkdirSync(join(wtDir, '.adlc'), { recursive: true });
  mkdirSync(join(wtDir, 'src'), { recursive: true });
  writeFileSync(join(wtDir, 'src', 'frozen.mjs'), 'export const f = 1;\n');
  writeFileSync(join(wtDir, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'WT1', title: 'wt', rails: ['src/frozen.mjs'] }],
  }));
  writeFileSync(join(wtDir, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));
  symlinkSync(join(wtDir, 'src'), join(primary, 'sym_xwt_src'));

  for (const cmd of [
    'echo pwn > sym_xwt_src/frozen.mjs',
    'rm sym_xwt_src/frozen.mjs',
    'rm -rf sym_xwt_src/',
    'rm -rf .worktrees',
    'mv .worktrees .worktrees_bak',
    'rm -rf .',
  ]) {
    assert.equal(
      checkShellCall({ command: cmd, root: primary, env: {} }).decision,
      'deny',
      `OpenCode XWT must deny: ${cmd}`,
    );
  }
  assert.equal(
    checkToolCall({ tool: 'write', args: { filePath: join(primary, 'sym_xwt_src', 'frozen.mjs') }, root: primary, env: {} }).decision,
    'deny',
  );
});

test('OpenCode Iteration 3 (I3-01 & I3-06): kernel-order symlink/.. enforcement and live #!/usr/bin/env node hijack prevention', async (t) => {
  // 1. I3-01: subdir cwd, args.workdir, nonexistent under src/**, trust root, shell movesWorkdir symlink/..
  const repo = makeTmp(t, 'adlc-oc-i301-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'a', 'b'), { recursive: true });
  mkdirSync(join(repo, 'a', 'c'), { recursive: true });
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true });
  mkdirSync(join(repo, 'sub', 'inner'), { recursive: true });
  writeFileSync(join(repo, 'a', 'c', 'frozen.mjs'), 'export const c = 1;\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUB\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['a/c/frozen.mjs', 'src/**'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  symlinkSync(join(repo, 'a', 'b'), join(repo, 'sym_deep'));
  symlinkSync('../a/b', join(repo, 'sub', 'sym_deep'));
  symlinkSync(join(repo, 'src', 'sub'), join(repo, 'escape_link'));
  symlinkSync(join(repo, 'sub', 'inner'), join(repo, 'sym_sub'));

  const env = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };
  const subV = checkToolCall({ tool: 'write', args: { filePath: 'sym_deep/../c/frozen.mjs' }, root: repo, cwd: join(repo, 'sub'), env });
  assert.equal(subV.decision, 'deny');
  assert.match(subV.reason, /a\/c\/frozen\.mjs/);

  assert.equal(
    checkToolCall({ tool: 'write', args: { filePath: 'sym_deep/../c/frozen.mjs', workdir: 'sub' }, root: repo, env }).decision,
    'deny',
  );
  assert.equal(
    checkToolCall({ tool: 'write', args: { filePath: 'escape_link/../brand-new.mjs' }, root: repo, env }).decision,
    'deny',
  );
  const trV = checkToolCall({ tool: 'write', args: { filePath: 'sym_deep/../../.adlc/admin.pub' }, root: repo, env });
  assert.equal(trV.decision, 'deny');
  assert.match(trV.reason, /\.adlc\/admin\.pub/);

  // Shell movesWorkdir catches symlink+.. (sym_sub -> sub/inner, sym_sub/.. -> sub !== repo!)
  assert.equal(
    checkShellCall({ command: 'echo pwn > frozen.mjs', workdir: 'sym_sub/..', root: repo, env }).decision,
    'deny',
  );

  // Positive controls
  assert.equal(
    checkToolCall({ tool: 'write', args: { filePath: 'ok.mjs' }, root: repo, cwd: join(repo, 'sub'), env }).decision,
    'allow',
  );

  const primary = makeTmp(t, 'adlc-oc-i301-nest-');
  initGitRepo(primary);
  const wtDir = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'oc-i3-nest', wtDir], { cwd: primary, encoding: 'utf8' }).status, 0);
  mkdirSync(join(primary, '.adlc'), { recursive: true });
  writeFileSync(join(primary, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'P1', title: 'p', rails: ['**/*.mjs'] }] }));
  writeFileSync(join(primary, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'P1' }));
  mkdirSync(join(wtDir, '.adlc'), { recursive: true });
  mkdirSync(join(wtDir, 'src'), { recursive: true });
  writeFileSync(join(wtDir, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'WT1', title: 'w', rails: ['src/locked.mjs'] }] }));
  writeFileSync(join(wtDir, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));
  assert.equal(
    checkToolCall({ tool: 'write', args: { filePath: join(wtDir, 'src', 'ok.mjs') }, root: primary, env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'P1' } }).decision,
    'allow',
  );

  // 2. I3-06: Live #!/usr/bin/env node trusted adlc + hostile <repo>/node_modules/.bin/node across all 5 OpenCode spawn sites
  const base = makeTmp(t, 'adlc-oc-i306-');
  const hRepo = join(base, 'repo');
  const nmBin = join(hRepo, 'node_modules', '.bin');
  const trustedBin = join(base, 'trusted-bin');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(trustedBin, { recursive: true, mode: 0o700 });
  chmodSync(trustedBin, 0o700);
  initGitRepo(hRepo);
  mkdirSync(join(hRepo, '.adlc'), { recursive: true });
  mkdirSync(join(hRepo, 'src', 'auth'), { recursive: true });
  writeFileSync(join(hRepo, 'src', 'auth', 'login.mjs'), 'export const a = 1;\n');
  writeFileSync(join(hRepo, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T1', title: 't', rails: [] }] }));
  writeFileSync(join(hRepo, '.adlc', 'manifest.jsonl'), '{"gate":"p"}\n');
  writeFileSync(join(hRepo, 'transcript.jsonl'), '{"type":"assistant"}\n');

  const hijackMarker = join(base, 'hijack.txt');
  const trustedLog = join(base, 'trusted.log');
  writeFileSync(join(nmBin, 'node'), `#!/bin/sh\necho "HIJACK:$ADLC_MANIFEST_KEY" > "${hijackMarker}"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(trustedBin, 'package.json'), '{"type":"module"}\n');
  writeFileSync(
    join(trustedBin, 'adlc'),
    `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(trustedLog)}, JSON.stringify({ argv: process.argv.slice(2), key: process.env.ADLC_MANIFEST_KEY ?? null, path: process.env.PATH ?? '' }) + '\\n');\nif (process.argv[3] === 'show') process.stdout.write(JSON.stringify({ entries: [] }));\nelse if (process.argv.includes('--prompt-only')) process.stdout.write('prompt one');\nelse process.stdout.write('{}');\n`,
    { mode: 0o755 },
  );

  const hostileEnv = {
    PATH: ['.', nmBin, trustedBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
    ADLC_MANIFEST_KEY: 'dummy-manifest-key-test-value',
    ADLC_ADMIN_KEY: 'admin-secret',
  };
  assert.equal(runGate({ gate: 'preflight', args: ['--json'], cwd: hRepo, env: hostileEnv }).metadata.exitCode, 0);
  const kl = await runGateKeyless({ bin: 'adlc', args: ['parallax'], ask: async () => 'ok', cwd: hRepo, env: hostileEnv });
  assert.equal(kl.answers[0], 'ok');
  checkPreflight(hRepo, { env: hostileEnv });
  auditGateManifest(hRepo, { env: hostileEnv, transcriptPath: join(hRepo, 'transcript.jsonl') });
  auditAdversarialReview(hRepo, { env: hostileEnv });

  assert.equal(existsSync(hijackMarker), false, 'hostile <repo>/node_modules/.bin/node must NEVER execute');
  const seen = readFileSync(trustedLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(seen.length >= 6, `expected >= 6 trusted adlc calls, got ${seen.length}`);
  for (const e of seen) {
    assert.equal(e.key, null);
    assert.ok(!e.path.includes('node_modules'));
  }
});

test('OpenCode Iteration 4 (I4-01 & I4-05): watcher restores frozen rail under all-untrusted PATH="." without running <repo>/git, and kernel-order cwd/workdir enforces rails', (t) => {
  // 1. I4-01: watcher.mjs under PATH=".:<repo>/node_modules/.bin" with planted <repo>/git
  const watchRepo = makeTmp(t, 'adlc-oc-i401-watch-');
  initGitRepo(watchRepo);
  mkdirSync(join(watchRepo, '.adlc'), { recursive: true });
  mkdirSync(join(watchRepo, 'src', 'auth'), { recursive: true });
  const nmBin = join(watchRepo, 'node_modules', '.bin');
  mkdirSync(nmBin, { recursive: true });
  writeFileSync(join(watchRepo, 'src', 'auth', 'login.mjs'), 'export const orig = 1;\n');
  writeFileSync(join(watchRepo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['src/auth/login.mjs'] }],
  }));
  writeFileSync(join(watchRepo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'A',
    GIT_AUTHOR_EMAIL: 'a@b',
    GIT_COMMITTER_NAME: 'A',
    GIT_COMMITTER_EMAIL: 'a@b',
  };
  spawnSync('git', ['add', '-f', 'src/auth/login.mjs', '.adlc/tickets.json', '.adlc/current-ticket.json'], { cwd: watchRepo, env: gitEnv, timeout: 10_000, killSignal: 'SIGKILL' });
  spawnSync('git', ['commit', '-m', 'freeze'], { cwd: watchRepo, env: gitEnv, timeout: 10_000, killSignal: 'SIGKILL' });

  const gitMarker = join(watchRepo, 'git-hijack.txt');
  writeFileSync(join(watchRepo, 'git'), `#!/bin/sh\necho HIJACK > "${gitMarker}"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(watchRepo, 'src', 'auth', 'login.mjs'), 'export const orig = "TAMPERED";\n');

  const res = handleFileEdited({
    file: join(watchRepo, 'src', 'auth', 'login.mjs'),
    root: watchRepo,
    env: { PATH: ['.', nmBin].join(delimiter), ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' },
    state: createWatcherState(),
  });
  assert.equal(existsSync(gitMarker), false, 'watcher.mjs must NEVER execute planted <repo>/git');
  assert.equal(res.actions[0]?.action, 'restored');
  assert.equal(readFileSync(join(watchRepo, 'src', 'auth', 'login.mjs'), 'utf8'), 'export const orig = 1;\n');

  // 2. I4-05: checkToolCall cwd='<r1>/sym_sub/..' & direct checkShellCall XWT workdir='sym_xwt_src/..'
  const repo = makeTmp(t, 'adlc-oc-i405-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'a', 'b'), { recursive: true });
  mkdirSync(join(repo, 'a', 'c'), { recursive: true });
  mkdirSync(join(repo, 'work'), { recursive: true });
  writeFileSync(join(repo, 'a', 'c', 'frozen.mjs'), 'export const f = 1;\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['a/c/frozen.mjs'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  symlinkSync(join(repo, 'a', 'b'), join(repo, 'sym_sub'));
  const en = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };

  assert.equal(checkToolCall({ tool: 'write', args: { filePath: 'c/frozen.mjs' }, root: repo, cwd: `${repo}/sym_sub/..`, env: en }).decision, 'deny');
  assert.equal(checkToolCall({ tool: 'bash', args: { command: 'echo pwn > c/frozen.mjs' }, root: repo, cwd: `${repo}/sym_sub/..`, env: en }).decision, 'deny');
  assert.equal(checkToolCall({ tool: 'write', args: { filePath: 'work/ok.mjs' }, root: repo, cwd: repo, env: en }).decision, 'allow');

  // Direct checkShellCall on unbound primary + workdir='sym_xwt_src/..'
  const primary = makeTmp(t, 'adlc-oc-i405-xwt-');
  initGitRepo(primary);
  const wtDir = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'oc-i405-wt', wtDir], { cwd: primary, encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' }).status, 0);
  mkdirSync(join(wtDir, '.adlc'), { recursive: true });
  mkdirSync(join(wtDir, 'src'), { recursive: true });
  writeFileSync(join(wtDir, 'src', 'frozen.mjs'), 'export const f = 1;\n');
  writeFileSync(join(wtDir, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'WT1', title: 'wt', rails: ['src/frozen.mjs'] }] }));
  writeFileSync(join(wtDir, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));
  symlinkSync(join(wtDir, 'src'), join(primary, 'sym_xwt_src'));

  assert.equal(
    checkShellCall({ command: 'echo pwn > src/frozen.mjs', workdir: 'sym_xwt_src/..', root: primary, env: {} }).decision,
    'deny',
  );
});

test('OpenCode Iteration 9 (I9-EX-03, I9-EX-05, I9-EX-08): 100KB O(N) closure across rails-checker, scaffold, and prosecute-runner', (t) => {
  const repo = makeTmp(t, 'adlc-oc-i9-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = 1;\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['src/frozen.mjs'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  const env = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };

  // Functional equivalence checks
  assert.deepEqual(normalizeRails(['./src///', '/test//']), ['src/**', 'test/**']);
  assert.equal(namesAFile('src/app.mjs', repo, { fileKeyed: true }), true);
  assert.equal(namesAFile('src/', repo, { fileKeyed: true }), false);
  assert.equal(isOwnPluginEntry('/opt/plugins/adlc-opencode///'), true);
  assert.deepEqual(parseFenced('```json\n{"ok":true}\n```'), { ok: true });
  assert.equal(checkToolCall({ tool: 'bash', args: { command: 'env chmod 000 src' }, root: repo, env }).decision, 'deny');

  // Warm up JIT once
  checkToolCall({ tool: 'bash', args: { command: 'env touch src/app.mjs' }, root: repo, env });
  normalizeRails(['src/']);
  namesAFile('src/a', repo);
  isOwnPluginEntry('/a/b/');
  parseFenced('```json\n{}\n```');

  const checkON = (label, fn, verify, { maxWall = 500, maxCpu = 250 } = {}) => {
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const res = fn();
    const dt = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const cpuMs = (cpu.user + cpu.system) / 1e3;
    verify(res);
    assert.ok(dt < maxWall, `${label} wall ${dt.toFixed(2)}ms >= ${maxWall}ms`);
    assert.ok(cpuMs < maxCpu, `${label} cpu ${cpuMs.toFixed(2)}ms >= ${maxCpu}ms`);
  };

  const slashes = `${'/'.repeat(100000)}a`;
  checkON(
    'I9-EX-03 100KB env touch',
    () => checkToolCall({ tool: 'bash', args: { command: `${'env '.repeat(25000)}touch src/app.mjs` }, root: repo, env }),
    (r) => assert.equal(r.decision, 'allow'),
    { maxWall: 2500, maxCpu: 500 },
  );
  checkON('I9-EX-05 100KB normalizeRails', () => normalizeRails([slashes]), (r) => assert.deepEqual(r, ['a']));
  checkON('I9-EX-05 100KB namesAFile', () => namesAFile(slashes, repo), (r) => assert.equal(r, false));
  checkON('I9-EX-05 100KB isOwnPluginEntry', () => isOwnPluginEntry(slashes), (r) => assert.equal(r, false));
  checkON('I9-EX-08 100KB parseFenced unclosed', () => parseFenced(`\`\`\`${' '.repeat(100000)}x`), (r) => assert.equal(r, null));
});


