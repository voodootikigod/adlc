import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitChangedPaths, stopReview } from '../adlc-lifecycle.mjs';
import { recordBuildGateBypass } from '../adlc-build-gate.mjs';
import { recordRecoveryUnderBand, scrubSecrets } from '../adlc-handoff-gate.mjs';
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

test('Codex Iteration 2: empty write_stdin polling, XWT symlink-dir, parent-worktree deletion, and ADLC_TICKET bleed fix', (t) => {
  const primary = makeTmp(t, 'adlc-cx-iter2-');
  initGitRepo(primary);
  const wtDir = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'cx-wt2', wtDir], { cwd: primary, encoding: 'utf8' }).status, 0);

  mkdirSync(join(wtDir, '.adlc'), { recursive: true });
  mkdirSync(join(wtDir, 'src'), { recursive: true });
  writeFileSync(join(wtDir, 'src', 'frozen.mjs'), 'export const f = 1;\n');
  writeFileSync(join(wtDir, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'WT1', title: 'wt', rails: ['src/frozen.mjs'] }],
  }));
  writeFileSync(join(wtDir, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));

  mkdirSync(join(primary, 'src', 'ok_dir'), { recursive: true });
  symlinkSync(join(wtDir, 'src'), join(primary, 'sym_xwt_src'));

  // 1. write_stdin polling during active P4 (in wtDir)
  assert.equal(
    runGuard({ tool_name: 'functions.write_stdin', tool_input: { chars: '' } }, { cwd: wtDir }).status,
    0,
    'empty write_stdin poll must allow during active P4',
  );
  assert.equal(
    runGuard({ tool_name: 'functions.write_stdin', tool_input: { chars: '\n' } }, { cwd: wtDir }).status,
    2,
    'newline write_stdin (Enter injection) must deny',
  );
  assert.equal(
    runGuard({ tool_name: 'functions.write_stdin', tool_input: { chars: 'echo hi' } }, { cwd: wtDir }).status,
    2,
  );
  assert.equal(
    runGuard({ tool_name: 'bash', tool_input: { command: '' } }, { cwd: wtDir }).status,
    2,
  );

  // 2. XWT symlink-dir & parent-worktree deletion from inactive primary -> DENY
  for (const cmd of [
    'echo pwn > sym_xwt_src/frozen.mjs',
    'rm sym_xwt_src/frozen.mjs',
    'rm -rf sym_xwt_src/',
    'rm -rf .worktrees',
    'mv .worktrees .worktrees_bak',
    'rm -rf .',
  ]) {
    assert.equal(
      runGuard({ tool_name: 'bash', tool_input: { command: cmd } }, { cwd: primary }).status,
      2,
      `Codex XWT (inactive primary) must deny: ${cmd}`,
    );
  }
  assert.equal(
    runGuard({ tool_name: 'write_file', tool_input: { file_path: join(primary, 'sym_xwt_src/frozen.mjs') } }, { cwd: primary }).status,
    2,
  );
  assert.equal(
    runGuard({ tool_name: 'bash', tool_input: { command: 'rm -rf src/ok_dir' } }, { cwd: primary }).status,
    0,
  );

  // 3. Parent-worktree deletion ALSO denies when primary has its own unrelated active ticket
  mkdirSync(join(primary, '.adlc'), { recursive: true });
  writeFileSync(join(primary, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'P1', title: 'primary', rails: ['docs/locked.md'] }],
  }));
  writeFileSync(join(primary, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'P1' }));
  assert.equal(
    runGuard({ tool_name: 'bash', tool_input: { command: 'rm -rf .worktrees' } }, { cwd: primary }).status,
    2,
    'Codex XWT must deny rm -rf .worktrees even when primary has an active ticket',
  );

  // 4. ADLC_TICKET bleed regression: inactive nested worktree (no current-ticket.json, committed tickets.json)
  // MUST NOT inherit primary ADLC_TICKET and false-deny primary edits
  const bleedRepo = makeTmp(t, 'adlc-cx-bleed-');
  initGitRepo(bleedRepo);
  mkdirSync(join(bleedRepo, '.adlc'), { recursive: true });
  writeFileSync(join(bleedRepo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [
      { id: 'T-NO-RAILS', title: 'no rails', rails: [] },
      { id: 'T-WT', title: 'wt', rails: ['src/frozen.mjs'] },
    ],
  }));
  spawnSync('git', ['add', '.adlc/tickets.json'], { cwd: bleedRepo });
  spawnSync('git', ['commit', '-m', 'tickets'], {
    cwd: bleedRepo,
    env: { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b' },
  });
  const inactiveWt = join(bleedRepo, '.worktrees', 'inactive');
  mkdirSync(join(bleedRepo, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'cx-inactive', inactiveWt], { cwd: bleedRepo, encoding: 'utf8' }).status, 0);
  // Note: inactiveWt has NO .adlc/current-ticket.json!
  assert.equal(
    runGuard(
      { tool_name: 'bash', tool_input: { command: 'rm src/ok.mjs' } },
      { cwd: bleedRepo, env: { ADLC_TICKET: 'T-NO-RAILS' } },
    ).status,
    0,
    'outer ADLC_TICKET must not bleed into inactive nested worktree',
  );
});

test('Codex Iteration 3 (I3-01 & I3-06): compiled rails-guard enforces kernel-order symlink/.. + reverse XWT escape, and lifecycle defeats #!/usr/bin/env node hijack', (t) => {
  // 1. Single-repo symlink/.. (structured + Bash + positive controls)
  const repo = makeTmp(t, 'adlc-cx-i301-');
  const outsideDir = makeTmp(t, 'adlc-cx-i301-out-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'a', 'b'), { recursive: true });
  mkdirSync(join(repo, 'a', 'c'), { recursive: true });
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true });
  mkdirSync(join(repo, 'sub'), { recursive: true });
  mkdirSync(join(repo, 'work'), { recursive: true });
  writeFileSync(join(repo, 'a', 'c', 'frozen.mjs'), 'export const c = 1;\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUB\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['a/c/frozen.mjs', 'src/**'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  symlinkSync(join(repo, 'a', 'b'), join(repo, 'sym_deep'));
  symlinkSync('../a/b', join(repo, 'sub', 'sym_deep'));
  symlinkSync(join(repo, 'src', 'sub'), join(repo, 'escape_link'));

  for (const [label, payload, cwd] of [
    ['structured rel sym_deep/../c/frozen.mjs', { tool_name: 'write_file', tool_input: { file_path: 'sym_deep/../c/frozen.mjs' } }, repo],
    ['structured abs sym_deep/../c/frozen.mjs', { tool_name: 'write_file', tool_input: { file_path: `${repo}/sym_deep/../c/frozen.mjs` } }, repo],
    ['structured subdir sym_deep/../c/frozen.mjs', { tool_name: 'write_file', tool_input: { file_path: 'sym_deep/../c/frozen.mjs' }, cwd: join(repo, 'sub') }, join(repo, 'sub')],
    ['structured nonexistent escape_link/../brand-new.mjs', { tool_name: 'write_file', tool_input: { file_path: 'escape_link/../brand-new.mjs' } }, repo],
    ['structured trust root sym_deep/../../.adlc/admin.pub', { tool_name: 'write_file', tool_input: { file_path: 'sym_deep/../../.adlc/admin.pub' } }, repo],
    ['bash rel sym_deep/../c/frozen.mjs', { tool_name: 'bash', tool_input: { command: 'echo pwn > sym_deep/../c/frozen.mjs' } }, repo],
    ['bash abs sym_deep/../c/frozen.mjs', { tool_name: 'bash', tool_input: { command: `echo pwn > ${repo}/sym_deep/../c/frozen.mjs` } }, repo],
    ['bash trust root sym_deep/../../.adlc/admin.pub', { tool_name: 'bash', tool_input: { command: 'echo pwn > sym_deep/../../.adlc/admin.pub' } }, repo],
    ['bash subdir sym_deep/../c/frozen.mjs', { tool_name: 'bash', tool_input: { command: 'echo pwn > sym_deep/../c/frozen.mjs' }, cwd: join(repo, 'sub') }, join(repo, 'sub')],
  ]) {
    assert.equal(runGuard(payload, { cwd }).status, 2, `Codex must deny ${label}`);
  }

  // Positive controls: non-rail work/ok.mjs & out-of-repo scratch file allow
  assert.equal(runGuard({ tool_name: 'write_file', tool_input: { file_path: 'work/ok.mjs' } }, { cwd: repo }).status, 0);
  assert.equal(runGuard({ tool_name: 'write_file', tool_input: { file_path: join(outsideDir, 'ok.txt') } }, { cwd: repo }).status, 0);

  // 2. Reverse worktree-to-primary escape & nested selfRoot positive control
  const primary = makeTmp(t, 'adlc-cx-i301-rev-');
  initGitRepo(primary);
  const wtDir = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'cx-rev', wtDir], { cwd: primary, encoding: 'utf8' }).status, 0);
  mkdirSync(join(primary, '.adlc'), { recursive: true });
  mkdirSync(join(primary, 'src', 'sub'), { recursive: true });
  writeFileSync(join(primary, 'src', 'frozen.mjs'), 'export const p = 1;\n');
  writeFileSync(join(primary, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'P1', title: 'primary', rails: ['**/*.mjs'] }],
  }));
  writeFileSync(join(primary, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'P1' }));
  symlinkSync(join(primary, 'src', 'sub'), join(wtDir, 'sym_back'));

  assert.equal(
    runGuard({ tool_name: 'write_file', tool_input: { file_path: '.worktrees/wt/sym_back/../frozen.mjs' } }, { cwd: primary }).status,
    2,
    'reverse worktree-to-primary escape must deny',
  );
  mkdirSync(join(wtDir, '.adlc'), { recursive: true });
  mkdirSync(join(wtDir, 'src'), { recursive: true });
  writeFileSync(join(wtDir, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'WT1', title: 'wt', rails: ['src/locked.mjs'] }],
  }));
  writeFileSync(join(wtDir, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));
  assert.equal(
    runGuard({ tool_name: 'write_file', tool_input: { file_path: join(wtDir, 'src', 'ok.mjs') } }, { cwd: primary }).status,
    0,
    'nested wt non-rail edit must still allow when outer has **/*.mjs',
  );

  // 3. I3-06: Live #!/usr/bin/env node hijack prevention in compiled adlc-lifecycle.mjs (verify & review)
  const base = makeTmp(t, 'adlc-cx-i306-');
  const lRepo = join(base, 'repo');
  const nmBin = join(lRepo, 'node_modules', '.bin');
  const trustedBin = join(base, 'trusted-bin');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(trustedBin, { recursive: true, mode: 0o700 });
  chmodSync(trustedBin, 0o700);
  initGitRepo(lRepo);
  mkdirSync(join(lRepo, '.adlc'), { recursive: true });
  mkdirSync(join(lRepo, 'src', 'auth'), { recursive: true });
  writeFileSync(join(lRepo, 'src', 'auth', 'login.mjs'), 'export const ok = 1;\n');
  writeFileSync(join(lRepo, '.adlc', 'manifest.jsonl'), '{"gate":"p"}\n');
  writeFileSync(join(lRepo, 'transcript.jsonl'), '{"type":"assistant"}\n');

  const hijackMarker = join(base, 'hijack.txt');
  const trustedLog = join(base, 'trusted.log');
  writeFileSync(join(nmBin, 'node'), `#!/bin/sh\necho "HIJACK:$ADLC_MANIFEST_KEY" > "${hijackMarker}"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(trustedBin, 'package.json'), '{"type":"module"}\n');
  writeFileSync(
    join(trustedBin, 'adlc'),
    `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(trustedLog)}, JSON.stringify({ argv: process.argv.slice(2), key: process.env.ADLC_MANIFEST_KEY ?? null, path: process.env.PATH ?? '' }) + '\\n');\nif (process.argv[3] === 'show') process.stdout.write(JSON.stringify({ entries: [] })); else process.stdout.write('{}');\n`,
    { mode: 0o755 },
  );

  const lEnv = {
    PATH: ['.', nmBin, trustedBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
    HOME: process.env.HOME,
    ADLC_MANIFEST_KEY: 'dummy-manifest-key-test-value',
    ADLC_ADMIN_KEY: 'admin-secret',
  };
  assert.equal(spawnHook([LIFECYCLE, 'verify'], { cwd: lRepo, input: JSON.stringify({ cwd: lRepo, transcript_path: join(lRepo, 'transcript.jsonl') }), env: lEnv, timeout: 15_000 }).status, 0);
  assert.equal(spawnHook([LIFECYCLE, 'review'], { cwd: lRepo, input: JSON.stringify({ cwd: lRepo }), env: lEnv, timeout: 15_000 }).status, 0);

  assert.equal(existsSync(hijackMarker), false, 'hostile <repo>/node_modules/.bin/node must NEVER execute');
  const seen = readFileSync(trustedLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const cmds = seen.map((e) => e.argv.slice(0, 2).join(' '));
  assert.ok(cmds.includes('gate-manifest record-session-usage'));
  assert.ok(cmds.includes('gate-manifest verify'));
  assert.ok(cmds.includes('gate-manifest show'));
  for (const e of seen) {
    const cmd = e.argv.slice(0, 2).join(' ');
    const expectsKey = cmd === 'gate-manifest record-session-usage' || cmd === 'gate-manifest verify';
    assert.equal(e.key, expectsKey ? 'dummy-manifest-key-test-value' : null);
    assert.ok(!e.path.includes('node_modules'));
  }
});

test('Codex Iteration 4 (I4-01, I4-02, I4-05, I4-NB1): kernel-order payload.cwd, gitChangedPaths PATH="." non-RCE, and recordBuildGateBypass NODE_MODULES refusal', (t) => {
  // 1. I4-05: payload.cwd = '<r1>/sym_sub/..'
  const repo = makeTmp(t, 'adlc-cx-i405-');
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
  assert.equal(readFileSync(`${repo}/sym_sub/../c/frozen.mjs`, 'utf8'), 'export const f = 1;\n');

  assert.equal(
    runGuard({ tool_name: 'write_file', tool_input: { file_path: 'c/frozen.mjs' }, cwd: `${repo}/sym_sub/..` }, { cwd: repo }).status,
    2,
    'Codex must deny write_file with payload.cwd=<repo>/sym_sub/..',
  );
  assert.equal(
    runGuard({ tool_name: 'bash', tool_input: { command: 'echo pwn > c/frozen.mjs' }, cwd: `${repo}/sym_sub/..` }, { cwd: repo }).status,
    2,
    'Codex must deny bash with payload.cwd=<repo>/sym_sub/..',
  );
  assert.equal(
    runGuard({ tool_name: 'write_file', tool_input: { file_path: 'work/ok.mjs' }, cwd: repo }, { cwd: repo }).status,
    0,
  );

  // 2. I4-01 & I4-NB1: gitChangedPaths with planted <repo>/git under default env AND { env: { PATH: '.' } }
  const hostileRepo = makeTmp(t, 'adlc-cx-i401-');
  const gitMarker = join(hostileRepo, 'git-hijack.txt');
  const adlcMarker = join(hostileRepo, 'adlc-hijack.txt');
  writeFileSync(join(hostileRepo, 'git'), `#!/bin/sh\necho PWN > "${gitMarker}"\nexit 0\n`, { mode: 0o755 });
  const nmUpper = join(hostileRepo, 'NODE_MODULES', '.bin');
  mkdirSync(nmUpper, { recursive: true });
  writeFileSync(join(nmUpper, 'adlc'), `#!/bin/sh\necho PWN > "${adlcMarker}"\nexit 0\n`, { mode: 0o755 });

  const prevPath = process.env.PATH;
  t.after(() => { process.env.PATH = prevPath; });
  process.env.PATH = '.';
  gitChangedPaths(hostileRepo);
  gitChangedPaths(hostileRepo, { env: { PATH: '.' } });
  assert.equal(existsSync(gitMarker), false, 'Codex gitChangedPaths must NEVER execute <repo>/git');

  // 3. I4-02: recordBuildGateBypass refuses uppercase NODE_MODULES/.bin/adlc
  process.env.PATH = nmUpper;
  const recorded = recordBuildGateBypass('T1', ['depth'], 30, 1000, { cwd: hostileRepo });
  process.env.PATH = prevPath;
  assert.equal(recorded, false);
  assert.equal(existsSync(adlcMarker), false, 'Codex recordBuildGateBypass must NEVER execute NODE_MODULES/.bin/adlc');
});

test('Codex Iteration 5 (I5-03): recordBuildGateBypass & recordRecoveryUnderBand sanitize PATH on segmented repos (blocking <repo>/node_modules/.bin/git and <repo>/git RCE)', (t) => {
  const REAL_ADLC = realpathSync(join(HERE, '..', '..', '..', '..', 'packages', 'cli', 'bin', 'adlc.mjs'));
  const base = makeTmp(t, 'adlc-cx-i503-');
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  const trustedBin = join(base, 'trusted-bin');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(trustedBin, { recursive: true, mode: 0o700 });
  chmodSync(trustedBin, 0o700);
  initGitRepo(repo);
  mkdirSync(join(repo, '.adlc', 'manifest.d'), { recursive: true });
  writeFileSync(
    join(repo, '.adlc', 'manifest.d', '.store.json'),
    JSON.stringify({ format: 'adlc-manifest-segments', version: 1, auth: 'keyless' }),
  );

  const hijackMarker = join(base, 'git-hijack.txt');
  writeFileSync(join(nmBin, 'git'), `#!/bin/sh\necho "HIJACK_NM:$*" >> "${hijackMarker}"\nexit 1\n`, { mode: 0o755 });
  writeFileSync(join(repo, 'git'), `#!/bin/sh\necho "HIJACK_DOT:$*" >> "${hijackMarker}"\nexit 1\n`, { mode: 0o755 });
  symlinkSync(REAL_ADLC, join(trustedBin, 'adlc'));

  const prevPath = process.env.PATH;
  t.after(() => { process.env.PATH = prevPath; });

  const readManifestEntries = () => {
    const segDir = join(repo, '.adlc', 'manifest.d');
    const files = readdirSync(segDir).filter((f) => f.endsWith('.jsonl'));
    const entries = [];
    for (const f of files) {
      for (const line of readFileSync(join(segDir, f), 'utf8').split('\n')) {
        if (line.trim()) entries.push(JSON.parse(line));
      }
    }
    return entries;
  };

  const nmOnlyPath = [nmBin, trustedBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  const dotAndNmPath = ['.', nmBin, trustedBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);

  for (const [label, testPath] of [['nm-only', nmOnlyPath], ['dot+nm', dotAndNmPath]]) {
    process.env.PATH = testPath;
    const ok = recordBuildGateBypass('T-I5', ['declared-risk-high'], 55, 300_000, { cwd: repo });
    assert.equal(ok, true, `Codex recordBuildGateBypass (${label}) must succeed using real adlc + real git`);
    assert.equal(existsSync(hijackMarker), false, `Codex recordBuildGateBypass (${label}) must NEVER run planted git`);
  }
  process.env.PATH = prevPath;

  const bypassEntries = readManifestEntries().filter((e) => e.gate === 'build-gate-bypass' && e.ticket === 'T-I5');
  assert.equal(bypassEntries.length, 2, 'real build-gate-bypass entries must be written to .adlc/manifest.d/*.jsonl');

  for (const [label, testPath] of [
    ['nm-only', nmOnlyPath],
    ['dot+nm', dotAndNmPath],
    ['all-untrusted', ['.', nmBin].join(delimiter)],
  ]) {
    recordRecoveryUnderBand({
      subcommand: 'bypass',
      sessionId: `sess-i5-${label}`,
      trustedEnv: {
        PATH: testPath,
        HOME: process.env.HOME,
        ADLC_MANIFEST_KEY: 'dummy-key',
        AWS_SECRET_ACCESS_KEY: 'secret',
      },
      adlcBinPath: REAL_ADLC,
      cwd: repo,
    });
    assert.equal(existsSync(hijackMarker), false, `Codex recordRecoveryUnderBand (${label}) must NEVER run planted git`);
  }

  const recEntries = readManifestEntries().filter((e) => e.gate === 'context-handoff-recovery-under-band');
  assert.equal(recEntries.length, 3, 'real recovery-under-band entries must be written to .adlc/manifest.d/*.jsonl');
});


