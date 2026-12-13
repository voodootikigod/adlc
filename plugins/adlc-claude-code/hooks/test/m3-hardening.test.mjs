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
import { recordRecoveryUnderBand } from '../adlc-hook.mjs';
import { spawnHook } from './helpers/run-hook.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = join(HERE, '..');
const HOOK_SCRIPT = join(HOOKS_DIR, 'adlc-hook.mjs');
const HOOKS_JSON = join(HOOKS_DIR, 'hooks.json');

function makeTmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCcHook(mode, payload, { cwd, env = {}, scriptPath = HOOK_SCRIPT } = {}) {
  return spawnHook([scriptPath, mode], {
    cwd,
    input: JSON.stringify(payload),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    timeout: 15_000,
  });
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

test('hooks.json quotes ${CLAUDE_PLUGIN_ROOT} on all entries and wires buildgate on Bash', () => {
  const raw = readFileSync(HOOKS_JSON, 'utf8');
  const parsed = JSON.parse(raw);
  const allCommands = [];
  for (const groups of Object.values(parsed.hooks)) {
    for (const group of groups) {
      for (const h of group.hooks ?? []) {
        allCommands.push(h.command);
      }
    }
  }
  assert.ok(allCommands.length > 0);
  for (const cmd of allCommands) {
    assert.ok(cmd.includes('"${CLAUDE_PLUGIN_ROOT}"'), `command must quote CLAUDE_PLUGIN_ROOT: ${cmd}`);
  }
  const bashGroup = parsed.hooks.PreToolUse.find((g) => g.matcher === 'Bash');
  assert.ok(bashGroup, 'PreToolUse must have Bash matcher');
  assert.ok(
    bashGroup.hooks.some((h) => h.command.endsWith(' buildgate')),
    'PreToolUse Bash matcher must wire buildgate',
  );
});

test('Claude Code rails mode fixes ** over-block, protects canonical trust roots, enforces strict M1B shell ladder, and works through symlinked entrypoint', (t) => {
  const repo = makeTmp(t, 'adlc-cc-m3-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['**/*.test.mjs'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  // ** rail allows ordinary sibling file, denies matching test file
  const allowSibling = runCcHook('rails', { tool_name: 'Edit', tool_input: { file_path: join(repo, 'src/app.mjs') } }, { cwd: repo });
  assert.equal(allowSibling.status, 0, allowSibling.stderr);

  const denyTest = runCcHook('rails', { tool_name: 'Edit', tool_input: { file_path: join(repo, 'src/auth.test.mjs') } }, { cwd: repo });
  assert.equal(denyTest.status, 2);

  // Canonical trust roots denied
  for (const tr of [
    '.adlc/manifest.jsonl',
    '.adlc/manifest.d/seg.jsonl',
    '.adlc/admin.pub',
    '.adlc/config.json',
    '.gitattributes',
    '.adlc/active-ticket',
  ]) {
    const res = runCcHook('rails', { tool_name: 'Write', tool_input: { file_path: join(repo, tr) } }, { cwd: repo });
    assert.equal(res.status, 2, `trust root ${tr} must be denied`);
  }

  // M1B shell vectors denied BEFORE readOnly
  for (const cmd of [
    'ls $(./evil.sh)',
    'cat <(bash evil.sh)',
    'CI=1!(a) rm src/auth.test.mjs',
    "rm src/app.mjs; echo 'unclosed",
  ]) {
    const res = runCcHook('rails', { tool_name: 'Bash', tool_input: { command: cmd } }, { cwd: repo });
    assert.equal(res.status, 2, `M1B Bash vector must deny: ${cmd}`);
  }

  // Symlinked entrypoint executes main() and still enforces deny (not silent exit 0)
  const linkDir = makeTmp(t, 'adlc-cc-link-');
  const linkPath = join(linkDir, 'hook-symlink.mjs');
  symlinkSync(HOOK_SCRIPT, linkPath);
  const symRes = runCcHook('rails', { tool_name: 'Edit', tool_input: { file_path: join(repo, 'src/auth.test.mjs') } }, { cwd: repo, scriptPath: linkPath });
  assert.equal(symRes.status, 2, 'symlinked hook entrypoint must execute and deny');
});

test('Claude Code rails XWT blocks unsafe Bash from inactive primary when linked git worktree has active rails', (t) => {
  const primary = makeTmp(t, 'adlc-cc-xwt-main-');
  const wtSibling = makeTmp(t, 'adlc-cc-xwt-wt-');
  rmSync(wtSibling, { recursive: true, force: true });
  initGitRepo(primary);
  const wtAdd = spawnSync('git', ['worktree', 'add', '-b', 'cc-wt', wtSibling], { cwd: primary, encoding: 'utf8', timeout: 10_000 });
  assert.equal(wtAdd.status, 0, wtAdd.stderr);
  t.after(() => rmSync(wtSibling, { recursive: true, force: true }));

  mkdirSync(join(wtSibling, '.adlc'), { recursive: true });
  writeFileSync(join(wtSibling, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'WT1', title: 'wt', rails: ['frozen/rail.mjs'] }],
  }));
  writeFileSync(join(wtSibling, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));

  const unsafeBash = runCcHook('rails', { tool_name: 'Bash', tool_input: { command: 'ls $(./evil.sh)' } }, { cwd: primary });
  assert.equal(unsafeBash.status, 2, 'unsafe Bash from inactive primary must deny when linked worktree has rails');

  const safeBash = runCcHook('rails', { tool_name: 'Bash', tool_input: { command: 'git status' } }, { cwd: primary });
  assert.equal(safeBash.status, 0);
});

test('Claude Code buildgate gates mutating Bash while allowing read-only Bash under degraded high-risk session', (t) => {
  const repo = makeTmp(t, 'adlc-cc-bg-bash-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-HI', title: 'high risk', category: 'architecture', rails: ['test/**'], scope: ['src/**'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-HI' }));

  // Build a degraded transcript exceeding tool-call depth threshold (>= 25 tool_use entries)
  const transcriptPath = join(repo, 'transcript.jsonl');
  const lines = [];
  for (let i = 0; i < 40; i += 1) {
    lines.push(JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: `tu-${i}`, name: 'Read', input: { file_path: 'a.mjs' } }] },
    }));
  }
  writeFileSync(transcriptPath, `${lines.join('\n')}\n`);

  const mutBash = runCcHook(
    'buildgate',
    { tool_name: 'Bash', tool_input: { command: 'echo x > src/app.mjs' }, transcript_path: transcriptPath },
    { cwd: repo },
  );
  assert.equal(mutBash.status, 2, 'mutating Bash must be blocked by buildgate in degraded high-risk session');

  const roBash = runCcHook(
    'buildgate',
    { tool_name: 'Bash', tool_input: { command: 'git status' }, transcript_path: transcriptPath },
    { cwd: repo },
  );
  assert.equal(roBash.status, 0, 'read-only Bash must be allowed by buildgate');
});

test('Claude Code review mode checks segmented .adlc/manifest.d/ when root manifest.jsonl is absent', (t) => {
  const repo = makeTmp(t, 'adlc-cc-review-seg-');
  initGitRepo(repo);
  mkdirSync(join(repo, '.adlc', 'manifest.d'), { recursive: true });
  mkdirSync(join(repo, 'src', 'auth'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  writeFileSync(join(repo, '.adlc', 'manifest.d', 'seg-01.jsonl'), `${JSON.stringify({ gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve' } })}\n`);
  writeFileSync(join(repo, 'src', 'auth', 'login.mjs'), 'export const ok = true;\n');

  // Fake trusted adlc on PATH owned by current user
  const binDir = makeTmp(t, 'adlc-cc-bin-');
  const fakeAdlc = join(binDir, 'adlc');
  writeFileSync(
    fakeAdlc,
    `#!/bin/sh\necho '${JSON.stringify({ entries: [{ gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve' }, files: { 'src/auth/login.mjs': 'abc' } }] })}'\n`,
    { mode: 0o755 },
  );
  const res = runCcHook('review', {}, { cwd: repo, env: { PATH: `${binDir}:${process.env.PATH}` } });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '', 'segmented manifest.d adversarial-review record must silence review warning');
});

test('Claude Code Iteration 2: XWT symlink-dir, parent-worktree deletion, keyed manifest scrub, and review runGit scrub', (t) => {
  // 1. XWT symlink-dir and parent-worktree deletion
  const primary = makeTmp(t, 'adlc-cc-xwt2-');
  initGitRepo(primary);
  const wtDir = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'cc-wt2', wtDir], { cwd: primary, encoding: 'utf8' }).status, 0);

  mkdirSync(join(wtDir, '.adlc'), { recursive: true });
  mkdirSync(join(wtDir, 'src'), { recursive: true });
  writeFileSync(join(wtDir, 'src', 'frozen.mjs'), 'export const f = 1;\n');
  writeFileSync(join(wtDir, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'WT1', title: 'wt', rails: ['src/frozen.mjs'] }],
  }));
  writeFileSync(join(wtDir, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'WT1' }));

  mkdirSync(join(primary, 'src', 'ok_dir'), { recursive: true });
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
      runCcHook('rails', { tool_name: 'Bash', tool_input: { command: cmd } }, { cwd: primary }).status,
      2,
      `Claude Code XWT must deny: ${cmd}`,
    );
  }
  assert.equal(
    runCcHook('rails', { tool_name: 'Write', tool_input: { file_path: join(primary, 'sym_xwt_src/frozen.mjs') } }, { cwd: primary }).status,
    2,
  );
  assert.equal(
    runCcHook('rails', { tool_name: 'Bash', tool_input: { command: 'rm -rf src/ok_dir' } }, { cwd: primary }).status,
    0,
  );

  // 2. manifest mode (keyed: true) forwards ONLY ADLC_MANIFEST_KEY (never ADMIN/PRIVATE/SIGNING keys)
  const manifestRepo = makeTmp(t, 'adlc-cc-keyed-');
  mkdirSync(join(manifestRepo, '.adlc'), { recursive: true });
  writeFileSync(join(manifestRepo, '.adlc', 'manifest.jsonl'), '{"gate":"p"}\n');
  const binDir = makeTmp(t, 'adlc-cc-recbin-');
  const envLog = join(binDir, 'adlc-env.txt');
  writeFileSync(
    join(binDir, 'adlc'),
    `#!/bin/sh\nprintf 'K=%s|P=%s|A=%s|S=%s\\n' "$ADLC_MANIFEST_KEY" "$ADLC_MANIFEST_PRIVATE_KEY" "$ADLC_ADMIN_KEY" "$ADLC_SIGNING_KEY" > "${envLog}"\nexit 0\n`,
    { mode: 0o755 },
  );
  const manifestRes = runCcHook('manifest', {}, {
    cwd: manifestRepo,
    env: {
      PATH: `${binDir}:${process.env.PATH}`,
      ADLC_MANIFEST_KEY: 'hmac-only',
      ADLC_MANIFEST_PRIVATE_KEY: 'priv-secret',
      ADLC_ADMIN_KEY: 'admin-secret',
      ADLC_SIGNING_KEY: 'sign-secret',
    },
  });
  assert.equal(manifestRes.status, 0);
  const adlcSeen = readFileSync(envLog, 'utf8').trim();
  assert.equal(adlcSeen, 'K=hmac-only|P=|A=|S=', `manifest keyed spawn leaked non-HMAC secrets: ${adlcSeen}`);

  // 3. review mode runGit scrubs ALL 4 secrets before invoking git
  const gitRepo = makeTmp(t, 'adlc-cc-gitscrub-');
  mkdirSync(join(gitRepo, '.adlc'), { recursive: true });
  const gitBinDir = makeTmp(t, 'adlc-cc-gitbin-');
  const gitEnvLog = join(gitBinDir, 'git-env.txt');
  writeFileSync(
    join(gitBinDir, 'git'),
    `#!/bin/sh\nprintf 'K=%s|P=%s|A=%s|S=%s\\n' "$ADLC_MANIFEST_KEY" "$ADLC_MANIFEST_PRIVATE_KEY" "$ADLC_ADMIN_KEY" "$ADLC_SIGNING_KEY" >> "${gitEnvLog}"\nexit 0\n`,
    { mode: 0o755 },
  );
  const revRes = runCcHook('review', {}, {
    cwd: gitRepo,
    env: {
      PATH: `${gitBinDir}:${process.env.PATH}`,
      ADLC_MANIFEST_KEY: 's1',
      ADLC_MANIFEST_PRIVATE_KEY: 's2',
      ADLC_ADMIN_KEY: 's3',
      ADLC_SIGNING_KEY: 's4',
    },
  });
  assert.equal(revRes.status, 0);
  const gitLines = readFileSync(gitEnvLog, 'utf8').trim().split('\n');
  assert.ok(gitLines.length > 0);
  for (const line of gitLines) {
    assert.equal(line, 'K=|P=|A=|S=', `review runGit leaked secrets: ${line}`);
  }
});

test('Claude Code Iteration 3 (I3-01 & I3-06): compiled adlc-hook.mjs enforces kernel-order symlink/.., scoped bypass, and defeats #!/usr/bin/env node hijack', (t) => {
  // 1. I3-01: Single-repo symlink/.. (rel, abs, subdir cwd, nonexistent, trust root, Bash, scoped bypass)
  const repo = makeTmp(t, 'adlc-cc-i301-');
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

  assert.equal(readFileSync(`${repo}/sym_deep/../c/frozen.mjs`, 'utf8'), 'export const c = 1;\n');

  for (const [label, payload, cwd, extraEnv] of [
    ['Write rel sym_deep/../c/frozen.mjs', { tool_name: 'Write', tool_input: { file_path: 'sym_deep/../c/frozen.mjs' } }, repo, {}],
    ['Write abs sym_deep/../c/frozen.mjs', { tool_name: 'Write', tool_input: { file_path: `${repo}/sym_deep/../c/frozen.mjs` } }, repo, {}],
    ['Write subdir cwd sym_deep/../c/frozen.mjs', { tool_name: 'Write', tool_input: { file_path: 'sym_deep/../c/frozen.mjs' }, cwd: join(repo, 'sub') }, repo, {}],
    ['Write rel nonexistent escape_link/../brand-new.mjs', { tool_name: 'Write', tool_input: { file_path: 'escape_link/../brand-new.mjs' } }, repo, {}],
    ['Write abs nonexistent escape_link/../brand-new.mjs', { tool_name: 'Write', tool_input: { file_path: `${repo}/escape_link/../brand-new.mjs` } }, repo, {}],
    ['Write trust root sym_deep/../../.adlc/admin.pub', { tool_name: 'Write', tool_input: { file_path: 'sym_deep/../../.adlc/admin.pub' } }, repo, {}],
    ['Bash rel sym_deep/../c/frozen.mjs', { tool_name: 'Bash', tool_input: { command: 'echo pwn > sym_deep/../c/frozen.mjs' } }, repo, {}],
    ['Bash abs sym_deep/../c/frozen.mjs', { tool_name: 'Bash', tool_input: { command: `echo pwn > ${repo}/sym_deep/../c/frozen.mjs` } }, repo, {}],
    ['Bash trust root sym_deep/../../.adlc/admin.pub', { tool_name: 'Bash', tool_input: { command: 'echo pwn > sym_deep/../../.adlc/admin.pub' } }, repo, {}],
    ['Scoped bypass c/* must NOT authorize a/c/frozen.mjs', { tool_name: 'Write', tool_input: { file_path: 'sym_deep/../c/frozen.mjs' } }, repo, { ADLC_RAILS_BYPASS: 'c/*' }],
  ]) {
    const res = runCcHook('rails', payload, { cwd, env: extraEnv });
    assert.equal(res.status, 2, `Claude Code must deny ${label}, stderr=${res.stderr}`);
    if (label.includes('sym_deep/../c/frozen.mjs')) {
      assert.match(`${res.stdout}\n${res.stderr}`, /a\/c\/frozen\.mjs/, `deny message for ${label} must report kernel destination a/c/frozen.mjs`);
    }
  }

  // Positive controls
  assert.equal(runCcHook('rails', { tool_name: 'Write', tool_input: { file_path: 'work/ok.mjs' } }, { cwd: repo }).status, 0);
  assert.equal(runCcHook('rails', { tool_name: 'Bash', tool_input: { command: 'echo ok > work/ok.mjs' } }, { cwd: repo }).status, 0);

  // 2. I3-06: Live #!/usr/bin/env node trusted adlc + hostile <repo>/node_modules/.bin/node in keyed manifest mode
  const base = makeTmp(t, 'adlc-cc-i306-');
  const mRepo = join(base, 'repo');
  const nmBin = join(mRepo, 'node_modules', '.bin');
  const trustedBin = join(base, 'trusted-bin');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(trustedBin, { recursive: true, mode: 0o700 });
  chmodSync(trustedBin, 0o700);
  mkdirSync(join(mRepo, '.adlc'), { recursive: true });
  writeFileSync(join(mRepo, '.adlc', 'manifest.jsonl'), '{"gate":"p"}\n');

  const hijackMarker = join(base, 'hijack.txt');
  const trustedLog = join(base, 'trusted.log');
  writeFileSync(join(nmBin, 'node'), `#!/bin/sh\necho "HIJACK:$ADLC_MANIFEST_KEY" > "${hijackMarker}"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(trustedBin, 'package.json'), '{"type":"module"}\n');
  writeFileSync(
    join(trustedBin, 'adlc'),
    `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(trustedLog)}, JSON.stringify({ key: process.env.ADLC_MANIFEST_KEY ?? null, priv: process.env.ADLC_MANIFEST_PRIVATE_KEY ?? null, path: process.env.PATH ?? '' }) + '\\n');\n`,
    { mode: 0o755 },
  );

  const mRes = runCcHook('manifest', {}, {
    cwd: mRepo,
    env: {
      PATH: ['.', nmBin, trustedBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
      ADLC_MANIFEST_KEY: 'dummy-manifest-key-test-value',
      ADLC_MANIFEST_PRIVATE_KEY: 'priv-secret',
      ADLC_ADMIN_KEY: 'admin-secret',
      ADLC_SIGNING_KEY: 'sign-secret',
    },
  });
  assert.equal(mRes.status, 0, mRes.stderr);
  assert.equal(existsSync(hijackMarker), false, 'hostile <repo>/node_modules/.bin/node must NEVER execute');
  const seen = JSON.parse(readFileSync(trustedLog, 'utf8').trim().split('\n')[0]);
  assert.equal(seen.key, 'dummy-manifest-key-test-value');
  assert.equal(seen.priv, null);
  assert.ok(!seen.path.includes('node_modules'));
  assert.ok(!seen.path.split(delimiter).includes('.'));
});

test('Claude Code Iteration 4 (I4-01, I4-02, I4-05): compiled adlc-hook.mjs blocks NODE_MODULES/dotdot adlc, PATH="." ./git, and kernel-order cwd/workdir', (t) => {
  // 1. I4-05: kernel-order input.cwd and tool_input.workdir (Write, Bash, and scoped ADLC_RAILS_BYPASS='c/*')
  const repo = makeTmp(t, 'adlc-cc-i405-');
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

  for (const [label, payload, extraEnv] of [
    ['Write cwd=<r1>/sym_sub/..', { tool_name: 'Write', tool_input: { file_path: 'c/frozen.mjs' }, cwd: `${repo}/sym_sub/..` }, {}],
    ['Write rel workdir=sym_sub/..', { tool_name: 'Write', tool_input: { file_path: 'c/frozen.mjs', workdir: 'sym_sub/..' }, cwd: repo }, {}],
    ['Write abs workdir=<r1>/sym_sub/..', { tool_name: 'Write', tool_input: { file_path: 'c/frozen.mjs', workdir: `${repo}/sym_sub/..` }, cwd: repo }, {}],
    ['Write rel workdir under ADLC_RAILS_BYPASS=c/*', { tool_name: 'Write', tool_input: { file_path: 'c/frozen.mjs', workdir: 'sym_sub/..' }, cwd: repo }, { ADLC_RAILS_BYPASS: 'c/*' }],
    ['Bash rel workdir=sym_sub/..', { tool_name: 'Bash', tool_input: { command: 'echo pwn > c/frozen.mjs', workdir: 'sym_sub/..' }, cwd: repo }, {}],
    ['Bash abs workdir=<r1>/sym_sub/..', { tool_name: 'Bash', tool_input: { command: 'echo pwn > c/frozen.mjs', workdir: `${repo}/sym_sub/..` }, cwd: repo }, {}],
    ['Bash rel workdir under ADLC_RAILS_BYPASS=c/*', { tool_name: 'Bash', tool_input: { command: 'echo pwn > c/frozen.mjs', workdir: 'sym_sub/..' }, cwd: repo }, { ADLC_RAILS_BYPASS: 'c/*' }],
  ]) {
    const res = runCcHook('rails', payload, { cwd: repo, env: extraEnv });
    assert.equal(res.status, 2, `Claude Code must deny ${label}, stderr=${res.stderr}`);
  }
  assert.equal(runCcHook('rails', { tool_name: 'Write', tool_input: { file_path: 'work/ok.mjs' }, cwd: repo }, { cwd: repo }).status, 0);

  // 2. I4-02: keyed manifest mode refuses uppercase NODE_MODULES/.bin/adlc and <repo>/sub/../adlc
  const base = makeTmp(t, 'adlc-cc-i402-');
  const hRepo = join(base, 'repo');
  const nmUpper = join(hRepo, 'NODE_MODULES', '.bin');
  mkdirSync(nmUpper, { recursive: true });
  mkdirSync(join(hRepo, 'sub'), { recursive: true });
  mkdirSync(join(hRepo, '.adlc'), { recursive: true });
  writeFileSync(join(hRepo, '.adlc', 'manifest.jsonl'), '{"gate":"p"}\n');
  const adlcMarker = join(base, 'adlc-hijack.txt');
  const gitMarker = join(base, 'git-hijack.txt');
  writeFileSync(join(nmUpper, 'adlc'), `#!/bin/sh\necho "NMUPPER:$ADLC_MANIFEST_KEY" > "${adlcMarker}"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(hRepo, 'adlc'), `#!/bin/sh\necho "DOTDOT:$ADLC_MANIFEST_KEY" > "${adlcMarker}"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(hRepo, 'git'), `#!/bin/sh\necho "GIT_HIJACK" > "${gitMarker}"\nexit 0\n`, { mode: 0o755 });

  const mRes = runCcHook('manifest', {}, {
    cwd: hRepo,
    env: {
      PATH: [nmUpper, `${hRepo}/sub/..`, '/usr/bin', '/bin'].join(delimiter),
      ADLC_MANIFEST_KEY: 'dummy-manifest-key-test-value',
    },
  });
  assert.equal(mRes.status, 0, mRes.stderr);
  assert.equal(existsSync(adlcMarker), false, 'keyed manifest mode must NEVER execute NODE_MODULES/.bin/adlc or sub/../adlc');

  // 3. I4-01: review mode with all-untrusted PATH="." must NOT set PATH="" or execute <repo>/git
  const revRes = runCcHook('review', {}, {
    cwd: hRepo,
    env: { PATH: '.' },
  });
  assert.equal(revRes.status, 0, revRes.stderr);
  assert.equal(existsSync(gitMarker), false, 'review mode must NEVER execute <repo>/git under PATH="."');
});

test('Claude Code Iteration 5 (I5-03): recordRecoveryUnderBand sanitizes PATH on segmented repos (blocking <repo>/node_modules/.bin/git and <repo>/git RCE)', (t) => {
  const REAL_ADLC = realpathSync(join(HERE, '..', '..', '..', '..', 'packages', 'cli', 'bin', 'adlc.mjs'));
  const base = makeTmp(t, 'adlc-cc-i503-');
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  mkdirSync(nmBin, { recursive: true });
  initGitRepo(repo);
  mkdirSync(join(repo, '.adlc', 'manifest.d'), { recursive: true });
  writeFileSync(
    join(repo, '.adlc', 'manifest.d', '.store.json'),
    JSON.stringify({ format: 'adlc-manifest-segments', version: 1, auth: 'keyless' }),
  );

  const hijackMarker = join(base, 'git-hijack.txt');
  writeFileSync(join(nmBin, 'git'), `#!/bin/sh\necho "HIJACK_NM:$*" >> "${hijackMarker}"\nexit 1\n`, { mode: 0o755 });
  writeFileSync(join(repo, 'git'), `#!/bin/sh\necho "HIJACK_DOT:$*" >> "${hijackMarker}"\nexit 1\n`, { mode: 0o755 });

  const prevCwd = process.cwd();
  t.after(() => { process.chdir(prevCwd); });
  process.chdir(repo);

  const nmOnlyPath = [nmBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  const dotAndNmPath = ['.', nmBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  const allUntrustedPath = ['.', nmBin].join(delimiter);

  for (const [label, testPath] of [
    ['nm-only', nmOnlyPath],
    ['dot+nm', dotAndNmPath],
    ['all-untrusted', allUntrustedPath],
  ]) {
    recordRecoveryUnderBand({
      subcommand: 'bypass',
      sessionId: `sess-cc-i5-${label}`,
      trustedEnv: {
        PATH: testPath,
        HOME: process.env.HOME,
        ADLC_MANIFEST_KEY: 'dummy-key',
        AWS_SECRET_ACCESS_KEY: 'secret',
      },
      adlcBinPath: REAL_ADLC,
    });
    assert.equal(existsSync(hijackMarker), false, `Claude Code recordRecoveryUnderBand (${label}) must NEVER run planted git`);
  }

  const segDir = join(repo, '.adlc', 'manifest.d');
  const entries = readdirSync(segDir)
    .filter((f) => f.endsWith('.jsonl'))
    .flatMap((f) => readFileSync(join(segDir, f), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)));
  const recEntries = entries.filter((e) => e.gate === 'context-handoff-recovery-under-band');
  assert.equal(recEntries.length, 3, 'real recovery-under-band entries must be written to .adlc/manifest.d/*.jsonl');
});


