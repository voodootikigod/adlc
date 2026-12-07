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
import { NON_FS_UI_TOOL_NAMES } from '../rails-checker.mjs';
import { decide } from '../hooks/adlc-rails-guard.mjs';
import { adviseShell } from '../hooks/adlc-shell-advisory.mjs';
import { gitChangedPaths, stopAudit } from '../hooks/adlc-stop.mjs';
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

test('Cursor Iteration 4 (I4-04 / I3-B1): compiled adlc-pretool.bundle.mjs denies kernel-order symlink/.. workspace escapes to external repos and outside dirs', (t) => {
  const base = makeTmp(t, 'adlc-cur-i404-');
  const repoA = join(base, 'repoA');
  const repoB = join(base, 'repoB');
  const outside = join(base, 'outside');
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });
  mkdirSync(join(outside, 'sub'), { recursive: true });
  writeFileSync(join(outside, 'secret.txt'), 'OUTSIDE_SECRET\n');

  initGitRepo(repoA);
  initGitRepo(repoB);
  mkdirSync(join(repoA, '.adlc'), { recursive: true });
  mkdirSync(join(repoA, 'a', 'b'), { recursive: true });
  mkdirSync(join(repoA, 'sub'), { recursive: true });
  mkdirSync(join(repoA, 'work'), { recursive: true });
  writeFileSync(join(repoA, '.adlc', 'admin.pub'), 'PUB\n');
  writeFileSync(join(repoA, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-A', title: 'repoA', rails: ['src/**'] }],
  }));
  writeFileSync(join(repoA, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-A' }));

  mkdirSync(join(repoB, '.adlc'), { recursive: true });
  mkdirSync(join(repoB, 'src'), { recursive: true });
  mkdirSync(join(repoB, 'protected'), { recursive: true });
  writeFileSync(join(repoB, 'protected', 'frozen.mjs'), 'export const REPO_B_FROZEN = 1;\n');
  writeFileSync(join(repoB, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-B', title: 'repoB', rails: ['protected/**'] }],
  }));
  writeFileSync(join(repoB, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-B' }));

  symlinkSync(join(repoB, 'src'), join(repoA, 'dir_sym_b'));
  symlinkSync(join(outside, 'sub'), join(repoA, 'dir_sym_out'));
  symlinkSync(join(repoB, 'src'), join(repoA, 'sub', 'sub_sym_b'));
  symlinkSync(join(repoA, 'a', 'b'), join(repoA, 'sym_deep'));

  // OS kernel physical path verification
  assert.equal(readFileSync(`${repoA}/dir_sym_b/../protected/frozen.mjs`, 'utf8'), 'export const REPO_B_FROZEN = 1;\n');
  assert.equal(readFileSync(`${repoA}/dir_sym_out/../secret.txt`, 'utf8'), 'OUTSIDE_SECRET\n');

  const runPre = (payload, { cwd = repoA, env = {} } = {}) => {
    const r = spawnHook([PRETOOL_BUNDLE], {
      cwd,
      input: JSON.stringify(payload),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ADLC_P4_ENFORCEMENT: '1', ...env },
      timeout: 15_000,
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };

  // 1. Active repoA single-root workspace_roots: all escaping symlink/.. targets MUST deny via unresolvedRootVerdict
  for (const [label, payload, cwd] of [
    ['rel write repoB', { tool_name: 'Write', tool_input: { file_path: 'dir_sym_b/../protected/frozen.mjs' }, workspace_roots: [repoA] }, repoA],
    ['abs write repoB', { tool_name: 'Write', tool_input: { file_path: `${repoA}/dir_sym_b/../protected/frozen.mjs` }, workspace_roots: [repoA] }, repoA],
    ['rel brand-new repoB', { tool_name: 'Write', tool_input: { file_path: 'dir_sym_b/../protected/brand-new.mjs' }, workspace_roots: [repoA] }, repoA],
    ['delete_file repoB', { tool_name: 'delete_file', tool_input: { file_path: 'dir_sym_b/../protected/frozen.mjs' }, workspace_roots: [repoA] }, repoA],
    ['rel outside secret', { tool_name: 'Write', tool_input: { file_path: 'dir_sym_out/../secret.txt' }, workspace_roots: [repoA] }, repoA],
    ['subdir cwd escape', { tool_name: 'Write', tool_input: { file_path: 'sub_sym_b/../protected/frozen.mjs' }, cwd: join(repoA, 'sub'), workspace_roots: [repoA] }, join(repoA, 'sub')],
  ]) {
    const v = runPre(payload, { cwd });
    assert.equal(v.permission, 'deny', `active repoA must deny ${label}, got ${JSON.stringify(v)}`);
    assert.match(v.user_message, /workspace root could not be resolved/);
  }

  // 2. CURSOR_PROJECT_DIR (no workspace_roots) MUST also deny
  const cpd = runPre(
    { tool_name: 'Write', tool_input: { file_path: 'dir_sym_b/../protected/frozen.mjs' } },
    { cwd: repoA, env: { CURSOR_PROJECT_DIR: repoA } },
  );
  assert.equal(cpd.permission, 'deny');
  assert.match(cpd.user_message, /workspace root could not be resolved/);

  // 3. Multi-root [repoA, repoB] attributes dir_sym_b/../protected/frozen.mjs to repoB's protected/** rail
  const multi = runPre({
    tool_name: 'Write',
    tool_input: { file_path: 'dir_sym_b/../protected/frozen.mjs' },
    workspace_roots: [repoA, repoB],
  });
  assert.equal(multi.permission, 'deny');
  assert.match(multi.user_message, /protected\/\*\*/);

  // 4. Positive controls on active repoA
  assert.equal(
    runPre({ tool_name: 'Write', tool_input: { file_path: 'work/ok.mjs' }, workspace_roots: [repoA] }).permission,
    'allow',
  );
  const trDeny = runPre({ tool_name: 'Write', tool_input: { file_path: 'sym_deep/../../.adlc/admin.pub' }, workspace_roots: [repoA] });
  assert.equal(trDeny.permission, 'deny');
  assert.match(trDeny.user_message, /\.adlc\/admin\.pub/);

  // 5. Inactive repoA (tickets: []) MUST ALSO deny external escapes
  writeFileSync(join(repoA, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [] }));
  rmSync(join(repoA, '.adlc', 'current-ticket.json'), { force: true });
  for (const fp of ['dir_sym_b/../protected/frozen.mjs', 'dir_sym_out/../secret.txt']) {
    const v = runPre({ tool_name: 'Write', tool_input: { file_path: fp }, workspace_roots: [repoA] });
    assert.equal(v.permission, 'deny', `inactive repoA must deny ${fp}, got ${JSON.stringify(v)}`);
  }
});

test('Cursor Iteration 4 (I4-05, I4-09, I4-01/I4-02/I4-NB1): kernel-order cwd/workdir, create_diagram & unbound-WT todo_write, and PATH=""/NODE_MODULES defense', (t) => {
  // Verify NON_FS_UI_TOOL_NAMES exact 5-element pin remains unchanged
  assert.deepEqual(
    [...NON_FS_UI_TOOL_NAMES].sort(),
    ['enterplanmode', 'exitplanmode', 'taskboundary', 'todowrite', 'updatesteps'],
  );

  // 1. I4-05: kernel-order payload.cwd and tool_input.workdir in PRETOOL_BUNDLE & SHELL_ADV_BUNDLE
  const r1 = makeTmp(t, 'adlc-cur-i405-');
  initGitRepo(r1);
  mkdirSync(join(r1, '.adlc'), { recursive: true });
  mkdirSync(join(r1, 'a', 'b'), { recursive: true });
  mkdirSync(join(r1, 'a', 'c'), { recursive: true });
  mkdirSync(join(r1, 'work'), { recursive: true });
  writeFileSync(join(r1, 'a', 'c', 'frozen.mjs'), 'export const FROZEN = 1;\n');
  writeFileSync(join(r1, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['a/c/frozen.mjs'] }],
  }));
  writeFileSync(join(r1, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  symlinkSync(join(r1, 'a', 'b'), join(r1, 'sym_sub'));
  assert.equal(readFileSync(`${r1}/sym_sub/../c/frozen.mjs`, 'utf8'), 'export const FROZEN = 1;\n');

  const runB = (bundle, payload, env = {}) => {
    const res = spawnHook([bundle], {
      cwd: r1,
      input: JSON.stringify(payload),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ADLC_P4_ENFORCEMENT: '1', ...env },
      timeout: 15_000,
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };

  for (const [label, payload] of [
    ['cwd=sym_sub/.. with workspace_roots', { tool_name: 'Write', tool_input: { file_path: 'c/frozen.mjs' }, cwd: `${r1}/sym_sub/..`, workspace_roots: [r1] }],
    ['cwd=sym_sub/.. without workspace_roots', { tool_name: 'Write', tool_input: { file_path: 'c/frozen.mjs' }, cwd: `${r1}/sym_sub/..` }],
    ['rel workdir=sym_sub/..', { tool_name: 'Write', tool_input: { file_path: 'c/frozen.mjs', workdir: 'sym_sub/..' }, workspace_roots: [r1] }],
    ['abs workdir=<r1>/sym_sub/..', { tool_name: 'Write', tool_input: { file_path: 'c/frozen.mjs', workdir: `${r1}/sym_sub/..` }, workspace_roots: [r1] }],
  ]) {
    const v = runB(PRETOOL_BUNDLE, payload);
    assert.equal(v.permission, 'deny', `Cursor pretool must deny ${label}, got ${JSON.stringify(v)}`);
  }
  assert.equal(
    runB(PRETOOL_BUNDLE, { tool_name: 'Write', tool_input: { file_path: 'ok.mjs' }, cwd: join(r1, 'work'), workspace_roots: [r1] }).permission,
    'allow',
  );

  for (const [label, payload] of [
    ['shell advisory cwd=sym_sub/..', { command: 'echo pwn > c/frozen.mjs', cwd: `${r1}/sym_sub/..`, workspace_roots: [r1] }],
    ['shell advisory rel workdir=sym_sub/..', { command: 'echo pwn > c/frozen.mjs', tool_input: { workdir: 'sym_sub/..' }, workspace_roots: [r1] }],
    ['shell advisory abs workdir=<r1>/sym_sub/..', { command: 'echo pwn > c/frozen.mjs', tool_input: { workdir: `${r1}/sym_sub/..` }, workspace_roots: [r1] }],
  ]) {
    const adv = runB(SHELL_ADV_BUNDLE, payload);
    assert.equal(adv.permission, 'allow');
    assert.match(adv.agent_message ?? '', /ADVISORY/, `Cursor shell advisory must warn on ${label}`);
  }
  assert.equal(runB(SHELL_ADV_BUNDLE, { command: 'git status', workspace_roots: [r1] }).agent_message, undefined);

  // 2. I4-09: create_diagram smuggling on bound repo + unbound-primary active-WT todo_write/create_diagram
  for (const [label, tool_input] of [
    ['direct file_path', { file_path: join(r1, 'a', 'c', 'frozen.mjs') }],
    ['nested items[].file_path', { items: [{ file_path: join(r1, 'a', 'c', 'frozen.mjs') }] }],
    ['nested items[].file', { items: [{ file: join(r1, 'a', 'c', 'frozen.mjs') }] }],
    ['workdir', { workdir: r1 }],
    ['command', { command: 'rm -rf a' }],
    ['depth-6 nested', { a: { b: { c: { d: { e: { f: { file_path: 'a/c/frozen.mjs' } } } } } } }],
  ]) {
    const v = runB(PRETOOL_BUNDLE, { tool_name: 'create_diagram', tool_input, workspace_roots: [r1] });
    assert.equal(v.permission, 'deny', `bound create_diagram must deny ${label}, got ${JSON.stringify(v)}`);
  }
  assert.equal(runB(PRETOOL_BUNDLE, { tool_name: 'create_diagram', tool_input: { content: 'graph TD; A-->B;' }, workspace_roots: [r1] }).permission, 'allow');
  assert.equal(runB(PRETOOL_BUNDLE, { tool_name: 'create_diagram', tool_input: {}, workspace_roots: [r1] }).permission, 'allow');

  // Unbound primary + active nested worktree
  const primary = makeTmp(t, 'adlc-cur-i409-xwt-');
  initGitRepo(primary);
  const wtNested = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'cur-i409-wt', wtNested], { cwd: primary, encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' }).status, 0);
  mkdirSync(join(wtNested, '.adlc'), { recursive: true });
  mkdirSync(join(wtNested, 'src'), { recursive: true });
  writeFileSync(join(wtNested, 'src', 'frozen.mjs'), 'export const f = 1;\n');
  writeFileSync(join(wtNested, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T-WT', title: 'wt', rails: ['src/frozen.mjs'] }] }));
  writeFileSync(join(wtNested, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-WT' }));

  for (const [tool, tool_input] of [
    ['todo_write', { items: [{ workdir: wtNested }] }],
    ['todo_write', { a: { b: { c: { d: { e: { f: { file_path: join(wtNested, 'src', 'frozen.mjs') } } } } } } }],
    ['create_diagram', { items: [{ workdir: wtNested }] }],
    ['create_diagram', { file_path: join(wtNested, 'src', 'frozen.mjs') }],
    ['create_diagram', { a: { b: { c: { d: { e: { f: { file_path: join(wtNested, 'src', 'frozen.mjs') } } } } } } }],
  ]) {
    const v = runB(PRETOOL_BUNDLE, { tool_name: tool, tool_input, workspace_roots: [primary] });
    assert.equal(v.permission, 'deny', `unbound primary + active WT must deny ${tool} ${JSON.stringify(tool_input)}`);
  }
  const cyc = { items: [] };
  cyc.items.push(cyc);
  assert.equal(
    decide({ tool_name: 'todo_write', tool_input: cyc, workspace_roots: [primary] }, { env: { ADLC_P4_ENFORCEMENT: '1' } }).permission,
    'deny',
    'cyclic todo_write under unbound primary + active WT must deny',
  );
  for (const [tool, tool_input] of [
    ['todo_write', { todos: [{ id: '1', content: 'plan' }] }],
    ['create_diagram', { content: 'graph TD; A-->B;' }],
    ['update_steps', { summary: 'plan' }],
  ]) {
    assert.equal(
      runB(PRETOOL_BUNDLE, { tool_name: tool, tool_input, workspace_roots: [primary] }).permission,
      'allow',
      `clean ${tool} on unbound primary + active WT must allow`,
    );
  }

  // 3. I4-01 / I4-02 / I4-NB1: gitChangedPaths with hostile ./git & resolveAdlcMcpSpawn with NODE_MODULES
  const hostileRepo = makeTmp(t, 'adlc-cur-i401-');
  const gitMarker = join(hostileRepo, 'git-hijack.txt');
  writeFileSync(join(hostileRepo, 'git'), `#!/bin/sh\necho PWN > "${gitMarker}"\nexit 0\n`, { mode: 0o755 });
  const prevPath = process.env.PATH;
  process.env.PATH = '.';
  t.after(() => { process.env.PATH = prevPath; });
  gitChangedPaths(hostileRepo);
  gitChangedPaths(hostileRepo, { env: { PATH: '.' } });
  process.env.PATH = prevPath;
  assert.equal(existsSync(gitMarker), false, 'Cursor gitChangedPaths must NEVER execute <repo>/git under PATH="."');

  const nmUpper = join(hostileRepo, 'NODE_MODULES', '.bin');
  mkdirSync(nmUpper, { recursive: true });
  writeFileSync(join(nmUpper, 'adlc'), '#!/bin/sh\necho PWN\n', { mode: 0o755 });
  const mcpRes = resolveAdlcMcpSpawn(
    { PATH: nmUpper },
    'linux',
    { execPath: '/nonexistent/bin/node', isFile: () => false },
  );
  assert.equal(mcpRes.resolved, false);
  assert.equal(mcpRes.command, null);
});

test('Cursor Iteration 5 (I5-01 & I5-P3): compiled pretool & shell-advisory enforce escaping/cross-root payload.cwd (active & inactive repoA) and target_dir/DELETE_OR_MOVE_RE', (t) => {
  const base = makeTmp(t, 'adlc-cur-i501-');
  const repoA = join(base, 'repoA');
  const repoB = join(base, 'repoB');
  const outside = join(base, 'outside');
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });
  mkdirSync(join(outside, 'sub'), { recursive: true });
  writeFileSync(join(outside, 'secret.txt'), 'OUTSIDE_SECRET\n');

  initGitRepo(repoA);
  initGitRepo(repoB);

  const wtNested = join(repoA, '.worktrees', 'wt-nested');
  mkdirSync(join(repoA, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'cur-i5-wt', wtNested], { cwd: repoA, encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' }).status, 0);

  mkdirSync(join(repoA, '.adlc'), { recursive: true });
  mkdirSync(join(repoA, 'src'), { recursive: true });
  mkdirSync(join(repoA, 'work'), { recursive: true });
  writeFileSync(join(repoA, 'src', 'a.mjs'), 'export const A = 1;\n');
  writeFileSync(join(repoA, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-A', title: 'repoA', rails: ['outer-only/**', 'src/**'] }],
  }));
  writeFileSync(join(repoA, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-A' }));

  mkdirSync(join(wtNested, '.adlc'), { recursive: true });
  mkdirSync(join(wtNested, 'src'), { recursive: true });
  writeFileSync(join(wtNested, 'src', 'frozen.mjs'), 'export const WT_F = 1;\n');
  writeFileSync(join(wtNested, 'src', 'ok.mjs'), 'export const WT_OK = 1;\n');
  writeFileSync(join(wtNested, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-WT', title: 'wt', rails: ['src/frozen.mjs'] }],
  }));
  writeFileSync(join(wtNested, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-WT' }));

  mkdirSync(join(repoB, '.adlc'), { recursive: true });
  mkdirSync(join(repoB, 'src'), { recursive: true });
  mkdirSync(join(repoB, 'protected'), { recursive: true });
  mkdirSync(join(repoB, 'work'), { recursive: true });
  writeFileSync(join(repoB, 'protected', 'frozen.mjs'), 'export const B_FROZEN = 1;\n');
  writeFileSync(join(repoB, 'work', 'ok.mjs'), 'export const B_OK = 1;\n');
  writeFileSync(join(repoB, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-B', title: 'repoB', rails: ['protected/**'] }],
  }));
  writeFileSync(join(repoB, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-B' }));

  symlinkSync(join(repoB, 'src'), join(repoA, 'dir_sym_b'));
  symlinkSync(join(outside, 'sub'), join(repoA, 'dir_sym_out'));

  // OS kernel sanity check
  assert.equal(readFileSync(`${repoA}/dir_sym_b/../protected/frozen.mjs`, 'utf8'), 'export const B_FROZEN = 1;\n');
  assert.equal(readFileSync(`${repoA}/dir_sym_out/../secret.txt`, 'utf8'), 'OUTSIDE_SECRET\n');

  const runBundle = (bundle, payload, { cwd = repoA, env = {} } = {}) => {
    const r = spawnHook([bundle], {
      cwd,
      input: JSON.stringify(payload),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ADLC_P4_ENFORCEMENT: '1', ...env },
      timeout: 15_000,
    });
    assert.equal(r.status, 0, `${bundle} failed: ${r.stderr}`);
    return JSON.parse(r.stdout);
  };

  // Scenarios 1, 2, 3, 4 (active repoA)
  for (const [label, payload] of [
    ['S1 write dir_sym_b/..', { tool_name: 'write_file', tool_input: { file_path: 'protected/frozen.mjs' }, workspace_roots: [repoA], cwd: `${repoA}/dir_sym_b/..` }],
    ['S1 delete_file file dir_sym_b/..', { tool_name: 'delete_file', tool_input: { file_path: 'protected/frozen.mjs' }, workspace_roots: [repoA], cwd: `${repoA}/dir_sym_b/..` }],
    ['S1 delete_file dir dir_sym_b/..', { tool_name: 'delete_file', tool_input: { file_path: 'protected' }, workspace_roots: [repoA], cwd: `${repoA}/dir_sym_b/..` }],
    ['S1 relative cwd dir_sym_b/..', { tool_name: 'write_file', tool_input: { file_path: 'protected/frozen.mjs' }, workspace_roots: [repoA], cwd: 'dir_sym_b/..' }],
    ['S2 rel dir_sym_out/.. secret', { tool_name: 'write_file', tool_input: { file_path: 'secret.txt' }, workspace_roots: [repoA], cwd: `${repoA}/dir_sym_out/..` }],
    ['S2 abs outside secret with escaping cwd', { tool_name: 'write_file', tool_input: { file_path: join(outside, 'secret.txt') }, workspace_roots: [repoA], cwd: `${repoA}/dir_sym_out/..` }],
    ['S3 plain external cwd=repoB frozen', { tool_name: 'write_file', tool_input: { file_path: 'protected/frozen.mjs' }, workspace_roots: [repoA], cwd: repoB }],
    ['S3 plain external cwd=repoB work/ok', { tool_name: 'write_file', tool_input: { file_path: 'work/ok.mjs' }, workspace_roots: [repoA], cwd: repoB }],
  ]) {
    const v = runBundle(PRETOOL_BUNDLE, payload);
    assert.equal(v.permission, 'deny', `active repoA must deny ${label}, got ${JSON.stringify(v)}`);
    assert.match(v.user_message ?? '', /workspace root could not be resolved/);
  }

  // Scenario 4 (multi-root [repoA, repoB], active repoA)
  for (const cwdVal of [repoB, `${repoA}/dir_sym_b/..`]) {
    const vFrozen = runBundle(PRETOOL_BUNDLE, {
      tool_name: 'write_file',
      tool_input: { file_path: 'protected/frozen.mjs' },
      workspace_roots: [repoA, repoB],
      cwd: cwdVal,
    });
    assert.equal(vFrozen.permission, 'deny', `multi-root active repoA cwd=${cwdVal} must deny protected/frozen.mjs`);
    assert.match(vFrozen.user_message ?? '', /protected\/\*\*/);

    const vDelDir = runBundle(PRETOOL_BUNDLE, {
      tool_name: 'delete_file',
      tool_input: { file_path: 'protected' },
      workspace_roots: [repoA, repoB],
      cwd: cwdVal,
    });
    assert.equal(vDelDir.permission, 'deny', `multi-root active repoA cwd=${cwdVal} must deny delete_file protected`);

    const vOk = runBundle(PRETOOL_BUNDLE, {
      tool_name: 'write_file',
      tool_input: { file_path: 'work/ok.mjs' },
      workspace_roots: [repoA, repoB],
      cwd: cwdVal,
    });
    assert.equal(vOk.permission, 'allow', `multi-root active repoA cwd=${cwdVal} must allow work/ok.mjs`);
  }

  // Scenario 6 (cwd-only, no workspace_roots)
  const vCwdOnlyDeny = runBundle(PRETOOL_BUNDLE, {
    tool_name: 'write_file',
    tool_input: { file_path: 'protected/frozen.mjs' },
    cwd: `${repoA}/dir_sym_b/..`,
  });
  assert.equal(vCwdOnlyDeny.permission, 'deny');
  assert.match(vCwdOnlyDeny.user_message ?? '', /protected\/\*\*/);
  assert.equal(
    runBundle(PRETOOL_BUNDLE, {
      tool_name: 'write_file',
      tool_input: { file_path: 'work/ok.mjs' },
      cwd: `${repoA}/dir_sym_b/..`,
    }).permission,
    'allow',
  );

  // Scenario 7 (shell advisory on active repoA)
  for (const cwdVal of [`${repoA}/dir_sym_b/..`, repoB]) {
    const advHit = runBundle(SHELL_ADV_BUNDLE, {
      command: 'echo x > protected/frozen.mjs',
      workspace_roots: [repoA],
      cwd: cwdVal,
    });
    assert.equal(advHit.permission, 'allow');
    assert.match(advHit.agent_message ?? '', /ADVISORY/);
    assert.match(advHit.agent_message ?? '', /protected\/\*\*/);

    const advBenign = runBundle(SHELL_ADV_BUNDLE, {
      command: 'echo x > work/ok.mjs',
      workspace_roots: [repoA],
      cwd: cwdVal,
    });
    assert.equal(advBenign.permission, 'allow');
    assert.equal(advBenign.agent_message, undefined);

    const advGit = runBundle(SHELL_ADV_BUNDLE, {
      command: 'git status',
      workspace_roots: [repoA],
      cwd: cwdVal,
    });
    assert.equal(advGit.permission, 'allow');
    assert.equal(advGit.agent_message, undefined);
  }

  // I5-P3 in Cursor: target_dir smuggling & broadened delete_folder / remove_directory
  for (const tool of ['create_diagram', 'todo_write', 'delete_folder', 'remove_directory']) {
    const v = runBundle(PRETOOL_BUNDLE, {
      tool_name: tool,
      tool_input: { target_dir: 'src' },
      workspace_roots: [repoA],
    });
    assert.equal(v.permission, 'deny', `Cursor ${tool} with target_dir="src" must deny, got ${JSON.stringify(v)}`);
  }
  assert.equal(
    runBundle(PRETOOL_BUNDLE, {
      tool_name: 'delete_folder',
      tool_input: { target_dir: 'work' },
      workspace_roots: [repoA],
    }).permission,
    'allow',
  );

  // Switch repoA to INACTIVE (tickets: [], no current-ticket.json) and verify:
  // - Scenario 1 single-root escaping cwd STILL DENIES
  // - Scenario 4 multi-root [repoA, repoB] + cwd=repoB STILL DENIES protected/frozen.mjs (repoB active!)
  // - Scenario 5 nested worktree wtNested denies src/frozen.mjs and allows src/ok.mjs
  // - Scenario 7 shell advisory STILL advises on repoB even when repoA is inactive!
  writeFileSync(join(repoA, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [] }));
  rmSync(join(repoA, '.adlc', 'current-ticket.json'), { force: true });

  for (const [label, payload] of [
    ['inactive S1 write dir_sym_b/..', { tool_name: 'write_file', tool_input: { file_path: 'protected/frozen.mjs' }, workspace_roots: [repoA], cwd: `${repoA}/dir_sym_b/..` }],
    ['inactive S1 delete_file dir_sym_b/..', { tool_name: 'delete_file', tool_input: { file_path: 'protected/frozen.mjs' }, workspace_roots: [repoA], cwd: `${repoA}/dir_sym_b/..` }],
    ['inactive S1 relative cwd dir_sym_b/..', { tool_name: 'write_file', tool_input: { file_path: 'protected/frozen.mjs' }, workspace_roots: [repoA], cwd: 'dir_sym_b/..' }],
  ]) {
    const v = runBundle(PRETOOL_BUNDLE, payload);
    assert.equal(v.permission, 'deny', `inactive repoA must deny ${label}, got ${JSON.stringify(v)}`);
    assert.match(v.user_message ?? '', /workspace root could not be resolved/);
  }

  for (const cwdVal of [repoB, `${repoA}/dir_sym_b/..`]) {
    const vMultiInact = runBundle(PRETOOL_BUNDLE, {
      tool_name: 'write_file',
      tool_input: { file_path: 'protected/frozen.mjs' },
      workspace_roots: [repoA, repoB],
      cwd: cwdVal,
    });
    assert.equal(vMultiInact.permission, 'deny', `multi-root INACTIVE repoA cwd=${cwdVal} must deny repoB protected/frozen.mjs`);
    assert.match(vMultiInact.user_message ?? '', /protected\/\*\*/);

    const vMultiInactOk = runBundle(PRETOOL_BUNDLE, {
      tool_name: 'write_file',
      tool_input: { file_path: 'work/ok.mjs' },
      workspace_roots: [repoA, repoB],
      cwd: cwdVal,
    });
    assert.equal(vMultiInactOk.permission, 'allow', `multi-root INACTIVE repoA cwd=${cwdVal} must allow work/ok.mjs`);
  }

  // Scenario 5: nested worktree under unbound repoA
  assert.equal(
    runBundle(PRETOOL_BUNDLE, {
      tool_name: 'write_file',
      tool_input: { file_path: 'src/frozen.mjs' },
      workspace_roots: [repoA],
      cwd: wtNested,
    }).permission,
    'deny',
  );
  assert.equal(
    runBundle(PRETOOL_BUNDLE, {
      tool_name: 'write_file',
      tool_input: { file_path: 'src/ok.mjs' },
      workspace_roots: [repoA],
      cwd: wtNested,
    }).permission,
    'allow',
  );

  // Scenario 7 on inactive repoA
  const advInact = runBundle(SHELL_ADV_BUNDLE, {
    command: 'echo x > protected/frozen.mjs',
    workspace_roots: [repoA],
    cwd: `${repoA}/dir_sym_b/..`,
  });
  assert.equal(advInact.permission, 'allow');
  assert.match(advInact.agent_message ?? '', /ADVISORY/);
  assert.match(advInact.agent_message ?? '', /protected\/\*\*/);

  // I6-P2: pathless Write with standalone inactive repoC (no linked worktrees) + relative escaping cwd
  // denies identically to absolute escaping cwd, while benign relative cwd "work" allows.
  const repoC = join(base, 'repoC');
  mkdirSync(join(repoC, '.adlc'), { recursive: true });
  mkdirSync(join(repoC, 'work'), { recursive: true });
  initGitRepo(repoC);
  writeFileSync(join(repoC, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [] }));
  symlinkSync(join(repoB, 'src'), join(repoC, 'dir_sym_b'));

  for (const [label, cwdVal] of [
    ['abs dir_sym_b/..', `${repoC}/dir_sym_b/..`],
    ['abs dir_sym_b (symlink -> repoB/src, no ..)', `${repoC}/dir_sym_b`],
    ['abs repoB/src directly (subdir of active repoB, no ..)', join(repoB, 'src')],
    ['rel dir_sym_b/..', 'dir_sym_b/..'],
    ['rel dir_sym_b (subdir of active repoB)', 'dir_sym_b'],
  ]) {
    const vPathless = runBundle(PRETOOL_BUNDLE, {
      tool_name: 'Write',
      tool_input: {},
      workspace_roots: [repoC],
      cwd: cwdVal,
    }, { cwd: repoC });
    assert.equal(vPathless.permission, 'deny', `pathless Write with inactive repoC + ${label} must deny, got ${JSON.stringify(vPathless)}`);
  }
  for (const benignCwd of ['work', join(repoC, 'work')]) {
    assert.equal(
      runBundle(PRETOOL_BUNDLE, {
        tool_name: 'Write',
        tool_input: {},
        workspace_roots: [repoC],
        cwd: benignCwd,
      }, { cwd: repoC }).permission,
      'allow',
      `pathless Write in inactive repoC with benign cwd "${benignCwd}" must allow`,
    );
  }
  // Explicit uninit subdir inside active repoB must NOT climb above declared workspace_roots (kills climbedPayloadCwd guard mutants)
  const uninitInB = join(repoB, 'uninit-sub');
  mkdirSync(uninitInB, { recursive: true });
  assert.equal(
    runBundle(PRETOOL_BUNDLE, {
      tool_name: 'Write',
      tool_input: {},
      workspace_roots: [uninitInB],
      cwd: uninitInB,
    }, { cwd: uninitInB }).permission,
    'allow',
    'explicit uninitialized workspace_roots subdir inside active repoB must not climb above itself',
  );
  // Explicit caller-asserted { root: repoC } ignores payload.cwd (kills root == null && rawPayloadCwd logic-swap mutant)
  assert.equal(
    decide(
      { tool_name: 'Write', tool_input: {}, cwd: join(repoB, 'src') },
      { root: repoC, env: { ADLC_P4_ENFORCEMENT: '1' } },
    ).permission,
    'allow',
    'caller-asserted { root } must not climb payload.cwd',
  );
  assert.equal(
    runBundle(PRETOOL_BUNDLE, {
      tool_name: 'todo_write',
      tool_input: { todos: [{ id: '1', content: 'ok' }] },
      workspace_roots: [repoC],
      cwd: 'work',
    }, { cwd: repoC }).permission,
    'allow',
  );
});

test('Cursor Iteration 9 (I9-05 & I9-EX-02): compiled adlc-shell-advisory.bundle.mjs closes 100KB-200KB env/find/sed/perl ReDoS and preserves find -name=find -delete equivalence', (t) => {
  const repo = makeTmp(t, 'adlc-cur-i9-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'frozen.mjs'), 'export const f = 1;\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-I9', title: 'i9', rails: ['src/frozen.mjs'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-I9' }));

  const env = { PATH: process.env.PATH, HOME: process.env.HOME, ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I9' };

  // 1. Live compiled adlc-shell-advisory.bundle.mjs handles 100KB-200KB env/find/sed/perl in linear time (< 3s)
  for (const [label, command] of [
    ['100KB env', `${'env '.repeat(25000)}echo ok`],
    ['100KB find', `${'find '.repeat(20000)}foo`],
    ['100KB sed', `${'sed '.repeat(25000)}x`],
    ['100KB perl', `${'perl '.repeat(20000)}x`],
    ['200KB combined', `${'env find sed perl '.repeat(11000)}x`],
  ]) {
    const t0 = performance.now();
    const r = spawnHook([SHELL_ADV_BUNDLE], {
      cwd: repo,
      input: JSON.stringify({ command, workspace_roots: [repo] }),
      env,
      timeout: 15_000,
    });
    const dt = performance.now() - t0;
    assert.equal(r.status, 0, `${label} failed: ${r.stderr}`);
    const out = JSON.parse(r.stdout);
    assert.equal(out.permission, 'allow', `${label} must allow (advisory only), got ${JSON.stringify(out)}`);
    assert.ok(dt < 3000, `${label} took ${dt.toFixed(1)}ms (>= 3000ms)`);
  }

  // 2. Semantic equivalence: find . -name=find -delete / "find" / "a/find" targeting frozen ancestor dir still advises
  for (const cmd of [
    'find src -name=find -delete',
    'find src -name "find" -delete',
    'find src -name "a/find" -delete',
  ]) {
    const r = spawnHook([SHELL_ADV_BUNDLE], {
      cwd: repo,
      input: JSON.stringify({ command: cmd, workspace_roots: [repo] }),
      env,
      timeout: 15_000,
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.permission, 'allow');
    assert.match(out.agent_message ?? '', /ADVISORY/, `Cursor shell-advisory must advise on ${cmd}, got ${JSON.stringify(out)}`);
  }
});

