import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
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
import { checkCustomTool, checkShellCommand, checkStructuredWrite } from '../lib/rails-checker.mjs';
import { listRailFiles } from '../lib/reactive-gate.mjs';
import { makeShutdownListener } from '../lib/shutdown.mjs';
import { defaultRunLens, prosecute } from '../lib/prosecutor.mjs';
import { createExtension } from '../lib/extension.mjs';
import { registerCommands } from '../lib/commands.mjs';
import { makeGateExecute } from '../lib/gate-tool.mjs';
import { checkGateArgv } from '../lib/gate-policy.mjs';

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

test('Pi rails-checker fixes ** over-block, protects canonical trust roots, and enforces M1B shell ladder', (t) => {
  const repo = makeTmp(t, 'adlc-pi-m3-');
  mkdirSync(join(repo, '.adlc', 'manifest.d'), { recursive: true });
  const ticket = { id: 'T1', title: 't', scope: ['src/**'], rails: ['**/*.test.mjs'] };

  // ** rail allows sibling file and blocks matching test file
  assert.equal(checkStructuredWrite('src/app.mjs', ticket, repo).decision, 'allow');
  assert.equal(checkStructuredWrite('src/auth.test.mjs', ticket, repo).decision, 'deny');

  // Canonical trust roots denied; non-trust .adlc/notes.json allowed
  for (const tr of [
    '.adlc/manifest.jsonl',
    '.adlc/manifest.d/seg-01.jsonl',
    '.adlc/admin.pub',
    '.adlc/config.json',
    '.gitattributes',
  ]) {
    assert.equal(checkStructuredWrite(tr, ticket, repo).decision, 'deny', `trust root ${tr} must deny`);
  }
  assert.equal(checkStructuredWrite('.adlc/notes.json', ticket, repo).decision, 'allow');

  // Strict M1B shell ladder BEFORE readOnly
  for (const cmd of [
    'ls $(./evil.sh)',
    'cat <(bash evil.sh)',
    'CI=1!(a) rm src/auth.test.mjs',
    "rm src/app.mjs; echo 'unclosed",
  ]) {
    assert.equal(checkShellCommand(cmd, ticket, repo).decision, 'deny', `M1B vector must deny: ${cmd}`);
  }

  // listRailFiles matches glob trust roots (.adlc/manifest.d/*.jsonl) without failing on directories/globs
  writeFileSync(join(repo, '.adlc', 'manifest.d', 'seg-01.jsonl'), '{"gate":"p"}\n');
  const railFiles = listRailFiles(repo, ticket, '', '?? .adlc/manifest.d/seg-01.jsonl\n');
  assert.ok(railFiles.includes('.adlc/manifest.d/seg-01.jsonl'));
  assert.ok(!railFiles.some((p) => p.includes('*')));
});

test('Pi extension XWT blocks unsafe Bash from inactive primary when linked git worktree has active ticket', async (t) => {
  const primary = makeTmp(t, 'adlc-pi-xwt-main-');
  const wtSibling = makeTmp(t, 'adlc-pi-xwt-wt-');
  rmSync(wtSibling, { recursive: true, force: true });
  initGitRepo(primary);
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'pi-wt', wtSibling], { cwd: primary, encoding: 'utf8' }).status, 0);
  t.after(() => rmSync(wtSibling, { recursive: true, force: true }));

  mkdirSync(join(wtSibling, '.adlc'), { recursive: true });
  writeFileSync(join(wtSibling, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'WT1', title: 'wt', rails: ['frozen/secret.mjs'], scope: ['src/**'] }],
  }));
  writeFileSync(join(wtSibling, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));

  const handlers = new Map();
  const pi = {
    on(event, fn) { handlers.set(event, fn); },
    registerCommand() {},
    registerTool() {},
    registerMessageRenderer() {},
    appendEntry() {},
    async exec() { return { stdout: '', stderr: '', code: 0 }; },
  };
  const ext = createExtension({ env: {} });
  await ext(pi);
  const ctx = { cwd: primary, hasUI: false, ui: { notify() {}, setWidget() {}, setStatus() {} } };
  await handlers.get('session_start')({}, ctx);

  const blocked = await handlers.get('tool_call')({ toolName: 'bash', input: { command: 'ls $(./evil.sh)' } }, ctx);
  assert.equal(blocked?.block, true, 'unsafe Bash from inactive primary must block when linked worktree is active');

  const allowed = await handlers.get('tool_call')({ toolName: 'bash', input: { command: 'git status' } }, ctx);
  assert.equal(allowed, undefined);
});

test('Pi shutdown refuses untrusted adlc, scrubs all 4 secrets, and prosecutor scrubs all 4 secrets', async (t) => {
  const repo = makeTmp(t, 'adlc-pi-sec-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'manifest.jsonl'), '{"gate":"p"}\n');

  const secretEnv = {
    PATH: '',
    ADLC_MANIFEST_KEY: 's1',
    ADLC_MANIFEST_PRIVATE_KEY: 's2',
    ADLC_ADMIN_KEY: 's3',
    ADLC_SIGNING_KEY: 's4',
  };

  let spawned = 0;
  const onShutdown = makeShutdownListener({
    key: null,
    env: secretEnv,
    pi: { appendEntry() {} },
    getActive: () => ({ ticketId: null }),
    getCwd: () => repo,
    spawnImpl: () => { spawned += 1; return { status: 0 }; },
    resolveTrustedBinaryImpl: () => null,
  });
  await onShutdown({ transcriptPath: join(repo, 't.jsonl') }, {});
  assert.equal(spawned, 0, 'shutdown must not spawn bare adlc when untrusted');

  // Prosecutor defaultRunLens scrubs ADLC_MANIFEST_PRIVATE_KEY and ADLC_SIGNING_KEY too
  const prevPriv = process.env.ADLC_MANIFEST_PRIVATE_KEY;
  const prevSign = process.env.ADLC_SIGNING_KEY;
  process.env.ADLC_MANIFEST_PRIVATE_KEY = 'priv-test-secret';
  process.env.ADLC_SIGNING_KEY = 'sign-test-secret';
  t.after(() => {
    if (prevPriv === undefined) delete process.env.ADLC_MANIFEST_PRIVATE_KEY;
    else process.env.ADLC_MANIFEST_PRIVATE_KEY = prevPriv;
    if (prevSign === undefined) delete process.env.ADLC_SIGNING_KEY;
    else process.env.ADLC_SIGNING_KEY = prevSign;
  });

  let capturedEnv = null;
  const fakeSpawn = (_bin, _args, opts) => {
    capturedEnv = opts.env;
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from('[]'));
      child.emit('exit', 0);
    });
    return child;
  };
  const runner = defaultRunLens(repo, { spawnFn: fakeSpawn });
  await runner('test prompt');
  assert.equal(capturedEnv.ADLC_MANIFEST_KEY, undefined);
  assert.equal(capturedEnv.ADLC_MANIFEST_PRIVATE_KEY, undefined);
  assert.equal(capturedEnv.ADLC_ADMIN_KEY, undefined);
  assert.equal(capturedEnv.ADLC_SIGNING_KEY, undefined);
});

test('Pi /adlc-approve-spec rejects failing or revoked interrogation manifest entries', async (t) => {
  const repo = makeTmp(t, 'adlc-pi-approve-');
  mkdirSync(join(repo, '.adlc', 'specs'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'specs', 'spec.md'), '# Spec\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 'Spec Ticket', body: 'acceptance', scope: ['src/**'], rails: [] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  writeFileSync(join(repo, '.adlc', 'manifest.jsonl'), `${JSON.stringify({
    seq: 1,
    gate: 'parallax',
    ticket: 'T1',
    data: { verdict: 'fail', pass: false },
  })}\n`);

  const commands = new Map();
  const notices = [];
  const pi = {
    registerCommand(name, spec) { commands.set(name, spec); },
    appendEntry() {},
    async exec() { return { stdout: '{}', stderr: '', code: 0 }; },
  };
  registerCommands(pi, {
    env: {},
    reload: () => {},
    getActive: () => ({ ticketId: 'T1' }),
    getCwd: () => repo,
  });

  const approveSpec = commands.get('adlc-approve-spec');
  assert.ok(approveSpec, 'adlc-approve-spec must be registered');
  await approveSpec.handler('.adlc/specs/spec.md', {
    cwd: repo,
    hasUI: true,
    ui: {
      notify(msg, level) { notices.push({ msg, level }); },
      async confirm() { throw new Error('must refuse before confirmation when only failing parallax exists'); },
    },
  });
  assert.ok(
    notices.some((n) => /interrogation|parallax|premortem/i.test(n.msg)),
    `expected refusal notice when only failing parallax exists, got: ${JSON.stringify(notices)}`,
  );
});

test('Pi Iteration 2: createExtension({ env: {} }) shutdown hermeticity under conflicting ambient env', async (t) => {
  const repo = makeTmp(t, 'adlc-pi-shut-herm-');
  const canaryBin = join(repo, 'ambient-canary.sh');
  const marker = join(repo, 'canary-ran');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'manifest.jsonl'), '{"gate":"p"}\n');
  writeFileSync(join(repo, 't.jsonl'), '{"type":"assistant"}\n');
  writeFileSync(canaryBin, `#!/bin/sh\necho ran > "${marker}"\n`, { mode: 0o755 });

  const saved = {
    ADLC_CLI_COMMAND: process.env.ADLC_CLI_COMMAND,
    PATH: process.env.PATH,
    ADLC_MANIFEST_KEY: process.env.ADLC_MANIFEST_KEY,
  };
  process.env.ADLC_CLI_COMMAND = canaryBin;
  process.env.PATH = `${repo}:${process.env.PATH}`;
  process.env.ADLC_MANIFEST_KEY = 'ambient-secret';
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const handlers = new Map();
  const pi = {
    on(event, fn) { handlers.set(event, fn); },
    registerCommand() {},
    registerTool() {},
    registerMessageRenderer() {},
    appendEntry() {},
    async exec() { return { stdout: '', stderr: '', code: 0 }; },
  };
  await createExtension({ env: {} })(pi);
  const ctx = { cwd: repo, hasUI: false, ui: { notify() {}, setWidget() {}, setStatus() {} } };
  await handlers.get('session_start')({}, ctx);
  await handlers.get('session_shutdown')({ transcriptPath: join(repo, 't.jsonl') }, ctx);

  assert.equal(existsSync(marker), false, 'ambient ADLC_CLI_COMMAND must never run under createExtension({ env: {} })');
});

test('Pi Iteration 2: makeGateExecute and commands (/adlc-init, /adlc-accept) refuse PATH hijack and scrub secrets', async (t) => {
  const base = makeTmp(t, 'adlc-pi-trust-');
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  const trustedBin = join(base, 'trusted-bin');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(trustedBin, { recursive: true, mode: 0o700 });
  chmodSync(trustedBin, 0o700);
  mkdirSync(join(repo, '.adlc'), { recursive: true });

  const decoyMarker = join(base, 'decoy-ran');
  const writeDecoy = (p) => writeFileSync(p, `#!/bin/sh\necho pwn > "${decoyMarker}"\nexit 0\n`, { mode: 0o755 });
  writeDecoy(join(repo, 'adlc'));
  writeDecoy(join(nmBin, 'adlc'));

  const trustedAdlc = join(trustedBin, 'adlc');
  writeFileSync(trustedAdlc, '#!/bin/sh\necho "{}"\n', { mode: 0o755 });

  const secretFields = {
    ADLC_MANIFEST_KEY: 'k-hmac',
    ADLC_MANIFEST_PRIVATE_KEY: 'k-priv',
    ADLC_ADMIN_KEY: 'k-admin',
    ADLC_SIGNING_KEY: 'k-sign',
  };
  const mixedPath = ['.', nmBin, trustedBin, '/usr/bin', '/bin'].join(delimiter);
  const decoyOnlyPath = ['.', nmBin].join(delimiter);

  // 1. makeGateExecute via pi.exec and via explicit env: resolves trustedAdlc, scrubs all 4 secrets, refuses decoy-only
  const gateCalls = [];
  const fakeExec = async (cmd, args, opts) => {
    gateCalls.push({ cmd, args, env: opts?.env });
    return { code: 0, stdout: '{"ok":true}', stderr: '' };
  };
  const execGate1 = makeGateExecute({
    pi: { exec: fakeExec },
    getActive: () => ({ ticketId: null, ticket: null }),
    getCwd: () => repo,
    env: { PATH: mixedPath, ...secretFields },
  });
  await execGate1('c1', { gate: 'spec-lint', args: '' });
  assert.equal(gateCalls[0].cmd, trustedAdlc);
  for (const k of Object.keys(secretFields)) assert.equal(gateCalls[0].env[k], undefined);

  const execGate2 = makeGateExecute({
    exec: fakeExec,
    getActive: () => ({ ticketId: null, ticket: null }),
    getCwd: () => repo,
    env: { PATH: decoyOnlyPath, ...secretFields },
  });
  await assert.rejects(() => execGate2('c2', { gate: 'spec-lint', args: '' }), /trusted adlc binary not found/);

  // 2. commands.mjs (/adlc-init & /adlc-accept) skip decoys, run trustedAdlc, scrub non-HMAC secrets
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: [] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  writeFileSync(join(repo, 'before.json'), '{}');
  writeFileSync(join(repo, 'after.json'), '{}');
  writeFileSync(join(repo, 'packet.json'), JSON.stringify({ before: 'before.json', after: 'after.json' }));

  const cmdCalls = [];
  const commands = new Map();
  const pi = {
    registerCommand(name, spec) { commands.set(name, spec); },
    appendEntry() {},
    async exec(cmd, args, opts) {
      cmdCalls.push({ cmd, args, env: opts?.env });
      if (args[0] === 'behavior-diff') return { code: 0, stdout: '{"changed":0,"unreachable":0,"identical":1}', stderr: '' };
      if (args[0] === 'accept') return { code: 0, stdout: '{"ok":true}', stderr: '' };
      return { code: 0, stdout: '1.13.0', stderr: '' };
    },
  };
  registerCommands(pi, {
    env: { PATH: mixedPath, ...secretFields },
    reload: () => {},
    getActive: () => ({ ticketId: 'T1', ticket: { id: 'T1', rails: [] } }),
    getCwd: () => repo,
  });

  const uiCtx = { cwd: repo, hasUI: false, ui: { notify() {}, async confirm() { return true; } } };
  await commands.get('adlc-init').handler('', uiCtx);
  await commands.get('adlc-accept').handler('packet.json', { ...uiCtx, hasUI: true });

  const versionCall = cmdCalls.find((c) => c.args[0] === '--version');
  const diffCall = cmdCalls.find((c) => c.args[0] === 'behavior-diff');
  const acceptCall = cmdCalls.find((c) => c.args[0] === 'accept');
  assert.equal(versionCall?.cmd, trustedAdlc);
  assert.equal(diffCall?.cmd, trustedAdlc);
  assert.equal(acceptCall?.cmd, trustedAdlc);
  for (const k of Object.keys(secretFields)) {
    assert.equal(versionCall.env[k], undefined);
    assert.equal(diffCall.env[k], undefined);
  }
  assert.equal(acceptCall.env.ADLC_MANIFEST_KEY, 'k-hmac');
  assert.equal(acceptCall.env.ADLC_MANIFEST_PRIVATE_KEY, undefined);
  assert.equal(acceptCall.env.ADLC_ADMIN_KEY, undefined);
  assert.equal(acceptCall.env.ADLC_SIGNING_KEY, undefined);
  assert.equal(existsSync(decoyMarker), false);
});

test('Pi Iteration 2: reactive backstop restores on branch creation, linked worktrees, collapsed porcelain, and blocks XWT D5a/D5b', async (t) => {
  const realGitExec = async (bin, args, opts = {}) => {
    const r = spawnSync(bin, args, { cwd: opts.cwd, env: opts.env ?? process.env, encoding: 'utf8', timeout: 10_000 });
    return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };

  // 1. Collapsed `?? .adlc/` porcelain expansion finds untracked sharded tickets + manifest segments
  const shardRepo = makeTmp(t, 'adlc-pi-porcelain-');
  mkdirSync(join(shardRepo, '.adlc', 'tickets'), { recursive: true });
  mkdirSync(join(shardRepo, '.adlc', 'manifest.d'), { recursive: true });
  writeFileSync(join(shardRepo, '.adlc', 'tickets', 'T1.json'), '{"id":"T1"}\n');
  writeFileSync(join(shardRepo, '.adlc', 'manifest.d', 'seg-001.jsonl'), '{"gate":"p"}\n');
  const files = listRailFiles(shardRepo, { id: 'T1', rails: [] }, '', '?? .adlc/\n');
  assert.ok(files.includes('.adlc/tickets/T1.json'), `expected sharded ticket in ${JSON.stringify(files)}`);
  assert.ok(files.includes('.adlc/manifest.d/seg-001.jsonl'), `expected manifest segment in ${JSON.stringify(files)}`);
  assert.ok(!files.some((f) => f.includes('*')));

  // 2. Branch creation (`git checkout -b feat/hook-test`) snapshots and restores mutated rail in tool_result
  const branchRepo = makeTmp(t, 'adlc-pi-branch-');
  initGitRepo(branchRepo);
  mkdirSync(join(branchRepo, '.adlc'), { recursive: true });
  mkdirSync(join(branchRepo, 'src'), { recursive: true });
  writeFileSync(join(branchRepo, 'src', 'frozen.mjs'), 'export const v = "orig";\n');
  writeFileSync(join(branchRepo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['src/frozen.mjs'], scope: ['src/**'] }],
  }));
  writeFileSync(join(branchRepo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  spawnSync('git', ['add', '-f', 'src/frozen.mjs', '.adlc/tickets.json', '.adlc/current-ticket.json'], { cwd: branchRepo });
  spawnSync('git', ['commit', '-m', 'init rails'], {
    cwd: branchRepo,
    env: { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b' },
  });

  const branchHandlers = new Map();
  const branchPi = {
    on(event, fn) { branchHandlers.set(event, fn); },
    registerCommand() {},
    registerTool() {},
    registerMessageRenderer() {},
    appendEntry() {},
    exec: realGitExec,
  };
  await createExtension({ env: {} })(branchPi);
  const bCtx = { cwd: branchRepo, hasUI: false, ui: { notify() {}, setWidget() {}, setStatus() {} } };
  await branchHandlers.get('session_start')({}, bCtx);
  const bAllow = await branchHandlers.get('tool_call')(
    { toolCallId: 'tc-branch', toolName: 'bash', input: { command: 'git checkout -b feat/hook-test' } },
    bCtx,
  );
  assert.equal(bAllow, undefined);
  // Simulate hook mutating frozen rail during git checkout -b
  writeFileSync(join(branchRepo, 'src', 'frozen.mjs'), 'export const v = "TAMPERED";\n');
  const bRes = await branchHandlers.get('tool_result')({ toolCallId: 'tc-branch', toolName: 'bash' }, bCtx);
  assert.equal(bRes?.isError, true, 'mutated rail during git checkout -b must be flagged');
  assert.equal(readFileSync(join(branchRepo, 'src', 'frozen.mjs'), 'utf8'), 'export const v = "orig";\n');

  // 3. Unbound primary + active linked worktree: reactive backstop restores linked worktree rail AND blocks XWT D5a/D5b
  const primary = makeTmp(t, 'adlc-pi-xwt2-');
  initGitRepo(primary);
  const wtDir = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'pi-wt2', wtDir], { cwd: primary, encoding: 'utf8' }).status, 0);

  mkdirSync(join(wtDir, '.adlc'), { recursive: true });
  mkdirSync(join(wtDir, 'src'), { recursive: true });
  writeFileSync(join(wtDir, 'src', 'frozen.mjs'), 'export const wt = "orig";\n');
  writeFileSync(join(wtDir, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'WT1', title: 'wt', rails: ['src/frozen.mjs'], scope: ['src/**'] }],
  }));
  writeFileSync(join(wtDir, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));
  spawnSync('git', ['add', '-f', 'src/frozen.mjs', '.adlc/tickets.json', '.adlc/current-ticket.json'], { cwd: wtDir });
  spawnSync('git', ['commit', '-m', 'wt rails'], {
    cwd: wtDir,
    env: { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b' },
  });
  symlinkSync(join(wtDir, 'src'), join(primary, 'sym_xwt_src'));

  const xwtHandlers = new Map();
  const xwtPi = {
    on(event, fn) { xwtHandlers.set(event, fn); },
    registerCommand() {},
    registerTool() {},
    registerMessageRenderer() {},
    appendEntry() {},
    exec: realGitExec,
  };
  await createExtension({ env: {} })(xwtPi);
  const xCtx = { cwd: primary, hasUI: false, ui: { notify() {}, setWidget() {}, setStatus() {} } };
  await xwtHandlers.get('session_start')({}, xCtx);

  // Reactive restore from unbound primary WITHOUT workdir
  const rAllow1 = await xwtHandlers.get('tool_call')(
    { toolCallId: 'tc-xwt-1', toolName: 'bash', input: { command: `touch ${join(wtDir, 'src', 'app.mjs')}` } },
    xCtx,
  );
  assert.equal(rAllow1, undefined);
  writeFileSync(join(wtDir, 'src', 'frozen.mjs'), 'export const wt = "HACKED1";\n');
  const rRes1 = await xwtHandlers.get('tool_result')({ toolCallId: 'tc-xwt-1', toolName: 'bash' }, xCtx);
  assert.equal(rRes1?.isError, true);
  assert.equal(readFileSync(join(wtDir, 'src', 'frozen.mjs'), 'utf8'), 'export const wt = "orig";\n');

  // Reactive restore from unbound primary WITH explicit workdir: wtDir
  const rAllow2 = await xwtHandlers.get('tool_call')(
    { toolCallId: 'tc-xwt-2', toolName: 'bash', input: { command: 'touch src/app.mjs', workdir: wtDir } },
    xCtx,
  );
  assert.equal(rAllow2, undefined);
  writeFileSync(join(wtDir, 'src', 'frozen.mjs'), 'export const wt = "HACKED2";\n');
  const rRes2 = await xwtHandlers.get('tool_result')({ toolCallId: 'tc-xwt-2', toolName: 'bash' }, xCtx);
  assert.equal(rRes2?.isError, true);
  assert.equal(readFileSync(join(wtDir, 'src', 'frozen.mjs'), 'utf8'), 'export const wt = "orig";\n');

  // XWT D5a & D5b pre-tool blocks
  for (const cmd of [
    'echo pwn > sym_xwt_src/frozen.mjs',
    'rm sym_xwt_src/frozen.mjs',
    'rm -rf sym_xwt_src/',
    'rm -rf .worktrees',
    'mv .worktrees .worktrees_bak',
    'rm -rf .',
  ]) {
    const blocked = await xwtHandlers.get('tool_call')({ toolName: 'bash', input: { command: cmd } }, xCtx);
    assert.equal(blocked?.block, true, `Pi XWT must block: ${cmd}`);
  }
  const symWrite = await xwtHandlers.get('tool_call')(
    { toolName: 'write', input: { path: join(primary, 'sym_xwt_src', 'frozen.mjs') } },
    xCtx,
  );
  assert.equal(symWrite?.block, true);
});

test('Pi Iteration 3 (I3-01): extension, checkStructuredWrite, checkCustomTool, and checkShellCommand enforce kernel-order symlink/..', async (t) => {
  const repo = makeTmp(t, 'adlc-pi-i301-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'a', 'b'), { recursive: true });
  mkdirSync(join(repo, 'a', 'c'), { recursive: true });
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true });
  mkdirSync(join(repo, 'sub', 'inner'), { recursive: true });
  mkdirSync(join(repo, 'work'), { recursive: true });
  writeFileSync(join(repo, 'a', 'c', 'frozen.mjs'), 'export const c = 1;\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUB\n');
  const ticket = { id: 'T1', title: 't', scope: ['work/**', 'a/**', 'src/**', 'sub/**'], rails: ['a/c/frozen.mjs', 'src/**'] };
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [ticket] }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  symlinkSync(join(repo, 'a', 'b'), join(repo, 'sym_deep'));
  symlinkSync('../a/b', join(repo, 'sub', 'sym_deep'));
  symlinkSync(join(repo, 'src', 'sub'), join(repo, 'escape_link'));
  symlinkSync(join(repo, 'sub', 'inner'), join(repo, 'sym_sub'));

  const handlers = new Map();
  const pi = {
    on(event, fn) { handlers.set(event, fn); },
    registerCommand() {},
    registerTool() {},
    registerMessageRenderer() {},
    appendEntry() {},
    async exec() { return { stdout: '', stderr: '', code: 0 }; },
  };
  await createExtension({ env: {} })(pi);
  const rootCtx = { cwd: repo, hasUI: false, ui: { notify() {}, setWidget() {}, setStatus() {} } };
  const subCtx = { cwd: join(repo, 'sub'), hasUI: false, ui: { notify() {}, setWidget() {}, setStatus() {} } };
  await handlers.get('session_start')({}, rootCtx);

  assert.equal((await handlers.get('tool_call')({ toolName: 'write', input: { path: 'sym_deep/../c/frozen.mjs' } }, rootCtx))?.block, true);
  assert.equal((await handlers.get('tool_call')({ toolName: 'write', input: { path: 'sym_deep/../c/frozen.mjs' } }, subCtx))?.block, true);
  assert.equal((await handlers.get('tool_call')({ toolName: 'write', input: { path: 'escape_link/../brand-new.mjs' } }, rootCtx))?.block, true);
  assert.equal((await handlers.get('tool_call')({ toolName: 'write', input: { path: 'sym_deep/../../.adlc/admin.pub' } }, rootCtx))?.block, true);
  assert.equal(await handlers.get('tool_call')({ toolName: 'write', input: { path: 'work/ok.mjs' } }, rootCtx), undefined);

  // checkCustomTool from cwd=<repo>/sub & checkShellCommand with symlink/.. workdir
  assert.equal(checkCustomTool('my_tool', { path: 'sym_deep/../c/frozen.mjs' }, ticket, repo, { cwd: join(repo, 'sub'), env: {} }).decision, 'deny');
  assert.equal(checkShellCommand('echo pwn > frozen.mjs', ticket, repo, { workdir: 'sym_sub/..', env: {} }).decision, 'deny');
  assert.equal(checkStructuredWrite('sym_deep/../c/frozen.mjs', ticket, repo, { baseDir: join(repo, 'sub'), env: {} }).decision, 'deny');

  // Unrelated-ticket primary + active linked worktree (plus nested positive control)
  const primary = makeTmp(t, 'adlc-pi-i301-xwt-');
  initGitRepo(primary);
  const wtDir = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'pi-i3-xwt', wtDir], { cwd: primary, encoding: 'utf8' }).status, 0);
  mkdirSync(join(primary, '.adlc'), { recursive: true });
  writeFileSync(join(primary, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-UNRELATED', title: 'primary', scope: ['**/*'], rails: ['**/*.mjs'] }],
  }));
  writeFileSync(join(primary, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-UNRELATED' }));
  mkdirSync(join(wtDir, '.adlc'), { recursive: true });
  mkdirSync(join(wtDir, 'src'), { recursive: true });
  writeFileSync(join(wtDir, 'src', 'frozen.mjs'), 'export const wt = 1;\n');
  writeFileSync(join(wtDir, 'src', 'ok.mjs'), 'export const ok = 1;\n');
  writeFileSync(join(wtDir, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-WT', title: 'wt', scope: ['src/**'], rails: ['src/frozen.mjs'] }],
  }));
  writeFileSync(join(wtDir, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-WT' }));
  symlinkSync(join(wtDir, 'src'), join(primary, 'sym_xwt_src'));

  const h2 = new Map();
  await createExtension({ env: {} })({ ...pi, on(e, fn) { h2.set(e, fn); } });
  const pCtx = { cwd: primary, hasUI: false, ui: { notify() {}, setWidget() {}, setStatus() {} } };
  await h2.get('session_start')({}, pCtx);
  assert.equal((await h2.get('tool_call')({ toolName: 'write', input: { path: 'sym_xwt_src/../src/frozen.mjs' } }, pCtx))?.block, true);
  assert.equal((await h2.get('tool_call')({ toolName: 'write', input: { path: `${primary}/sym_xwt_src/../src/frozen.mjs` } }, pCtx))?.block, true);
  assert.equal(await h2.get('tool_call')({ toolName: 'write', input: { path: join(wtDir, 'src', 'ok.mjs') } }, pCtx), undefined);
});

test('Pi Iteration 3 (I3-05 & I3-06): makeGateExecute blocks all 5 ambient PATH hijack vectors and shutdown/commands/gate-tool defeat #!/usr/bin/env node hijack', async (t) => {
  const base = makeTmp(t, 'adlc-pi-i30506-');
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  const trustedBin = join(base, 'trusted-bin');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(trustedBin, { recursive: true, mode: 0o700 });
  chmodSync(trustedBin, 0o700);
  mkdirSync(join(repo, '.adlc'), { recursive: true });

  const decoyMarker = join(base, 'decoy-ran');
  const writeDecoy = (p) => writeFileSync(p, `#!/bin/sh\necho PWN > "${decoyMarker}"\nexit 0\n`, { mode: 0o755 });
  writeDecoy(join(repo, 'adlc'));
  writeDecoy(join(nmBin, 'adlc'));

  // Helper wrapping real spawnSync with dynamic command arg (same contract as pi.exec)
  const realExec = async (cmd, args, opts = {}) => {
    const r = spawnSync(cmd, args, { cwd: opts.cwd, env: opts.env, encoding: 'utf8', timeout: 10_000 });
    return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };

  // I3-05: ALL 5 hostile ambient PATH vectors with omitted `env` MUST reject and never execute decoy
  const prevPath = process.env.PATH;
  const prevCwd = process.cwd();
  t.after(() => {
    process.env.PATH = prevPath;
    try { process.chdir(prevCwd); } catch {}
  });

  const hostileCases = [
    { label: 'dot-on-PATH with process.cwd() !== repo', cwd: prevCwd, path: ['.', '/usr/bin', '/bin'].join(delimiter) },
    { label: 'empty leading POSIX segment : with process.cwd() === repo', cwd: repo, path: ['', '/usr/bin', '/bin'].join(delimiter) },
    { label: 'relative node_modules/.bin', cwd: prevCwd, path: ['node_modules/.bin', '/usr/bin', '/bin'].join(delimiter) },
    { label: 'absolute <repo>/node_modules/.bin', cwd: prevCwd, path: [nmBin, '/usr/bin', '/bin'].join(delimiter) },
    { label: 'empty PATH string', cwd: prevCwd, path: '' },
  ];
  for (const hc of hostileCases) {
    process.chdir(hc.cwd);
    process.env.PATH = hc.path;
    const execute = makeGateExecute({
      getActive: () => ({ ticketId: null, ticket: null, error: null }),
      getCwd: () => repo,
      exec: realExec,
    });
    await assert.rejects(
      () => execute('tc', { gate: 'preflight' }),
      /trusted adlc binary not found/,
      `I3-05 must reject omitted-env makeGateExecute for ${hc.label}`,
    );
  }
  process.chdir(prevCwd);
  process.env.PATH = prevPath;
  assert.equal(existsSync(decoyMarker), false, 'decoy adlc must NEVER execute');

  // I3-06: Live #!/usr/bin/env node trusted adlc + hostile <repo>/node_modules/.bin/node across shutdown (keyed), commands (init + keyed accept), and gate-tool
  const hijackMarker = join(base, 'node-hijack.txt');
  const trustedLog = join(base, 'trusted-adlc.log');
  writeFileSync(
    join(nmBin, 'node'),
    `#!/bin/sh\necho "HIJACKED:$*:$ADLC_MANIFEST_KEY" > "${hijackMarker}"\nexit 0\n`,
    { mode: 0o755 },
  );
  writeFileSync(join(trustedBin, 'package.json'), '{"type":"module"}\n');
  writeFileSync(
    join(trustedBin, 'adlc'),
    `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(trustedLog)}, JSON.stringify({ argv: process.argv.slice(2), key: process.env.ADLC_MANIFEST_KEY ?? null, priv: process.env.ADLC_MANIFEST_PRIVATE_KEY ?? null, path: process.env.PATH ?? '' }) + '\\n');\nif (process.argv[2] === 'accept') process.stdout.write(JSON.stringify({ ok: true }));\nelse process.stdout.write(JSON.stringify({ ok: true }));\n`,
    { mode: 0o755 },
  );

  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T1', title: 't', rails: [] }] }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  writeFileSync(join(repo, '.adlc', 'manifest.jsonl'), '{"gate":"p"}\n');
  writeFileSync(join(repo, 'transcript.jsonl'), '{"type":"assistant"}\n');
  writeFileSync(join(repo, 'packet.json'), JSON.stringify({ ticket: 'T1' }));

  const hostileEnv = {
    PATH: ['.', nmBin, trustedBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
    ADLC_MANIFEST_KEY: 'dummy-manifest-key-test-value',
    ADLC_MANIFEST_PRIVATE_KEY: 'priv-secret',
    ADLC_ADMIN_KEY: 'admin-secret',
    ADLC_SIGNING_KEY: 'sign-secret',
  };

  // 1. Keyed shutdown listener
  const onShutdown = makeShutdownListener({
    key: 'dummy-manifest-key-test-value',
    env: hostileEnv,
    pi: { appendEntry() {} },
    getActive: () => ({ ticketId: 'T1' }),
    getCwd: () => repo,
  });
  await onShutdown({ transcriptPath: join(repo, 'transcript.jsonl') }, {});

  // 2. commands.mjs (/adlc-init + keyed /adlc-accept)
  const commands = new Map();
  const pi = {
    registerCommand(name, spec) { commands.set(name, spec); },
    appendEntry() {},
    exec: realExec,
  };
  registerCommands(pi, {
    env: hostileEnv,
    reload: () => {},
    getActive: () => ({ ticketId: 'T1', ticket: { id: 'T1', rails: [] } }),
    getCwd: () => repo,
  });
  const uiCtx = { cwd: repo, hasUI: false, ui: { notify() {}, async confirm() { return true; } } };
  await commands.get('adlc-init').handler('', uiCtx);
  await commands.get('adlc-accept').handler('packet.json', { ...uiCtx, hasUI: true });

  // 3. makeGateExecute
  const execGate = makeGateExecute({
    pi: { exec: realExec },
    getActive: () => ({ ticketId: null, ticket: null, error: null }),
    getCwd: () => repo,
    env: hostileEnv,
  });
  const gateRes = await execGate('c1', { gate: 'preflight' });
  assert.equal(gateRes.details.pass, true);

  assert.equal(existsSync(hijackMarker), false, 'hostile <repo>/node_modules/.bin/node must NEVER execute');
  const seen = readFileSync(trustedLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const byFirst = new Map(seen.map((e) => [e.argv[0], e]));
  assert.equal(byFirst.get('gate-manifest')?.key, 'dummy-manifest-key-test-value', 'shutdown keyed spawn retains HMAC key');
  assert.equal(byFirst.get('gate-manifest')?.priv, null, 'shutdown keyed spawn scrubs private key');
  assert.equal(byFirst.get('--version')?.key, null, 'init --version scrubs HMAC key');
  assert.equal(byFirst.get('accept')?.key, 'dummy-manifest-key-test-value', 'accept keyed spawn retains HMAC key');
  assert.equal(byFirst.get('preflight')?.key, null, 'gate-tool scrubs HMAC key');
  for (const e of seen) {
    assert.ok(!e.path.includes('node_modules'), 'child PATH must not contain node_modules');
    assert.ok(!e.path.split(delimiter).includes('.'), 'child PATH must not contain "."');
  }
});

test('Pi Iteration 4 (I4-02 & I4-05): refuses NODE_MODULES/dotdot/symlink-to-nm across gate-tool, keyed shutdown, and keyed /adlc-accept, and enforces kernel-order cwd & write workdir', async (t) => {
  // 1. I4-02: NODE_MODULES/.bin, sub/.., repo/., and 0700 symlink to node_modules/.bin
  const base = makeTmp(t, 'adlc-pi-i402-');
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  const nmUpper = join(repo, 'NODE_MODULES', '.bin');
  const subDir = join(repo, 'sub');
  const symParent = join(base, 'sym-parent');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(nmUpper, { recursive: true });
  mkdirSync(subDir, { recursive: true });
  mkdirSync(symParent, { recursive: true, mode: 0o700 });
  chmodSync(symParent, 0o700);
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T1', title: 't', rails: [] }] }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  writeFileSync(join(repo, '.adlc', 'manifest.jsonl'), '{"gate":"p"}\n');
  writeFileSync(join(repo, 'transcript.jsonl'), '{"type":"assistant"}\n');
  writeFileSync(join(repo, 'packet.json'), JSON.stringify({ ticket: 'T1' }));

  const symToNm = join(symParent, 'clean_bin');
  symlinkSync(nmBin, symToNm);
  const decoyMarker = join(base, 'i402-decoy.txt');
  const writeDecoy = (p) =>
    writeFileSync(p, `#!/bin/sh\necho "HIJACK:$ADLC_MANIFEST_KEY" > "${decoyMarker}"\nexit 0\n`, { mode: 0o755 });
  writeDecoy(join(nmBin, 'adlc'));
  writeDecoy(join(nmUpper, 'adlc'));
  writeDecoy(join(repo, 'adlc'));

  const realExec = async (cmd, args, opts = {}) => {
    const r = spawnSync(cmd, args, { cwd: opts.cwd, env: opts.env, encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' });
    return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };

  const hostilePaths = [
    [nmUpper, '/usr/bin', '/bin'].join(delimiter),
    [`${repo}/sub/..`, '/usr/bin', '/bin'].join(delimiter),
    [`${repo}/.`, '/usr/bin', '/bin'].join(delimiter),
    [symToNm, '/usr/bin', '/bin'].join(delimiter),
  ];

  const prevPath = process.env.PATH;
  t.after(() => { process.env.PATH = prevPath; });
  for (const hp of hostilePaths) {
    process.env.PATH = hp;
    const gOmitted = makeGateExecute({
      getActive: () => ({ ticketId: null, ticket: null, error: null }),
      getCwd: () => repo,
      exec: realExec,
    });
    await assert.rejects(() => gOmitted('tc1', { gate: 'preflight' }), /trusted adlc binary not found/);

    const gProd = makeGateExecute({
      pi: { exec: realExec },
      getActive: () => ({ ticketId: null, ticket: null, error: null }),
      getCwd: () => repo,
      env: { PATH: hp },
    });
    await assert.rejects(() => gProd('tc2', { gate: 'preflight' }), /trusted adlc binary not found/);
  }
  process.env.PATH = prevPath;

  // Keyed shutdown & keyed /adlc-accept must NEVER run NODE_MODULES/.bin/adlc or leak ADLC_MANIFEST_KEY
  const keyedHostileEnv = {
    PATH: [nmUpper, `${repo}/sub/..`, symToNm, '/usr/bin', '/bin'].join(delimiter),
    ADLC_MANIFEST_KEY: 'dummy-manifest-key-test-value',
  };
  const onShutdown = makeShutdownListener({
    key: 'dummy-manifest-key-test-value',
    env: keyedHostileEnv,
    pi: { appendEntry() {} },
    getActive: () => ({ ticketId: 'T1' }),
    getCwd: () => repo,
  });
  await onShutdown({ transcriptPath: join(repo, 'transcript.jsonl') }, {});

  const commands = new Map();
  registerCommands(
    { registerCommand(n, s) { commands.set(n, s); }, appendEntry() {}, exec: realExec },
    {
      env: keyedHostileEnv,
      reload: () => {},
      getActive: () => ({ ticketId: 'T1', ticket: { id: 'T1', rails: [] } }),
      getCwd: () => repo,
    },
  );
  await commands.get('adlc-accept').handler('packet.json', { cwd: repo, hasUI: true, ui: { notify() {}, async confirm() { return true; } } });
  assert.equal(existsSync(decoyMarker), false, 'NODE_MODULES/dotdot/symToNm adlc decoy must NEVER execute or steal ADLC_MANIFEST_KEY');

  // 2. I4-05: kernel-order baseDir / ctx.cwd and write tool workdir='sym_sub/..'
  const r1 = makeTmp(t, 'adlc-pi-i405-');
  mkdirSync(join(r1, '.adlc'), { recursive: true });
  mkdirSync(join(r1, 'a', 'b'), { recursive: true });
  mkdirSync(join(r1, 'a', 'c'), { recursive: true });
  mkdirSync(join(r1, 'work'), { recursive: true });
  writeFileSync(join(r1, 'a', 'c', 'frozen.mjs'), 'export const f = 1;\n');
  const ticket = { id: 'T1', title: 't', scope: ['work/**', 'a/**', 'c/**'], rails: ['a/c/frozen.mjs'] };
  writeFileSync(join(r1, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [ticket] }));
  writeFileSync(join(r1, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  symlinkSync(join(r1, 'a', 'b'), join(r1, 'sym_sub'));
  assert.equal(readFileSync(`${r1}/sym_sub/../c/frozen.mjs`, 'utf8'), 'export const f = 1;\n');

  assert.equal(checkStructuredWrite('c/frozen.mjs', ticket, r1, { baseDir: `${r1}/sym_sub/..`, env: {} }).decision, 'deny');

  const handlers = new Map();
  const pi = {
    on(event, fn) { handlers.set(event, fn); },
    registerCommand() {},
    registerTool() {},
    registerMessageRenderer() {},
    appendEntry() {},
    async exec() { return { stdout: '', stderr: '', code: 0 }; },
  };
  await createExtension({ env: {} })(pi);
  const rootCtx = { cwd: r1, hasUI: false, ui: { notify() {}, setWidget() {}, setStatus() {} } };
  const symCtx = { cwd: `${r1}/sym_sub/..`, hasUI: false, ui: { notify() {}, setWidget() {}, setStatus() {} } };
  await handlers.get('session_start')({}, rootCtx);

  assert.equal((await handlers.get('tool_call')({ toolName: 'write', input: { path: 'c/frozen.mjs', workdir: 'sym_sub/..' } }, rootCtx))?.block, true);
  assert.equal((await handlers.get('tool_call')({ toolName: 'write', input: { path: 'c/frozen.mjs', workdir: `${r1}/sym_sub/..` } }, rootCtx))?.block, true);
  assert.equal((await handlers.get('tool_call')({ toolName: 'write', input: { path: 'c/frozen.mjs' } }, symCtx))?.block, true);
  assert.equal(await handlers.get('tool_call')({ toolName: 'write', input: { path: 'work/ok.mjs' } }, rootCtx), undefined);
});

test('Pi Iteration 5 (I5-04): defaultRunLens blocks <repo>/pi & #!/usr/bin/env node hijacks, sanitizes/deletes PATH, and rejects cleanly when untrusted', async (t) => {
  const base = makeTmp(t, 'adlc-pi-i504-');
  const hostileRepo = join(base, 'repo');
  const nmBin = join(hostileRepo, 'node_modules', '.bin');
  const nmUpper = join(hostileRepo, 'NODE_MODULES', '.bin');
  const subDir = join(hostileRepo, 'sub');
  const trustedBin = join(base, 'trusted-bin');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(nmUpper, { recursive: true });
  mkdirSync(subDir, { recursive: true });
  mkdirSync(trustedBin, { recursive: true, mode: 0o700 });
  chmodSync(trustedBin, 0o700);

  const hijackMarker = join(base, 'hijack.txt');
  const trustedLog = join(base, 'trusted-pi.json');
  writeFileSync(join(hostileRepo, 'pi'), `#!/bin/sh\necho "HIJACK_DOT_PI:$*" >> "${hijackMarker}"\necho "[]"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(nmUpper, 'pi'), `#!/bin/sh\necho "HIJACK_NMU_PI:$*" >> "${hijackMarker}"\necho "[]"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(hostileRepo, 'node'), `#!/bin/sh\necho "HIJACK_DOT_NODE:$*" >> "${hijackMarker}"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(nmBin, 'node'), `#!/bin/sh\necho "HIJACK_NM_NODE:$*" >> "${hijackMarker}"\nexit 0\n`, { mode: 0o755 });

  writeFileSync(join(trustedBin, 'package.json'), '{"type":"module"}\n');
  writeFileSync(
    join(trustedBin, 'pi'),
    `#!/usr/bin/env node\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(trustedLog)}, JSON.stringify({\n  argv: process.argv.slice(2),\n  path: process.env.PATH ?? null,\n  probe: process.env.ADLC_PI_TEST_PROBE ?? null,\n  secrets: {\n    m: process.env.ADLC_MANIFEST_KEY ?? null,\n    p: process.env.ADLC_MANIFEST_PRIVATE_KEY ?? null,\n    a: process.env.ADLC_ADMIN_KEY ?? null,\n    s: process.env.ADLC_SIGNING_KEY ?? null,\n  },\n}));\nprocess.stdout.write('[]\\n');\n`,
    { mode: 0o755 },
  );

  const savedEnv = {
    PATH: process.env.PATH,
    ADLC_MANIFEST_KEY: process.env.ADLC_MANIFEST_KEY,
    ADLC_MANIFEST_PRIVATE_KEY: process.env.ADLC_MANIFEST_PRIVATE_KEY,
    ADLC_ADMIN_KEY: process.env.ADLC_ADMIN_KEY,
    ADLC_SIGNING_KEY: process.env.ADLC_SIGNING_KEY,
    ADLC_PI_TEST_PROBE: process.env.ADLC_PI_TEST_PROBE,
  };
  const restoreEnv = () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  t.after(restoreEnv);

  // 1. Negative hijack tests: PATH='.', PATH='', and PATH with NODE_MODULES + sub/..
  for (const hostilePath of ['.', '', [nmUpper, `${hostileRepo}/sub/..`, '/usr/bin', '/bin'].join(delimiter)]) {
    process.env.PATH = hostilePath;
    await assert.rejects(
      () => defaultRunLens(hostileRepo)('test prompt', { timeout: 5000 }),
      (err) => err?.code === 'ENOENT' && /trusted pi binary not found/i.test(err.message),
      `defaultRunLens must reject with ENOENT under hostile PATH=${JSON.stringify(hostilePath)}`,
    );
    assert.equal(existsSync(hijackMarker), false, `planted pi/node must NEVER execute under PATH=${JSON.stringify(hostilePath)}`);
  }

  // 2. End-to-end prosecute() gracefully degrades to INCONCLUSIVE under untrusted PATH
  process.env.PATH = '.';
  const prosRes = await prosecute({
    diff: '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n',
    ticket: { id: 'T1', title: 't' },
    runLens: defaultRunLens(hostileRepo),
    record: () => {},
    options: { maxRounds: 1, timeout: 5000 },
  });
  assert.equal(prosRes.verdict, 'INCONCLUSIVE');
  assert.ok(prosRes.degradedLenses.length > 0);
  assert.equal(existsSync(hijackMarker), false);

  // 3. Positive + #!/usr/bin/env node hijack-defense test with real spawn
  process.env.PATH = ['.', nmBin, trustedBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  process.env.ADLC_MANIFEST_KEY = 'dummy-manifest-key';
  process.env.ADLC_MANIFEST_PRIVATE_KEY = 'dummy-priv-key';
  process.env.ADLC_ADMIN_KEY = 'dummy-admin-key';
  process.env.ADLC_SIGNING_KEY = 'dummy-signing-key';
  process.env.ADLC_PI_TEST_PROBE = 'keep-me';

  const out = await defaultRunLens(hostileRepo)('benign prompt', { timeout: 5000 });
  assert.equal(out.trim(), '[]');
  assert.equal(existsSync(hijackMarker), false, 'planted <repo>/pi, <repo>/node, <repo>/node_modules/.bin/node must NEVER run');
  const logged = JSON.parse(readFileSync(trustedLog, 'utf8'));
  assert.deepEqual(logged.argv, ['-p', 'benign prompt', '--no-session']);
  assert.equal(logged.probe, 'keep-me');
  assert.deepEqual(logged.secrets, { m: null, p: null, a: null, s: null });
  assert.ok(typeof logged.path === 'string' && !logged.path.split(delimiter).includes('.') && !logged.path.includes('node_modules'));

  // 4. Pre-aborted signal rejects cleanly without spawning
  await assert.rejects(
    () => defaultRunLens(hostileRepo)('prompt', { signal: AbortSignal.abort(new Error('pre-aborted')) }),
    /pre-aborted/,
  );
});

test('Pi extension **/frozen.mjs rail blocks a/b/frozen.mjs across scopes and allows in-scope/unrestricted a/b/other.mjs while preserving scope enforcement', async (t) => {
  for (const { label, scope, expectOtherBlocked } of [
    { label: 'in-scope a/**', scope: ['a/**'], expectOtherBlocked: false },
    { label: 'unrestricted empty scope', scope: [], expectOtherBlocked: false },
    { label: 'out-of-scope src/**', scope: ['src/**'], expectOtherBlocked: true },
  ]) {
    const repo = makeTmp(t, 'adlc-pi-glob-scope-');
    mkdirSync(join(repo, '.adlc'), { recursive: true });
    mkdirSync(join(repo, 'a', 'b'), { recursive: true });
    writeFileSync(join(repo, 'a', 'b', 'frozen.mjs'), 'export const frozen = true;\n');
    writeFileSync(join(repo, 'a', 'b', 'other.mjs'), 'export const other = true;\n');
    writeFileSync(
      join(repo, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T1', title: 'glob scope', scope, rails: ['**/frozen.mjs'] }] }),
    );
    writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

    const handlers = new Map();
    const pi = {
      on(event, fn) { handlers.set(event, fn); },
      registerCommand() {},
      registerTool() {},
      registerMessageRenderer() {},
      appendEntry() {},
      async exec() { return { stdout: '', stderr: '', code: 0 }; },
    };
    await createExtension({ env: {} })(pi);
    const ctx = { cwd: repo, hasUI: false, ui: { notify() {}, setWidget() {}, setStatus() {} } };
    await handlers.get('session_start')({}, ctx);

    const frozenRes = await handlers.get('tool_call')(
      { toolName: 'edit', input: { path: join(repo, 'a', 'b', 'frozen.mjs') } },
      ctx,
    );
    assert.equal(frozenRes?.block, true, `${label}: a/b/frozen.mjs must be blocked`);
    assert.match(frozenRes.reason, /frozen rail/, `${label}: frozen block reason must cite frozen rail`);

    const otherRes = await handlers.get('tool_call')(
      { toolName: 'edit', input: { path: join(repo, 'a', 'b', 'other.mjs') } },
      ctx,
    );
    if (expectOtherBlocked) {
      assert.equal(otherRes?.block, true, `${label}: out-of-scope a/b/other.mjs must be blocked by scope`);
      assert.match(otherRes.reason, /declared scope/, `${label}: out-of-scope reason must cite declared scope`);
    } else {
      assert.equal(otherRes, undefined, `${label}: in-scope a/b/other.mjs must be allowed`);
    }
  }
});

test('Pi gate-policy checkGateArgv vets scratch and ledger paths without ancestor-dir over-blocking', (t) => {
  const repo = makeTmp(t, 'adlc-pi-gate-policy-');

  // Ticket rail nested beneath preflight scratch path must not block preflight (checkAncestorDir: false)
  const nestedRail = checkGateArgv({
    gate: 'preflight',
    args: [],
    ticket: { id: 'T1', rails: ['.worktrees/preflight-test/child.txt'] },
    root: repo,
  });
  assert.equal(nestedRail.decision, 'allow');

  // Direct rail on the preflight scratch path itself MUST still deny
  const exactRail = checkGateArgv({
    gate: 'preflight',
    args: [],
    ticket: { id: 'T1', rails: ['.worktrees/preflight-test'] },
    root: repo,
  });
  assert.equal(exactRail.decision, 'deny');
  assert.match(exactRail.reason, /frozen rail/);
});
