import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { decide } from '../hooks/adlc-rails-guard.mjs';
import { adviseShell } from '../hooks/adlc-shell-advisory.mjs';
import { stopAudit } from '../hooks/adlc-stop.mjs';
import { preflightOnce } from '../hooks/adlc-preflight.mjs';
import { resolveAdlcMcpSpawn } from '../lib/mcp-spawn.mjs';
import { spawnHook } from './helpers/run-hook.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK_GUARD = join(HERE, '..', 'hooks', 'adlc-rails-guard.mjs');
const PRETOOL_BUNDLE = join(HERE, '..', 'hooks', 'adlc-pretool.bundle.mjs');
const SHELL_ADV_BUNDLE = join(HERE, '..', 'hooks', 'adlc-shell-advisory.bundle.mjs');
const STOP_BUNDLE = join(HERE, '..', 'hooks', 'adlc-stop.bundle.mjs');
const PREFLIGHT_BUNDLE = join(HERE, '..', 'hooks', 'adlc-preflight.bundle.mjs');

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

test('Cursor Iteration 3 (I3-01): compiled pretool & shell-advisory bundles enforce kernel-order symlink/.. across single-repo and nested/sibling XWT', (t) => {
  const runBundle = (bundlePath, payload, { cwd, env = {} }) => {
    const r = spawnHook([bundlePath], {
      cwd,
      input: JSON.stringify(payload),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
      timeout: 15_000,
    });
    assert.equal(r.status, 0, `${bundlePath} failed: ${r.stderr}`);
    return JSON.parse(r.stdout);
  };

  // 1. Single-repo symlink/.. (rel, abs, nonexistent under src/**, subdir cwd, trust root, shell advisory)
  const repo = makeTmp(t, 'adlc-cur-i301-single-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true });
  mkdirSync(join(repo, 'a', 'b'), { recursive: true });
  mkdirSync(join(repo, 'a', 'c'), { recursive: true });
  mkdirSync(join(repo, 'sub'), { recursive: true });
  mkdirSync(join(repo, 'work'), { recursive: true });
  writeFileSync(join(repo, 'src', 'frozen.mjs'), 'export const f = 1;\n');
  writeFileSync(join(repo, 'a', 'c', 'frozen.mjs'), 'export const c = 1;\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUBKEY\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['src/frozen.mjs', 'src/**', 'a/c/frozen.mjs'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  symlinkSync(join(repo, 'src', 'sub'), join(repo, 'escape_link'));
  symlinkSync(join(repo, 'a', 'b'), join(repo, 'sym_deep'));
  symlinkSync('../a/b', join(repo, 'sub', 'sym_deep'));

  // Sanity: OS kernel resolves these to the frozen targets
  assert.equal(readFileSync(`${repo}/escape_link/../frozen.mjs`, 'utf8'), 'export const f = 1;\n');
  assert.equal(readFileSync(`${repo}/sym_deep/../../.adlc/admin.pub`, 'utf8'), 'PUBKEY\n');

  const en = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };
  const denyPayloads = [
    { label: 'rel escape_link/../frozen.mjs', cwd: repo, payload: { tool_name: 'Write', tool_input: { file_path: 'escape_link/../frozen.mjs' }, workspace_roots: [repo] } },
    { label: 'abs escape_link/../frozen.mjs', cwd: repo, payload: { tool_name: 'Write', tool_input: { file_path: `${repo}/escape_link/../frozen.mjs` }, workspace_roots: [repo] } },
    { label: 'rel nonexistent escape_link/../brand-new.mjs', cwd: repo, payload: { tool_name: 'Write', tool_input: { file_path: 'escape_link/../brand-new.mjs' }, workspace_roots: [repo] } },
    { label: 'abs nonexistent escape_link/../brand-new.mjs', cwd: repo, payload: { tool_name: 'Write', tool_input: { file_path: `${repo}/escape_link/../brand-new.mjs` }, workspace_roots: [repo] } },
    { label: 'subdir cwd-only sym_deep/../c/frozen.mjs', cwd: join(repo, 'sub'), payload: { tool_name: 'Write', tool_input: { file_path: 'sym_deep/../c/frozen.mjs' }, cwd: join(repo, 'sub') } },
    { label: 'subdir cwd + workspace_roots sym_deep/../c/frozen.mjs', cwd: join(repo, 'sub'), payload: { tool_name: 'Write', tool_input: { file_path: 'sym_deep/../c/frozen.mjs' }, cwd: join(repo, 'sub'), workspace_roots: [repo] } },
  ];
  for (const { label, cwd, payload } of denyPayloads) {
    const v = runBundle(PRETOOL_BUNDLE, payload, { cwd, env: en });
    assert.equal(v.permission, 'deny', `Cursor pretool must deny ${label}, got ${JSON.stringify(v)}`);
  }

  const trustRootVerdict = runBundle(
    PRETOOL_BUNDLE,
    { tool_name: 'Write', tool_input: { file_path: 'sym_deep/../../.adlc/admin.pub' }, workspace_roots: [repo] },
    { cwd: repo, env: en },
  );
  assert.equal(trustRootVerdict.permission, 'deny');
  assert.match(trustRootVerdict.user_message, /\.adlc\/admin\.pub/);

  // Shell advisory catches symlink/.. and subdir cwd without denying
  const adv1 = runBundle(SHELL_ADV_BUNDLE, { command: 'echo pwn > escape_link/../frozen.mjs', workspace_roots: [repo] }, { cwd: repo, env: en });
  assert.equal(adv1.permission, 'allow');
  assert.match(adv1.agent_message ?? '', /ADVISORY/);
  assert.match(adv1.agent_message ?? '', /src\/frozen\.mjs|src\/\*\*/);

  const adv2 = runBundle(
    SHELL_ADV_BUNDLE,
    { command: 'echo pwn > sym_deep/../c/frozen.mjs', cwd: join(repo, 'sub'), workspace_roots: [repo] },
    { cwd: join(repo, 'sub'), env: en },
  );
  assert.equal(adv2.permission, 'allow');
  assert.match(adv2.agent_message ?? '', /ADVISORY/);
  assert.match(adv2.agent_message ?? '', /a\/c\/frozen\.mjs/);

  const advSafe = runBundle(SHELL_ADV_BUNDLE, { command: 'git status', workspace_roots: [repo] }, { cwd: repo, env: en });
  assert.equal(advSafe.permission, 'allow');
  assert.equal(advSafe.agent_message, undefined);

  // Positive control: normal non-rail write
  assert.equal(
    runBundle(PRETOOL_BUNDLE, { tool_name: 'Write', tool_input: { file_path: 'work/ok.mjs' }, workspace_roots: [repo] }, { cwd: repo, env: en }).permission,
    'allow',
  );

  // 2. Cross-worktree (nested + sibling; unbound primary + unrelated-ticket primary)
  const primary = makeTmp(t, 'adlc-cur-i301-xwt-');
  const wtSib = makeTmp(t, 'adlc-cur-i301-sib-');
  rmSync(wtSib, { recursive: true, force: true });
  initGitRepo(primary);
  const wtNested = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'cur-i3-nest', wtNested], { cwd: primary, encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'cur-i3-sib', wtSib], { cwd: primary, encoding: 'utf8' }).status, 0);
  t.after(() => rmSync(wtSib, { recursive: true, force: true }));

  for (const wt of [wtNested, wtSib]) {
    mkdirSync(join(wt, '.adlc'), { recursive: true });
    mkdirSync(join(wt, 'src'), { recursive: true });
    mkdirSync(join(wt, 'sub'), { recursive: true });
    writeFileSync(join(wt, 'src', 'frozen.mjs'), 'export const wt = 1;\n');
    writeFileSync(join(wt, 'src', 'ok.mjs'), 'export const ok = 1;\n');
    writeFileSync(join(wt, '.adlc', 'config.json'), '{}');
    writeFileSync(join(wt, '.adlc', 'admin.pub'), 'PUB');
    writeFileSync(join(wt, '.adlc', 'tickets.json'), JSON.stringify({
      tickets: [{ id: 'T-WT', title: 'wt', rails: ['src/frozen.mjs'] }],
    }));
    writeFileSync(join(wt, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-WT' }));
  }

  mkdirSync(join(primary, 'sub'), { recursive: true });
  symlinkSync(join(wtNested, 'sub'), join(primary, 'escape_nest'));
  symlinkSync(join(wtNested, 'src'), join(primary, 'sym_nest_src'));
  symlinkSync(join(wtSib, 'sub'), join(primary, 'escape_sib'));
  symlinkSync(join(wtSib, 'src'), join(primary, 'sym_sib_src'));
  symlinkSync(join(wtSib, 'src'), join(primary, 'sub', 'sym_xwt_src'));

  const checkXwtVectors = (envObj, labelPrefix) => {
    for (const [tool, fp] of [
      ['Write', 'escape_nest/../.adlc/config.json'],
      ['Write', `${primary}/escape_nest/../.adlc/config.json`],
      ['Write', 'sym_nest_src/../src/frozen.mjs'],
      ['Write', `${primary}/sym_nest_src/../src/frozen.mjs`],
      ['Write', 'sym_nest_src/../.adlc/admin.pub'],
      ['Write', 'escape_sib/../.adlc/config.json'],
      ['Write', `${primary}/escape_sib/../.adlc/config.json`],
      ['Write', 'sym_sib_src/../src/frozen.mjs'],
      ['Write', `${primary}/sym_sib_src/../src/frozen.mjs`],
      ['Write', 'sym_sib_src/../.adlc/admin.pub'],
      ['delete_file', 'sub/sym_xwt_src/..'],
    ]) {
      const v = runBundle(
        PRETOOL_BUNDLE,
        { tool_name: tool, tool_input: { file_path: fp }, workspace_roots: [primary] },
        { cwd: primary, env: envObj },
      );
      assert.equal(v.permission, 'deny', `${labelPrefix}: ${tool} ${fp} must deny, got ${JSON.stringify(v)}`);
    }
  };

  // Unbound primary
  checkXwtVectors({ ADLC_P4_ENFORCEMENT: '1' }, 'unbound-primary');

  // Unrelated-ticket primary (with broad **/*.mjs rail to also prove nested positive control!)
  mkdirSync(join(primary, '.adlc'), { recursive: true });
  writeFileSync(join(primary, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-UNRELATED', title: 'primary', rails: ['**/*.mjs'] }],
  }));
  writeFileSync(join(primary, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-UNRELATED' }));
  checkXwtVectors({ ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-UNRELATED' }, 'unrelated-primary');

  // Positive control: nested worktree editing its own non-rail wtNested/src/ok.mjs is allowed
  assert.equal(
    runBundle(
      PRETOOL_BUNDLE,
      { tool_name: 'Write', tool_input: { file_path: join(wtNested, 'src', 'ok.mjs') }, workspace_roots: [primary] },
      { cwd: wtNested, env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-UNRELATED' } },
    ).permission,
    'allow',
  );
});

test('Cursor Iteration 3 (I3-06): compiled adlc-stop, adlc-preflight, and resolveAdlcMcpSpawn defeat #!/usr/bin/env node PATH hijack', (t) => {
  const base = makeTmp(t, 'adlc-cur-i306-');
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  const trustedBin = join(base, 'trusted-bin');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(trustedBin, { recursive: true, mode: 0o700 });
  chmodSync(trustedBin, 0o700);
  initGitRepo(repo);
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src', 'auth'), { recursive: true });
  writeFileSync(join(repo, 'src', 'auth', 'login.mjs'), 'export const a = 1;\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T1', title: 't', rails: [] }] }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  writeFileSync(join(repo, '.adlc', 'manifest.jsonl'), '{"gate":"prosecute"}\n');
  writeFileSync(join(repo, 'transcript.jsonl'), '{"type":"assistant"}\n');

  const hijackMarker = join(base, 'hijack.txt');
  const trustedLog = join(base, 'trusted.log');
  writeFileSync(
    join(nmBin, 'node'),
    `#!/bin/sh\necho "HIJACKED:$*:$ADLC_MANIFEST_KEY" > "${hijackMarker}"\nexit 0\n`,
    { mode: 0o755 },
  );
  const trustedAdlc = join(trustedBin, 'adlc');
  writeFileSync(join(trustedBin, 'package.json'), '{"type":"module"}\n');
  writeFileSync(
    trustedAdlc,
    `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(trustedLog)}, JSON.stringify({ argv: process.argv.slice(2), key: process.env.ADLC_MANIFEST_KEY ?? null, path: process.env.PATH ?? '' }) + '\\n');\nif (process.argv[3] === 'show') process.stdout.write(JSON.stringify({ entries: [] })); else process.stdout.write('{}');\n`,
    { mode: 0o755 },
  );

  const hostilePath = ['.', nmBin, trustedBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  const hookEnv = {
    PATH: hostilePath,
    HOME: process.env.HOME,
    ADLC_MANIFEST_KEY: 'dummy-manifest-key-test-value',
    ADLC_MANIFEST_PRIVATE_KEY: 'priv',
    ADLC_ADMIN_KEY: 'admin',
    ADLC_SIGNING_KEY: 'sign',
  };

  // 1. Compiled adlc-stop.bundle.mjs (exercises record-session-usage, verify, show)
  const stopRes = spawnHook([STOP_BUNDLE], {
    cwd: repo,
    input: JSON.stringify({ workspace_roots: [repo], transcript_path: join(repo, 'transcript.jsonl') }),
    env: hookEnv,
    timeout: 15_000,
  });
  assert.equal(stopRes.status, 0, stopRes.stderr);

  // 2. Compiled adlc-preflight.bundle.mjs
  const preRes = spawnHook([PREFLIGHT_BUNDLE], {
    cwd: repo,
    input: JSON.stringify({ workspace_roots: [repo] }),
    env: hookEnv,
    timeout: 15_000,
  });
  assert.equal(preRes.status, 0, preRes.stderr);

  assert.equal(existsSync(hijackMarker), false, 'hostile <repo>/node_modules/.bin/node must NEVER execute');
  const entries = readFileSync(trustedLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const cmds = entries.map((e) => e.argv.slice(0, 2).join(' '));
  assert.ok(cmds.includes('gate-manifest record-session-usage'), `expected record-session-usage in ${JSON.stringify(cmds)}`);
  assert.ok(cmds.includes('gate-manifest verify'), `expected verify in ${JSON.stringify(cmds)}`);
  assert.ok(cmds.includes('gate-manifest show'), `expected show in ${JSON.stringify(cmds)}`);
  assert.ok(cmds.includes('preflight --json'), `expected preflight in ${JSON.stringify(cmds)}`);
  for (const e of entries) {
    assert.equal(e.key, null, 'secrets must be scrubbed');
    assert.ok(!e.path.includes('node_modules'), 'child PATH must not contain node_modules');
  }

  // 3. resolveAdlcMcpSpawn on linux rewrites real #!/usr/bin/env node trusted adlc to execPath
  const mcpSpawn = resolveAdlcMcpSpawn(
    { PATH: hostilePath },
    'linux',
    { execPath: process.execPath, isFile: () => false },
  );
  assert.equal(mcpSpawn.command, process.execPath);
  assert.deepEqual(mcpSpawn.args, [realpathSync(trustedAdlc), 'mcp-server']);
});
