import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnHook } from './helpers/run-hook.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHIM = join(HERE, '..', 'hooks', 'adlc-rails-guard.cjs');

function makeTmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runShim(payload, { cwd, env = {} } = {}) {
  const r = spawnHook([SHIM], {
    cwd,
    input: JSON.stringify(payload),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    timeout: 15_000,
  });
  assert.equal(r.status, 0, `gemini shim must exit 0, stderr=${r.stderr}`);
  return JSON.parse(r.stdout.trim());
}

test('adlc-gemini compiled bundle blocks .gitattributes, rg --pre / git -c readonly escapes, and fixes ** over-block', (t) => {
  const repo = makeTmp(t, 'adlc-gem-m3-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = 1;\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['**/*.test.mjs'], scope: ['src/**'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  const env = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };

  // .gitattributes denied on both file tool and shell tool (even without P4 enforcement)
  const attrFile = runShim(
    { tool_name: 'write_to_file', tool_input: { TargetFile: join(repo, '.gitattributes') }, cwd: repo },
    { cwd: repo, env: {} },
  );
  assert.equal(attrFile.decision, 'deny');

  const attrShell = runShim(
    { tool_name: 'run_command', tool_input: { CommandLine: 'echo "*.mjs -diff" > .gitattributes' }, cwd: repo },
    { cwd: repo, env: {} },
  );
  assert.equal(attrShell.decision, 'deny');

  // ** rail allows sibling file and denies matching test file
  const allowSibling = runShim(
    { tool_name: 'write_to_file', tool_input: { TargetFile: join(repo, 'src/app.mjs') }, cwd: repo },
    { cwd: repo, env },
  );
  assert.equal(allowSibling.decision, 'pass');

  const denyRail = runShim(
    { tool_name: 'write_to_file', tool_input: { TargetFile: join(repo, 'src/auth.test.mjs') }, cwd: repo },
    { cwd: repo, env },
  );
  assert.equal(denyRail.decision, 'deny');

  // Unsafe readonly-masquerading commands MUST hard-deny under real ADLC_HEADLESS=1
  for (const cmd of [
    'rg --pre sh pattern src/',
    'rg -0f/etc/passwd foo',
    'rg -.f/etc/passwd foo',
    'rg -0f patterns.txt foo',
    'rg -.f patterns.txt foo',
    'git -ccore.pager=sh status',
    'git branch --edit-description',
    'git --no-pager branch --edit-description',
    'git branch --create-reflog',
    'git branch --track',
    'git branch --no-track',
    'git branch -vD',
    'printf -v x hello',
    'ls $(./evil.sh)',
  ]) {
    const v = runShim(
      { tool_name: 'run_command', tool_input: { CommandLine: cmd }, cwd: repo },
      { cwd: repo, env: { ...env, ADLC_HEADLESS: '1' } },
    );
    assert.equal(v.decision, 'deny', `unsafe cmd must hard-deny under ADLC_HEADLESS=1: ${cmd}`);
    assert.equal(v.allow_tool, false, `unsafe cmd must set allow_tool=false: ${cmd}`);
  }

  // Positive read-only controls remain allowed
  for (const safeCmd of ['rg -F pattern src/', 'git branch --show-current', 'cat .gitattributes']) {
    const v = runShim(
      { tool_name: 'run_command', tool_input: { CommandLine: safeCmd }, cwd: repo },
      { cwd: repo, env: { ...env, ADLC_HEADLESS: '1' } },
    );
    assert.equal(v.decision, 'pass', `safe readonly cmd must pass: ${safeCmd}`);
  }

  // Quote/backslash-obfuscated .gitattributes mutations hard-deny in BOTH non-enforcing and enforcing modes (never force_ask)
  for (const obfCmd of [
    'echo "* -diff" > .git""attributes',
    "echo '* -diff' > .git''attributes",
    'echo "* -diff" > .git\\attributes',
  ]) {
    for (const testEnv of [{}, env]) {
      const v = runShim(
        { tool_name: 'run_command', tool_input: { CommandLine: obfCmd }, cwd: repo },
        { cwd: repo, env: testEnv },
      );
      assert.equal(v.decision, 'deny', `obfuscated .gitattributes must hard-deny (${JSON.stringify(testEnv)}): ${obfCmd}`);
      assert.equal(v.allow_tool, false);
    }
  }

  // Uppercase FILE:// URI on write_to_file must deny frozen rail
  const upperUriDeny = runShim(
    { tool_name: 'write_to_file', tool_input: { uri: `FILE://${join(repo, 'src', 'auth.test.mjs')}` }, cwd: repo },
    { cwd: repo, env },
  );
  assert.equal(upperUriDeny.decision, 'deny');
});

test('Gemini Iteration 3 (I3-02 & I3-03): compiled bundle blocks GNU flag abbrevs, date clock-set, and glob/brace/extglob .gitattributes', (t) => {
  const repo = makeTmp(t, 'adlc-gem-i30203-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = 1;\n');
  writeFileSync(join(repo, 'patterns.txt'), 'foo\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['src/frozen.mjs'], scope: ['src/**'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));

  const env = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };
  const headlessEnv = { ...env, ADLC_HEADLESS: '1' };

  // I3-02: GNU getopt_long prefix abbrevs + POSIX date positional clock-set -> deny under ADLC_HEADLESS=1
  for (const cmd of [
    'date --s 2020-01-01',
    'date --se 2020-01-01',
    'date --f patterns.txt',
    'date --fi patterns.txt',
    'date --ref patterns.txt',
    'date 010100002020',
    'date -- 010100002020',
    'grep --exclude-fr patterns.txt foo src/app.mjs',
    'grep --fi patterns.txt foo src/app.mjs',
    'rg --pr sh foo src/',
  ]) {
    const v = runShim({ tool_name: 'run_command', tool_input: { CommandLine: cmd }, cwd: repo }, { cwd: repo, env: headlessEnv });
    assert.equal(v.decision, 'deny', `I3-02 must hard-deny: ${cmd}`);
    assert.equal(v.allow_tool, false);
  }
  for (const safeCmd of ['date -u', 'date --utc', 'grep -F ok src/app.mjs', 'cat .gitattributes']) {
    const v = runShim({ tool_name: 'run_command', tool_input: { CommandLine: safeCmd }, cwd: repo }, { cwd: repo, env: headlessEnv });
    assert.equal(v.decision, 'pass', `safe readonly cmd must pass: ${safeCmd}`);
  }

  // I3-03: glob/brace/extglob .gitattributes -> HARD deny (never force_ask, never pass) in BOTH env:{} and interactive enforcing mode
  for (const cmd of [
    'cp src/evil .git?ttributes',
    'cp src/evil .git*tributes',
    'cp src/evil .git[a-b]ttributes',
    'cp src/evil .git[!b]ttributes',
    'cp src/evil .git{a,b}ttributes',
    'cp src/evil .git@(a|b)ttributes',
    'echo "* -diff" >.git?ttributes',
    'tee .git?ttributes',
  ]) {
    for (const testEnv of [{}, env]) {
      const v = runShim({ tool_name: 'run_command', tool_input: { CommandLine: cmd }, cwd: repo }, { cwd: repo, env: testEnv });
      assert.equal(v.decision, 'deny', `I3-03 must hard-deny (${JSON.stringify(testEnv)}): ${cmd}`);
      assert.equal(v.allow_tool, false);
    }
  }
  for (const benign of ['cp src/*.mjs dist/', 'ls .*', 'cat .gitignore', 'echo "*"']) {
    const v = runShim({ tool_name: 'run_command', tool_input: { CommandLine: benign }, cwd: repo }, { cwd: repo, env: {} });
    assert.equal(v.decision, 'pass', `benign non-enforcing cmd must pass: ${benign}`);
  }
});

test('Gemini Iteration 3 (I3-01): compiled bundle enforces kernel-order symlink/.. across single-repo, trust-root shell, and nested/sibling XWT', (t) => {
  const initGit = (dir) => {
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'A',
      GIT_AUTHOR_EMAIL: 'a@b',
      GIT_COMMITTER_NAME: 'A',
      GIT_COMMITTER_EMAIL: 'a@b',
    };
    assert.equal(spawnSync('git', ['init', '-b', 'main'], { cwd: dir, env: gitEnv }).status, 0);
    writeFileSync(join(dir, 'README.md'), 'init\n');
    assert.equal(spawnSync('git', ['add', 'README.md'], { cwd: dir, env: gitEnv }).status, 0);
    assert.equal(spawnSync('git', ['commit', '-m', 'init'], { cwd: dir, env: gitEnv }).status, 0);
  };

  // 1. Single-repo symlink/.. (rel, abs, nonexistent under src/**, subdir cwd, trust root, shell trust root)
  const repo = makeTmp(t, 'adlc-gem-i301-single-');
  mkdirSync(join(repo, '.adlc', 'sub'), { recursive: true });
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true });
  mkdirSync(join(repo, 'a', 'b'), { recursive: true });
  mkdirSync(join(repo, 'a', 'c'), { recursive: true });
  mkdirSync(join(repo, 'sub'), { recursive: true });
  writeFileSync(join(repo, 'src', 'frozen.mjs'), 'export const f = 1;\n');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'a', 'c', 'frozen.mjs'), 'export const c = 1;\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUB\n');
  writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', rails: ['a/c/frozen.mjs', 'src/frozen.mjs', 'src/locked/**'] }],
  }));
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  mkdirSync(join(repo, 'src', 'locked', 'sub'), { recursive: true });

  symlinkSync(join(repo, 'src', 'sub'), join(repo, 'escape_link'));
  symlinkSync(join(repo, 'src', 'locked', 'sub'), join(repo, 'locked_link'));
  symlinkSync(join(repo, 'a', 'b'), join(repo, 'sym_deep'));
  symlinkSync('../a/b', join(repo, 'sub', 'sym_deep'));
  symlinkSync(join(repo, '.adlc', 'sub'), join(repo, 'adlc_link'));

  assert.equal(readFileSync(`${repo}/escape_link/../frozen.mjs`, 'utf8'), 'export const f = 1;\n');
  assert.equal(readFileSync(`${repo}/adlc_link/../admin.pub`, 'utf8'), 'PUB\n');

  const en = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };
  for (const [label, payload, cwd, envObj] of [
    ['rel escape_link/../frozen.mjs', { tool_name: 'write_to_file', tool_input: { TargetFile: 'escape_link/../frozen.mjs' }, workspacePaths: [repo] }, repo, en],
    ['abs escape_link/../frozen.mjs', { tool_name: 'write_to_file', tool_input: { TargetFile: `${repo}/escape_link/../frozen.mjs` }, workspacePaths: [repo] }, repo, en],
    ['rel nonexistent locked_link/../brand-new.mjs', { tool_name: 'write_to_file', tool_input: { TargetFile: 'locked_link/../brand-new.mjs' }, workspacePaths: [repo] }, repo, en],
    ['abs nonexistent locked_link/../brand-new.mjs', { tool_name: 'write_to_file', tool_input: { TargetFile: `${repo}/locked_link/../brand-new.mjs` }, workspacePaths: [repo] }, repo, en],
    ['subdir cwd-only sym_deep/../c/frozen.mjs', { tool_name: 'write_to_file', tool_input: { TargetFile: 'sym_deep/../c/frozen.mjs' }, cwd: join(repo, 'sub') }, join(repo, 'sub'), en],
    ['subdir cwd + workspacePaths sym_deep/../c/frozen.mjs', { tool_name: 'write_to_file', tool_input: { TargetFile: 'sym_deep/../c/frozen.mjs' }, cwd: join(repo, 'sub'), workspacePaths: [repo] }, join(repo, 'sub'), en],
    ['trust root sym_deep/../../.adlc/admin.pub (non-enforcing)', { tool_name: 'write_to_file', tool_input: { TargetFile: 'sym_deep/../../.adlc/admin.pub' }, workspacePaths: [repo] }, repo, {}],
    ['shell trust root echo pwn > adlc_link/../admin.pub (non-enforcing)', { tool_name: 'run_command', tool_input: { CommandLine: 'echo pwn > adlc_link/../admin.pub' }, workspacePaths: [repo] }, repo, {}],
  ]) {
    const v = runShim(payload, { cwd, env: envObj });
    assert.equal(v.decision, 'deny', `Gemini must deny ${label}, got ${JSON.stringify(v)}`);
    assert.equal(v.allow_tool, false);
  }
  assert.equal(
    runShim({ tool_name: 'write_to_file', tool_input: { TargetFile: join(repo, 'src', 'app.mjs') }, workspacePaths: [repo] }, { cwd: repo, env: en }).decision,
    'pass',
  );

  // 2. XWT (nested + sibling; unbound primary + unrelated-ticket primary)
  const primary = makeTmp(t, 'adlc-gem-i301-xwt-');
  const wtSib = makeTmp(t, 'adlc-gem-i301-sib-');
  rmSync(wtSib, { recursive: true, force: true });
  initGit(primary);
  const wtNested = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'gem-i3-nest', wtNested], { cwd: primary, encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'gem-i3-sib', wtSib], { cwd: primary, encoding: 'utf8' }).status, 0);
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

  const checkXwt = (envObj, tag) => {
    for (const [tool, fp] of [
      ['write_to_file', 'sym_nest_src/../src/frozen.mjs'],
      ['write_to_file', `${primary}/sym_nest_src/../src/frozen.mjs`],
      ['write_to_file', 'sym_nest_src/../.adlc/admin.pub'],
      ['write_to_file', 'escape_nest/../.adlc/config.json'],
      ['write_to_file', 'sym_sib_src/../src/frozen.mjs'],
      ['write_to_file', `${primary}/sym_sib_src/../src/frozen.mjs`],
      ['write_to_file', 'sym_sib_src/../.adlc/admin.pub'],
      ['write_to_file', 'escape_sib/../.adlc/config.json'],
      ['delete_file', 'sub/sym_xwt_src/..'],
    ]) {
      const v = runShim({ tool_name: tool, tool_input: { TargetFile: fp }, workspacePaths: [primary] }, { cwd: primary, env: envObj });
      assert.equal(v.decision, 'deny', `${tag}: ${tool} ${fp} must hard-deny, got ${JSON.stringify(v)}`);
      assert.equal(v.allow_tool, false);
    }
  };

  checkXwt({ ADLC_P4_ENFORCEMENT: '1' }, 'unbound-primary');

  mkdirSync(join(primary, '.adlc'), { recursive: true });
  writeFileSync(join(primary, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T-UNRELATED', title: 'primary', rails: ['**/*.mjs'] }],
  }));
  writeFileSync(join(primary, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-UNRELATED' }));
  checkXwt({ ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-UNRELATED' }, 'unrelated-primary');

  // Positive control: nested worktree editing its own non-rail wtNested/src/ok.mjs passes
  // (outer primary is active via .adlc/current-ticket.json -> T-UNRELATED with **/*.mjs)
  assert.equal(
    runShim(
      { tool_name: 'write_to_file', tool_input: { TargetFile: join(wtNested, 'src', 'ok.mjs') }, workspacePaths: [primary] },
      { cwd: wtNested, env: { ADLC_P4_ENFORCEMENT: '1' } },
    ).decision,
    'pass',
  );
});
