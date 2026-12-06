import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkShellCommand, checkStructuredWrite } from '../lib/rails-checker.mjs';
import { listRailFiles } from '../lib/reactive-gate.mjs';
import { makeShutdownListener } from '../lib/shutdown.mjs';
import { defaultRunLens } from '../lib/prosecutor.mjs';
import { createExtension } from '../lib/extension.mjs';
import { registerCommands } from '../lib/commands.mjs';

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
