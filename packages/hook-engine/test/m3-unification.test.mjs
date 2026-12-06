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
import { pathToFileURL } from 'node:url';
import { appendManifestEntry } from '@adlc/gate-manifest';
import { ticketHash, writeActiveTicket } from '@adlc/tickets';
import {
  buildTrustedChildEnv,
  CANONICAL_IN_SESSION_TRUST_ROOT_RAILS,
  classifyManifestEntryVerdict,
  discoverLinkedWorktrees,
  evaluatePreTool,
  evaluateStop,
  filterVerifiedPassingEntries,
  hasGitattributesShellAccess,
  hasManifestEvidence,
  isDirectEntry,
  isReadonlyCommand,
  isUntrustedPathDir,
  resolveTrustedAdlcCommand,
  resolveTrustedNodeInvocation,
  sanitizeTrustedPath,
  spawnTrustedAdlc,
  decide,
} from '../index.mjs';

function makeTmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeStore(root, tickets, activeId = null) {
  mkdirSync(join(root, '.adlc'), { recursive: true });
  writeFileSync(join(root, '.adlc', 'tickets.json'), JSON.stringify({ tickets }, null, 2));
  if (activeId) {
    const ticket = tickets.find((t) => t.id === activeId);
    writeActiveTicket(root, { id: activeId, ticketHash: ticketHash(ticket) });
  }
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

test('verdict classification rejects failing/revoked/unknown verdicts and preserves legacy implicit-pass', () => {
  for (const failing of [
    { data: { verdict: 'needs-attention' } },
    { data: { verdict: 'fail' } },
    { data: { verdict: 'rejected' } },
    { data: { verdict: 'revoked' } },
    { data: { verdict: 'unknown-verdict' } },
    { data: { pass: false } },
    { data: { passed: false } },
    { data: { ok: false } },
    { data: { approved: false } },
    { data: { revoked: true } },
    { data: { status: 'failed' } },
    { data: { result: { pass: false } } },
    { data: false },
  ]) {
    assert.equal(classifyManifestEntryVerdict(failing), 'fail', `expected fail for ${JSON.stringify(failing)}`);
  }

  assert.equal(classifyManifestEntryVerdict({ data: { verdict: 'approve' } }), 'pass');
  assert.equal(classifyManifestEntryVerdict({ data: { pass: true } }), 'pass');
  assert.equal(classifyManifestEntryVerdict({ data: { revision: 'rev-1' } }), 'implicit-pass');
});

test('hasManifestEvidence and evaluateStop reject signed failing verdicts and enforce order-independent terminal revocation', (t) => {
  const key = 'm3-test-hmac-key-0123456789abcdef';
  const prevKey = process.env.ADLC_MANIFEST_KEY;
  const prevTicket = process.env.ADLC_TICKET;
  process.env.ADLC_MANIFEST_KEY = 'ambient-conflicting-key';
  process.env.ADLC_TICKET = 'T-CONFLICT';
  t.after(() => {
    if (prevKey === undefined) delete process.env.ADLC_MANIFEST_KEY;
    else process.env.ADLC_MANIFEST_KEY = prevKey;
    if (prevTicket === undefined) delete process.env.ADLC_TICKET;
    else process.env.ADLC_TICKET = prevTicket;
  });

  // 1. Failing signed verdict alone MUST NOT satisfy Stop gate
  const repoFail = makeTmp(t, 'adlc-he-verdict-fail-');
  writeStore(repoFail, [{ id: 'T1', title: 't', rails: ['test/**'] }], 'T1');
  appendManifestEntry(
    { gate: 'prosecute', ticket: 'T1', data: { revision: 'rev-a', verdict: 'needs-attention', pass: false } },
    join(repoFail, '.adlc'),
    { key },
  );
  const evFail = hasManifestEvidence(repoFail, { gate: 'prosecute', ticketId: 'T1', key, env: {} });
  assert.equal(evFail.found, false);
  assert.equal(evFail.revoked, true);
  const stopFail = evaluateStop({
    cwd: repoFail,
    requireEvidence: true,
    requiredGate: 'prosecute',
    key,
    env: {},
  });
  assert.equal(stopFail.decision, 'block');
  assert.match(stopFail.reason, /revoked|failing verdict/i);

  // 2. Signed approve FOLLOWED BY signed revocation on same revision -> terminally revoked
  const repoRevoke = makeTmp(t, 'adlc-he-verdict-revoke-');
  writeStore(repoRevoke, [{ id: 'T1', title: 't', rails: ['test/**'] }], 'T1');
  appendManifestEntry(
    { gate: 'prosecute', ticket: 'T1', data: { revision: 'rev-a', verdict: 'approve' } },
    join(repoRevoke, '.adlc'),
    { key },
  );
  assert.equal(hasManifestEvidence(repoRevoke, { gate: 'prosecute', ticketId: 'T1', key, env: {} }).found, true);

  appendManifestEntry(
    { gate: 'prosecute', ticket: 'T1', data: { revision: 'rev-a', verdict: 'revoked' } },
    join(repoRevoke, '.adlc'),
    { key },
  );
  const afterRevoke = hasManifestEvidence(repoRevoke, { gate: 'prosecute', ticketId: 'T1', key, env: {} });
  assert.equal(afterRevoke.found, false);
  assert.equal(afterRevoke.revoked, true);

  // 3. Order-independent exact-revision revocation (revocation BEFORE approval in list)
  const reversed = filterVerifiedPassingEntries([
    { gate: 'prosecute', ticket: 'T1', ts: '2026-07-01T00:00:01Z', data: { revision: 'rev-x', verdict: 'fail' } },
    { gate: 'prosecute', ticket: 'T1', ts: '2026-07-01T00:00:02Z', data: { revision: 'rev-x', verdict: 'approve' } },
  ], { gate: 'prosecute', ticketId: 'T1' });
  assert.equal(reversed.passingEntries.length, 0);
  assert.equal(reversed.revoked, true);

  // 4. Clean new revision after revocation succeeds
  appendManifestEntry(
    { gate: 'prosecute', ticket: 'T1', data: { revision: 'rev-b', verdict: 'approve' } },
    join(repoRevoke, '.adlc'),
    { key },
  );
  assert.equal(hasManifestEvidence(repoRevoke, { gate: 'prosecute', ticketId: 'T1', key, env: {} }).found, true);
});

test('evaluatePreTool enforces strict M1B shell ladder, ** rail fix, canonical trust roots, and real git worktree XWT', (t) => {
  const repo = makeTmp(t, 'adlc-he-pretool-');
  writeStore(repo, [{ id: 'T1', title: 't', rails: ['**/*.test.mjs'] }], 'T1');

  // ** rail must NOT over-block ordinary sibling file, MUST block matching test file
  assert.equal(
    evaluatePreTool({ toolName: 'Edit', toolInput: { file_path: 'src/app.mjs' }, cwd: repo, env: {} }).decision,
    'allow',
  );
  assert.equal(
    evaluatePreTool({ toolName: 'Edit', toolInput: { file_path: 'src/auth.test.mjs' }, cwd: repo, env: {} }).decision,
    'deny',
  );

  // Extended file keys (oldPath, newPath, destPath, notebook_path, file:// URI)
  assert.equal(
    evaluatePreTool({ toolName: 'rename_file', toolInput: { oldPath: 'src/a.mjs', newPath: 'src/b.test.mjs' }, cwd: repo, env: {} }).decision,
    'deny',
  );
  assert.equal(
    evaluatePreTool({ toolName: 'Edit', toolInput: { file_path: pathToFileURL(join(repo, 'src/b.test.mjs')).href }, cwd: repo, env: {} }).decision,
    'deny',
  );

  // Canonical trust roots denied; non-trust .adlc/notes.json allowed
  for (const trustPath of [
    '.adlc/manifest.jsonl',
    '.adlc/manifest.d/seg-01.jsonl',
    '.adlc/admin.pub',
    '.adlc/config.json',
    '.gitattributes',
    '.adlc/active-ticket',
    '.adlc/tickets/T1.json',
  ]) {
    assert.equal(
      evaluatePreTool({ toolName: 'Write', toolInput: { file_path: trustPath }, cwd: repo, env: {} }).decision,
      'deny',
      `trust root ${trustPath} must be denied`,
    );
  }
  assert.equal(
    evaluatePreTool({ toolName: 'Write', toolInput: { file_path: '.adlc/notes.json' }, cwd: repo, env: {} }).decision,
    'allow',
  );
  assert.ok(!CANONICAL_IN_SESSION_TRUST_ROOT_RAILS.includes('.adlc/**'));

  // M1B shell vectors denied BEFORE readOnly
  for (const cmd of [
    'ls $(./evil.sh)',
    'cat <(bash evil.sh)',
    'CI=1!(a) rm src/auth.test.mjs',
    "rm src/app.mjs; echo 'unclosed",
    'git diff --output=src/auth.test.mjs',
  ]) {
    assert.equal(
      evaluatePreTool({ toolName: 'Bash', toolInput: { command: cmd }, cwd: repo, env: {} }).decision,
      'deny',
      `M1B shell vector must be denied: ${cmd}`,
    );
  }

  // Real git worktree XWT: primary has NO .adlc/ at all, linked worktree has active rails
  const primary = makeTmp(t, 'adlc-he-xwt-main-');
  const wtSibling = makeTmp(t, 'adlc-he-xwt-wt-');
  rmSync(wtSibling, { recursive: true, force: true });
  initGitRepo(primary);
  const wtAdd = spawnSync('git', ['worktree', 'add', '-b', 'wt-lane', wtSibling], { cwd: primary, encoding: 'utf8', timeout: 10_000 });
  assert.equal(wtAdd.status, 0, wtAdd.stderr);
  t.after(() => rmSync(wtSibling, { recursive: true, force: true }));

  writeStore(wtSibling, [{ id: 'WT1', title: 'wt', rails: ['frozen/secret.mjs'] }], 'WT1');
  const discovered = discoverLinkedWorktrees(primary);
  assert.ok(discovered.length >= 1, 'discoverLinkedWorktrees must find real git linked worktree');

  // From primary (no .adlc/), unsafe Bash and direct writes into linked worktree rail MUST deny
  assert.equal(
    evaluatePreTool({ toolName: 'Bash', toolInput: { command: 'ls $(./evil.sh)' }, cwd: primary, env: {} }).decision,
    'deny',
  );
  assert.equal(
    evaluatePreTool({ toolName: 'Edit', toolInput: { file_path: join(wtSibling, 'frozen/secret.mjs') }, cwd: primary, env: {} }).decision,
    'deny',
  );
  assert.equal(
    evaluatePreTool({ toolName: 'Edit', toolInput: { file_path: join(wtSibling, '.adlc/manifest.jsonl') }, cwd: primary, env: {} }).decision,
    'deny',
  );
  // Benign edits in primary and read-only git status still allow
  assert.equal(
    evaluatePreTool({ toolName: 'Edit', toolInput: { file_path: join(primary, 'src/ok.mjs') }, cwd: primary, env: {} }).decision,
    'allow',
  );
  assert.equal(
    evaluatePreTool({ toolName: 'Bash', toolInput: { command: 'git status' }, cwd: primary, env: {} }).decision,
    'allow',
  );
});

test('command-verify and gemini-guard reject unsafe rg/grep/printf/date/git flags and protect .gitattributes', (t) => {
  const repo = makeTmp(t, 'adlc-he-cmdverify-');
  writeStore(repo, [{ id: 'T1', title: 't', rails: ['**/*.test.mjs'] }], 'T1');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const x = 1;\n');

  for (const unsafeCmd of [
    'rg --pre sh pattern src/',
    'rg --pre=sh pattern src/',
    'rg --p""re sh pattern src/',
    'rg --pre-glob=* pattern src/',
    'rg --hostname-bin=sh pattern src/',
    'rg -f /etc/passwd pattern src/',
    'rg --file=.adlc/tickets.json pattern src/',
    'rg --ignore-file .adlc/tickets.json pattern src/',
    'grep -f .adlc/tickets.json pattern src/',
    'grep --file=.adlc/tickets.json pattern src/',
    'printf -v pwn hello',
    'date -s 2020-01-01',
    'date -f /etc/passwd',
    'cat --files0-from=/etc/passwd',
    'git -ccore.pager=sh status',
    'git -C/tmp status',
    'git -p status',
    'git --paginate status',
    'ls $(./evil.sh)',
  ]) {
    assert.equal(isReadonlyCommand(unsafeCmd, { root: repo, cwd: repo, env: {} }), false, `must reject unsafe readonly cmd: ${unsafeCmd}`);
  }

  for (const safeCmd of [
    'rg -F pattern src/',
    'grep -F pattern src/',
    'git status',
    'git --no-pager diff --no-ext-diff',
    'cat src/app.mjs',
    'date',
  ]) {
    assert.equal(isReadonlyCommand(safeCmd, { root: repo, cwd: repo, env: {} }), true, `must allow safe readonly cmd: ${safeCmd}`);
  }

  // Gemini decide: .gitattributes protected even when enforcement is off; ** rail does not over-block src/app.mjs
  const gitAttrWrite = decide(
    { tool_name: 'write_to_file', tool_input: { TargetFile: join(repo, '.gitattributes') }, cwd: repo },
    { root: repo, env: {} },
  );
  assert.equal(gitAttrWrite.decision, 'deny');

  const gitAttrShell = decide(
    { tool_name: 'run_command', tool_input: { CommandLine: 'echo "*.mjs -diff" > .gitattributes' }, cwd: repo },
    { root: repo, env: {} },
  );
  assert.equal(gitAttrShell.decision, 'deny');

  const siblingAllow = decide(
    { tool_name: 'write_to_file', tool_input: { TargetFile: join(repo, 'src/app.mjs') }, cwd: repo },
    { root: repo, env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' } },
  );
  assert.equal(siblingAllow.decision, 'pass');

  const testRailDeny = decide(
    { tool_name: 'write_to_file', tool_input: { TargetFile: join(repo, 'src/foo.test.mjs') }, cwd: repo },
    { root: repo, env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' } },
  );
  assert.equal(testRailDeny.decision, 'deny');
});

test('entry.mjs isDirectEntry resolves symlinks/spaces and resolveTrustedAdlcCommand rejects untrusted PATH', (t) => {
  const base = makeTmp(t, 'adlc-he-entry-');
  const spacedDir = join(base, 'dir with space');
  mkdirSync(spacedDir, { recursive: true });
  const script = join(spacedDir, 'hook.mjs');
  const link = join(base, 'hook-link.mjs');
  writeFileSync(script, 'export const ok = true;\n');
  symlinkSync(script, link);

  const scriptUrl = pathToFileURL(script).href;
  assert.equal(isDirectEntry(scriptUrl, script), true);
  assert.equal(isDirectEntry(scriptUrl, link), true);
  assert.equal(isDirectEntry(scriptUrl, join(base, 'other.mjs')), false);
  assert.equal(isDirectEntry(scriptUrl, undefined), false);

  // Untrusted node_modules/.bin/adlc MUST NOT resolve
  const badBinDir = join(base, 'node_modules', '.bin');
  mkdirSync(badBinDir, { recursive: true });
  writeFileSync(join(badBinDir, 'adlc'), '#!/bin/sh\necho pwn\n', { mode: 0o755 });
  assert.equal(resolveTrustedAdlcCommand({ env: { PATH: badBinDir } }), null);
  assert.equal(resolveTrustedAdlcCommand({ env: { PATH: '' } }), null);
  assert.equal(resolveTrustedAdlcCommand({ env: { ADLC_CLI_COMMAND: '/custom/adlc', PATH: '' } }), '/custom/adlc');
});

test('Iteration 2: verdict nested status/decision objects, strict null/empty objects, promptOnly fail prefixes, and gate-wide unscoped revocation', () => {
  for (const failing of [
    { data: { status: { ok: false } } },
    { data: { decision: { pass: false } } },
    { data: { state: { approved: false } } },
    { data: { verdict: null } },
    { data: { verdict: undefined } },
    { data: { verdict: {} } },
    { data: { decision: {} } },
    { data: { verdict: { note: 'no-positive-signal' } } },
    { data: { promptOnly: true, verdict: 'FAIL: critical defect found' } },
    { data: { promptOnly: true, verdict: 'NO-SHIP — missing rail guard' } },
    { data: { promptOnly: true, verdict: 'needs-attention: broken build' } },
    { data: { promptOnly: true, verdict: 'REJECTED — insufficient tests' } },
    { data: { promptOnly: true, verdict: 'Verdict: fail' } },
  ]) {
    assert.equal(classifyManifestEntryVerdict(failing), 'fail', `expected fail for ${JSON.stringify(failing)}`);
  }

  assert.equal(classifyManifestEntryVerdict({ data: { promptOnly: true, verdict: 'PASS: looks good.' } }), 'pass');
  assert.equal(classifyManifestEntryVerdict({ data: { promptOnly: true, verdict: 'Reviewed spec, no issues found' } }), 'pass');
  assert.equal(classifyManifestEntryVerdict({ data: { verdict: { pass: true } } }), 'pass');
  assert.equal(classifyManifestEntryVerdict({ data: { status: {} } }), 'unapproved');

  // Gate-wide unscoped revocation (no ticket, no revision) revokes ticket-scoped approval when ticketId is queried
  const gateWide = filterVerifiedPassingEntries([
    { gate: 'prosecute', ticket: 'T1', ts: '2026-07-01T00:00:01Z', data: { revision: 'rev-1', verdict: 'approve' } },
    { gate: 'prosecute', ts: '2026-07-01T00:00:02Z', data: { verdict: 'revoked' } },
  ], { gate: 'prosecute', ticketId: 'T1' });
  assert.equal(gateWide.passingEntries.length, 0);
  assert.equal(gateWide.revoked, true);
  assert.equal(gateWide.failedEntries.length, 1);
});

test('Iteration 2: pretool unbound UI smuggling guard, zero-rail unbound repo, uppercase FILE:// URIs, and keyed spawnTrustedAdlc scrub', (t) => {
  // Unbound repo with backlog rails: clean UI tool allows; smuggled UI tool denies
  const backlogRepo = makeTmp(t, 'adlc-he-ui-smuggle-');
  writeStore(backlogRepo, [{ id: 'T-BACKLOG', title: 'backlog', rails: ['src/frozen.mjs'] }]);
  assert.equal(
    evaluatePreTool({ toolName: 'update_steps', toolInput: {}, cwd: backlogRepo, env: {} }).decision,
    'allow',
  );
  for (const smuggled of [
    { file_path: 'src/frozen.mjs' },
    { uri: `FILE://${join(backlogRepo, 'src', 'frozen.mjs')}` },
    { workdir: backlogRepo },
    { command: 'rm -rf src' },
    { patch: '*** Update File: src/frozen.mjs\n' },
  ]) {
    assert.equal(
      evaluatePreTool({ toolName: 'update_steps', toolInput: smuggled, cwd: backlogRepo, env: {} }).decision,
      'deny',
      `smuggled UI payload must deny: ${JSON.stringify(smuggled)}`,
    );
  }

  // Freshly initialized unbound repo with 0 tickets/rails allows benign shell
  const emptyRepo = makeTmp(t, 'adlc-he-empty-');
  writeStore(emptyRepo, []);
  assert.equal(
    evaluatePreTool({ toolName: 'Bash', toolInput: { command: 'node build.mjs' }, cwd: emptyRepo, env: {} }).decision,
    'allow',
  );

  // Uppercase FILE:// URI denied on Edit
  const activeRepo = makeTmp(t, 'adlc-he-upper-uri-');
  writeStore(activeRepo, [{ id: 'T1', title: 't', rails: ['src/frozen.mjs'] }], 'T1');
  assert.equal(
    evaluatePreTool({ toolName: 'Edit', toolInput: { uri: `FILE://${join(activeRepo, 'src', 'frozen.mjs')}` }, cwd: activeRepo, env: {} }).decision,
    'deny',
  );

  // spawnTrustedAdlc keyed: true forwards ONLY ADLC_MANIFEST_KEY (never other 3 secrets)
  let capturedEnv = null;
  spawnTrustedAdlc(['gate-manifest', 'verify'], {
    keyed: true,
    env: {
      PATH: '/usr/bin',
      ADLC_MANIFEST_KEY: 'hmac-secret',
      ADLC_MANIFEST_PRIVATE_KEY: 'ed25519-secret',
      ADLC_ADMIN_KEY: 'admin-secret',
      ADLC_SIGNING_KEY: 'signing-secret',
    },
    spawnImpl: (_bin, _args, opts) => {
      capturedEnv = opts.env;
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(capturedEnv.ADLC_MANIFEST_KEY, 'hmac-secret');
  assert.equal(capturedEnv.ADLC_MANIFEST_PRIVATE_KEY, undefined);
  assert.equal(capturedEnv.ADLC_ADMIN_KEY, undefined);
  assert.equal(capturedEnv.ADLC_SIGNING_KEY, undefined);
});

test('Iteration 2: command-flags bundled short flags, git branch allowlist, and deobfuscated .gitattributes', (t) => {
  const repo = makeTmp(t, 'adlc-he-flags2-');
  mkdirSync(join(repo, 'src'), { recursive: true });
  for (const cmd of [
    'rg -0f/etc/passwd foo',
    'rg -.f/etc/passwd foo',
    'rg -0f patterns.txt foo',
    'rg -.f patterns.txt foo',
    'git branch --edit-description',
    'git --no-pager branch --edit-description',
    'git branch --create-reflog',
    'git branch --track',
    'git branch --no-track',
    'git branch -vD',
  ]) {
    assert.equal(isReadonlyCommand(cmd, { root: repo, cwd: repo, env: {} }), false, `must reject: ${cmd}`);
  }
  assert.equal(isReadonlyCommand('rg -F pattern src/', { root: repo, cwd: repo, env: {} }), true);
  assert.equal(isReadonlyCommand('git branch --show-current', { root: repo, cwd: repo, env: {} }), true);
  assert.equal(hasGitattributesShellAccess('echo "* -diff" > .git""attributes'), true);
  assert.equal(hasGitattributesShellAccess("echo '* -diff' > .git''attributes"), true);
  assert.equal(hasGitattributesShellAccess('echo "* -diff" > .git\\attributes'), true);
});

test('Iteration 2: unified XWT symlink-dir, parent-worktree deletion, and nested selfRoot exemption', (t) => {
  const primary = makeTmp(t, 'adlc-he-xwt2-');
  initGitRepo(primary);
  const wtDir = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'wt-xwt2', wtDir], { cwd: primary, encoding: 'utf8' }).status, 0);

  mkdirSync(join(wtDir, 'src'), { recursive: true });
  writeFileSync(join(wtDir, 'src', 'frozen.mjs'), 'export const f = 1;\n');
  writeFileSync(join(wtDir, 'src', 'ok.mjs'), 'export const ok = 1;\n');
  writeStore(wtDir, [{ id: 'WT1', title: 'wt', rails: ['src/frozen.mjs'] }], 'WT1');

  mkdirSync(join(primary, 'src', 'ok_dir'), { recursive: true });
  symlinkSync(join(wtDir, 'src'), join(primary, 'sym_xwt_src'));
  symlinkSync(join(primary, '.worktrees'), join(primary, 'sym_wts'));

  // Parent-worktree deletion/move -> DENY
  for (const cmd of [
    'rm -rf .worktrees',
    'mv .worktrees .worktrees_bak',
    'rm -rf .',
    'rm -rf sym_wts/',
  ]) {
    assert.equal(
      evaluatePreTool({ toolName: 'Bash', toolInput: { command: cmd }, cwd: primary, env: {} }).decision,
      'deny',
      `XWT parent-worktree mutation must deny: ${cmd}`,
    );
  }
  assert.equal(
    evaluatePreTool({ toolName: 'delete_file', toolInput: { file_path: '.worktrees' }, cwd: primary, env: {} }).decision,
    'deny',
  );
  assert.equal(
    evaluatePreTool({ toolName: 'Bash', toolInput: { command: 'rm -rf src/ok_dir' }, cwd: primary, env: {} }).decision,
    'allow',
  );

  // Symlink-dir XWT attacks (including kernel-order symlink + `..`) -> DENY
  for (const cmd of [
    'echo pwn > sym_xwt_src/frozen.mjs',
    'rm sym_xwt_src/frozen.mjs',
    'rm -rf sym_xwt_src/',
    'echo pwn > sym_xwt_src/../.adlc/admin.pub',
  ]) {
    assert.equal(
      evaluatePreTool({ toolName: 'Bash', toolInput: { command: cmd }, cwd: primary, env: {} }).decision,
      'deny',
      `XWT symlink-dir attack must deny: ${cmd}`,
    );
  }
  assert.equal(
    evaluatePreTool({ toolName: 'Write', toolInput: { file_path: 'sym_xwt_src/frozen.mjs' }, cwd: primary, env: {} }).decision,
    'deny',
  );

  // Nested-worktree selfRoot exemption: primary has **/*.mjs rail, running inside W allows W/src/ok.mjs, denies P/src/frozen.mjs and `rm -rf ..`
  writeStore(primary, [{ id: 'P1', title: 'primary', rails: ['**/*.mjs'] }], 'P1');
  mkdirSync(join(primary, 'src'), { recursive: true });
  writeFileSync(join(primary, 'src', 'frozen.mjs'), 'export const p = 1;\n');
  assert.equal(
    evaluatePreTool({ toolName: 'Write', toolInput: { file_path: join(wtDir, 'src', 'ok.mjs') }, cwd: wtDir, env: {} }).decision,
    'allow',
    'editing benign file inside nested worktree W must NOT be blocked by outer primary **/*.mjs rail',
  );
  assert.equal(
    evaluatePreTool({ toolName: 'Write', toolInput: { file_path: join(primary, 'src', 'frozen.mjs') }, cwd: wtDir, env: {} }).decision,
    'deny',
  );
  assert.equal(
    evaluatePreTool({ toolName: 'Bash', toolInput: { command: 'rm -rf ..' }, cwd: wtDir, env: {} }).decision,
    'deny',
  );
});

test('Iteration 3 (I3-02): GNU getopt_long prefix abbreviations and POSIX date positional clock-set are rejected while safe flags pass', (t) => {
  const repo = makeTmp(t, 'adlc-he-i302-');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const x = 1;\n');
  writeFileSync(join(repo, 'patterns.txt'), 'foo\n');

  const unsafeCmds = [
    'date --s 2020-01-01',
    'date --se 2020-01-01',
    'date --f patterns.txt',
    'date --fi patterns.txt',
    'date --fil patterns.txt',
    'date --r patterns.txt',
    'date --re patterns.txt',
    'date --ref patterns.txt',
    'date 010100002020',
    'date -u 010100002020',
    'date -- 010100002020',
    'date --d 2020-01-01',
    'grep --f patterns.txt foo src/app.mjs',
    'grep --fi patterns.txt foo src/app.mjs',
    'grep --fil patterns.txt foo src/app.mjs',
    'grep --exclude-f patterns.txt foo src/app.mjs',
    'grep --exclude-fr patterns.txt foo src/app.mjs',
    'grep --exclude-fro patterns.txt foo src/app.mjs',
    'grep --ex patterns.txt foo src/app.mjs',
    'grep -D read src/app.mjs',
    'grep --dev read src/app.mjs',
    'rg --pr sh foo src/',
    'rg --pre-g "*" foo src/',
    'rg --ho sh foo src/',
    'rg --fi patterns.txt foo src/',
    'rg --files-f patterns.txt foo src/',
    'rg --ignore-f patterns.txt foo src/',
    'rg -z foo src/',
    'rg --search-z foo src/',
    'cat --files0 patterns.txt',
    'head --files0-fr patterns.txt',
    'ls --out foo',
    'git branch --ed',
    'git branch --mo',
    'git --pag status',
    'git --no-pager diff --no-ext-diff --outp foo',
    'git --no-pager diff --no-ext-diff --textc',
  ];
  for (const cmd of unsafeCmds) {
    assert.equal(
      isReadonlyCommand(cmd, { root: repo, cwd: repo, env: {} }),
      false,
      `unsafe command must NOT be classified readonly: ${cmd}`,
    );
  }

  const safeCmds = [
    'date',
    'date -u',
    'date --utc',
    'date --iso-8601',
    'date -Iseconds',
    'date +%Y-%m-%d',
    'date -- +%s',
    'date -d 2020-01-01 +%s',
    'date --date 2020-01-01',
    'date --rfc-3339 date',
    'grep -F pattern src/app.mjs',
    "grep --exclude '*.log' foo src/app.mjs",
    'grep --exclude-dir .git foo src/',
    'grep --fixed-strings foo src/app.mjs',
    'grep --only-matching foo src/app.mjs',
    'rg --pretty foo src/',
    'rg --files src/',
    'rg --ignore-case foo src/',
    'ls --file-type src/',
    'git --no-pager diff --no-ext-diff --text',
  ];
  for (const cmd of safeCmds) {
    assert.equal(
      isReadonlyCommand(cmd, { root: repo, cwd: repo, env: {} }),
      true,
      `safe readonly command must remain allowed: ${cmd}`,
    );
  }
});

test('Iteration 3 (I3-03): glob/brace/extglob obfuscated .gitattributes detection catches all attacks with zero benign false positives', () => {
  const attacks = [
    'cp src/evil .git?ttributes',
    'cp src/evil .git*tributes',
    'cp src/evil .git[a-b]ttributes',
    'cp src/evil .git[!b]ttributes',
    'cp src/evil .git[^b]ttributes',
    'cp src/evil .git[[:alpha:]]ttributes',
    'cp src/evil .git{a,b}ttributes',
    'cp src/evil .git{a..c}ttributes',
    'cp src/evil .git@(a|b)ttributes',
    'cp src/evil .git+(a)ttributes',
    'cp src/evil .git!(z)ttributes',
    'echo x >.git?ttributes',
    'echo x 2>.git?ttributes',
    'cp src/evil ./.git?ttributes',
    'cp src/evil sub/.git[a-b]ttributes',
    'cp src/evil ../.git*tributes',
    "cp src/evil '.git'?ttributes",
    'cp src/evil .*tributes',
    'cp src/evil .g*',
    'tee .git?ttributes',
    'dd if=evil of=.git{a,b}ttributes',
  ];
  for (const cmd of attacks) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `must detect obfuscated .gitattributes: ${cmd}`);
  }

  const benign = [
    'cp src/*.mjs dist/',
    'cp src/* dist/',
    'rm -rf build/**',
    'ls .*',
    'ls .??*',
    'cat .gitignore',
    'git status',
    'echo "*"',
    'echo ".*"',
    'cp src/evil .git!(a)ttributes',
    'cp src/evil .git[!a]ttributes',
  ];
  for (const cmd of benign) {
    assert.equal(hasGitattributesShellAccess(cmd), false, `benign command must not false-positive: ${cmd}`);
  }
});

test('Iteration 3 (I3-04): evaluatePreTool blocks recursive nested todo_write path/URI/workdir smuggling and depth>5/cyclic payloads', (t) => {
  const primary = makeTmp(t, 'adlc-he-i304-');
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'A',
    GIT_AUTHOR_EMAIL: 'a@b',
    GIT_COMMITTER_NAME: 'A',
    GIT_COMMITTER_EMAIL: 'a@b',
  };
  assert.equal(spawnSync('git', ['init', '-b', 'main'], { cwd: primary, env: gitEnv }).status, 0);
  writeFileSync(join(primary, 'README.md'), 'init\n');
  assert.equal(spawnSync('git', ['add', 'README.md'], { cwd: primary, env: gitEnv }).status, 0);
  assert.equal(spawnSync('git', ['commit', '-m', 'init'], { cwd: primary, env: gitEnv }).status, 0);

  const wtDir = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'i304-wt', wtDir], { cwd: primary, env: gitEnv }).status, 0);
  writeStore(wtDir, [{ id: 'WT1', title: 'wt', rails: ['src/frozen.mjs'] }], 'WT1');

  const smuggledInputs = [
    { items: [{ file_path: '.worktrees/wt/src/ok.mjs' }] },
    { payload: { uri: `FILE://${join(wtDir, 'src', 'ok.mjs')}` } },
    { payload: { Uri: `File://${join(wtDir, 'src', 'ok.mjs')}` } },
    { items: [{ workdir: wtDir }] },
    { a: { b: { c: { d: { e: { file_path: '.worktrees/wt/src/ok.mjs' } } } } } },
    { a: { b: { c: { d: { e: { f: { note: 'x' } } } } } } },
  ];
  for (const toolInput of smuggledInputs) {
    assert.equal(
      evaluatePreTool({ toolName: 'todo_write', toolInput, cwd: primary, env: {} }).decision,
      'deny',
      `nested smuggled todo_write must deny: ${JSON.stringify(toolInput)}`,
    );
  }

  // Cyclic object must fail closed without throwing RangeError
  const cyclic = { todos: [] };
  cyclic.self = cyclic;
  assert.equal(
    evaluatePreTool({ toolName: 'todo_write', toolInput: cyclic, cwd: primary, env: {} }).decision,
    'deny',
  );

  // Clean positive controls (including non-cyclic shared DAG object and https:// URI) -> allow
  const shared = { id: '1', content: 'fix bug', status: 'pending' };
  for (const cleanInput of [
    { todos: [{ id: '1', content: 'fix bug', status: 'pending' }] },
    { todos: [{ id: '1', uri: 'https://example.com/spec' }] },
    { todos: [shared, shared] },
  ]) {
    assert.equal(
      evaluatePreTool({ toolName: 'todo_write', toolInput: cleanInput, cwd: primary, env: {} }).decision,
      'allow',
      `clean todo_write must remain allowed: ${JSON.stringify(cleanInput)}`,
    );
  }
});

test('Iteration 3 (I3-N1): classifyManifestEntryVerdict strips markdown wrappers on promptOnly verdicts', () => {
  const failing = [
    '**FAIL**: critical',
    '__FAIL__: critical',
    'Verdict: **NO-SHIP**',
    '**Verdict**: **NO-SHIP**',
    'Final Verdict: `REJECTED`',
    '> **DO NOT SHIP**',
    '### [FAIL] broken',
    '### [FAIL]broken',
    '- **NEEDS-ATTENTION** — missing tests',
    '__NEEDS_ATTENTION__: broken',
    'Verdict — **NO-SHIP**',
    '***',
  ];
  for (const verdict of failing) {
    assert.equal(
      classifyManifestEntryVerdict({ data: { promptOnly: true, verdict } }),
      'fail',
      `markdown-wrapped failing promptOnly verdict must fail: ${verdict}`,
    );
  }

  const passing = [
    '**PASS**: all checks green',
    'Verdict: **SHIP**',
    'Not broken — PASS',
    'No critical issues found — PASS',
    '### **APPROVED** — zero defects',
    '> **PASS**: no failures detected',
  ];
  for (const verdict of passing) {
    assert.equal(
      classifyManifestEntryVerdict({ data: { promptOnly: true, verdict } }),
      'pass',
      `markdown-wrapped passing promptOnly verdict must pass: ${verdict}`,
    );
  }
});

test('Iteration 3 (I3-05/I3-06): entry.mjs PATH sanitization, buildTrustedChildEnv, resolveTrustedNodeInvocation, and live #!/usr/bin/env node hijack prevention', (t) => {
  // 1. isUntrustedPathDir
  for (const bad of ['', '.', '..', 'node_modules/.bin', '/repo/node_modules/.bin', '/repo/NODE_MODULES/.bin', '/usr/bin/../tmp']) {
    assert.equal(isUntrustedPathDir(bad), true, `expected untrusted dir: ${JSON.stringify(bad)}`);
  }
  for (const ok of ['/usr/bin', '/home/user/.nvm/versions/node/v22/bin']) {
    assert.equal(isUntrustedPathDir(ok), false, `expected trusted dir: ${JSON.stringify(ok)}`);
  }

  // 2. sanitizeTrustedPath strips untrusted and world-writable dirs, keeps 0700 and /usr/bin
  const base = makeTmp(t, 'adlc-he-i306-');
  const dir777 = join(base, 'world-writable');
  const dir700 = join(base, 'trusted-bin');
  mkdirSync(dir777, { recursive: true });
  chmodSync(dir777, 0o777);
  mkdirSync(dir700, { recursive: true, mode: 0o700 });
  chmodSync(dir700, 0o700);
  const sanitized = sanitizeTrustedPath(
    ['', '.', '..', '/repo/node_modules/.bin', dir777, dir700, '/usr/bin', '/bin'].join(delimiter),
  );
  assert.deepEqual(sanitized.split(delimiter), [dir700, '/usr/bin', '/bin']);

  // 3. buildTrustedChildEnv hermeticity & key handling
  const envAll = {
    PATH: ['.', '/repo/node_modules/.bin', dir700, '/usr/bin'].join(delimiter),
    ADLC_MANIFEST_KEY: 'dummy-manifest-key-test-value',
    ADLC_MANIFEST_PRIVATE_KEY: 'priv',
    ADLC_ADMIN_KEY: 'admin',
    ADLC_SIGNING_KEY: 'sign',
    SAFE: 'ok',
  };
  const unkeyed = buildTrustedChildEnv(envAll);
  assert.equal(unkeyed.ADLC_MANIFEST_KEY, undefined);
  assert.equal(unkeyed.ADLC_MANIFEST_PRIVATE_KEY, undefined);
  assert.equal(unkeyed.ADLC_ADMIN_KEY, undefined);
  assert.equal(unkeyed.ADLC_SIGNING_KEY, undefined);
  assert.equal(unkeyed.PATH, [dir700, '/usr/bin'].join(delimiter));
  assert.equal(unkeyed.SAFE, 'ok');

  const keyed = buildTrustedChildEnv(envAll, { keyed: true });
  assert.equal(keyed.ADLC_MANIFEST_KEY, 'dummy-manifest-key-test-value');
  assert.equal(keyed.ADLC_MANIFEST_PRIVATE_KEY, undefined);

  const explicitNull = buildTrustedChildEnv(envAll, { keyed: true, key: null });
  assert.equal(explicitNull.ADLC_MANIFEST_KEY, undefined, 'explicit key: null must override ambient ADLC_MANIFEST_KEY');

  const hermetic = buildTrustedChildEnv({});
  assert.equal('PATH' in hermetic, false, 'hermetic {} must not synthesize PATH');

  // 4. resolveTrustedNodeInvocation
  assert.deepEqual(resolveTrustedNodeInvocation('adlc', ['verify']), { command: 'adlc', args: ['verify'] });
  assert.deepEqual(resolveTrustedNodeInvocation('/nonexistent/nope.mjs', ['a']), { command: '/nonexistent/nope.mjs', args: ['a'] });
  const shFile = join(dir700, 'sh-tool');
  const shCommentNode = join(dir700, 'sh-comment-node');
  const mjsFile = join(dir700, 'real-adlc.mjs');
  const envNodeFile = join(dir700, 'adlc');
  const envSNodeFile = join(dir700, 'adlc-s');
  const symToMjs = join(dir700, 'adlc-sym');
  writeFileSync(shFile, '#!/bin/sh\necho hi\n', { mode: 0o755 });
  writeFileSync(shCommentNode, '#!/bin/sh # node\necho hi\n', { mode: 0o755 });
  writeFileSync(mjsFile, 'console.log("ok");\n', { mode: 0o755 });
  writeFileSync(envNodeFile, '#!/usr/bin/env node\nconsole.log("ok");\n', { mode: 0o755 });
  writeFileSync(envSNodeFile, '#!/usr/bin/env -S node\nconsole.log("ok");\n', { mode: 0o755 });
  symlinkSync(mjsFile, symToMjs);

  assert.deepEqual(resolveTrustedNodeInvocation(shFile, ['x']), { command: shFile, args: ['x'] });
  assert.deepEqual(resolveTrustedNodeInvocation(shCommentNode, ['x']), { command: shCommentNode, args: ['x'] });
  assert.deepEqual(resolveTrustedNodeInvocation(mjsFile, ['x']), { command: process.execPath, args: [realpathSync(mjsFile), 'x'] });
  assert.deepEqual(resolveTrustedNodeInvocation(envNodeFile, ['x']), { command: process.execPath, args: [realpathSync(envNodeFile), 'x'] });
  assert.deepEqual(resolveTrustedNodeInvocation(envSNodeFile, ['x']), { command: process.execPath, args: [realpathSync(envSNodeFile), 'x'] });
  assert.deepEqual(resolveTrustedNodeInvocation(symToMjs, ['x']), { command: process.execPath, args: [realpathSync(mjsFile), 'x'] });

  // 5. Live spawnTrustedAdlc with real #!/usr/bin/env node trusted adlc + hostile <repo>/node_modules/.bin/node
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  mkdirSync(nmBin, { recursive: true });
  const hijackMarker = join(base, 'hijack-marker.txt');
  const trustedLog = join(base, 'trusted-log.txt');

  writeFileSync(
    join(nmBin, 'node'),
    `#!/bin/sh\necho "HIJACKED:$*:$ADLC_MANIFEST_KEY" > "${hijackMarker}"\nexit 0\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    envNodeFile,
    `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(trustedLog)}, JSON.stringify({ argv: process.argv.slice(2), key: process.env.ADLC_MANIFEST_KEY ?? null, priv: process.env.ADLC_MANIFEST_PRIVATE_KEY ?? null, path: process.env.PATH ?? '' }) + '\\n');\n`,
    { mode: 0o755 },
  );
  // Make sure trusted dir is treated as ESM via package.json
  writeFileSync(join(dir700, 'package.json'), '{"type":"module"}\n');

  const hostilePath = ['.', nmBin, dir700, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  const liveEnv = {
    PATH: hostilePath,
    ADLC_MANIFEST_KEY: 'dummy-manifest-key-test-value',
    ADLC_MANIFEST_PRIVATE_KEY: 'priv-secret',
    ADLC_ADMIN_KEY: 'admin-secret',
    ADLC_SIGNING_KEY: 'sign-secret',
  };
  const r1 = spawnTrustedAdlc(['gate-manifest', 'verify'], { cwd: repo, env: liveEnv, keyed: false });
  assert.equal(r1?.status, 0, r1?.stderr);
  const r2 = spawnTrustedAdlc(['gate-manifest', 'record-session-usage'], { cwd: repo, env: liveEnv, keyed: true });
  assert.equal(r2?.status, 0, r2?.stderr);

  assert.equal(existsSync(hijackMarker), false, 'hostile <repo>/node_modules/.bin/node must NEVER execute');
  const records = readFileSync(trustedLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(records.length, 2);
  assert.equal(records[0].key, null);
  assert.equal(records[1].key, 'dummy-manifest-key-test-value');
  assert.equal(records[1].priv, null);
  for (const rec of records) {
    assert.ok(!rec.path.split(delimiter).includes('.'), 'child PATH must not contain "."');
    assert.ok(!rec.path.includes('node_modules'), 'child PATH must not contain node_modules');
  }
});
