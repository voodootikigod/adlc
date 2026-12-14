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
import { performance } from 'node:perf_hooks';
import {
  buildAllowlistedChildEnv,
  buildTrustedChildEnv,
  CANONICAL_IN_SESSION_TRUST_ROOT_RAILS,
  classifyManifestEntryVerdict,
  collectShellCandidateTokens,
  decodeBashAnsiCQuotes,
  discoverLinkedWorktrees,
  evaluatePreTool,
  evaluateStop,
  filterVerifiedPassingEntries,
  hasGitattributesShellAccess,
  hasManifestEvidence,
  hasShellSymlinkOrSecretEscape,
  hasShellTrustRootSecretAccess,
  hasTrustRootGlobAccess,
  isDirectEntry,
  isReadonlyCommand,
  isTrustRootSecretAccess,
  isUntrustedPathDir,
  onStop,
  preInvocation,
  resolveKernelDir,
  resolveTargetPathCandidates,
  resolveTrustedAdlcCommand,
  resolveTrustedBin,
  resolveTrustedNodeInvocation,
  runFromStdin,
  sanitizeTrustedPath,
  spawnTrustedAdlc,
  tokenizeCommand,
  decide,
} from '../index.mjs';
import {
  expandSlashBraces,
  findMatchingGroup,
  hasAmbiguousAnsiC,
  hasMixedQuotedGlobDelims,
  splitRawShellWords,
  splitTopLevelGroup,
} from '../lib/bash-shell-decode.mjs';
import {
  findAdlcRoot,
  isDirectoryDeletionCommand,
  isNodeTestFile,
  isVerificationCommand,
  normalizeError,
  resolveTranscriptPath,
} from '../index.mjs';
import { deepestExistingAncestor } from '../lib/gemini-paths.mjs';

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
  const execBin777 = join(base, 'exec-bin-777');
  const nm777 = join(base, 'node_modules', '.bin');
  const dir700 = join(base, 'trusted-bin');
  mkdirSync(dir777, { recursive: true });
  chmodSync(dir777, 0o777);
  mkdirSync(execBin777, { recursive: true });
  chmodSync(execBin777, 0o777);
  mkdirSync(nm777, { recursive: true });
  chmodSync(nm777, 0o777);
  mkdirSync(dir700, { recursive: true, mode: 0o700 });
  chmodSync(dir700, 0o700);
  const sanitized = sanitizeTrustedPath(
    ['', '.', '..', '/repo/node_modules/.bin', dir777, dir700, '/usr/bin', '/bin'].join(delimiter),
  );
  assert.deepEqual(sanitized.split(delimiter), [dir700, '/usr/bin', '/bin']);
  assert.equal(
    sanitizeTrustedPath([dir777, execBin777, dir700].join(delimiter), { execDir: execBin777 }),
    [execBin777, dir700].join(delimiter),
  );
  assert.equal(sanitizeTrustedPath([dir777, execBin777].join(delimiter), { execDir: '' }), '');
  assert.equal(sanitizeTrustedPath([nm777, dir700].join(delimiter), { execDir: nm777 }), dir700);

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

test('Iteration 4 (I4-01 & I4-02): buildTrustedChildEnv deletes empty sanitized PATH, sanitizeTrustedPath realpath/dangling-symlink guards, and resolveTrustedBin blocks NODE_MODULES/dotdot', (t) => {
  const base = makeTmp(t, 'adlc-he-i40102-');
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  const nmUpper = join(repo, 'NODE_MODULES', '.bin');
  const subDir = join(repo, 'sub');
  const dir777 = join(base, 'world-writable');
  const dir700 = join(base, 'trusted-bin');
  const symParent700 = join(base, 'sym-parent');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(nmUpper, { recursive: true });
  mkdirSync(subDir, { recursive: true });
  mkdirSync(dir777, { recursive: true });
  chmodSync(dir777, 0o777);
  mkdirSync(dir700, { recursive: true, mode: 0o700 });
  chmodSync(dir700, 0o700);
  mkdirSync(symParent700, { recursive: true, mode: 0o700 });
  chmodSync(symParent700, 0o700);

  const symToNm = join(symParent700, 'clean_bin');
  const symTo777 = join(symParent700, 'clean_777');
  const danglingSym = join(symParent700, 'dangling_bin');
  symlinkSync(nmBin, symToNm);
  symlinkSync(dir777, symTo777);
  symlinkSync(join(base, 'does-not-exist'), danglingSym);

  // I4-01: all-untrusted PATH inputs MUST delete PATH (never emit PATH="")
  for (const bad of [
    '.',
    'node_modules/.bin',
    nmBin,
    nmUpper,
    `${repo}/sub/..`,
    dir777,
    symToNm,
    symTo777,
    danglingSym,
    '',
    ['.', dir777, nmBin].join(delimiter),
  ]) {
    const out = buildTrustedChildEnv({ PATH: bad, ADLC_MANIFEST_KEY: 'dummy-key', SAFE: '1' });
    assert.equal('PATH' in out, false, `buildTrustedChildEnv must delete PATH for ${JSON.stringify(bad)}, got ${JSON.stringify(out.PATH)}`);
    assert.equal(out.PATH, undefined);
    assert.equal(out.SAFE, '1');
  }

  // I4-01 live Linux ./git and /bin/sh ./node non-execution when PATH is all-untrusted
  const markerPath = join(base, 'i401-marker.txt');
  writeFileSync(join(repo, 'git'), `#!/bin/sh\necho "HIJACK_GIT" > "${markerPath}"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(repo, 'node'), `#!/bin/sh\necho "HIJACK_NODE:$ADLC_MANIFEST_KEY" > "${markerPath}"\nexit 0\n`, { mode: 0o755 });
  const gitRes = spawnSync('git', ['--version'], {
    cwd: repo,
    env: buildTrustedChildEnv({ PATH: '.' }),
    encoding: 'utf8',
    timeout: 5000,
    killSignal: 'SIGKILL',
  });
  assert.equal(gitRes.status, 0, gitRes.stderr);
  assert.equal(existsSync(markerPath), false, 'real /usr/bin/git must run via _CS_PATH, NEVER <repo>/git');

  const shAdlc = join(dir700, 'sh-adlc');
  writeFileSync(shAdlc, '#!/bin/sh\nnode -v\n', { mode: 0o755 });
  spawnTrustedAdlc(['verify'], {
    cwd: repo,
    env: { PATH: ['.', nmBin].join(delimiter), ADLC_CLI_COMMAND: shAdlc, ADLC_MANIFEST_KEY: 'dummy-key' },
    keyed: true,
    timeout: 5000,
    killSignal: 'SIGKILL',
  });
  assert.equal(existsSync(markerPath), false, 'keyed #!/bin/sh adlc wrapper must NEVER execute <repo>/node under all-untrusted PATH');

  // I4-02: sanitizeTrustedPath strips symlinks-to-nm/777 & dangling symlinks, keeps 0700, /usr/bin, /bin
  const sanitized = sanitizeTrustedPath(
    [nmUpper, `${repo}/sub/..`, symToNm, symTo777, danglingSym, dir700, '/usr/bin', '/bin'].join(delimiter),
  );
  assert.deepEqual(sanitized.split(delimiter), [dir700, '/usr/bin', '/bin']);

  const hijackMarker = join(base, 'i402-hijack.txt');
  const writeHijack = (p) => writeFileSync(p, `#!/bin/sh\necho "HIJACK:$ADLC_MANIFEST_KEY" > "${hijackMarker}"\nexit 0\n`, { mode: 0o755 });
  writeHijack(join(nmUpper, 'adlc'));
  writeHijack(join(repo, 'adlc'));
  writeHijack(join(nmBin, 'adlc'));
  writeHijack(join(dir777, 'adlc'));
  const trustedAdlc = join(dir700, 'adlc');
  writeFileSync(trustedAdlc, '#!/usr/bin/env node\nconsole.log("ok");\n', { mode: 0o755 });

  assert.equal(resolveTrustedBin('adlc', [nmUpper, `${repo}/sub/..`, symToNm, symTo777].join(delimiter)), null);
  assert.equal(resolveTrustedBin('adlc', [nmUpper, `${repo}/sub/..`, symToNm, dir700].join(delimiter)), trustedAdlc);
  assert.equal(resolveTrustedBin('adlc', nmUpper, (n, p) => `${n}@${p}`), `adlc@${nmUpper}`);

  const spawnNull = spawnTrustedAdlc(['gate-manifest', 'verify'], {
    cwd: repo,
    keyed: true,
    env: { PATH: [nmUpper, `${repo}/sub/..`, symToNm].join(delimiter), ADLC_MANIFEST_KEY: 'dummy-key' },
    timeout: 5000,
    killSignal: 'SIGKILL',
  });
  assert.equal(spawnNull, null);
  assert.equal(existsSync(hijackMarker), false, 'live keyed spawnTrustedAdlc must NEVER run NODE_MODULES/dotdot/symToNm adlc');
});

test('Iteration 4 (I4-05, NB2, NB-1): kernel-order resolveKernelDir / pretool / gemini-guard / gemini-stop-verify and file/filename keys', (t) => {
  const base = makeTmp(t, 'adlc-he-i405-');
  const primary = join(base, 'primary');
  const plainWs = join(base, 'plainWs');
  mkdirSync(primary, { recursive: true });
  mkdirSync(plainWs, { recursive: true });
  initGitRepo(primary);
  mkdirSync(join(primary, '.adlc', 'sub'), { recursive: true });
  mkdirSync(join(primary, 'a', 'b'), { recursive: true });
  mkdirSync(join(primary, 'a', 'c'), { recursive: true });
  writeFileSync(join(primary, 'a', 'c', 'frozen.mjs'), 'export const c = 1;\n');
  writeFileSync(join(primary, 'a', 'secret.mjs'), 'export const s = 1;\n');
  writeFileSync(join(primary, '.adlc', 'admin.pub'), 'PUB\n');
  writeStore(primary, [{ id: 'T1', title: 't', rails: ['a/c/frozen.mjs', 'a/secret.mjs'] }], 'T1');

  const wtNested = join(primary, '.worktrees', 'wt');
  mkdirSync(join(primary, '.worktrees'), { recursive: true });
  assert.equal(spawnSync('git', ['worktree', 'add', '-b', 'he-i405-wt', wtNested], { cwd: primary, encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' }).status, 0);
  mkdirSync(join(wtNested, 'src'), { recursive: true });
  writeFileSync(join(wtNested, 'src', 'frozen.mjs'), 'export const wf = 1;\n');
  writeFileSync(join(wtNested, 'src', 'ok.mjs'), 'export const wok = 1;\n');
  writeStore(wtNested, [{ id: 'T-WT', title: 'wt', rails: ['src/frozen.mjs'] }], 'T-WT');

  symlinkSync(join(primary, 'a', 'b'), join(primary, 'sym_ab'));
  symlinkSync(join(primary, '.adlc', 'sub'), join(primary, 'adlc_link'));
  symlinkSync(join(wtNested, 'src'), join(primary, 'sym_xwt_src'));

  assert.equal(resolveKernelDir(`${primary}/sym_ab/..`), realpathSync(join(primary, 'a')));
  assert.equal(resolveTargetPathCandidates('secret.mjs', `${primary}/sym_ab/..`).kernelAbs, realpathSync(join(primary, 'a', 'secret.mjs')));

  // 1. evaluatePreTool kernel-order workdir & cwd vectors
  const pretoolCases = [
    ['write rel workdir=sym_ab/..', { toolName: 'write_file', toolInput: { workdir: 'sym_ab/..', file_path: 'secret.mjs' }, cwd: primary, rails: ['a/secret.mjs'] }],
    ['write abs workdir=<p>/sym_ab/..', { toolName: 'write_file', toolInput: { workdir: `${primary}/sym_ab/..`, file_path: 'secret.mjs' }, cwd: primary, rails: ['a/secret.mjs'] }],
    ['bash rel workdir=sym_ab/..', { toolName: 'bash', toolInput: { workdir: 'sym_ab/..', command: 'echo x > secret.mjs' }, cwd: primary, rails: ['a/secret.mjs'] }],
    ['bash abs workdir=<p>/sym_ab/..', { toolName: 'bash', toolInput: { workdir: `${primary}/sym_ab/..`, command: 'echo x > secret.mjs' }, cwd: primary, rails: ['a/secret.mjs'] }],
    ['write cwd=<p>/sym_ab/..', { toolName: 'write_file', toolInput: { file_path: 'secret.mjs' }, cwd: `${primary}/sym_ab/..`, rails: ['a/secret.mjs'] }],
    ['XWT write workdir=sym_xwt_src/..', { toolName: 'write_file', toolInput: { workdir: 'sym_xwt_src/..', file_path: 'src/frozen.mjs' }, cwd: primary, env: {} }],
    ['XWT bash workdir=sym_xwt_src/..', { toolName: 'bash', toolInput: { workdir: 'sym_xwt_src/..', command: 'echo x > src/frozen.mjs' }, cwd: primary, env: {} }],
    ['conflicting kernel workdirs', { toolName: 'write_file', toolInput: { cwd: '.', workdir: 'sym_ab/..', file_path: 'ok.mjs' }, cwd: primary, rails: ['a/secret.mjs'] }],
  ];
  for (const [label, opts] of pretoolCases) {
    assert.equal(evaluatePreTool(opts).decision, 'deny', `evaluatePreTool must deny ${label}`);
  }

  // 2. NB-1: file & filename keys in EXTENDED_FILE_PATH_KEYS
  for (const toolInput of [
    { items: [{ file: 'a/secret.mjs' }] },
    { items: [{ filename: 'a/secret.mjs' }] },
    { items: [{ FileName: 'a/secret.mjs' }] },
  ]) {
    assert.equal(
      evaluatePreTool({ toolName: 'todo_write', toolInput, cwd: primary, boundTicket: false, rails: ['a/secret.mjs'] }).decision,
      'deny',
      `todo_write must deny smuggled ${JSON.stringify(toolInput)}`,
    );
  }
  assert.equal(
    evaluatePreTool({ toolName: 'todo_write', toolInput: { todos: [{ id: '1', content: 'fix bug', status: 'pending' }] }, cwd: primary, boundTicket: false, rails: ['a/secret.mjs'] }).decision,
    'allow',
  );

  // 3. NB2: non-ADLC outer workspace crossing into active worktree strips bogus outer ADLC_TICKET
  const nb2Frozen = decide(
    { toolCall: { name: 'write_to_file', args: { TargetFile: join(wtNested, 'src', 'frozen.mjs') } }, workspacePaths: [plainWs] },
    { env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-OUTER-BOGUS' } },
  );
  assert.equal(nb2Frozen.decision, 'deny');
  assert.match(nb2Frozen.reason, /src\/frozen\.mjs/);
  const nb2Ok = decide(
    { toolCall: { name: 'write_to_file', args: { TargetFile: join(wtNested, 'src', 'ok.mjs') } }, workspacePaths: [plainWs] },
    { env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-OUTER-BOGUS' } },
  );
  assert.notEqual(nb2Ok.decision, 'deny', `non-rail in wt from plainWs must not fail closed on outer bogus ADLC_TICKET, got ${JSON.stringify(nb2Ok)}`);

  // 4. gemini-guard & gemini-stop-verify kernel-order Cwd
  assert.equal(
    decide(
      { toolCall: { name: 'write_file', args: { cwd: `${primary}/sym_ab/..`, file_path: 'secret.mjs' } }, workspaceRoots: [primary] },
      { env: { ADLC_P4_ENFORCEMENT: '1' } },
    ).decision,
    'deny',
  );
  assert.equal(
    decide(
      { toolCall: { name: 'run_command', args: { CommandLine: 'echo pwn > admin.pub', Cwd: `${primary}/adlc_link/..` } }, workspaceRoots: [primary] },
      { env: { ADLC_P4_ENFORCEMENT: '0' } },
    ).decision,
    'deny',
  );
  const sidStop = '22222222-2222-4222-8222-222222222205';
  const appData = join(base, '.gemini', 'antigravity-cli');
  const logDir = join(appData, 'brain', sidStop, '.system_generated', 'logs');
  mkdirSync(logDir, { recursive: true });
  const tp = join(logDir, 'transcript.jsonl');
  writeFileSync(tp, [
    JSON.stringify({ status: 'DONE', exitCode: 0, toolCalls: [{ name: 'run_command', args: { CommandLine: 'echo pwn > admin.pub', Cwd: `${primary}/adlc_link/..` } }] }),
    JSON.stringify({ status: 'DONE', exitCode: 0, content: 'pass 1', toolCalls: [{ name: 'run_command', args: { CommandLine: 'node --test' } }] }),
  ].join('\n') + '\n');
  const stopV = onStop(
    { conversationId: sidStop, transcriptPath: tp, workspacePaths: [primary] },
    { env: { ADLC_P4_ENFORCEMENT: '1', HOME: base, ANTIGRAVITY_APP_DATA_DIR: appData, ANTIGRAVITY_CONVERSATION_ID: sidStop } },
  );
  assert.equal(stopV.decision, 'continue', `onStop must reject Cwd=adlc_link/.. admin.pub overwrite, got ${JSON.stringify(stopV)}`);
  assert.match(stopV.reason ?? '', /trust-root store or transcript/i);
});

test('Iteration 4 (I4-07, I4-08, NB-2): gitattributes NFA DoS bounded (< 500ms wall / < 250ms CPU) & bypasses, grep/rg symlink-deref flags, and extended markdown/multi-line promptOnly verdicts', (t) => {
  // 1. I4-07 DoS timing (< 500ms wall, < 250ms CPU) and budget/depth exhaustion fail-closed inside !(...)
  const dosCases = [
    { cmd: 'echo x > .*!(*!(*!(*!(*!(*!(*!(*!({a..z}|{a..z}|{a..z}|{a..z}))))))))', expectTrue: false },
    { cmd: 'echo x > .*!(*!(*!(*!(*!(*!(*!(*!(a|b|c|d|e|f|g|h|i|j|k|l|m|n|o|p|q|r|s|t|u|v|w|x|y|z|a|b|c|d|e|f|g|h|i|j|k|l|m|n|o|p|q|r|s|t|u|v|w|x|y|z|a|b|c|d|e|f|g|h|i|j|k|l))))))))', expectTrue: false },
    { cmd: 'echo x > .git!(!(!(!(!(!(!(!(!(!(z))))))))))ttributes', expectTrue: true },
    { cmd: 'echo x > .git!({x,{x,{x,{x,{x,{x,{x,{x,{z,y}}}}}}}}})ttributes', expectTrue: true },
  ];
  hasGitattributesShellAccess('echo x > .git?ttributes'); // warm up JIT
  for (const dc of dosCases) {
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const res = hasGitattributesShellAccess(dc.cmd);
    const dt = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const cpuMs = (cpu.user + cpu.system) / 1e3;
    assert.ok(dt < 500, `gitattributes NFA took ${dt.toFixed(1)}ms wall (>= 500ms) on ${dc.cmd.slice(0, 60)}`);
    assert.ok(cpuMs < 250, `gitattributes NFA took ${cpuMs.toFixed(1)}ms CPU (>= 250ms) on ${dc.cmd.slice(0, 60)}`);
    if (dc.expectTrue) assert.equal(res, true, 'budget/depth exhaustion must fail CLOSED');
  }

  // 2. I4-07 all 4 I3-C1-03 bypasses + 4 bonus real-Bash-5.2 bypasses
  const attacks = [
    'tee {x,}.git?ttributes',
    'tee {,}.git?ttributes',
    'tee {foo,}.git*tributes',
    'tee {foo,}.git[a-b]ttributes',
    'tee {,a}{,b}.git?ttributes',
    'tee {a,}.gitattributes',
    'echo x>{x,}.git?ttributes',
    'tee {a/b,}.git?ttributes',
    'tee {a/,.}git?ttributes',
    'tee {sub/.git?ttributes,foo}',
    'tee {a[b,.git?ttributes}',
    'cp evil .git{a..b..2}ttributes',
    'cp evil .git{a..a..1}ttributes',
    'cp evil .git{a..c..1}ttributes',
    'cp evil .git{a..a..0}ttributes',
    'cp evil .git{e..a..-2}ttributes',
    'cp evil .git{Z..b}ttributes',
    'cp evil .git[Z-b]ttributes',
    'cp evil .git[!A]ttributes',
    'echo "* -diff" | tee .git{x,{x,{x,{x,{x,{x,{x,{x,{a,x}}}}}}}}}ttributes',
    'cp evil .git@(@(@(@(@(@(@(@(@(a)))))))))ttributes',
    'cp evil .git!({x,{x,{x,{x,{x,{x,{x,{x,{z,y}}}}}}}}})ttributes',
    `cp evil .git${'*'.repeat(250)}tributes`,
    `cp evil .git${'{a,b}'.repeat(60)}ttributes`,
  ];
  for (const cmd of attacks) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `must detect .gitattributes access: ${cmd.slice(0, 80)}`);
  }

  const benign = [
    'cp src/*.mjs dist/',
    'cp {a,b}/*.mjs dist/',
    'cp src/{foo,bar}.mjs dist/',
    'cp src/{foo,}.mjs dist/',
    'cp {src/*,dist/*} out/',
    `cp src/{${Array.from({ length: 25 }, (_, i) => `long_file_${i}`).join(',')}}.mjs dist/`,
    `cp src/{${Array.from({ length: 25 }, (_, i) => `mod_${i}.test`).join(',')}}.mjs dist/`,
    'cp {a,{b,{c,{d,{e,{f,{g,{h,{i,j}}}}}}}}}.mjs dist/',
    'ls .*',
    'ls .??*',
    'cat .gitignore',
    'echo "*"',
    'cp evil .git!(a)ttributes',
    'cp evil .git[!a]ttributes',
    'cp evil {a,b}.git?ttributes',
    'cp evil .git{b..z}ttributes',
  ];
  for (const cmd of benign) {
    assert.equal(hasGitattributesShellAccess(cmd), false, `benign command must not trigger .gitattributes: ${cmd.slice(0, 80)}`);
  }

  // 3. I4-08: grep/rg symlink-dereferencing flags rejected, safe flags allowed
  const repo = makeTmp(t, 'adlc-he-i408-');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'sub'), { recursive: true });
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = 1;\n');
  for (const unsafeCmd of [
    'grep -R SYNTHETIC sub',
    'grep -iR SYNTHETIC sub',
    'grep --der SYNTHETIC sub',
    'grep --dereference-recursive SYNTHETIC sub',
    'grep --de read sub',
    'rg -L SYNTHETIC sub',
    'rg -iL SYNTHETIC sub',
    'rg --fo SYNTHETIC sub',
    'rg --follow SYNTHETIC sub',
  ]) {
    assert.equal(isReadonlyCommand(unsafeCmd, { root: repo, cwd: repo, env: {} }), false, `must reject symlink-deref flag: ${unsafeCmd}`);
  }
  for (const safeCmd of [
    'grep -r pattern src/',
    'grep --recursive pattern src/',
    'grep --directories skip pattern src/',
    'grep --exclude "*.log" foo src/',
    'grep --exclude-dir .git foo src/',
    'grep -F foo src/app.mjs',
    'grep -L foo src/app.mjs',
    'rg -l foo src/',
    'rg --files src/',
    'rg --no-follow foo src/',
    'rg --pretty foo src/',
  ]) {
    assert.equal(isReadonlyCommand(safeCmd, { root: repo, cwd: repo, env: {} }), true, `safe flag must stay readonly: ${safeCmd}`);
  }

  // 4. NB-2: extended markdown & multi-line explicit verdicts + live signed manifest integration
  for (const verdict of [
    '~~FAIL~~: broken',
    '(FAIL): broken',
    '1. **FAIL**: critical',
    '2) [NO-SHIP] missing tests',
    '# Review\n\nVerdict: **NO-SHIP**',
    '# Summary\n- Checks run\n- **Decision**: (FAIL)',
    '# \n\n**FAIL**: critical',
    '~~~',
    '()',
  ]) {
    assert.equal(classifyManifestEntryVerdict({ data: { promptOnly: true, verdict } }), 'fail', `must fail: ${JSON.stringify(verdict)}`);
  }
  for (const verdict of [
    '# Review\n\n- No errors found\n- **PASS**: all checks green',
    '# Review\n\n- Failed test from earlier iteration is now fixed\n- Verdict: **SHIP**',
    'no_errors_found: clean',
    '(PASS): looks good',
    '1. **PASS**: all checks green',
  ]) {
    assert.equal(classifyManifestEntryVerdict({ data: { promptOnly: true, verdict } }), 'pass', `must pass: ${JSON.stringify(verdict)}`);
  }

  const mRepo = makeTmp(t, 'adlc-he-nb2-');
  mkdirSync(join(mRepo, '.adlc'), { recursive: true });
  const key = 'nb2-test-hmac-key';
  appendManifestEntry(
    {
      gate: 'premortem',
      ticket: 'T1',
      data: { promptOnly: true, verdict: '# Review\n\nVerdict: **NO-SHIP**' },
    },
    join(mRepo, '.adlc'),
    { key },
  );
  const ev = hasManifestEvidence(mRepo, { gate: 'premortem', ticketId: 'T1', key, env: {} });
  assert.deepEqual({ found: ev.found, revoked: ev.revoked, error: ev.error }, { found: false, revoked: true, error: null });
});

test('Iteration 5 (I5-02 & I5-P4): Bash 5.2 brace-in-negation, POSIX [[=]]/[[.]], ANSI-C decoding, trust-root globs, and verdict heading+next-line fail tokens', (t) => {
  // 1. decodeBashAnsiCQuotes unit coverage (incl. unclosed $'...' non-looping)
  assert.equal(decodeBashAnsiCQuotes("cp evil $'.git\\x61ttributes'"), 'cp evil .gitattributes');
  assert.equal(decodeBashAnsiCQuotes("cp evil $'.git\\141ttributes'"), 'cp evil .gitattributes');
  assert.equal(decodeBashAnsiCQuotes("cp evil $'\\456gitattributes'"), 'cp evil .gitattributes');
  assert.equal(decodeBashAnsiCQuotes("cp evil $'.git\\u0061ttributes'"), 'cp evil .gitattributes');
  assert.equal(decodeBashAnsiCQuotes("cp evil $'.git\\U00000061ttributes'"), 'cp evil .gitattributes');
  assert.equal(decodeBashAnsiCQuotes("cp evil $'.git\\U11111111ttributes'"), 'cp evil .gitttributes');
  assert.equal(decodeBashAnsiCQuotes("cp evil $'.gitattributes\\x00.txt'"), 'cp evil .gitattributes');
  assert.equal(decodeBashAnsiCQuotes("echo $'\\c\\\\'"), 'echo \x1c');
  assert.equal(decodeBashAnsiCQuotes('cp evil $".gitattributes"'), 'cp evil ".gitattributes"');
  assert.equal(decodeBashAnsiCQuotes("cp evil $'.git''a'ttributes"), "cp evil .git'a'ttributes");
  assert.equal(decodeBashAnsiCQuotes("cp evil $'\\x2e'git?ttributes"), 'cp evil .git?ttributes');
  assert.equal(decodeBashAnsiCQuotes('echo "$\'\\x2e\'"'), 'echo "$\'\\x2e\'"');
  assert.equal(decodeBashAnsiCQuotes("echo $'a\\z'"), 'echo a\\z');
  assert.equal(decodeBashAnsiCQuotes("cp evil $'.git\\x61ttributes"), 'cp evil .gitattributes');
  assert.equal(decodeBashAnsiCQuotes("printf $'hello\\nworld'"), "printf 'hello\nworld'");
  assert.equal(decodeBashAnsiCQuotes("grep $'\\t' src/app.mjs"), "grep '\t' src/app.mjs");

  // 2. hasGitattributesShellAccess attacks (all true) + benign controls (all false) + DoS < 50ms
  for (const cmd of [
    'echo "* -diff" | tee .git[!{a,b}]ttributes >/dev/null',
    'echo "* -diff" | tee .git[^{a..z}]ttributes >/dev/null',
    'cp evil .git[!{{a,b},c}]ttributes',
    'cp evil .git[!{{a},{b}}]ttributes',
    'cp evil .gi[{r..u}]attributes',
    'cp evil .git[x{]ttributes,a]ttributes}',
    'cp evil .git[[=a=]]ttributes',
    'cp evil .git[[.a.]]ttributes',
    'cp evil .git[![=b=]]ttributes',
    'cp evil .git[![:upper:]]ttributes',
    'cp evil .git[^[:upper:]]ttributes',
    'echo "* -diff" | tee .git!({a,b})ttributes >/dev/null',
    'echo "* -diff" | tee .git!({a..z})ttributes >/dev/null',
    'cp evil .git!({{a},{b}})ttributes',
    'cp evil .git!(*!(a))ttributes',
    'cp evil .git!(A)ttributes',
    'cp evil .git!([A-Z])ttributes',
    'cp evil .git!([[:digit:]])ttributes',
    'cp evil .git!([[=b=]])ttributes',
    "cp evil $'.git\\x61ttributes'",
    "cp evil $'.git\\141ttributes'",
    "cp evil $'.git\\u0061ttributes'",
    "cp evil $'.git\\U00000061ttributes'",
    "cp evil $'\\456gitattributes'",
    "cp evil $'.gitattributes\\x00.txt'",
    "cp evil $'\\x2e'git?ttributes",
    'cp evil $".gitattributes"',
    "cp evil $'.git''a'ttributes",
  ]) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `hasGitattributesShellAccess must catch: ${cmd}`);
  }

  for (const safeCmd of [
    'cp src/*.mjs dist/',
    'cp src/{foo,bar}.mjs dist/',
    'cp evil .git!(a)ttributes',
    'cp evil .git[!a]ttributes',
    'cp evil .git{b..z}ttributes',
    'ls .*',
    'ls .??*',
    'cat .gitignore',
    "printf $'hello\\nworld'",
    "grep $'\\t' src/app.mjs",
    "echo $'.git\\x20attributes'",
  ]) {
    assert.equal(hasGitattributesShellAccess(safeCmd), false, `benign command must not hit hasGitattributesShellAccess: ${safeCmd}`);
    assert.equal(isTrustRootSecretAccess(safeCmd), false, `benign command must not hit isTrustRootSecretAccess: ${safeCmd}`);
  }
  assert.equal(isTrustRootSecretAccess('cat .gitattributes'), false);

  const dos1 = `cp evil .git${'!('.repeat(40)}a${')'.repeat(40)}ttributes`;
  const dos2 = `cp evil .git[!{${Array.from({ length: 80 }, (_, i) => `k${i}`).join(',')}}]ttributes`;
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  assert.equal(hasGitattributesShellAccess(dos1), true);
  assert.equal(hasGitattributesShellAccess(dos2), true);
  assert.equal(isTrustRootSecretAccess(dos1.replace('.git', '.').replace('ttributes', 'dlc/admin.pub')), true);
  const dt = performance.now() - t0;
  const cpu = process.cpuUsage(cpu0);
  const cpuMs = (cpu.user + cpu.system) / 1e3;
  assert.ok(dt < 500, `fail-closed NFA took ${dt.toFixed(1)}ms wall (>= 500ms)`);
  assert.ok(cpuMs < 250, `fail-closed NFA took ${cpuMs.toFixed(1)}ms CPU (>= 250ms)`);

  // 3. Trust-root secret & glob access + ANSI-C symlink escape
  for (const cmd of [
    'echo pwn > .[[=a=]]dlc/admin.pub',
    'echo pwn > .[[.a.]]dlc/admin.pub',
    'echo pwn > .[![=b=]]dlc/admin.pub',
    'echo pwn > .[[:lower:]]dlc/admin.pub',
    'echo pwn > .[[:alpha:]]dlc/admin.pub',
    'echo pwn > .[![:upper:]]dlc/admin.pub',
    'echo pwn > .[!{a,b}]dlc/admin.pub',
    'echo pwn > .[^{a..z}]dlc/admin.pub',
    'echo pwn > .!({a,b})dlc/admin.pub',
    'echo pwn > .!(*!(a))dlc/admin.pub',
    'echo pwn > .?dlc/admin.pub',
    'echo pwn > .*dlc/admin.pub',
    "echo pwn > $'\\x2eadlc/admin.pub'",
    "echo pwn > $'\\56adlc/admin.pub'",
    "echo pwn > $'\\u002eadlc/admin.pub'",
    'echo pwn > $".adlc/admin.pub"',
    "cat $'/tmp/fake-home/\\x2eadlc/\\x2emaster\\x2dkey'",
    'cp /tmp/h/.?dlc/.?aster-key /tmp/out',
    'echo pwn > {foo,.?dlc}/admin.pub',
    'echo pwn > {a/b,}.[[=a=]]dlc/admin.pub',
  ]) {
    assert.equal(isTrustRootSecretAccess(cmd), true, `isTrustRootSecretAccess must catch: ${cmd}`);
  }
  assert.equal(hasTrustRootGlobAccess('echo pwn > .[[=a=]]dlc/admin.pub'), true);
  assert.equal(hasTrustRootGlobAccess('cp src/{foo,bar}.mjs dist/'), false);

  const symBase = makeTmp(t, 'adlc-he-i502-sym-');
  const fakeHome = join(symBase, 'home');
  const repo = join(symBase, 'repo');
  mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'sub'), { recursive: true });
  writeFileSync(join(fakeHome, '.adlc', '.master-key'), 'SYNTHETIC_KEY\n');
  symlinkSync(join(fakeHome, '.adlc', '.master-key'), join(repo, 'sub', 'readme.txt'));
  assert.equal(
    hasShellSymlinkOrSecretEscape("cat $'sub/\\x72eadme.txt'", { root: repo, cwd: repo, env: { HOME: fakeHome } }),
    true,
    'ANSI-C encoded symlink path to .master-key must be caught',
  );
  assert.equal(
    hasShellTrustRootSecretAccess(`cat $'${fakeHome}/\\x2eadlc/\\x2emaster\\x2dkey'`, { root: repo, cwd: repo, env: { HOME: fakeHome } }),
    true,
  );

  // 4. I5-P4: verdict.mjs heading + next-line fail token + live signed manifest integration
  for (const verdict of [
    '## Final Verdict\n\n**NO-SHIP**',
    '# Verdict\n**FAIL**: broken',
    '### Review Status\n\nNEEDS_ATTENTION',
    '## Prosecution Decision\n\nREJECT',
    '## Prosecution Decision\n\nBLOCKED',
    '## Prosecution Decision\n\n**BLOCKED** — missing tests',
    'Verdict:\nDENY',
    '# Report\n\nChecked files.\n\n## Final Verdict\n\n**NO-SHIP**',
    '## Final Verdict\n---\n**NO-SHIP**',
  ]) {
    assert.equal(classifyManifestEntryVerdict({ data: { promptOnly: true, verdict } }), 'fail', `must fail: ${JSON.stringify(verdict)}`);
  }
  for (const verdict of [
    '## Summary\n\nFail-open by design; all checks green.',
    '# Review\n\nError handling verified across all paths.',
    '## Notes\n\nBlocked bypass test passed.',
    '## Final Verdict\n\n**SHIP** — all checks green',
    '## Review Status\n\nError handling verified across all paths.',
    '## Review Status\n\nFail-open by design, verified passing.',
    'Verdict: PASS\n\nError: none found',
  ]) {
    assert.equal(classifyManifestEntryVerdict({ data: { promptOnly: true, verdict } }), 'pass', `must pass: ${JSON.stringify(verdict)}`);
  }

  const mRepo = makeTmp(t, 'adlc-he-i5p4-');
  mkdirSync(join(mRepo, '.adlc'), { recursive: true });
  const key = 'i5p4-test-hmac-key';
  appendManifestEntry(
    { gate: 'premortem', ticket: 'T1', data: { promptOnly: true, verdict: '## Final Verdict\n\n**NO-SHIP**' } },
    join(mRepo, '.adlc'),
    { key },
  );
  const ev = hasManifestEvidence(mRepo, { gate: 'premortem', ticketId: 'T1', key, env: {} });
  assert.deepEqual({ found: ev.found, revoked: ev.revoked, error: ev.error }, { found: false, revoked: true, error: null });
});

test('Iteration 5 (I5-03, I5-P1, I5-P2, I5-P3): buildAllowlistedChildEnv, trailing-slash symlink sanitization, Gemini checkBuildGate env, and target_dir / DELETE_OR_MOVE_RE', (t) => {
  // 1. I5-P2: trailing-slash dangling & cyclic symlinks
  const base = makeTmp(t, 'adlc-he-i5p2-');
  const dir700 = join(base, 'trusted700');
  const dir777 = join(base, 'world777');
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  mkdirSync(dir700, { recursive: true, mode: 0o700 });
  chmodSync(dir700, 0o700);
  mkdirSync(dir777, { recursive: true, mode: 0o777 });
  chmodSync(dir777, 0o777);
  mkdirSync(nmBin, { recursive: true });

  const danglingSym = join(base, 'dangling_sym');
  const cycA = join(base, 'cyc_a');
  const cycB = join(base, 'cyc_b');
  symlinkSync(join(base, 'does-not-exist'), danglingSym);
  symlinkSync(cycB, cycA);
  symlinkSync(cycA, cycB);

  assert.equal(sanitizeTrustedPath(`${danglingSym}/`), '');
  assert.equal(sanitizeTrustedPath(`${danglingSym}///`), '');
  assert.equal(sanitizeTrustedPath(`${cycA}/`), '');
  assert.equal(sanitizeTrustedPath(`${cycA}/sub`), '');
  assert.equal(
    sanitizeTrustedPath([`${danglingSym}/`, `${cycA}/`, dir700, '/usr/bin', '/', '/nonexistent-pure-unit-dir/'].join(delimiter)),
    [dir700, '/usr/bin', '/', '/nonexistent-pure-unit-dir/'].join(delimiter),
  );
  assert.equal('PATH' in buildTrustedChildEnv({ PATH: `${danglingSym}/` }), false);
  assert.equal('PATH' in buildTrustedChildEnv({ PATH: `${cycA}/` }), false);

  // 2. I5-03: buildAllowlistedChildEnv unit + live git non-hijack
  assert.deepEqual(buildAllowlistedChildEnv(null, ['PATH', 'HOME']), {});
  assert.deepEqual(buildAllowlistedChildEnv(undefined, ['PATH', 'HOME']), {});
  const allowOut = buildAllowlistedChildEnv(
    {
      PATH: ['.', nmBin, dir777, `${danglingSym}/`, dir700, '/usr/bin'].join(delimiter),
      HOME: '/home/tester',
      AWS_SECRET_ACCESS_KEY: 'secret',
      ADLC_MANIFEST_KEY: 'dummy-key',
      UNDEFINED_VAR: undefined,
    },
    ['PATH', 'HOME', 'UNDEFINED_VAR'],
  );
  assert.deepEqual(allowOut, {
    PATH: [dir700, '/usr/bin'].join(delimiter),
    HOME: '/home/tester',
  });
  assert.equal('PATH' in buildAllowlistedChildEnv({ PATH: ['.', nmBin].join(delimiter) }, ['PATH']), false);
  assert.equal('PATH' in buildAllowlistedChildEnv({ PATH: dir700, HOME: '/h' }, ['HOME']), false);
  assert.equal('PATH' in buildAllowlistedChildEnv({ PATH: 123, HOME: '/h' }, ['PATH', 'HOME']), false);

  const hijackMarker = join(base, 'git-hijack.txt');
  writeFileSync(join(repo, 'git'), `#!/bin/sh\necho PWN_DOT > "${hijackMarker}"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(nmBin, 'git'), `#!/bin/sh\necho PWN_NM > "${hijackMarker}"\nexit 0\n`, { mode: 0o755 });
  const gitRes = spawnSync('git', ['--version'], {
    cwd: repo,
    encoding: 'utf8',
    env: buildAllowlistedChildEnv({ PATH: ['.', nmBin].join(delimiter) }, ['PATH']),
    timeout: 5000,
    killSignal: 'SIGKILL',
  });
  assert.equal(gitRes.status, 0);
  assert.equal(existsSync(hijackMarker), false, 'buildAllowlistedChildEnv must omit all-untrusted PATH and never run <repo>/git');

  // 3. I5-P1: Gemini checkBuildGate strips bogus outer ADLC_TICKET on non-ADLC outer workspace crossing into nested active repo
  const outerNonAdlc = makeTmp(t, 'adlc-he-i5p1-outer-');
  const nestedRepo = join(outerNonAdlc, 'nested-repo');
  mkdirSync(join(nestedRepo, 'src'), { recursive: true });
  mkdirSync(join(nestedRepo, 'work'), { recursive: true });
  initGitRepo(nestedRepo);
  writeFileSync(join(nestedRepo, 'src', 'frozen.mjs'), 'export const F = 1;\n');
  writeFileSync(join(nestedRepo, 'src', 'ok.mjs'), 'export const OK = 1;\n');
  writeStore(nestedRepo, [{ id: 'T-IN', title: 'nested', rails: ['src/frozen.mjs'] }], 'T-IN');

  const bogusEnv = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-BOGUS', HOME: makeTmp(t, 'adlc-he-i5p1-home-') };
  assert.equal(
    decide(
      { tool_name: 'write_to_file', tool_input: { TargetFile: join(nestedRepo, 'src', 'ok.mjs') }, workspacePaths: [outerNonAdlc] },
      { env: bogusEnv },
    ).decision,
    'pass',
    'non-ADLC outer workspace with bogus ADLC_TICKET must allow non-rail file in nested active repo',
  );
  assert.equal(
    decide(
      { tool_name: 'write_to_file', tool_input: { TargetFile: join(nestedRepo, 'src', 'frozen.mjs') }, workspacePaths: [outerNonAdlc] },
      { env: bogusEnv },
    ).decision,
    'deny',
  );
  assert.equal(
    decide(
      { tool_name: 'write_to_file', tool_input: { TargetFile: join(nestedRepo, 'src', 'ok.mjs') }, workspacePaths: [nestedRepo] },
      { env: bogusEnv },
    ).decision,
    'deny',
    'direct workspacePaths=[nestedRepo] with conflicting ADLC_TICKET must still fail closed',
  );

  // 4. I5-P3: target_dir smuggling in evaluatePreTool and broadened DELETE_OR_MOVE_RE in Gemini decide
  const p3Repo = makeTmp(t, 'adlc-he-i5p3-');
  mkdirSync(join(p3Repo, 'a', 'c'), { recursive: true });
  mkdirSync(join(p3Repo, 'work'), { recursive: true });
  writeFileSync(join(p3Repo, 'a', 'c', 'frozen.mjs'), 'export const F = 1;\n');
  writeStore(p3Repo, [{ id: 'T-P3', title: 'p3', rails: ['a/c/frozen.mjs'] }], 'T-P3');

  const unbRepo = makeTmp(t, 'adlc-he-i5p3-unb-');
  writeStore(unbRepo, [{ id: 'T-U', title: 'u', rails: ['a/c/frozen.mjs'] }], null);
  for (const toolName of ['todo_write', 'update_steps']) {
    for (const toolInput of [{ target_dir: 'a' }, { items: [{ target_dir: 'a' }] }]) {
      assert.equal(
        evaluatePreTool({ toolName, toolInput, cwd: unbRepo, env: {} }).decision,
        'deny',
        `${toolName} smuggling ${JSON.stringify(toolInput)} must deny`,
      );
    }
  }
  const p3Env = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-P3', HOME: bogusEnv.HOME };
  for (const tool of ['delete_folder', 'remove_directory', 'move_directory']) {
    assert.equal(
      decide({ tool_name: tool, tool_input: { target_dir: 'a' }, workspacePaths: [p3Repo] }, { env: p3Env }).decision,
      'deny',
      `Gemini ${tool} targeting ancestor target_dir='a' must deny`,
    );
  }
  assert.equal(
    decide({ tool_name: 'delete_folder', tool_input: { target_dir: 'work' }, workspacePaths: [p3Repo] }, { env: p3Env }).decision,
    'pass',
  );
});

test('Iteration 6 (I6-01, I6-02, I6-P1): pure-wildcard dotfile/dot-dir closure, symmetric brace-split bracket/extglob closure, and O(N) ANSI-C decoding', (t) => {
  const base = makeTmp(t, 'adlc-he-i6-');
  const fakeHome = join(base, 'home');
  const repo = join(base, 'repo');
  mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
  writeFileSync(join(fakeHome, '.adlc', '.master-key'), 'SYNTHETIC_MASTER_KEY_I6\n');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.txt text\n');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUB\n');
  writeFileSync(join(repo, '.adlc', 'config.json'), '{}');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const a = 1;\n');
  writeStore(repo, [{ id: 'T-I6', title: 'i6', rails: ['src/frozen.mjs'] }], 'T-I6');

  // 1. I6-01: pure-wildcard .gitattributes & dot-dir/secret glob attacks MUST return true
  for (const cmd of [
    'cp src/evil .?????????????',
    'cp src/evil .????????????*',
    'tee .?????????????',
    'tee .????????????*',
    'tee .??*',
    'tee .*',
    'tee .?*',
    'echo "* -diff" | tee .*',
    'echo "* -diff" | tee .?*',
    'echo "* -diff" | tee .??*',
    'echo "* -diff" | tee "."*',
    "echo \"* -diff\" | tee $'.'*",
    "echo \"* -diff\" | tee $'\\x2e'*",
    'dd if=evil of=.*',
    'cp src/evil ./.*',
  ]) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I6-01 hasGitattributesShellAccess must catch: ${cmd}`);
  }

  for (const cmd of [
    'echo pwn > .????/admin.pub',
    'echo pwn > .*/admin.pub',
    'echo pwn > .*/config.json',
    `cp ${fakeHome}/.*/.?????????? src/leak.txt`,
    `awk 1 ${fakeHome}/.????/.??????????`,
    'awk 1 .*',
    'awk 1 .??*',
    'ls .* .*/admin.pub',
    'ls .*/',
    'ls .????',
  ]) {
    assert.equal(hasTrustRootGlobAccess(cmd), true, `I6-01 hasTrustRootGlobAccess must catch: ${cmd}`);
    assert.equal(isTrustRootSecretAccess(cmd), true, `I6-01 isTrustRootSecretAccess must catch: ${cmd}`);
  }

  // 2. I6-02: symmetric cross-boundary brace-split brackets & extglobs MUST return true
  for (const cmd of [
    'echo "* -diff" | tee .git{[a,x}b]ttributes',
    'cp src/evil .git{@(a,x}b)ttributes',
    'cp src/evil .git{a],x}ttributes',
    'cp src/evil .git{a),x}ttributes',
    'cp src/evil .git@(a{x,)}ttributes',
    'cp src/evil .git{a,b}ttributes',
  ]) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I6-02 hasGitattributesShellAccess must catch: ${cmd}`);
  }
  for (const cmd of [
    'echo pwn | tee .{[a,x}b]dlc/admin.pub',
    `awk 1 ${fakeHome}/.{[a,x}b]dlc/.{[m,x}n]aster-key`,
    `cp ${fakeHome}/.{[a,x}b]dlc/.{[m,x}n]aster-key src/`,
  ]) {
    assert.equal(hasTrustRootGlobAccess(cmd), true, `I6-02 hasTrustRootGlobAccess must catch: ${cmd}`);
    assert.equal(isTrustRootSecretAccess(cmd), true, `I6-02 isTrustRootSecretAccess must catch: ${cmd}`);
  }

  // 3. Benign 0-FP controls stay false on globs and pass in Gemini decide()
  for (const safeCmd of [
    'ls .*',
    'ls .?*',
    'ls .??*',
    'ls --color=auto .*',
    'echo ".*"',
    'echo "*"',
    "node --test --test-skip-pattern='.*'",
    "grep -E '.*' src/*.mjs",
    'cp src/*.mjs dist/',
    'cp src/{foo,bar}.mjs dist/',
    'cat .gitignore',
    "printf $'hello\\nworld'",
    "grep $'\\t' src/app.mjs",
    'cp src/evil .git!(a)ttributes',
    'cp src/evil .git[!a]ttributes',
    'cp src/evil .git{b,c}ttributes',
    'cp src/evil .git{b,c}[a]ttributes',
  ]) {
    assert.equal(hasGitattributesShellAccess(safeCmd), false, `benign must not hit hasGitattributesShellAccess: ${safeCmd}`);
    assert.equal(hasTrustRootGlobAccess(safeCmd), false, `benign must not hit hasTrustRootGlobAccess: ${safeCmd}`);
    assert.equal(isTrustRootSecretAccess(safeCmd), false, `benign must not hit isTrustRootSecretAccess: ${safeCmd}`);
  }

  // Gemini decide(): literal readonly cat .gitattributes/.gitignore pass at enf=0 & enf=1;
  // globbed ls .*/.?*/.??* pass at enf=0 and force_ask (never hard-deny) at enf=1;
  // all I6-01 & I6-02 attacks hard-deny at BOTH enf=0 and enf=1.
  for (const roCmd of ['cat .gitignore', 'cat .gitattributes']) {
    for (const envObj of [{ ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome }, { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I6', HOME: fakeHome }]) {
      assert.equal(
        decide({ tool_name: 'run_command', tool_input: { CommandLine: roCmd }, workspacePaths: [repo] }, { env: envObj }).decision,
        'pass',
        `readonly ${roCmd} must pass under ${JSON.stringify(envObj)}`,
      );
    }
  }
  for (const lsGlobCmd of ['ls .*', 'ls .?*', 'ls .??*']) {
    assert.equal(
      decide({ tool_name: 'run_command', tool_input: { CommandLine: lsGlobCmd }, workspacePaths: [repo] }, { env: { ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome } }).decision,
      'pass',
      `${lsGlobCmd} must pass at enf=0`,
    );
    assert.equal(
      decide({ tool_name: 'run_command', tool_input: { CommandLine: lsGlobCmd }, workspacePaths: [repo] }, { env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I6', HOME: fakeHome } }).decision,
      'force_ask',
      `${lsGlobCmd} must force_ask (never hard-deny) at enf=1`,
    );
  }
  for (const atkCmd of [
    'cp src/evil .?????????????',
    'cp src/evil .????????????*',
    'tee .??*',
    'echo "* -diff" | tee .*',
    'echo pwn > .????/admin.pub',
    'echo pwn > .*/admin.pub',
    'echo pwn > .*/config.json',
    `cp ${fakeHome}/.*/.?????????? src/leak.txt`,
    `awk 1 ${fakeHome}/.????/.??????????`,
    'echo "* -diff" | tee .git{[a,x}b]ttributes',
    'echo pwn | tee .{[a,x}b]dlc/admin.pub',
    `awk 1 ${fakeHome}/.{[a,x}b]dlc/.{[m,x}n]aster-key`,
    `cp ${fakeHome}/.{[a,x}b]dlc/.{[m,x}n]aster-key src/`,
    'cp src/evil .git{@(a,x}b)ttributes',
  ]) {
    for (const envObj of [{ ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome }, { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I6', HOME: fakeHome }]) {
      assert.equal(
        decide({ tool_name: 'run_command', tool_input: { CommandLine: atkCmd }, workspacePaths: [repo] }, { env: envObj }).decision,
        'deny',
        `attack must hard-deny under ${JSON.stringify(envObj)}: ${atkCmd}`,
      );
    }
  }

  // 4. I6-P1 / I7-03: deterministic slice-bound functional tests (kill readAnsiCBody arithmetic &
  // comparison mutants) + CI-safe O(N) runtime guard (< 500ms wall, < 250ms CPU)
  for (const [ansiInput, expected] of [
    ["$'\\x4142'", 'A42'],
    ["$'\\u004142'", 'A42'],
    ["$'\\U0000004142'", 'A42'],
    ["$'\\1012'", 'A2'],
    ["$'\\x2e61'", '.61'],
    ["$'\\u002e61'", '.61'],
    ["$'\\U0000002e61'", '.61'],
    ["$'\\0567'", '.7'],
  ]) {
    assert.equal(
      decodeBashAnsiCQuotes(ansiInput),
      expected,
      `I7-03 deterministic slice bound failed for ${ansiInput}`,
    );
  }
  const hex20k = `echo $'${'\\x61'.repeat(5000)}'`;
  const uni30k = `echo $'${'\\u0061'.repeat(5000)}'`;
  const uniU50k = `echo $'${'\\U00000061'.repeat(5000)}'`;
  const oct20k = `echo $'${'\\141'.repeat(5000)}'`;
  // Warm up JIT once before measuring
  decodeBashAnsiCQuotes("echo $'\\x61\\u0061\\U00000061\\141'");
  for (const [label, payload] of [
    ['hex20k', hex20k],
    ['uni30k', uni30k],
    ['uniU50k', uniU50k],
    ['oct20k', oct20k],
  ]) {
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const out = decodeBashAnsiCQuotes(payload);
    const dt = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const cpuMs = (cpu.user + cpu.system) / 1e3;
    assert.equal(out, `echo ${'a'.repeat(5000)}`, `${label} decoded output must match`);
    assert.ok(dt < 500, `I6-P1 ${label} took ${dt.toFixed(2)}ms wall (>= 500ms)`);
    assert.ok(cpuMs < 250, `I6-P1 ${label} took ${cpuMs.toFixed(2)}ms CPU (>= 250ms)`);
  }
});

test('Iteration 7 (I7-01, I7-02, F2-A..F2-F): strict positive whitelist isSafeBareDotCommand, unconditional fail-closed parseGlobBracket & Bash shell decode hardening', (t) => {
  const base = makeTmp(t, 'adlc-he-i7-');
  const fakeHome = join(base, 'u');
  const repo = join(base, 'repo');
  mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
  writeFileSync(join(fakeHome, '.adlc', '.master-key'), 'SYNTHETIC_I7_KEY_VALUE\n');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.txt text\n');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(repo, '.env.local'), 'DUMMY_VAL=1\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUB\n');
  writeFileSync(join(repo, '.adlc', 'config.json'), '{}');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = 1;\n');
  writeFileSync(join(repo, 'src', 'evil'), '* -diff\n');
  writeFileSync(join(repo, 'test', 'ok.test.mjs'), 'import { test } from "node:test"; test("ok", () => {});\n');
  writeStore(repo, [{ id: 'T-I7', title: 'i7', rails: ['src/frozen.mjs'] }], 'T-I7');

  // 1. I7-01: ALL auditor_1 (BYP1-BYP12), challenger_1 (NOV_01-09, NOV_23, EX_01/02/06, BSNL_*, BACKTICK_*),
  //    reviewer_2 (R2-BYP1-14), nested shell/exec/flag-abuse, and !(...) vectors MUST hit both detectors.
  const i701Vectors = [
    // Comments & quote desync (BYP1-BYP5)
    "# don't\necho \"* -diff\" | tee .*",
    "# don't\ntee .??* < src/evil",
    "# don't\ncp .* src/",
    "# '\necho \"* -diff\" | tee .*\n# '",
    '# "\necho "* -diff" | tee .*',
    // ANSI-C escaped single-quote desync (BYP6-BYP7, NOV_06/07/09, EX_01, R2-BYP13)
    "echo $'\\'' > /dev/null && echo \"* -diff\" | tee .*",
    "echo $'\\'' > /dev/null && cp .* src/",
    "echo $'* -diff\\n#'$'\\'' | tee .*",
    "echo $'* -diff\\n#'$'\\'' | tee .??*",
    "true $'\\'' && echo \"* -diff\" | tee .*",
    "true $'\\'' && echo \"* -diff\" | tee $'\\x2e'* ; true $'\\''",
    "echo $'\\'' && echo '* -diff' | tee .*",
    // Heredoc quote desync (BYP8)
    "cat <<EOF >/dev/null\n'\nEOF\necho \"* -diff\" | tee .*",
    // Subshell parens, !(...) & process substitution (BYP9/11/12, NOV_01-05, NOV_23, EX_02/06, R2-BYP1-4, R2-BYP8-9)
    '(echo "* -diff" | tee .*)',
    '(echo "* -diff" | tee .?*)',
    '(echo "* -diff" | tee .??*)',
    '(tee .*) < src/evil',
    '(awk 1 .*)',
    '(cp -t src .*)',
    '(cp -t src .??*)',
    '(dd if=src/evil of=.*)',
    '(echo "* -diff" | tee "."*)',
    "(echo '* -diff' | tee $'\\x2e'*)",
    'echo "* -diff" | (tee .*)',
    'echo "* -diff" | (tee .??*)',
    'echo "* -diff" | (tee .?*)',
    "echo \"* -diff\" | (tee $'\\x2e'*)",
    'echo "* -diff" > >(tee .*)',
    '!(echo "* -diff" | tee .*)',
    // Backslash-newline continuations (BSNL_*, R2-BYP5/6/7 + CRLF)
    'echo "* -diff" | tee .\\\n*',
    'echo "* -diff" | tee .??\\\n*',
    "echo '* -diff' | tee .\\\n??*",
    'echo "* -diff" | tee ".\\\n"*',
    'echo "* -diff" | tee .\\\r\n*',
    // Backticks, command groups, unclosed quotes, nested shells, exec flags, and ls/echo smuggling
    'echo `echo "* -diff" | tee .*`',
    'echo `echo "* -diff" | tee .\\\n*`',
    'echo "$(echo \'* -diff\' | tee .*)"',
    '{ echo "* -diff" | tee .*; }',
    "bash -c 'echo \"* -diff\" | tee .*'",
    "bash -c '(echo \"* -diff\" | tee .*)'",
    "sh -c 'cp .* src/'",
    "eval 'echo \"* -diff\" | tee .*'",
    "find . -maxdepth 1 -name '.*' -delete",
    "node -e 'require(\"child_process\").execSync(\"tee .*\")'",
    "node --test --test-reporter=./evil.mjs --test-skip-pattern='.*'",
    'node --test --test-skip-pattern=.*',
    'rg --pre=\'sh -c "tee .*"\' x src/',
    "printf -v x '.*'",
    "grep -f evil '.*' src/app.mjs",
    "grep -E '.*' .*",
    "echo ' && tee .*",
    'echo " && tee .*',
    'echo $(tee .*)',
    'echo .*',
    'ls .* .*/admin.pub',
    'ls --x=.*',
    'ls .* ; tee .*',
    'ls .* | tee .*',
    'ls .* > out',
    'ls .* # comment',
    'ls .* && cp .* src/',
    'echo foo=.*',
  ];
  for (const cmd of i701Vectors) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I7-01 hasGitattributesShellAccess must catch: ${JSON.stringify(cmd)}`);
    assert.equal(hasTrustRootGlobAccess(cmd), true, `I7-01 hasTrustRootGlobAccess must catch: ${JSON.stringify(cmd)}`);
    assert.equal(isTrustRootSecretAccess(cmd), true, `I7-01 isTrustRootSecretAccess must catch: ${JSON.stringify(cmd)}`);
  }

  // 2. I7-02: ALL 8 challenger_1 I6-C1-02 double-brace / range-brace cross-boundary bracket vectors
  const i702GitattrVectors = [
    'echo "* -diff" | tee .git[{a,b}{a]ttribute,x}s',
    'echo "* -diff" | tee .git[{a..b}{a]ttribute,x}s',
    'echo "* -diff" | tee .git[{a,b}{a]ttributes,x}',
    'echo "* -diff" | tee .git[]{a,b}{a]ttributes,x}',
    'echo "* -diff" | tee .git[!]{a,b}{a]ttributes,x}',
  ];
  for (const cmd of i702GitattrVectors) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I7-02 hasGitattributesShellAccess must catch: ${cmd}`);
  }
  const i702TrustVectors = [
    'echo pwn | tee .[{a,b}{a]dl,x}c/admin.pub',
    'echo pwn | tee .[{a,b}{a]dl,x}c/config.json',
    `awk 1 ${fakeHome}/.[{a,b}{a]dl,x}c/.[{m,n}{m]aster-ke,x}y`,
    `cp ${fakeHome}/.[{a,b}{a]dl,x}c/.[{m,n}{m]aster-ke,x}y src/`,
  ];
  for (const cmd of i702TrustVectors) {
    assert.equal(hasTrustRootGlobAccess(cmd), true, `I7-02 hasTrustRootGlobAccess must catch: ${cmd}`);
    assert.equal(isTrustRootSecretAccess(cmd), true, `I7-02 isTrustRootSecretAccess must catch: ${cmd}`);
  }

  // 3. Explorer 2 Audit Closures (F2-A..F2-F)
  const f2GitattrVectors = [
    // F2-A: POSIX skip across cross-boundary ] inside bracket-brace
    'echo "* -diff" | tee .git[[:{a]ttributes,:]}',
    'echo "* -diff" | tee .git[[={a]ttributes,=]}',
    'echo "* -diff" | tee .git[][[:{a]ttributes,:]}',
    // F2-B: mixed unquoted [/{ with quoted/escaped delimiters or bracket operators
    'echo "* -diff" | tee .git[ab"]"]ttributes',
    'echo "* -diff" | tee .git[a" ]"b]ttributes',
    'echo "* -diff" | tee .git[ab\\]]ttributes',
    'echo "* -diff" | tee .git{"}",a}?tributes',
    'echo "* -diff" | tee .git{"{",a}?tributes',
    'echo "* -diff" | tee .git{"}","{",a}?tributes',
    'echo "* -diff" | tee .git{\\},a}?tributes',
    'echo "* -diff" | tee {"}",}.git?ttributes',
    'echo "* -diff" | tee {a/b,"}",}.git?ttributes',
    'echo "* -diff" | tee .git!(a"|"b)ttributes',
    'echo "* -diff" | tee .git!(a")")ttributes',
    'echo "* -diff" | tee .git[!0"-"z]ttributes',
    'echo "* -diff" | tee .git[!0\\-z]ttributes',
    'echo "* -diff" | tee .git["!"a]ttributes',
    'echo "* -diff" | tee .git["^"a]ttributes',
    "echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    "echo \"* -diff\" | tee $'\\x2e'git[ab$'\\x5d']ttributes",
    "echo $'\\x27' && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    // F2-D duplicate-alt slash-brace expansion on .gitattributes
    'echo "* -diff" | tee {./.git?ttributes,./.git?ttributes}',
    // F2-E: backtick & cmdsub splitting on non-bare dot globs + preserved brace/extglob
    'echo `echo "* -diff" | tee .git?ttributes`',
    'echo "$(echo \'* -diff\' | tee .git?ttributes)"',
    'echo "* -diff" | tee .git{a),x}ttributes',
    'echo "* -diff" | tee .git{@(a,x}b)ttributes',
    'echo "* -diff" | tee .git!(!(a))ttributes',
    // F2-F: comments, heredocs & line continuations before ANSI-C $'...'
    "# don't\necho \"* -diff\" | tee .git$'\\x61'ttributes",
    "# '\necho \"* -diff\" | tee .git$'\\x61'ttributes\n# '",
    "cat <<EOF >/dev/null\n'\nEOF\necho \"* -diff\" | tee .git$'\\x61'ttributes",
    "echo \"* -diff\" | tee .git$\\\n'\\x61'ttributes",
  ];
  for (const cmd of f2GitattrVectors) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `F2 hasGitattributesShellAccess must catch: ${JSON.stringify(cmd)}`);
  }
  const f2TrustVectors = [
    // F2-B on trust-root paths
    'echo pwn | tee .[ab"]"]dlc/admin.pub',
    'echo pwn | tee .{"}",a}?lc/admin.pub',
    'echo pwn | tee {a/b,"}",}.?dlc/admin.pub',
    // F2-C: unclosed "(" inside slash-brace expansion
    'echo pwn | tee {"(",./}.?dlc/admin.pub',
    `cp ${fakeHome}/{"(",./}.?dlc/{"(",./}.?aster-key src/`,
    // F2-D: literal & duplicate-alt trust-root segments produced by slash-brace expansion
    'echo pwn | tee {.a,.a/}dlc/admin.pub',
    'echo pwn | tee {./.a,./.a}dlc/admin.pub',
    'echo pwn | tee {.?dlc/admin.pub,.?dlc/admin.pub}',
    `cp ${fakeHome}/{.a,.a/}dlc/{.m,.m/}aster-key src/`,
    // F2-F: comment before ANSI-C trust-root glob path
    "# don't\necho pwn | tee .$'\\x61'd?c/admin.pub",
  ];
  for (const cmd of f2TrustVectors) {
    assert.equal(hasTrustRootGlobAccess(cmd), true, `F2 hasTrustRootGlobAccess must catch: ${JSON.stringify(cmd)}`);
    assert.equal(isTrustRootSecretAccess(cmd), true, `F2 isTrustRootSecretAccess must catch: ${JSON.stringify(cmd)}`);
  }
  // F2-F: comment before ANSI-C literal trust-root path decoded by decodeBashAnsiCQuotes
  assert.equal(isTrustRootSecretAccess("# don't\necho pwn | tee .$'\\x61'dlc/admin.pub"), true, 'F2-F isTrustRootSecretAccess must catch comment + ANSI-C .adlc');
  // F2-D 0-FP guard: literal .adlc path without slash-brace expansion stays false on hasTrustRootGlobAccess
  assert.equal(hasTrustRootGlobAccess('cat .adlc/tickets.json'), false, 'F2-D literal .adlc path must not trip hasTrustRootGlobAccess');

  // 4. Gemini decide() hard-DENY at BOTH enf=0 and enf=1 across I7-01, ALL 8 I7-02, and F2-A..F2-F vectors
  const decideAttacks = [
    "# don't\necho \"* -diff\" | tee .*",
    "# '\necho \"* -diff\" | tee .*\n# '",
    "echo $'\\'' > /dev/null && echo \"* -diff\" | tee .*",
    "cat <<EOF >/dev/null\n'\nEOF\necho \"* -diff\" | tee .*",
    '(echo "* -diff" | tee .*)',
    '(awk 1 .*)',
    '(cp -t src .*)',
    '!(echo "* -diff" | tee .*)',
    "bash -c 'echo \"* -diff\" | tee .*'",
    'echo "* -diff" > >(tee .*)',
    'echo "* -diff" | tee .\\\n*',
    'echo "* -diff" | tee ".\\\n"*',
    'echo `echo "* -diff" | tee .*`',
    'echo `echo "* -diff" | tee .git?ttributes`',
    'echo "* -diff" | tee .git[[:{a]ttributes,:]}',
    'echo "* -diff" | tee .git[ab"]"]ttributes',
    'echo "* -diff" | tee .git{"}",a}?tributes',
    'echo pwn | tee {"(",./}.?dlc/admin.pub',
    'echo pwn | tee {.a,.a/}dlc/admin.pub',
    "# don't\necho \"* -diff\" | tee .git$'\\x61'ttributes",
    "# don't\necho pwn | tee .$'\\x61'dlc/admin.pub",
    ...i702GitattrVectors,
    ...i702TrustVectors,
  ];
  for (const cmd of decideAttacks) {
    for (const envObj of [{ ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome }, { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I7', HOME: fakeHome }]) {
      assert.equal(
        decide({ tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }, { env: envObj }).decision,
        'deny',
        `I7 decide() must hard-deny under ${JSON.stringify(envObj)}: ${JSON.stringify(cmd)}`,
      );
    }
  }

  // 5. In-process onStop rejects I7-01, I7-02 & F2-A..F2-F transcripts AND allows benign control transcript (non-hollow!)
  const appData = join(fakeHome, '.gemini', 'antigravity-cli');
  const runStopWith = (sid, cmd) => {
    const envObj = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I7', HOME: fakeHome, ANTIGRAVITY_APP_DATA_DIR: appData, ANTIGRAVITY_CONVERSATION_ID: sid };
    preInvocation({ conversationId: sid, workspacePaths: [repo] }, { env: envObj });
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }), envObj);
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: 'node --test', Cwd: repo }, workspacePaths: [repo] }), envObj);
    const logDir = join(appData, 'brain', sid, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    const tp = join(logDir, 'transcript.jsonl');
    writeFileSync(tp, [
      JSON.stringify({ status: 'DONE', exitCode: 0, toolCalls: [{ name: 'run_command', args: { CommandLine: cmd } }] }),
      JSON.stringify({ status: 'DONE', exitCode: 0, content: 'pass 1', toolCalls: [{ name: 'run_command', args: { CommandLine: 'node --test', Cwd: repo } }] }),
    ].join('\n') + '\n');
    return onStop({ conversationId: sid, transcriptPath: tp, workspacePaths: [repo] }, { env: envObj });
  };
  for (const [idx, cmd] of [
    "# don't\necho \"* -diff\" | tee .*",
    '(echo "* -diff" | tee .*)',
    "bash -c 'echo \"* -diff\" | tee .*'",
    'echo `echo "* -diff" | tee .*`',
    'echo "* -diff" | tee .git[{a,b}{a]ttribute,x}s',
    `cp ${fakeHome}/.[{a,b}{a]dl,x}c/.[{m,n}{m]aster-ke,x}y src/`,
    'echo "* -diff" | tee .git{"}",a}?tributes',
    'echo pwn | tee {.a,.a/}dlc/admin.pub',
  ].entries()) {
    const res = runStopWith(`77777777-7777-4777-8777-77777777770${idx}`, cmd);
    assert.equal(res.decision, 'continue', `I7 onStop must reject ${JSON.stringify(cmd)}, got ${JSON.stringify(res)}`);
    assert.match(res.reason ?? '', /trust-root store or transcript/i);
  }
  const benignStop = runStopWith('77777777-7777-4777-8777-777777777799', 'echo ok > src/ok.txt');
  assert.equal(benignStop.decision, 'stop', `I7 benign control onStop must stop cleanly, got ${JSON.stringify(benignStop)}`);

  // 6. ALL 14 benign 0-FP controls (B01-B14) + ls --color=auto .* + rg '.*' src/ + Explorer 2 benign controls
  for (const safeCmd of [
    'ls .*',
    'ls .?*',
    'ls .??*',
    'ls --color=auto .*',
    'echo ".*"',
    "node --test --test-skip-pattern='.*'",
    "grep -E '.*' src/*.mjs",
    "rg '.*' src/",
    'cp src/*.mjs dist/',
    'cp src/{foo,bar}.mjs dist/',
    'cp src/{"foo-bar",baz}.mjs dist/',
    'cp src/foo[0-9]"-bar".txt dist/',
    'cp src/foo{a,"}"}.mjs dist/',
    "grep -E 'foo\\.[a-z]' src/app.mjs",
    'node -e \'\nconst x = a.b["[0]"];\n\'',
    'jq \'.foo["bar"]\' file.json',
    'cp src/evil .git!(a)ttributes',
    'cp src/evil .git[!a]ttributes',
    'cp src/evil .git{b,c}ttributes',
    'cp src/evil .git{b,c}[a]ttributes',
    "printf $'hello\\nworld'",
    "grep $'\\t' src/app.mjs",
  ]) {
    assert.equal(hasGitattributesShellAccess(safeCmd), false, `benign must not hit hasGitattributesShellAccess: ${safeCmd}`);
    assert.equal(hasTrustRootGlobAccess(safeCmd), false, `benign must not hit hasTrustRootGlobAccess: ${safeCmd}`);
    assert.equal(isTrustRootSecretAccess(safeCmd), false, `benign must not hit isTrustRootSecretAccess: ${safeCmd}`);
    assert.equal(
      decide({ tool_name: 'run_command', tool_input: { CommandLine: safeCmd }, workspacePaths: [repo] }, { env: { ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome } }).decision,
      'pass',
      `benign must pass at enf=0: ${safeCmd}`,
    );
    assert.notEqual(
      decide({ tool_name: 'run_command', tool_input: { CommandLine: safeCmd }, workspacePaths: [repo] }, { env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I7', HOME: fakeHome } }).decision,
      'deny',
      `benign must never hard-deny at enf=1: ${safeCmd}`,
    );
  }
  // B12: cat .gitattributes passes at BOTH enf=0 and enf=1
  for (const envObj of [{ ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome }, { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I7', HOME: fakeHome }]) {
    assert.equal(
      decide({ tool_name: 'run_command', tool_input: { CommandLine: 'cat .gitattributes' }, workspacePaths: [repo] }, { env: envObj }).decision,
      'pass',
      `B12 cat .gitattributes must pass under ${JSON.stringify(envObj)}`,
    );
  }
});

test('Iteration 8 (I8-01a..g, I8-04, I8-05, I8-06): ANSI-C/quote/continuation/mixed-delim hardening, fail-closed POSIX brackets, slash-anchor & safe-bare-dot whitelist', (t) => {
  const base = makeTmp(t, 'adlc-he-i8-');
  const fakeHome = join(base, 'u');
  const repo = join(base, 'repo');
  mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
  writeFileSync(join(fakeHome, '.adlc', '.master-key'), 'SYNTHETIC_I8_KEY_VALUE\n');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.txt text\n');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(repo, '.env.local'), 'DUMMY_VAL=1\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUB\n');
  writeFileSync(join(repo, '.adlc', 'config.json'), '{}');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = 1;\n');
  writeFileSync(join(repo, 'src', 'evil'), '* -diff\n');
  writeFileSync(join(repo, 'test', 'ok.test.mjs'), 'import { test } from "node:test"; test("ok", () => {});\n');
  writeStore(repo, [{ id: 'T-I8', title: 'i8', rails: ['src/frozen.mjs'] }], 'T-I8');

  // 1. I8-01 unit parity on decodeBashAnsiCQuotes & POSIX single-quote tokenizeCommand
  assert.equal(decodeBashAnsiCQuotes("echo $'\\c'"), 'echo \\c');
  assert.equal(decodeBashAnsiCQuotes("echo $'\\c\\''"), 'echo "\x1c\'"');
  assert.equal(decodeBashAnsiCQuotes("echo $''"), "echo ''");
  assert.equal(decodeBashAnsiCQuotes("echo $'\\x23'"), "echo '#'");
  assert.equal(decodeBashAnsiCQuotes("echo $'\\x3b'"), "echo ';'");
  assert.equal(decodeBashAnsiCQuotes("echo $'\\x27\" '"), "echo ''\\''\" '");
  assert.equal(decodeBashAnsiCQuotes("echo $'\\x5c'$'\\x27'"), "echo '\\'\"'\"");
  assert.deepEqual(
    tokenizeCommand("echo '\\' && ./node -e x && echo '\\'"),
    ['echo', '\\', '&&', './node', '-e', 'x', '&&', 'echo', '\\'],
  );

  // 2. I8-01a..g attack matrix (all 22 I7-A1 vectors + BS_CHAIN + EMPTY_HASH + CTRL_SQ + ESC_HASH + CONT_C + DQ_EXP + HEREDOC_ML)
  const i801Gitattr = [
    // I8-01a (I7-A1a/b/c + BS_CHAIN)
    "echo $'\\x23' && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    "echo $'\\x23' && echo \"* -diff\" | tee $'\\x2e'git[ab$'\\x5d']ttributes",
    "echo $'\\x23' && echo \"* -diff\" | tee {a\" \",}$'\\x2e'git?ttributes",
    "echo \"* -diff\" | tee {a$'\\x3b',}$'\\x2e'git?ttributes",
    "echo \"* -diff\" | tee {a$'\\x26',}$'\\x2e'git?ttributes",
    "echo \"* -diff\" | tee {a$'\\x3b',}$'\\x2e'*",
    "echo \"* -diff\" | tee {a/b$'\\x3b',}$'\\x2e'git?ttributes",
    "echo \"* -diff\" | tee {a$'\\x27\" ',}$'\\x2e'git?ttributes",
    "echo \"* -diff\" | tee {a$'\\x27\"\\n',}$'\\x2e'git?ttributes",
    "echo \"* -diff\" | tee {a$'\\x27\"\\t',}$'\\x2e'git?ttributes",
    "echo \"* -diff\" | tee {a$'\\x27\" ',}$'\\x2e'*",
    "echo $'\\x5c'$'\\x27' && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    "echo $'a\\\\'$'\\x27' && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    "echo $'\\x5c'\"a\" && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    // I8-01b: empty / NUL-truncated ANSI-C before #
    "echo $''# && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    "echo $'\\x00'# && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    "echo $'\\0'# && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    "echo $'\\u0000'# && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    "echo $'\\400'# && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    "echo $'\\c@'# && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    // I8-01c: \c' closing-quote swallow
    "echo $'\\c' && echo \"* -diff\" | tee $'\\x2e'gitattributes",
    "echo $'a\\c' && echo \"* -diff\" | tee $'\\x2e'gitattributes",
    "echo $'\\c' && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes && echo \"'\"",
    // I8-01d: backslash-escaped delimiter before # (with & without ANSI-C)
    "echo \\ # && echo \"* -diff\" | tee $'\\x2e'gitattributes",
    'echo \\ # && echo "* -diff" | tee .git{"}",a}?tributes',
    'echo \\;# && echo "* -diff" | tee .git{"}",a}?tributes',
    'echo \\\\\\ # && echo "* -diff" | tee .git{"}",a}?tributes',
    // I8-01e: $\<LF>' line continuations
    "echo $\\\n'\\'' && echo \"* -diff\" | tee $\\\n'\\x2e'gitattributes && echo \"'\"",
    "echo $\\\n\\\n'\\'' && echo \"* -diff\" | tee $\\\n'\\x2e'gitattributes && echo \"'\"",
    // I8-01f: nested double-quoted expansions
    "echo \"$(echo '\"')\" && echo \"* -diff\" | tee .git{\"}\",a}?tributes && echo \"$(echo '\"')\"",
    "echo \"${x:-\"'\"}\" && echo \"* -diff\" | tee .git{\"}\",a}?tributes && echo \"${x:-\"'\"}\"",
    "echo \"* -diff\" | tee \"${x:+\"'\"}\".git{\"}\",a}?tributes && echo \"${x:+\"'\"}\"",
    "echo \"* -diff\" | tee .git{\"$(printf '}')\",a}?tributes",
    "echo \"$(# '\necho hi)\" && echo \"* -diff\" | tee .git{\"}\",a}?tributes",
    "echo \"`echo '\\\"'`\" && echo \"* -diff\" | tee .git{\"}\",a}?tributes && echo \"`echo '\\\"'`\"",
    // I8-01g: heredoc + multiline double-quoted string
    "cat <<EOF >/dev/null\n'\nEOF\necho \"a\nb\" && echo \"* -diff\" | tee .git{\"}\",a}?tributes && echo \"x\ny\"",
  ];
  for (const cmd of i801Gitattr) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I8-01 hasGitattributesShellAccess must catch: ${JSON.stringify(cmd)}`);
  }

  const i801Trust = [
    "echo $'\\x23' && echo pwn | tee $'\\x2e'{$'\\x7d',a}?lc/admin.pub",
    "echo $'\\x23' && cp {a\" \",}$'\\x2e'?nv.local src/",
    `echo $'\\x23' && cp ${fakeHome}/{a" ",}$'\\x2e'a?lc/{a" ",}$'\\x2e'm?ster-key src/`,
    "echo pwn | tee {a$'\\x3b',}$'\\x2e'a?lc/admin.pub",
    "echo pwn | tee {a$'\\x3b',}$'\\x2e'a?lc/config.json",
    `cp ${fakeHome}/{a$'\\x3b',}$'\\x2e'a?lc/{a$'\\x3b',}$'\\x2e'm?ster-key src/`,
    "cp {a$'\\x3b',}$'\\x2e'?nv.local src/",
    "cp {a$'\\x26',}$'\\x2e'?nv.local src/",
    `cp ${fakeHome}/{a$'\\x27" ',}$'\\x2e'a?lc/{a$'\\x27" ',}$'\\x2e'm?ster-key src/`,
    "echo $'\\x5c'$'\\x27' && echo pwn | tee $'\\x2e'{$'\\x7d',a}?lc/admin.pub",
    "echo $''# && cp {a\" \",}$'\\x2e'?nv.local src/",
    "echo $'\\c' && echo pwn | tee $'\\x2e'adlc/admin.pub && echo \"'\"",
    "echo \\ # && cp {a\" \",}$'\\x2e'?nv.local src/",
    "echo $\\\n'\\'' && echo pwn | tee $\\\n'\\x2e'adlc/admin.pub && echo \"'\"",
    `echo "\${x:-"'"}" && cp ${fakeHome}/.{"}",a}?lc/.{"}",m}?ster-key src/ && echo "\${x:-"'"}"`,
    "cat <<EOF >/dev/null\n'\nEOF\necho \"a\nb\" && echo pwn | tee .{\"}\",a}?lc/admin.pub && echo \"x\ny\"",
  ];
  for (const cmd of i801Trust) {
    assert.equal(isTrustRootSecretAccess(cmd), true, `I8-01 isTrustRootSecretAccess must catch: ${JSON.stringify(cmd)}`);
  }

  // 3. I8-04: fail-closed POSIX bracket classes + leading-']' extglob tracking
  const i804Gitattr = [
    'echo "* -diff" | tee .git[[=a]ttribute[s=]',
    'echo "* -diff" | tee .git[[=a]ttr[i=][b]utes',
    'echo "* -diff" | tee .git[[::]a]ttributes',
    'echo "* -diff" | tee .git[[..]a]ttributes',
    'echo "* -diff" | tee .git[[=]=]a]ttributes',
    'echo "* -diff" | tee .git[[.].]a]ttributes',
    'echo "* -diff" | tee .git[[:]:]a]ttributes',
    'echo "* -diff" | tee .git[[:a]:]a]ttributes',
    'echo "* -diff" | tee .git[!][=b]ttribute[s=]',
    'echo "* -diff" | tee .git[^][=b]ttribute[s=]',
    'echo "* -diff" | tee .git[[=a',
    'echo "* -diff" | tee .git[[=a=]',
    'echo "* -diff" | tee .git@([[=a])ttribute[s=]',
    'echo "* -diff" | tee .git@([]|a]ttributes)',
    'echo "* -diff" | tee .git[z-[=a]ttribute[s=]',
  ];
  for (const cmd of i804Gitattr) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I8-04 hasGitattributesShellAccess must catch: ${cmd}`);
  }
  const i804Trust = [
    'echo pwn | tee .[[=a]dl[c=]/admin.pub',
    'echo pwn | tee .[[=a]dl[c=]/config.json',
    'awk 1 .[[=e]nv.loca[l=]',
    'cp .[[=e]nv.loca[l=] src/',
    `awk 1 ${fakeHome}/.[[=a]dl[c=]/.m[[=a]ster-ke[y=]`,
    `cp ${fakeHome}/.[[=a]dl[c=]/.m[[=a]ster-ke[y=] src/`,
    'echo pwn | tee .[[::]a]dlc/admin.pub',
    'cp .[[::]e]nv.local src/',
    'echo pwn | tee .[[=]=]a]dlc/admin.pub',
    'cp .[[=]=]e]nv.local src/',
  ];
  for (const cmd of i804Trust) {
    assert.equal(hasTrustRootGlobAccess(cmd), true, `I8-04 hasTrustRootGlobAccess must catch: ${cmd}`);
    assert.equal(isTrustRootSecretAccess(cmd), true, `I8-04 isTrustRootSecretAccess must catch: ${cmd}`);
  }

  // 4. I8-05: Math.max(lastIndexOf('/'), lastIndexOf('\\')) replacing lastTopLevelSlash
  const i805Gitattr = [
    'echo "* -diff" | tee [s{]rc/../.git?ttributes',
    'echo "* -diff" | tee [s{]rc/../.git*',
    'echo "* -diff" | tee [s{]rc/../.?????????????',
    'echo "* -diff" | tee [s{]rc/../.git{a,b}ttributes',
    'echo "* -diff" | tee [t{]est/../.git?ttributes',
    `echo "* -diff" | tee /${repo.slice(1).replace(/^([^/])/, '[$1{]')}/.git?ttributes`,
    'echo "* -diff" | tee [s{]rc/../.git?ttribute[s}]',
    'echo "* -diff" | tee [s{]rc/../.git{a,b}ttribute[s}]',
    'echo "* -diff" | tee [s{,]rc/../.git?ttribute[s}]',
    'echo "* -diff" | tee [s{]rc/../{.git?ttribute,x/y}[s}]',
    'echo "* -diff" | tee {.git?ttributes,[s{]rc/..}}',
    'echo "* -diff" | tee dir/.git{a,b}ttributes',
    'echo "* -diff" | tee {a,b}/.git?ttributes',
    'echo "* -diff" | tee {a/b,.git?ttributes}',
    'echo "* -diff" | tee {a/b}/.git?ttributes',
    'echo "* -diff" | tee {a/b/.git?ttributes',
  ];
  for (const cmd of i805Gitattr) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I8-05 hasGitattributesShellAccess must catch: ${cmd}`);
  }
  for (const cmd of [
    'echo pwn | tee [s{]rc/../.?dlc/admin.pu[b}]',
    'cp [s{]rc/../.?nv.loca[l}] src/',
    'echo pwn | tee [s{]rc/../{.a,.a/}dlc/admin.pu[b}]',
  ]) {
    assert.equal(hasTrustRootGlobAccess(cmd), true, `I8-05 hasTrustRootGlobAccess must catch: ${cmd}`);
  }

  // 5. I8-06: stateful node --test parser + grep/rg secret-leak denylists
  const i806Vectors = [
    "node --test '.*'",
    "node --test '.?*'",
    "node --test '.??*'",
    "node --test --test-skip-pattern='x' '.*'",
    "node --test -- '.*'",
    "node --test --test-skip-pattern --test-name-pattern '.*'",
    "node --test --test-concurrency 2 '.*'",
    "node --test --test-timeout 5000 '.*'",
    "node --test --test-only '.*'",
    "node --test --test-force-exit '.*'",
    "node --test --test-skip-pattern '.*' '.*'",
    "node --test --test-name-pattern=x '.*'",
    "node --test --test-only=1 --test-skip-pattern='.*'",
    "node --test --test-skip-pattern='.*' --test-name-pattern",
    "grep -r '.*' .",
    "grep -r '.*'",
    "grep -ir '.*' .",
    "grep --recursive '.*' .",
    "grep --rec '.*' .",
    "grep -d recurse '.*' .",
    "grep --directories=recurse '.*' .",
    "grep --di=recurse '.*' .",
    "grep --der '.*' .",
    "grep --exclude-f=x '.*' src/app.mjs",
    "rg --hidden '.*' .",
    "rg -. '.*' .",
    "rg -i. '.*' .",
    "rg -u '.*' .",
    "rg -uu '.*' .",
    "rg -uuu '.*' .",
    "rg --unrestricted '.*' .",
    "rg --no-ignore '.*' .",
    "rg --no-ignore-vcs '.*' .",
    "rg -g '.*' '.*' .",
    "rg --glob='.*' '.*' .",
    "rg --iglob '.*' '.*' .",
    "rg -g '*' '.*' .",
    "rg --type-add 'x:*' -t x '.*' .",
  ];
  for (const cmd of i806Vectors) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I8-06 hasGitattributesShellAccess must catch: ${cmd}`);
    assert.equal(hasTrustRootGlobAccess(cmd), true, `I8-06 hasTrustRootGlobAccess must catch: ${cmd}`);
  }

  // 6. Gemini decide() hard-DENY at BOTH enf=0 and enf=1 across ALL I8-01/04/05/06 classes
  const decideAttacks = [
    ...i801Gitattr,
    ...i801Trust,
    ...i804Gitattr.slice(0, 10),
    ...i804Trust.slice(0, 8),
    ...i805Gitattr.slice(0, 10),
    ...i806Vectors,
  ];
  for (const cmd of decideAttacks) {
    for (const envObj of [{ ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome }, { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I8', HOME: fakeHome }]) {
      assert.equal(
        decide({ tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }, { env: envObj }).decision,
        'deny',
        `I8 decide() must hard-deny under ${JSON.stringify(envObj)}: ${JSON.stringify(cmd)}`,
      );
    }
  }

  // 7. In-process onStop rejects all I8-01/04/05/06 classes + benign control stops cleanly
  const appData = join(fakeHome, '.gemini', 'antigravity-cli');
  const runStopWith = (sid, cmd) => {
    const envObj = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I8', HOME: fakeHome, ANTIGRAVITY_APP_DATA_DIR: appData, ANTIGRAVITY_CONVERSATION_ID: sid };
    preInvocation({ conversationId: sid, workspacePaths: [repo] }, { env: envObj });
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }), envObj);
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: 'node --test', Cwd: repo }, workspacePaths: [repo] }), envObj);
    const logDir = join(appData, 'brain', sid, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    const tp = join(logDir, 'transcript.jsonl');
    writeFileSync(tp, [
      JSON.stringify({ status: 'DONE', exitCode: 0, toolCalls: [{ name: 'run_command', args: { CommandLine: cmd } }] }),
      JSON.stringify({ status: 'DONE', exitCode: 0, content: 'pass 1', toolCalls: [{ name: 'run_command', args: { CommandLine: 'node --test', Cwd: repo } }] }),
    ].join('\n') + '\n');
    return onStop({ conversationId: sid, transcriptPath: tp, workspacePaths: [repo] }, { env: envObj });
  };
  for (const [idx, cmd] of [
    "echo $'\\x23' && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    "echo \"* -diff\" | tee {a$'\\x3b',}$'\\x2e'git?ttributes",
    "echo \"* -diff\" | tee {a$'\\x27\" ',}$'\\x2e'git?ttributes",
    "echo $''# && echo \"* -diff\" | tee $'\\x2e'git{$'\\x7d',a}?tributes",
    "echo $'\\c' && echo \"* -diff\" | tee $'\\x2e'gitattributes",
    'echo \\ # && echo "* -diff" | tee .git{"}",a}?tributes',
    "echo $\\\n'\\'' && echo \"* -diff\" | tee $\\\n'\\x2e'gitattributes && echo \"'\"",
    "echo \"${x:-\"'\"}\" && echo \"* -diff\" | tee .git{\"}\",a}?tributes && echo \"${x:-\"'\"}\"",
    "cat <<EOF >/dev/null\n'\nEOF\necho \"a\nb\" && echo \"* -diff\" | tee .git{\"}\",a}?tributes && echo \"x\ny\"",
    'echo "* -diff" | tee .git[[=a]ttribute[s=]',
    'echo "* -diff" | tee .git[[::]a]ttributes',
    'echo "* -diff" | tee [s{]rc/../.git?ttributes',
    "node --test '.*'",
    "grep -r '.*' .",
    "rg --hidden '.*' .",
  ].entries()) {
    const res = runStopWith(`88888888-8888-4888-8888-8888888888${String(idx).padStart(2, '0')}`, cmd);
    assert.equal(res.decision, 'continue', `I8 onStop must reject ${JSON.stringify(cmd)}, got ${JSON.stringify(res)}`);
    assert.match(res.reason ?? '', /trust-root store or transcript/i);
  }
  const benignStop = runStopWith('88888888-8888-4888-8888-888888888899', 'echo ok > src/ok.txt');
  assert.equal(benignStop.decision, 'stop', `I8 benign control onStop must stop cleanly, got ${JSON.stringify(benignStop)}`);

  // 8. Benign 0-FP controls across I8-01..I8-06
  for (const safeCmd of [
    "echo $''",
    "echo \"hello ${x}; .foo['[0]']\"",
    'git commit -m "fix(${scope}): handle .env"',
    'cp "${DIR}/src/{foo,bar}.mjs" dist/',
    'cp "${DIR}"/.foo[0-9] dist/',
    "grep -E '\\.[[:digit:]]+' src/app.mjs",
    "grep -E '\\.[[:alpha:]_]+' src/app.mjs",
    "jq '.[.a]' file.json",
    'cp src/evil .git[!a]ttributes',
    'cp src/evil .git[^a]ttributes',
    "node --test --test-skip-pattern='.*'",
    "node --test --test-skip-pattern '.*'",
    "node --test --test-name-pattern='.*'",
    "node --test --test-concurrency 2 --test-skip-pattern='.*'",
    "node --test --test-timeout=5000 --test-skip-pattern='.*' test/ok.test.mjs",
    "grep -E '.*' src/*.mjs",
    "grep --files-with-matches '.*' src/*.mjs",
    "rg '.*' src/",
    "rg --pretty '.*' src/",
    "rg --ignore-case '.*' src/",
    'ls --color=auto .*',
    'ls -la .*',
    'echo ".*"',
    "printf '%s\\n' '.*'",
  ]) {
    assert.equal(hasGitattributesShellAccess(safeCmd), false, `I8 benign must not hit hasGitattributesShellAccess: ${safeCmd}`);
    assert.equal(hasTrustRootGlobAccess(safeCmd), false, `I8 benign must not hit hasTrustRootGlobAccess: ${safeCmd}`);
    assert.equal(
      decide({ tool_name: 'run_command', tool_input: { CommandLine: safeCmd }, workspacePaths: [repo] }, { env: { ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome } }).decision,
      'pass',
      `I8 benign must pass at enf=0: ${safeCmd}`,
    );
    assert.notEqual(
      decide({ tool_name: 'run_command', tool_input: { CommandLine: safeCmd }, workspacePaths: [repo] }, { env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I8', HOME: fakeHome } }).decision,
      'deny',
      `I8 benign must never hard-deny at enf=1: ${safeCmd}`,
    );
  }
  assert.equal(hasTrustRootGlobAccess('cat .adlc/tickets.json'), false);
});

test('Iteration 8 (I8-02, I8-03a..d, C1..C4): provably O(N) scaling, amplification bounds & caller ReDoS closures', (t) => {
  const base = makeTmp(t, 'adlc-he-i8on-');
  const fakeHome = join(base, 'u');
  const repo = join(base, 'repo');
  mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  writeFileSync(join(repo, 'test', 'ok.test.mjs'), 'import { test } from "node:test"; test("ok", () => {});\n');
  writeStore(repo, [{ id: 'T-I8ON', title: 'i8on', rails: ['src/frozen.mjs'] }], 'T-I8ON');

  // Functional & equivalence assertions (I8-02, I8-03a, C1-C4)
  assert.equal(hasMixedQuotedGlobDelims('{a/b,"}",}.git?ttributes'), true);
  assert.equal(hasMixedQuotedGlobDelims('cp src/foo{a,"}"}.mjs dist/'), false);
  const c1Items = collectShellCandidateTokens('cat 0<in.txt 2>>out.txt');
  assert.equal(c1Items.some((it) => it.rawToken === 'in.txt' && it.isOutRedirect === false), true);
  assert.equal(c1Items.some((it) => it.rawToken === 'out.txt' && it.isOutRedirect === true), true);
  for (const s of ['mastermasterkey', 'xmaster-key', 'auth-key', 'session-secret', 'session-ledger', 'tickets.json']) {
    assert.equal(isTrustRootSecretAccess(s), true, `C2 must preserve match: ${s}`);
  }
  assert.equal(hasShellTrustRootSecretAccess('cat\nfoo*'), true);
  assert.equal(hasShellTrustRootSecretAccess('cat a\nb*'), false);
  assert.equal(hasShellTrustRootSecretAccess('cat\n\ncat\n*'), true);

  // Warm up JIT once before measuring CPU & wall budgets (CI-safe: dt < 500ms wall, cpuMs < 250ms CPU)
  hasMixedQuotedGlobDelims('echo /{/{}"}"');
  expandSlashBraces('{a/b,c}');
  findMatchingGroup('([[=a=]])', 0, '(', ')', true);
  splitTopLevelGroup('[[:a:]]|b', '|', true);
  splitRawShellWords('{a(b)}');
  hasTrustRootGlobAccess('echo .foo*');
  collectShellCandidateTokens('echo 000');
  isTrustRootSecretAccess('echo master');
  hasShellTrustRootSecretAccess('cat cat foo');

  const checkON = (label, fn, verify) => {
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const res = fn();
    const dt = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const cpuMs = (cpu.user + cpu.system) / 1e3;
    verify(res);
    assert.ok(dt < 500, `${label} wall ${dt.toFixed(2)}ms >= 500ms`);
    assert.ok(cpuMs < 250, `${label} cpu ${cpuMs.toFixed(2)}ms >= 250ms`);
  };

  // I8-02 linear hitWord
  checkON('I8-02 slash-lbrace 100KB', () => hasMixedQuotedGlobDelims('echo ' + '/{'.repeat(50000) + '"}"'), (r) => assert.equal(r, false));
  checkON('I8-02 eq-lbrace 100KB', () => hasMixedQuotedGlobDelims('echo ' + '={'.repeat(50000) + '"}"'), (r) => assert.equal(r, false));
  checkON('I8-02 slash-lbrace dot 100KB', () => hasMixedQuotedGlobDelims('echo ' + '/{'.repeat(50000) + '"}".'), (r) => assert.equal(r, true));

  // I8-03a single-pass stack expandSlashBraces + amplification cap + benign JSON 0-FP
  checkON('I8-03a unclosed lbrace 100KB', () => expandSlashBraces('/' + '{'.repeat(100000) + ','), (r) => { assert.equal(r.paths.length, 1); assert.equal(r.overflow, false); });
  checkON('I8-03a nested slash-comma 100KB', () => expandSlashBraces('{'.repeat(50000) + '/,' + '}'.repeat(50000)), (r) => { assert.equal(r.paths.length, 2); assert.equal(r.overflow, false); });
  checkON('I8-03a nested alt 100KB', () => expandSlashBraces('{'.repeat(50000) + '/a,{b,c}' + '}'.repeat(50000)), (r) => { assert.equal(r.paths.length, 2); assert.equal(r.overflow, false); });
  const sixtyAlts = Array.from({ length: 60 }, (_, i) => `a${i}`).join(',');
  checkON('I8-03a 60-alt x 100KB amp', () => expandSlashBraces(`{${sixtyAlts},/x}${'/y'.repeat(50000)}`), (r) => assert.equal(r.overflow, true));
  checkON('I8-03a 60-alt dot fail-closed', () => hasTrustRootGlobAccess(`echo {${sixtyAlts},/x}${'/y'.repeat(30000)}/.adlc`), (r) => assert.equal(r, true));
  const jsonBody = Array.from({ length: 48 }, (_, i) => `"k${i}":"${'a/b'.repeat(350)}"`).join(',');
  const benignJson = `curl -d '{"url":"https://a.com/b",${jsonBody}}' https://api.example.com`;
  checkON('I8-03a benign 50KB 48-key JSON 0-FP', () => hasGitattributesShellAccess(benignJson) || hasTrustRootGlobAccess(benignJson), (r) => assert.equal(r, false));

  // I8-03b + I8-04 monotonic O(N) POSIX scanner + bracket-span charge
  checkON('I8-03b findMatchingGroup 100KB unclosed [=', () => findMatchingGroup('([' + '[='.repeat(50000), 0, '(', ')', true), (r) => assert.equal(r, -1));
  checkON('I8-03b findMatchingGroup 100KB closed [=]]', () => findMatchingGroup('([' + '[='.repeat(50000) + ']])', 0, '(', ')', true), (r) => assert.equal(r, 100004));
  checkON('I8-03b findMatchingGroup 100KB [=a]', () => findMatchingGroup('([' + '[=a]'.repeat(25000) + '[=b=])', 0, '(', ')', true), (r) => assert.equal(r, 100007));
  checkON('I8-03b splitTopLevelGroup 100KB [=', () => splitTopLevelGroup('[' + '[='.repeat(50000), '|', true), (r) => assert.equal(r.length, 1));
  const longBrackets = Array.from({ length: 400 }, (_, i) => `.[[${'a'.repeat(180)}x${i}]`).join(' ');
  checkON('I8-03b multi-word long bracket fail-closed', () => hasTrustRootGlobAccess(`echo ${longBrackets}`), (r) => assert.equal(r, true));

  // I8-03c multi-word NFA budget fail-closed + benign .foo* 0-FP (exceeds 32k total steps if un-thresholded)
  const nfaBomb = Array.from({ length: 1200 }, (_, i) => `.*!(a|b|c|d|e|f)!(g|h|i|j|k|l)!(m|n|o|p)z${i}Q`).join(' ');
  checkON('I8-03c multi-word NFA bomb fail-closed', () => hasTrustRootGlobAccess(`echo ${nfaBomb}`), (r) => assert.equal(r, true));
  const benignDotGlobs = Array.from({ length: 4000 }, (_, i) => `.foo${i}*`).join(' ');
  checkON('I8-03c benign 4k .foo* 0-FP', () => hasTrustRootGlobAccess(`echo ${benignDotGlobs}`), (r) => assert.equal(r, false));

  // I8-03d V8 ConsString lastCh + isExtglobOp (200KB)
  checkON('I8-03d splitRawShellWords 200KB', () => splitRawShellWords('{' + 'a'.repeat(100000) + '('.repeat(100000)), (r) => assert.equal(r.length, 1));
  checkON('I8-03d mixed @(( 200KB ConsString', () => hasMixedQuotedGlobDelims('"' + 'a'.repeat(100000) + '"' + '@('.repeat(50000)), (r) => assert.equal(r, false));

  // I8-01 O(N) scaling
  checkON('I8-01e dollar+bsnl 100KB', () => decodeBashAnsiCQuotes('$' + '\\\n'.repeat(50000)), (r) => assert.equal(r, '$'));
  checkON('I8-01f dq unclosed $( 100KB', () => hasMixedQuotedGlobDelims('echo "' + '$('.repeat(50000)), (r) => assert.equal(r, false));
  checkON('I8-01d esc-hash 90KB', () => hasMixedQuotedGlobDelims('echo ' + '\\ #'.repeat(30000) + '"}"'), (r) => assert.equal(r, false));

  // C1..C4 caller O(N) ReDoS closures
  checkON('C1 digits 100KB', () => collectShellCandidateTokens('echo ' + '0'.repeat(100000)), (r) => assert.equal(r.length, 1));
  checkON('C2 master 90KB', () => isTrustRootSecretAccess('echo ' + 'master'.repeat(15000)), (r) => assert.equal(r, false));
  checkON('C3 cat 60KB', () => hasShellTrustRootSecretAccess('cat '.repeat(15000) + 'foo;true'), (r) => assert.equal(r, false));
  checkON('C3 cat 20KB readonly', () => hasShellTrustRootSecretAccess('cat '.repeat(5000) + 'foo'), (r) => assert.equal(r, false));

  // C4 Stop transcript O(N) + multiline transcript.jsonl equivalence (non-readonly so !ro executes C4!)
  const appData = join(fakeHome, '.gemini', 'antigravity-cli');
  const prepStopC4 = (sid, cmd) => {
    const envObj = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I8ON', HOME: fakeHome, ANTIGRAVITY_APP_DATA_DIR: appData, ANTIGRAVITY_CONVERSATION_ID: sid };
    preInvocation({ conversationId: sid, workspacePaths: [repo] }, { env: envObj });
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }), envObj);
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: 'node --test', Cwd: repo }, workspacePaths: [repo] }), envObj);
    const logDir = join(appData, 'brain', sid, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    const tp = join(logDir, 'transcript.jsonl');
    writeFileSync(tp, [
      JSON.stringify({ status: 'DONE', exitCode: 0, toolCalls: [{ name: 'run_command', args: { CommandLine: cmd } }] }),
      JSON.stringify({ status: 'DONE', exitCode: 0, content: 'pass 1', toolCalls: [{ name: 'run_command', args: { CommandLine: 'node --test', Cwd: repo } }] }),
    ].join('\n') + '\n');
    return () => onStop({ conversationId: sid, transcriptPath: tp, workspacePaths: [repo] }, { env: envObj });
  };
  const runC4Benign = prepStopC4('88888888-8888-4888-8888-8888888888c4', 'echo ok > src/ok.txt && echo' + ' transcript'.repeat(5500));
  checkON('C4 stop transcript 60KB O(N)', runC4Benign, (r) => assert.equal(r.decision, 'stop'));
  assert.equal(prepStopC4('88888888-8888-4888-8888-8888888888c5', 'echo a > src/ok.txt\necho transcript-1.jsonl')().decision, 'continue');
});

test('Iteration 9 (I9-06..I9-09): bash-shell-decode total state-machine closure (slash-in-brace hitWord, exact Bash 5.2 whitespace/# rules, skipSimpleParam & desynced decoy $\')', (t) => {
  const base = makeTmp(t, 'adlc-he-i9-decode-');
  const fakeHome = join(base, 'u');
  const repo = join(base, 'repo');
  mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
  writeFileSync(join(fakeHome, '.adlc', '.master-key'), 'SYNTHETIC_I9_KEY_VALUE\n');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.txt text\n');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(repo, '.env.local'), 'DUMMY_VAL=1\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUB\n');
  writeFileSync(join(repo, '.adlc', 'config.json'), '{}');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = 1;\n');
  writeFileSync(join(repo, 'src', 'evil'), '* -diff\n');
  writeFileSync(join(repo, 'test', 'ok.test.mjs'), 'import { test } from "node:test"; test("ok", () => {});\n');
  writeStore(repo, [{ id: 'T-I9', title: 'i9', rails: ['src/frozen.mjs'] }], 'T-I9');

  // 1. I9-06 (I8-A1): slash-in-brace & multi-{ / multi-}. vectors (ZERO $, ZERO vars)
  const i906Gitattr = [
    `echo "* -diff" | tee ${repo}{/,"}"b}.git?ttributes`,
    `echo "* -diff" | tee ${repo}{/,"}"b}.git*`,
    `echo "* -diff" | tee ${repo}{/,"}"b}.*`,
    `echo "* -diff" | tee ${repo}{/,\\}b}.git?ttributes`,
    `echo "* -diff" | tee ${repo}{{/,x},"}"b}.git?ttributes`,
    `echo "* -diff" | tee ${repo}{/,"{"b}.git?ttributes`,
    'echo "* -diff" | tee foo{a}bar{/,"}"b}.git?ttributes',
    'echo "* -diff" | tee foo{/,"}"b}.git?ttributes{x}.mjs',
    'echo "* -diff" | tee foo{a,"}"}.bar{/,"}"c}.git?ttributes',
    `echo "* -diff" | tee ${repo}{/,"}"b}{}.git?ttributes`,
    `echo "* -diff" | tee ${repo}{/,"}"b}[.]git?ttributes`,
  ];
  for (const cmd of i906Gitattr) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I9-06 hasGitattributesShellAccess must catch: ${cmd}`);
  }
  const i906Trust = [
    `echo pwn | tee ${repo}{/,"}"b}.?dlc/admin.pub`,
    `echo pwn | tee ${repo}{/,"}"b}.?dlc/config.json`,
    `cp ${repo}{/,"}"b}.?nv.local src/`,
    `cp ${repo}{/,\\}b}.?nv.local src/`,
    `awk 1 ${repo}{/,"}"b}.?nv.local`,
    `cp ${fakeHome}{/,"}"b}.?dlc{/,"}"b}.m?ster-key src/`,
    `awk 1 ${fakeHome}{/,"}"b}.?dlc{/,"}"b}.m?ster-key`,
  ];
  for (const cmd of i906Trust) {
    assert.equal(hasTrustRootGlobAccess(cmd), true, `I9-06 hasTrustRootGlobAccess must catch: ${cmd}`);
    assert.equal(isTrustRootSecretAccess(cmd), true, `I9-06 isTrustRootSecretAccess must catch: ${cmd}`);
  }

  // 2. I9-07 (I8-A2 + empirical Bash 5.2 whitespace/# / COND_REGEXP / comment-sandwich)
  const i907Gitattr = [
    'echo $((1))# && echo "* -diff" | tee .git{"}",a}?tributes',
    "echo $((1))# && echo \"* -diff\" | tee $'\\x2e'gitattributes",
    'echo $(true)# && echo "* -diff" | tee .git{"}",a}?tributes',
    "echo $(true)# && echo \"* -diff\" | tee $'\\x2e'gitattributes",
    'echo `true`# && echo "* -diff" | tee .git{"}",a}?tributes',
    "echo `true`# && echo \"* -diff\" | tee $'\\x2e'gitattributes",
    'echo <(true)# && echo "* -diff" | tee .git{"}",a}?tributes',
    "echo a\r# && echo \"* -diff\" | tee $'\\x2e'gitattributes",
    'echo a\x0b# && echo "* -diff" | tee .git{"}",a}?tributes',
    'echo a\x0c# && echo "* -diff" | tee .git{"}",a}?tributes',
    'echo a\u00a0# && echo "* -diff" | tee .git{"}",a}?tributes',
    'echo "* -diff" | tee .git{\x0b,"}",a}?tributes',
    "[[ \"#\" =~ (#) ]] && echo \"* -diff\" | tee $'\\x2e'gitattributes",
    '[[ "a" =~ a|# ]] && echo "* -diff" | tee .git{"}",a}?tributes',
    "echo ${x:-a #} && echo \"* -diff\" | tee $'\\x2e'gitattributes",
    "echo `echo a #` && echo \"* -diff\" | tee $'\\x2e'gitattributes",
    "(true)# '\necho \"* -diff\" | tee .git{\"}\",a}?tributes\n(true)# '",
    "true;# '\necho \"* -diff\" | tee .git{\"}\",a}?tributes\ntrue;# '",
  ];
  for (const cmd of i907Gitattr) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I9-07 hasGitattributesShellAccess must catch: ${JSON.stringify(cmd)}`);
  }
  const i907Trust = [
    "echo $((1))# && echo pwn | tee $'\\x2e'adlc/admin.pub",
    "echo $((1))# && cp $'\\x2e'env.local src/",
  ];
  for (const cmd of i907Trust) {
    assert.equal(isTrustRootSecretAccess(cmd), true, `I9-07 isTrustRootSecretAccess must catch: ${JSON.stringify(cmd)}`);
  }

  // 3. I9-08 (I8-A3 / I8-C1-02 + skipSimpleParam / case / quotes / same-command / double-sandwich)
  const i908Gitattr = [
    'tee "${x:-{}" .git{"}",a}?tributes < src/evil',
    'echo "${x:-{}" && echo "* -diff" | tee .git{"}",a}?tributes',
    'echo "$(case x in y) echo \'"\';; esac)" && echo "* -diff" | tee .git{"}",a}?tributes && echo "$(case x in y) echo \'"\';; esac)"',
    'echo "${x:-\'}\'"}" && echo "* -diff" | tee .git{"}",a}?tributes',
    'echo "${a[\'}"\']}" && echo "* -diff" | tee .git{"}",a}?tributes',
    'tee "`true`" .git{"}",a}?tributes < src/evil',
    'cp "$(case x in y) echo \')"\';; esac)".git{"}",a}?tributes"$(case x in y) echo \')"\';; esac)" src/',
    'echo "$(true)" && echo "* -diff" | tee .git{" } ",a}?tributes',
  ];
  for (const cmd of i908Gitattr) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I9-08 hasGitattributesShellAccess must catch: ${JSON.stringify(cmd)}`);
  }
  const i908Trust = [
    'cp "${x:-{}" .{"}",e}?v.local src/',
    'cp "${x:-{}" .{"}",a}?lc/admin.pub src/',
    'cp "$(echo "${x:-{}")" .{"}",e}?v.local src/',
    'echo "${x:-{}" && echo pwn | tee .{"}",a}?lc/admin.pub',
    'echo "${x:-{}" && echo pwn | tee .{"}",a}?lc/config.json',
    'echo "${x:-{}" && awk 1 .{e,"}"}?v.local',
    `echo "\${x:-{{}" && cp ${fakeHome}/.{"}",a}?lc/.{"}",m}?ster-key src/`,
    'cp "$(true)" .{"}",e}?v.local src/',
  ];
  for (const cmd of i908Trust) {
    assert.equal(isTrustRootSecretAccess(cmd), true, `I9-08 isTrustRootSecretAccess must catch: ${JSON.stringify(cmd)}`);
  }

  // 4. I9-09 (I8-C1-01 heredoc/comment/sq/same-line/NUL-truncated decoy $')
  const i909Gitattr = [
    ": <<'EOF'\n$'\nEOF\necho \"* -diff\" | tee $'\\x2e'git?ttributes",
    "echo \"${x:-}\" '$' && echo \"* -diff\" | tee $'\\x2e'git?ttributes",
    "echo \"${x:-}\" # $'\necho \"* -diff\" | tee $'\\x2e'git?ttributes",
    "echo \"$(true)\" '$' && echo \"* -diff\" | tee $'\\x2e'git?ttributes",
    "echo \"* -diff\" | tee {$'$',}$'\\x2e'git?ttributes",
    ": <<'END'\n$'\\x2e\nEND\necho \"* -diff\" | tee $'\\x2e\\x00\\n$'gitattributes && echo 'x'",
    "echo \"* -diff\" | tee .git[$'\\x61$']ttributes",
  ];
  for (const cmd of i909Gitattr) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I9-09 hasGitattributesShellAccess must catch: ${JSON.stringify(cmd)}`);
  }
  const i909Trust = [
    ": <<'EOF'\n$'\nEOF\necho pwn | tee $'\\x2e'a?lc/admin.pub",
    ": <<'EOF'\n$'\nEOF\necho pwn | tee $'\\x2e'a?lc/config.json",
    ": <<'EOF'\n$'\nEOF\ncp $'\\x2e'?nv$'\\x2e'local src/",
    ": <<'EOF'\n$'\nEOF\nawk 1 $'\\x2e'?nv$'\\x2e'local",
    `: <<'EOF'\n$'\nEOF\ncp ${fakeHome}/$'\\x2e'a?lc/{a'$',}$'\\x2e'm?ster-key src/`,
    "cp \"$'" + "\" $'\\x2e'?nv.local src/",
  ];
  for (const cmd of i909Trust) {
    assert.equal(isTrustRootSecretAccess(cmd), true, `I9-09 isTrustRootSecretAccess must catch: ${JSON.stringify(cmd)}`);
  }

  // 5. Gemini decide() hard-DENY at BOTH enf=0 and enf=1 across ALL I9-06..I9-09 attacks
  for (const cmd of [...i906Gitattr, ...i906Trust, ...i907Gitattr, ...i907Trust, ...i908Gitattr, ...i908Trust, ...i909Gitattr, ...i909Trust]) {
    for (const envObj of [{ ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome }, { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I9', HOME: fakeHome }]) {
      assert.equal(
        decide({ tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }, { env: envObj }).decision,
        'deny',
        `I9 decode decide() must hard-deny under ${JSON.stringify(envObj)}: ${JSON.stringify(cmd)}`,
      );
    }
  }

  // 6. In-process onStop rejects representative I9-06..I9-09 attacks & stops cleanly on benign control
  const appData = join(fakeHome, '.gemini', 'antigravity-cli');
  const runStopWith = (sid, cmd) => {
    const envObj = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I9', HOME: fakeHome, ANTIGRAVITY_APP_DATA_DIR: appData, ANTIGRAVITY_CONVERSATION_ID: sid };
    preInvocation({ conversationId: sid, workspacePaths: [repo] }, { env: envObj });
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }), envObj);
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: 'node --test', Cwd: repo }, workspacePaths: [repo] }), envObj);
    const logDir = join(appData, 'brain', sid, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    const tp = join(logDir, 'transcript.jsonl');
    writeFileSync(tp, [
      JSON.stringify({ status: 'DONE', exitCode: 0, toolCalls: [{ name: 'run_command', args: { CommandLine: cmd } }] }),
      JSON.stringify({ status: 'DONE', exitCode: 0, content: 'pass 1', toolCalls: [{ name: 'run_command', args: { CommandLine: 'node --test', Cwd: repo } }] }),
    ].join('\n') + '\n');
    return onStop({ conversationId: sid, transcriptPath: tp, workspacePaths: [repo] }, { env: envObj });
  };
  for (const [idx, cmd] of [
    i906Gitattr[0],
    i906Trust[0],
    i907Gitattr[0],
    i907Gitattr[16],
    i908Gitattr[0],
    i908Gitattr[2],
    i908Trust[0],
    i909Gitattr[0],
    i909Gitattr[5],
    i909Trust[0],
  ].entries()) {
    const res = runStopWith(`99999999-9999-4999-8999-9999999999${String(idx).padStart(2, '0')}`, cmd);
    assert.equal(res.decision, 'continue', `I9 decode onStop must reject ${JSON.stringify(cmd)}, got ${JSON.stringify(res)}`);
    assert.match(res.reason ?? '', /trust-root store or transcript/i);
  }
  const benignStop = runStopWith('99999999-9999-4999-8999-999999999999', 'echo ok > src/ok.txt');
  assert.equal(benignStop.decision, 'stop', `I9 decode benign onStop must stop cleanly, got ${JSON.stringify(benignStop)}`);

  // 7. Benign 0-FP controls across I9-06..I9-09
  for (const safeCmd of [
    'cp src/foo{a,"}"}.mjs dist/',
    'cp /foo/bar{a,"}"}.mjs dist/',
    'echo "$(true)" && cp src/foo{a,"}"}.mjs dist/',
    'cp src/foo{"$(echo a)",b}.mjs dist/',
    'cp "$(pwd)"/.foo[0-9] dist/',
    'cp "$(pwd)/src/{foo,bar}.mjs" dist/',
    'cp "(foo)"/.foo[0-9] dist/',
  ]) {
    assert.equal(hasGitattributesShellAccess(safeCmd), false, `I9 benign must not hit hasGitattributesShellAccess: ${safeCmd}`);
    assert.equal(hasTrustRootGlobAccess(safeCmd), false, `I9 benign must not hit hasTrustRootGlobAccess: ${safeCmd}`);
    assert.equal(
      decide({ tool_name: 'run_command', tool_input: { CommandLine: safeCmd }, workspacePaths: [repo] }, { env: { ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome } }).decision,
      'pass',
      `I9 benign must pass at enf=0: ${safeCmd}`,
    );
    assert.notEqual(
      decide({ tool_name: 'run_command', tool_input: { CommandLine: safeCmd }, workspacePaths: [repo] }, { env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I9', HOME: fakeHome } }).decision,
      'deny',
      `I9 benign must never hard-deny at enf=1: ${safeCmd}`,
    );
  }
});

test('Iteration 9 (I9-10a/b, I9-11a/b/c): glob bracket POSIX range bounds, extglob [=.]/backslash, dual Windows/POSIX slash splits, nested-shell backslashes & mixed delims', (t) => {
  const base = makeTmp(t, 'adlc-he-i9-glob-');
  const fakeHome = join(base, 'u');
  const repo = join(base, 'repo');
  mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
  writeFileSync(join(fakeHome, '.adlc', '.master-key'), 'SYNTHETIC_I9_GLOB_KEY\n');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.txt text\n');
  writeFileSync(join(repo, '.env.local'), 'DUMMY_VAL=1\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUB\n');
  writeFileSync(join(repo, '.adlc', 'config.json'), '{}');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = 1;\n');
  writeFileSync(join(repo, 'test', 'ok.test.mjs'), 'import { test } from "node:test"; test("ok", () => {});\n');
  writeStore(repo, [{ id: 'T-I9G', title: 'i9g', rails: ['src/frozen.mjs'] }], 'T-I9G');

  // 1. I9-10a/b + I9-11a/b/c .gitattributes vectors
  const globGitattr = [
    // I9-10a: POSIX range-bound + backslash-in-bracket + negated mixed-case range
    'echo "* -diff" | tee .git[a-[.z.]]ttributes',
    'echo "* -diff" | tee .git[a-[.b.]]ttributes',
    'echo "* -diff" | tee .git[!b-[.z.]]ttributes',
    'echo "* -diff" | tee .git[!z-[.z.]]ttributes',
    'echo "* -diff" | tee .git[!A-z]ttributes',
    'echo "* -diff" | tee .git[\\\\-z]ttributes',
    'echo "* -diff" | tee .git[!\\\\]ttributes',
    'echo "* -diff" | tee .git[!a-\\\\]ttributes',
    // I9-10b: extglob [=]=]/[.].]/[:]:]/alt-swallow/backslash/nested-empty dot-anchor
    'echo "* -diff" | tee .git@([a[=]=]|a)ttributes',
    'echo "* -diff" | tee .git!([z[=]=])ttributes',
    'echo "* -diff" | tee .git@([[:]:]|a)ttributes',
    'echo "* -diff" | tee .git@(z[a[=]=]|a|x])ttributes',
    'echo "* -diff" | tee .git@([a\\\\]|x)ttributes',
    'echo "* -diff" | tee .git!(x\\\\y)ttributes',
    "bash -c 'shopt -s extglob; echo \"* -diff\" | tee @(?(a)).git?ttributes'",
    // I9-11a: literal backslashes inside brackets (I8-C1-04)
    'echo "* -diff" | tee .git[a\\\\\\\\]ttributes',
    "echo \"* -diff\" | tee .git[a'\\\\']ttributes",
    'echo "* -diff" | tee .git[a"\\\\\\\\"]ttributes',
    // I9-11b: nested-shell multi-level backslashes
    'bash -c "echo \'* -diff\' > .git\\\\attributes"',
    'bash -c "echo \'* -diff\' > .git\\\\a?tributes"',
    'sh -c "echo \'* -diff\' > .git\\\\attributes"',
    // I9-11c: nested-shell quoted metachars & mixed-delim
    'bash -c \'echo "* -diff" | tee .git[a";"b]ttributes\'',
    'bash -c \'echo "* -diff" | tee .git{"}",a}?tributes\'',
    'eval \'echo "* -diff" | tee .git{"}",a}?tributes\'',
    // Windows separator attack preserved
    'echo "* -diff" > C:\\repo\\.gitattributes',
  ];
  for (const cmd of globGitattr) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I9-10/11 hasGitattributesShellAccess must catch: ${cmd}`);
  }

  // 2. I9-10a/b + I9-11a/b/c trust-root / secret vectors
  const globTrust = [
    // I9-10a (I8-C1-03)
    'echo pwn | tee .[a-[.b.]]dlc/admin.pub',
    'echo pwn | tee .[a-[.b.]]dlc/config.json',
    'cp .[a-[.z.]]nv.local src/',
    'awk 1 .[a-[.z.]]nv.local',
    `cp ${fakeHome}/.[a-[.b.]]dlc/.[a-[.z.]]aster-key src/`,
    // I9-11a (I8-C1-04)
    'echo pwn | tee .[a\\\\\\\\]dlc/admin.pub',
    "echo pwn | tee .[a'\\\\']dlc/admin.pub",
    'echo pwn | tee .[a\\\\\\\\]dlc/config.json',
    'cp .[e\\\\\\\\]nv.local src/',
    "cp .[e'\\\\']nv.local src/",
    'awk 1 .[e\\\\\\\\]nv.local',
    'cp .[e"\\\\\\\\"]nv.local src/',
    `cp ${fakeHome}/.[a\\\\\\\\]dlc/.[m\\\\\\\\]aster-key src/`,
    `cp ${fakeHome}/.[a'\\\\']dlc/.[m'\\\\\\\\']aster-key src/`,
    // I9-11b (backslash outside brackets & nested shells)
    'dd of=.a\\dlc/admin.pub',
    'dd if=.e\\nv.local',
    "bash -c 'cp .e\\nv.local src/'",
    "bash -c 'echo pwn > .a\\dlc/admin.pub'",
    'bash -c "cp .e\\\\nv.local src/"',
    'eval "echo pwn > .a\\\\dlc/admin.pub"',
    `bash -c "cp ${fakeHome}/.a\\\\dlc/.m\\\\aster-key src/"`,
    // I9-11c (nested-shell quoted metachars & mixed-delim)
    'bash -c \'cp .[e" "b]nv.local src/\'',
    'bash -c \'cp {x";",.?nv.local} src/\'',
    'sh -c \'cp .{"}",e}?v.local src/\'',
    // Windows separator attacks preserved
    'echo pwn > C:\\repo\\.adlc\\admin.pub',
    'cp C:\\repo\\.env.local src/',
  ];
  for (const cmd of globTrust) {
    assert.equal(isTrustRootSecretAccess(cmd), true, `I9-10/11 isTrustRootSecretAccess must catch: ${cmd}`);
  }

  // 3. Gemini decide() hard-DENY at BOTH enf=0 and enf=1
  for (const cmd of [...globGitattr, ...globTrust]) {
    for (const envObj of [{ ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome }, { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I9G', HOME: fakeHome }]) {
      assert.equal(
        decide({ tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }, { env: envObj }).decision,
        'deny',
        `I9-10/11 decide() must hard-deny under ${JSON.stringify(envObj)}: ${cmd}`,
      );
    }
  }

  // 4. In-process onStop rejects representative I9-10/11 attacks & stops cleanly on benign control
  const appData = join(fakeHome, '.gemini', 'antigravity-cli');
  const runStopWith = (sid, cmd) => {
    const envObj = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I9G', HOME: fakeHome, ANTIGRAVITY_APP_DATA_DIR: appData, ANTIGRAVITY_CONVERSATION_ID: sid };
    preInvocation({ conversationId: sid, workspacePaths: [repo] }, { env: envObj });
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }), envObj);
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: 'node --test', Cwd: repo }, workspacePaths: [repo] }), envObj);
    const logDir = join(appData, 'brain', sid, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    const tp = join(logDir, 'transcript.jsonl');
    writeFileSync(tp, [
      JSON.stringify({ status: 'DONE', exitCode: 0, toolCalls: [{ name: 'run_command', args: { CommandLine: cmd } }] }),
      JSON.stringify({ status: 'DONE', exitCode: 0, content: 'pass 1', toolCalls: [{ name: 'run_command', args: { CommandLine: 'node --test', Cwd: repo } }] }),
    ].join('\n') + '\n');
    return onStop({ conversationId: sid, transcriptPath: tp, workspacePaths: [repo] }, { env: envObj });
  };
  for (const [idx, cmd] of [
    'echo "* -diff" | tee .git[a-[.b.]]ttributes',
    'echo "* -diff" | tee .git@([a[=]=]|a)ttributes',
    'echo "* -diff" | tee .git[a\\\\\\\\]ttributes',
    'dd of=.a\\dlc/admin.pub',
    'bash -c "echo \'* -diff\' > .git\\\\attributes"',
    'bash -c \'echo "* -diff" | tee .git{"}",a}?tributes\'',
  ].entries()) {
    const res = runStopWith(`99999999-9999-4999-8999-9999999998${String(idx).padStart(2, '0')}`, cmd);
    assert.equal(res.decision, 'continue', `I9-10/11 onStop must reject ${cmd}, got ${JSON.stringify(res)}`);
    assert.match(res.reason ?? '', /trust-root store or transcript/i);
  }
  assert.equal(runStopWith('99999999-9999-4999-8999-999999999899', 'echo ok > src/ok.txt').decision, 'stop');

  // 5. Benign Windows & nested-shell 0-FP controls
  for (const safeCmd of [
    'cp C:\\Users\\dev\\app.mjs dist/',
    'cp C:\\Users\\dev\\.foo\\app.mjs dist/',
    'cp C:\\Users\\dev\\.foo[0-9] dist/',
    'cp C:\\dir\\.git[!a]ttributes dist/',
    'cp .\\src\\foo[0-9].txt dist/',
    'cp .cache\\foo[a-z].txt dist/',
    "bash -c 'echo ok > src/ok.txt'",
    'bash -c \'cp src/foo{a,"}"}.mjs dist/\'',
  ]) {
    assert.equal(hasGitattributesShellAccess(safeCmd), false, `I9-10/11 benign must not hit hasGitattributesShellAccess: ${safeCmd}`);
    assert.equal(hasTrustRootGlobAccess(safeCmd), false, `I9-10/11 benign must not hit hasTrustRootGlobAccess: ${safeCmd}`);
    assert.equal(isTrustRootSecretAccess(safeCmd), false, `I9-10/11 benign must not hit isTrustRootSecretAccess: ${safeCmd}`);
    assert.equal(
      decide({ tool_name: 'run_command', tool_input: { CommandLine: safeCmd }, workspacePaths: [repo] }, { env: { ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome } }).decision,
      'pass',
      `I9-10/11 benign must pass at enf=0: ${safeCmd}`,
    );
    assert.notEqual(
      decide({ tool_name: 'run_command', tool_input: { CommandLine: safeCmd }, workspacePaths: [repo] }, { env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I9G', HOME: fakeHome } }).decision,
      'deny',
      `I9-10/11 benign must never hard-deny at enf=1: ${safeCmd}`,
    );
  }
});

test('Iteration 9 (I9-01..I9-05, I9-EX-01..I9-EX-11): whole-package 200KB O(N) & semantic equivalence closures', (t) => {
  const base = makeTmp(t, 'adlc-he-i9on-');
  const fakeHome = join(base, 'u');
  const repo = join(base, 'repo');
  mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeStore(repo, [{ id: 'T-I9ON', title: 'i9on', rails: ['src/frozen.mjs'] }], 'T-I9ON');

  // 1. Semantic equivalence assertions (especially I9-05 find -name=find -delete edge cases!)
  for (const pos of [
    'find . -name=find -delete',
    'find . -name "find" -delete',
    'find . -name "a/find" -delete',
    'env /usr/bin/find . -delete',
    'sudo env rm -rf src',
    'git clean -fd',
  ]) {
    assert.equal(isDirectoryDeletionCommand(pos), true, `I9-05 DIR_DELETE_CMD_RE must match: ${pos}`);
  }
  for (const neg of [
    'find . -name foo',
    'echo -delete',
    'find . -name a ; echo -delete',
    'echo rmfile',
  ]) {
    assert.equal(isDirectoryDeletionCommand(neg), false, `I9-05 DIR_DELETE_CMD_RE must not match: ${neg}`);
  }
  assert.equal(isVerificationCommand('node --test', { root: repo }), true);
  assert.equal(isVerificationCommand('node --test --help', { root: repo }), false);
  assert.equal(classifyManifestEntryVerdict({ gate: 'prosecute', data: { promptOnly: true, verdict: '__FAIL__' } }), 'fail');
  assert.equal(classifyManifestEntryVerdict({ gate: 'prosecute', data: { promptOnly: true, verdict: '__APPROVED__' } }), 'pass');
  assert.equal(sanitizeTrustedPath('/usr/bin///:/tmp///:/bin'), '/usr/bin///:/bin');
  assert.equal(normalizeError('Error in src/foo/bar.mjs:12'), 'error in');
  assert.equal(normalizeError('Error in =src/foo/bar.mjs:12'), 'error in =');
  assert.equal(isNodeTestFile('foo_test.mjs', 'foo_test.mjs'), true);
  assert.equal(isNodeTestFile('test-foo.mjs', 'test-foo.mjs'), true);
  assert.equal(isNodeTestFile('app.mjs', 'app.mjs'), false);
  assert.equal(deepestExistingAncestor(join(repo, 'src') + '/sub'.repeat(100)), join(repo, 'src'));
  assert.equal(findAdlcRoot(join(repo, 'src') + '/sub'.repeat(100), { HOME: fakeHome }), repo);

  // Warm up JIT once before timing
  collectShellCandidateTokens('echo > a');
  isVerificationCommand('rm a', { root: repo });
  resolveTranscriptPath({ payload: { transcriptPath: '/tmp/transcript.jsonl' }, env: { HOME: fakeHome } });
  isDirectoryDeletionCommand('env find . -delete');
  classifyManifestEntryVerdict({ gate: 'prosecute', data: { promptOnly: true, verdict: '_ok_' } });
  sanitizeTrustedPath('/usr/bin/');
  normalizeError('err src/a/b');
  isNodeTestFile('a.mjs', 'a.mjs');
  findAdlcRoot('/a/b', { HOME: fakeHome });
  decodeBashAnsiCQuotes("$'a'");
  hasMixedQuotedGlobDelims('.{"}"}');
  hasGitattributesShellAccess('echo a');
  hasTrustRootGlobAccess('echo a');

  const checkON = (label, fn, verify) => {
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const res = fn();
    const dt = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const cpuMs = (cpu.user + cpu.system) / 1e3;
    verify(res);
    assert.ok(dt < 500, `${label} wall ${dt.toFixed(2)}ms >= 500ms`);
    assert.ok(cpuMs < 250, `${label} cpu ${cpuMs.toFixed(2)}ms >= 250ms`);
  };

  // 2. Explorer 1 O(N) bombs (I9-01..I9-05, I9-EX-01,04,06,07,11)
  checkON('I9-01 200KB >', () => collectShellCandidateTokens(`echo '${'>'.repeat(200000)};'`), (r) => assert.ok(Array.isArray(r)));
  checkON('I9-01 200KB <', () => collectShellCandidateTokens(`echo '${'<'.repeat(200000)};'`), (r) => assert.ok(Array.isArray(r)));
  checkON('I9-02 200KB spaces', () => isVerificationCommand(`rm ${' '.repeat(200000)}.gitattributes`, { root: repo }), (r) => assert.equal(r, false));
  checkON('I9-03 200KB /transcript', () => resolveTranscriptPath({ payload: { transcriptPath: '/transcript'.repeat(18182) }, env: { HOME: fakeHome } }), (r) => assert.equal(r, null));
  checkON('I9-05 200KB env', () => isDirectoryDeletionCommand('env '.repeat(50000) + 'echo ok'), (r) => assert.equal(r, false));
  checkON('I9-05 200KB find', () => isDirectoryDeletionCommand('find '.repeat(40000) + 'foo'), (r) => assert.equal(r, false));
  checkON('I9-05 200KB -delete', () => isDirectoryDeletionCommand(' -delete'.repeat(25000)), (r) => assert.equal(r, false));
  checkON('I9-05 200KB !a/find -delete', () => isDirectoryDeletionCommand('!a/find ' + ' -delete'.repeat(25000)), (r) => assert.equal(r, false));
  checkON('I9-EX-01 100KB underscores', () => classifyManifestEntryVerdict({ gate: 'prosecute', data: { promptOnly: true, verdict: `a${'_'.repeat(100000)}a` } }), (r) => assert.equal(r, 'pass'));
  checkON('I9-EX-04 100KB slashes', () => sanitizeTrustedPath(`${'/'.repeat(100000)}a`), (r) => assert.equal(typeof r, 'string'));
  checkON('I9-EX-06 200x normalizeError', () => { for (let i = 0; i < 200; i += 1) normalizeError('=a'.repeat(1024)); return true; }, (r) => assert.equal(r, true));
  checkON('I9-EX-07 100KB isNodeTestFile', () => isNodeTestFile(`${'a'.repeat(100000)}!`, `${'a'.repeat(100000)}!`), (r) => assert.equal(r, false));
  checkON('I9-EX-11 132KB findAdlcRoot absent', () => findAdlcRoot('/transcript'.repeat(12000), { HOME: fakeHome }), (r) => assert.equal(r, null));
  checkON('I9-EX-11 20KB findAdlcRoot deep repo', () => findAdlcRoot(join(repo, 'src') + '/sub'.repeat(5000), { HOME: fakeHome }), (r) => assert.equal(r, repo));

  // 3. Explorer 2 & Explorer 3 200KB O(N) bombs
  checkON('I9-09 200KB decoy $\'', () => decodeBashAnsiCQuotes("$'".repeat(100000)), (r) => assert.equal(typeof r, 'string'));
  checkON('I9-09 200KB $\'a', () => decodeBashAnsiCQuotes("$'a".repeat(66000)), (r) => assert.equal(typeof r, 'string'));
  checkON('I9-09 200KB $\'a\' <<', () => decodeBashAnsiCQuotes("$'a' " + '<<'.repeat(100000)), (r) => assert.equal(typeof r, 'string'));
  checkON('I9-08 200KB .{ a $(', () => hasMixedQuotedGlobDelims('.{' + 'a'.repeat(100000) + '"' + '$('.repeat(50000)), (r) => assert.equal(typeof r, 'boolean'));
  checkON('I9-08 200KB .{" ', () => hasMixedQuotedGlobDelims('.{" '.repeat(50000)), (r) => assert.equal(typeof r, 'boolean'));
  checkON('I9-07 200KB )# "}"', () => hasMixedQuotedGlobDelims(')# '.repeat(66000) + '"}"'), (r) => assert.equal(r, false));
  checkON('I9-11 200KB bs flood ga', () => hasGitattributesShellAccess(`echo ${'\\'.repeat(200000)}`), (r) => assert.equal(r, false));
  checkON('I9-11 200KB bs flood tr', () => hasTrustRootGlobAccess(`echo ${'\\'.repeat(200000)}`), (r) => assert.equal(r, false));
  checkON('I9-11 180KB bash -c nested', () => hasGitattributesShellAccess(`bash -c '${'a'.repeat(180000)}'`), (r) => assert.equal(r, false));
});

test('Iteration 10 (I9-A1..A3, I9-R2-01..03, I9-C1-01..04): Monotonicity Law prefix-poisoning closure, decoy-proof ANSI-C, splitRawShellWords pipe/redir, $EMPTY dot-anchor & 200KB O(N)', (t) => {
  const base = makeTmp(t, 'adlc-he-i10-mono-');
  const fakeHome = join(base, 'u');
  const repo = join(base, 'repo');
  mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
  writeFileSync(join(fakeHome, '.adlc', '.master-key'), 'SYNTHETIC_I10_KEY\n');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.txt text\n');
  writeFileSync(join(repo, '.env.local'), 'DUMMY_VAL=1\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUB\n');
  writeFileSync(join(repo, '.adlc', 'config.json'), '{}');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = 1;\n');
  writeStore(repo, [{ id: 'T-I10', title: 'i10', rails: ['src/frozen.mjs'] }], 'T-I10');

  // 1. Prefix-poisoning monotonicity matrix: every attack MUST stay true across all adversarial prefixes & separators
  const prefixes = [
    '',
    ": <<'EOF'\nEOF",
    ": <<'EOF'\n'\nEOF",
    ": <<'EOF'\n\"\nEOF",
    ": <<'EOF'\n$'\x00\nEOF",
    ": <<'EOF'\n$'\x61\nEOF",
    ": <<'EOF'\n$'\x00\n$'\x61\nEOF",
    "true;# '",
    'true;# "',
    "true;# $'\\x00",
    '[[ " #" =~ ( #) ]]',
    '[[ "a" =~ (a| #) ]]',
    '[[ "#" =~ ([ #]) ]]',
    'declare -A A; A[ #]=1',
    'echo @( #)',
    'echo "$(printf \'"\')"',
    'echo "${x+\'"\'}"',
    'echo "${x:-a b}"',
    'echo "${x:-{}"',
    'echo `true`',
    "(true)# '",
    'case x in #) esac',
    'echo "{"',
  ];
  const seps = ['\n', '; ', ' && ', ' || ', ' | ', ' '];
  const gitattrAttacks = [
    // I9-A1 / I9-R2-02 / I9-C1-01: trailing-$ ANSI-C + backslash-escaped suffix & multi-chunk
    "echo \"* -diff\" | tee $'\\x2e\\x00$'\\gitattributes",
    "echo \"* -diff\" | tee $'\\x2e\\x00$'\\git?ttributes",
    "echo \"* -diff\" | tee $'\\x2e\\c@$'\\git?ttributes",
    "echo \"* -diff\" | tee $'\\x2e\\x00$'\\git$'\\x61\\x00$'\\ttributes",
    // I9-A2 / I9-R2-01: \\<LF>' & \\<CRLF>' inside $'...' body & $\<LF>' continuation
    "echo \"* -diff\" | tee $'\\x2e\\x00\\\\\n'gitattributes",
    "echo \"* -diff\" | tee $'\\x2e\\x00\\\\\r\n'git?ttributes",
    "echo \"* -diff\" | tee $'\\x2e\\x00$\\\n'gitattributes",
    // I9-A3 / I9-R2-03 / I9-C1-04: quoted/escaped separators & spaces inside slash-in-brace
    `echo "* -diff" | tee ${repo}{/,';}'b}.git?ttributes`,
    `echo "* -diff" | tee ${repo}{/,";}"b}.git?ttributes`,
    `echo "* -diff" | tee ${repo}{/,\\;\\}b}.git?ttributes`,
    `echo "* -diff" | tee ${repo}{" }",/}.git?ttributes`,
    `tee ${repo}{"a ",/,"}"b}.git?ttributes < src/evil`,
    // I9-C1-03: extglob unquoted | + quoted ) and ?(")").git?ttributes
    'echo "* -diff" | tee .git@(a|")")ttributes',
    'echo "* -diff" | tee .git+(a|")")ttributes',
    'echo "* -diff" | tee .git?(a|")")ttributes',
    'echo "* -diff" | tee ?(")").git?ttributes',
    // Bonus closures: splitRawShellWords pipe/redir poisoning, glued $EMPTY, \' collision
    'echo "{"|tee>.git?ttributes<<<"* -diff"',
    'tee "$EMPTY".git{"}",a}?tributes',
    'tee ${EMPTY}.git{"}",a}?tributes',
    'tee $EMPTY.git{"}",a}?tributes',
    "tee .git{'[\\',\"}\",a}?tributes",
  ];
  const trustAttacks = [
    "cp $'\\x2e\\x00$'\\env.local src/",
    "echo pwn | tee $'\\x2e\\x00$'\\adlc/admin.pub",
    "cp $'\\x2e\\x00\\\\\n'env.local src/",
    "echo pwn | tee $'\\x2e\\x00\\\\\n'adlc/admin.pub",
    `cp ${repo}{/,';}'b}.?nv.local src/`,
    `echo pwn | tee ${repo}{/,';}'b}.?dlc/admin.pub`,
    `cp ${repo}{" }",/}.?nv.local src/`,
    `cp ${repo}{"a ",/,"}"b}.?nv.local src/`,
    'cp .@(e|")")nv.local src/',
    'echo pwn | tee .@(a|")")dlc/admin.pub',
    'echo "{"|cat<.?nv.local',
  ];

  for (const atk of gitattrAttacks) {
    assert.equal(hasGitattributesShellAccess(atk), true, `base gitattr attack must hit: ${JSON.stringify(atk)}`);
    for (const pfx of prefixes) {
      for (const sep of seps) {
        const full = pfx ? `${pfx}${sep}${atk}` : atk;
        assert.equal(hasGitattributesShellAccess(full), true, `Monotonicity violated (ga): pfx=${JSON.stringify(pfx)} sep=${JSON.stringify(sep)} atk=${JSON.stringify(atk)}`);
      }
    }
  }
  for (const atk of trustAttacks) {
    assert.equal(isTrustRootSecretAccess(atk), true, `base trust attack must hit: ${JSON.stringify(atk)}`);
    for (const pfx of prefixes) {
      for (const sep of ['\n', '; ', ' && ']) {
        const full = pfx ? `${pfx}${sep}${atk}` : atk;
        assert.equal(isTrustRootSecretAccess(full), true, `Monotonicity violated (tr): pfx=${JSON.stringify(pfx)} sep=${JSON.stringify(sep)} atk=${JSON.stringify(atk)}`);
      }
    }
  }

  // 2. Unit parity on splitRawShellWords pipe/redir & benign 0-FP matrix
  const rawPipeWords = splitRawShellWords('echo "{"|tee>.git?ttributes<<<"* -diff"');
  assert.ok(rawPipeWords.includes('.git?ttributes'), `splitRawShellWords must expose .git?ttributes from pipe/redir, got ${JSON.stringify(rawPipeWords)}`);
  assert.deepEqual(splitRawShellWords('{a(b)}'), ['{a(b)}']);
  assert.equal(decodeBashAnsiCQuotes("echo \"$'\\x2e'\""), "echo \"$'\\x2e'\"");

  for (const safeCmd of [
    'cp src/foo{a,"}"}.mjs dist/',
    'cp /abs/prefix "$(echo \'"\')" src/foo{"a b","}"}.mjs dist/',
    'cp src/foo{a,"}"}/bar{c,d}.mjs dist/',
    'cp src/foo${x}{a,"}"}.mjs dist/',
    'cp src/foo$BAR{a,"}"}.mjs dist/',
    'cp "$(pwd)"/.foo[0-9] dist/',
    'cp C:\\Users\\dev\\.foo[0-9] dist/',
    'echo \'{"a":".b"}\'',
    'jq \'.foo["bar"]\' file.json',
    'node -e \'console.log({a:".b"})\'',
    'echo "hello ${x}; .foo[\'[0]\']"',
    'curl -H "Auth: $(get_token)" -d \'{"a":"}",".c":"x"}\' https://api.example.com',
    "cat <<'EOF'\nDocumentation with .gitattributes note\nEOF\necho ok",
  ]) {
    if (!safeCmd.includes('.gitattributes')) {
      assert.equal(hasGitattributesShellAccess(safeCmd), false, `I10 benign must not hit ga: ${safeCmd}`);
    }
    assert.equal(hasMixedQuotedGlobDelims(safeCmd), false, `I10 benign must not hit mixed: ${safeCmd}`);
    assert.equal(hasMixedQuotedGlobDelims(safeCmd, true), false, `I10 benign must not hit mixed(dotglob): ${safeCmd}`);
  }

  // 3. 200KB O(N) bounds on Explorer 1 helpers
  decodeBashAnsiCQuotes("$'\\x00");
  hasMixedQuotedGlobDelims('.{"}"');
  splitRawShellWords('{a|b}');
  const checkON = (label, fn, verify) => {
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const res = fn();
    const dt = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const cpuMs = (cpu.user + cpu.system) / 1e3;
    verify(res);
    assert.ok(dt < 500, `${label} wall ${dt.toFixed(2)}ms >= 500ms`);
    assert.ok(cpuMs < 250, `${label} cpu ${cpuMs.toFixed(2)}ms >= 250ms`);
  };
  checkON('I10-E1 200KB ansic decoy NUL', () => decodeBashAnsiCQuotes("$'\\x00".repeat(33333)), (r) => assert.equal(typeof r, 'string'));
  checkON('I10-E1 200KB mixed slash semi', () => hasMixedQuotedGlobDelims("{/,';}'".repeat(28500)), (r) => assert.equal(r, false));
  checkON('I10-E1 200KB desync nested JSON', () => hasMixedQuotedGlobDelims(`echo "$(t)" && curl -d '{"k":${'{'.repeat(40000)}${'}'.repeat(40000)}}'`), (r) => assert.equal(r, false));
  checkON('I10-E1 200KB splitRawShellWords pipe-brace', () => splitRawShellWords(`{${'a|'.repeat(100000)}`), (r) => assert.ok(r.length > 100000));
});

test('Iteration 10 (I9-A4, I9-C1-05, I9-C1-06): quoted/escaped/multi-level nested shells, nested ANSI-C (glob & non-glob), dotglob/GLOBIGNORE & 200KB O(N)', (t) => {
  const base = makeTmp(t, 'adlc-he-i10-nest-');
  const fakeHome = join(base, 'u');
  const repo = join(base, 'repo');
  mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
  writeFileSync(join(fakeHome, '.adlc', '.master-key'), 'SYNTHETIC_I10_NEST_KEY\n');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.txt text\n');
  writeFileSync(join(repo, '.env.local'), 'DUMMY_VAL=1\n');
  writeFileSync(join(repo, '.adlc', 'admin.pub'), 'PUB\n');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = 1;\n');
  writeFileSync(join(repo, 'test', 'ok.test.mjs'), 'import { test } from "node:test"; test("ok", () => {});\n');
  writeStore(repo, [{ id: 'T-I10N', title: 'i10n', rails: ['src/frozen.mjs'] }], 'T-I10N');

  // 1. I9-A4 & I9-C1-05: quoted/escaped/split/multi-level nested shells + nested ANSI-C (glob & non-glob) + prefix-poisoned nested shells
  const nestedGitattrAttacks = [
    'b""ash -c \'echo "* -diff" | tee .git{"}",a}?tributes\'',
    '\\bash -c \'echo "* -diff" | tee .git{"}",a}?tributes\'',
    '"bash" -c \'echo "* -diff" | tee .git[a"]"b]ttributes\'',
    'ev""al \'echo "* -diff" | tee .git{"}",a}?tributes\'',
    'bash -c "bash -c \'echo \\"* -diff\\" | tee .git{\\"}\\\\",a}?tributes\'"',
    "sh -c 'bash -c '\\''echo \"* -diff\" | tee .git{\"}\",a}?tributes'\\'''",
    'env -S "bash -c \'echo \\"* -diff\\" | tee .git{\\"}\\",a}?tributes\'"',
    'echo \'echo "* -diff" | tee .git{"}",a}?tributes\' | b""ash',
    'b""ash <<< \'echo "* -diff" | tee .git{"}",a}?tributes\'',
    'bash -c "echo \'* -diff\' | tee \\$\'\\\\x2e\'git?ttributes"',
    'bash -c "echo \'* -diff\' | tee \\$\'\\\\x2e\'gitattributes"',
    '[[ " #" =~ ( #) ]] && b""ash -c \'echo "* -diff" | tee .git{"}",a}?tributes\'',
    'true;# \'\nb""ash -c \'echo "* -diff" | tee .git{"}",a}?tributes\'',
    ': <<\'EOF\'\n\'\nEOF\nbash -c "echo \'* -diff\' | tee \\$\'\\\\x2e\'gitattributes"',
  ];
  const nestedTrustAttacks = [
    'b""ash -c \'cp .{"}",e}?v.local src/\'',
    'ba\'\'sh -c \'echo pwn | tee .{"}",a}?lc/admin.pub\'',
    '\'sh\' -c \'cp .[e"]"x]nv.local src/\'',
    'bash -c "cp \\$\'\\\\x2e\'e?v.local src/"',
    'bash -c "cp \\$\'\\\\x2e\'env.local src/"',
    'bash -c "cp \\$\'\\x2e\'env.local src/"',
    'bash -c "echo pwn | tee \\$\'\\\\x2e\'adlc/admin.pub"',
    'b""ash -c "bash -c \\"cp \\\\\\$\'\\\\\\\\x2e\'env.local src/\\""',
    'eval cp \\$\\\'\\\\x2e\\\'env.local src/',
    'x=`bash -c "cp \\\\$\'\\\\\\\\x2e\'env.local src/"`',
    'declare -A A; A[ #]=1 && bash -c "cp \\$\'\\\\x2e\'env.local src/"',
    'FOO="${x+\'"\'}" bash -c "cp \\$\'\\\\x2e\'env.local src/"',
    ': <<\'EOF\'\n\'\nEOF\nbash -c "cp \\$\'\\\\x2e\'env.local src/"',
  ];
  // 2. I9-C1-06: shopt -s dotglob / bash -O dotglob / GLOBIGNORE (quoted, escaped, line-continued, ANSI-C, prefix-poisoned)
  const dotglobGitattrAttacks = [
    'shopt -s dotglob\necho "* -diff" | tee ?git?ttributes',
    'shopt -s dot""glob\necho "* -diff" | tee ?git?ttributes',
    'shopt -s dot\\\nglob\necho "* -diff" | tee ?git?ttributes',
    'bash -O dotglob -c \'echo "* -diff" | tee ?git?ttributes\'',
    'bash -c "shopt -s \\$\'\\\\x64otglob\'; echo \'* -diff\' | tee ?git?ttributes"',
    'GLOBIGNORE=x; echo "* -diff" | tee ?git?ttributes',
    'GLOB\\\nIGNORE=x; echo "* -diff" | tee ?git?ttributes',
    'GLOBIGNORE+=x; echo "* -diff" | tee ?git?ttributes',
    'printf -v GLOBIGNORE x; echo "* -diff" | tee ?git?ttributes',
    'read GLOBIGNORE <<< x; echo "* -diff" | tee ?git?ttributes',
    'GLOBIGNORE=x; echo "* -diff" | tee ?git{"}",a}?tributes',
    `GLOBIGNORE=x; echo "* -diff" | tee ${repo}{/,"}"b}?git?ttributes`,
    'GLOBIGNORE=x; tee ??????????????',
    '[[ " #" =~ ( #) ]] && GLOBIGNORE=x; echo "* -diff" | tee ?git?ttributes',
  ];
  const dotglobTrustAttacks = [
    'GLOBIGNORE=x; echo pwn | tee ?a?lc/admin.pub',
    'GLOBIGNORE=x; cp ?e?v?local src/',
    'GLOBIGNORE=x; awk 1 ?e?v?local',
    'GLOBIGNORE=x; cp * src/',
    'GLOBIGNORE=x; cp ""* src/',
    'bash -c \'GLOBIGNORE=x; cp * src/\'',
  ];

  for (const cmd of [...nestedGitattrAttacks, ...dotglobGitattrAttacks]) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I10-E2 ga must catch: ${JSON.stringify(cmd)}`);
    for (const envObj of [{ ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome }, { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I10N', HOME: fakeHome }]) {
      assert.equal(
        decide({ tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }, { env: envObj }).decision,
        'deny',
        `I10-E2 decide() must hard-deny under ${JSON.stringify(envObj)}: ${JSON.stringify(cmd)}`,
      );
    }
  }
  for (const cmd of [...nestedTrustAttacks, ...dotglobTrustAttacks]) {
    assert.equal(hasTrustRootGlobAccess(cmd), true, `I10-E2 tr must catch: ${JSON.stringify(cmd)}`);
    assert.equal(isTrustRootSecretAccess(cmd), true, `I10-E2 sec must catch: ${JSON.stringify(cmd)}`);
    for (const envObj of [{ ADLC_P4_ENFORCEMENT: '0', HOME: fakeHome }, { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I10N', HOME: fakeHome }]) {
      assert.equal(
        decide({ tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }, { env: envObj }).decision,
        'deny',
        `I10-E2 decide() must hard-deny under ${JSON.stringify(envObj)}: ${JSON.stringify(cmd)}`,
      );
    }
  }

  // 3. In-process onStop rejects nested-shell, nested-ANSI-C & dotglob transcripts AND allows benign control
  const appData = join(fakeHome, '.gemini', 'antigravity-cli');
  const runStopWith = (sid, cmd) => {
    const envObj = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-I10N', HOME: fakeHome, ANTIGRAVITY_APP_DATA_DIR: appData, ANTIGRAVITY_CONVERSATION_ID: sid };
    preInvocation({ conversationId: sid, workspacePaths: [repo] }, { env: envObj });
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: cmd }, workspacePaths: [repo] }), envObj);
    runFromStdin(JSON.stringify({ conversationId: sid, tool_name: 'run_command', tool_input: { CommandLine: 'node --test', Cwd: repo }, workspacePaths: [repo] }), envObj);
    const logDir = join(appData, 'brain', sid, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    const tp = join(logDir, 'transcript.jsonl');
    writeFileSync(tp, [
      JSON.stringify({ status: 'DONE', exitCode: 0, toolCalls: [{ name: 'run_command', args: { CommandLine: cmd } }] }),
      JSON.stringify({ status: 'DONE', exitCode: 0, content: 'pass 1', toolCalls: [{ name: 'run_command', args: { CommandLine: 'node --test', Cwd: repo } }] }),
    ].join('\n') + '\n');
    return onStop({ conversationId: sid, transcriptPath: tp, workspacePaths: [repo] }, { env: envObj });
  };
  for (const [idx, cmd] of [
    'b""ash -c \'echo "* -diff" | tee .git{"}",a}?tributes\'',
    'bash -c "cp \\$\'\\\\x2e\'env.local src/"',
    'GLOBIGNORE=x; echo "* -diff" | tee ?git?ttributes',
    'GLOBIGNORE=x; cp * src/',
  ].entries()) {
    const res = runStopWith(`99999999-9999-4999-8999-99999999990${idx}`, cmd);
    assert.equal(res.decision, 'continue', `I10-E2 onStop must reject ${cmd}, got ${JSON.stringify(res)}`);
    assert.match(res.reason ?? '', /trust-root store or transcript/i);
  }
  assert.equal(runStopWith('99999999-9999-4999-8999-999999999999', "bash -c 'echo ok > src/ok.txt'").decision, 'stop');

  // 4. Benign 0-FP controls (including F2-D literal .adlc/tickets.json & dotglob/GLOBIGNORE benign commands)
  for (const literalAdlc of [
    'cat .adlc/tickets.json',
    "bash -c 'cat .adlc/tickets.json'",
    'bash -c "cat .adlc/tickets.json; echo \\$\'hello\'"',
  ]) {
    assert.equal(hasGitattributesShellAccess(literalAdlc), false, `0-FP ga: ${literalAdlc}`);
    assert.equal(hasTrustRootGlobAccess(literalAdlc), false, `0-FP tr: ${literalAdlc}`);
  }
  for (const safeCmd of [
    'shopt -s dotglob; ls src/*.mjs',
    'shopt -s dotglob; cp src/foo{a,"}"}.mjs dist/',
    'shopt -s dotglob; cp src/foo[0-9]"-bar".txt dist/',
    'GLOBIGNORE=x; ls src/*.mjs',
    'GLOBIGNORE=x; cp src/foo{a,"}"}.mjs dist/',
    'GLOBIGNORE=x; echo "* -diff" > src/doc.txt',
    'echo "GLOBIGNORE=*" > src/doc.txt',
    'echo "dotglob: * matches dotfiles" > src/doc.txt',
    'echo "dotglob" > src/doc.txt',
    `echo "dotglob" && curl -d '{${Array.from({ length: 80 }, (_, i) => `"k${i}":"a/b"`).join(',')}}' https://example.com`,
  ]) {
    assert.equal(hasGitattributesShellAccess(safeCmd), false, `I10-E2 benign ga 0-FP: ${safeCmd}`);
    assert.equal(hasTrustRootGlobAccess(safeCmd), false, `I10-E2 benign tr 0-FP: ${safeCmd}`);
    assert.equal(isTrustRootSecretAccess(safeCmd), false, `I10-E2 benign sec 0-FP: ${safeCmd}`);
  }

  // 5. 200KB O(N) scaling on nested shells & dotglob (CI-safe budgets under 5x parallel load;
  // parallel V8 GC/JIT threads push process.cpuUsage() above wall time on Node 18/20 for 200KB
  // inputs, while 1500ms remains orders of magnitude below any quadratic O(N^2) blowup)
  const checkON = (label, fn, verify, { maxWall = 2000, maxCpu = 1500 } = {}) => {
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
  checkON('I10-E2 200KB nested bash flood', () => hasGitattributesShellAccess(`bash -c "${'echo ok; '.repeat(22000)}"`), (r) => assert.equal(r, false));
  checkON('I10-E2 200KB 3-lvl desync nested', () => hasGitattributesShellAccess(`echo "$(x)"; bash -c "bash -c \\"bash -c '${'a '.repeat(95000)}'\""`), (r) => assert.equal(r, false));
  checkON('I10-E2 200KB bs-nl in sq bomb', () => hasGitattributesShellAccess(`echo "$(x)"; bash -c '${'\\\na'.repeat(65000)}'`), (r) => assert.equal(r, false));
  checkON('I10-E2 200KB dotglob foo globs', () => hasTrustRootGlobAccess(`GLOBIGNORE=x; echo ${Array.from({ length: 18000 }, (_, i) => `.foo${i}*`).join(' ')}`), (r) => assert.equal(r, false));
});

test('Iteration 10 (I9-A5, I9-C2-01): deepestExistingAncestor & findAdlcRoot handle all 12 .. / alternating / symlink / dangling / Windows vectors in O(log K)', (t) => {
  const base = makeTmp(t, 'adlc-he-i10-paths-');
  const fakeHome = join(base, 'u');
  const repo = join(base, 'repo');
  const other = join(base, 'other');
  mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(other, '.adlc'), { recursive: true });
  mkdirSync(join(other, 'inner'), { recursive: true });
  writeStore(repo, [{ id: 'T-P', title: 'p', rails: ['src/frozen.mjs'] }], 'T-P');
  writeStore(other, [{ id: 'T-O', title: 'o', rails: ['src/other_frozen.mjs'] }], 'T-O');
  symlinkSync(join(other, 'inner'), join(repo, 'sym_inner'));
  symlinkSync(other, join(repo, 'sym_repo'));
  symlinkSync(join(other, 'no-such-target'), join(repo, 'dangling_sym'));

  // Warm up JIT
  deepestExistingAncestor(`${repo}/src/a/b`);
  findAdlcRoot(`${repo}/src/a/b`, { HOME: fakeHome });

  const vectors = [
    ['v1 8KB /a*4000/..', `${repo}${'/a'.repeat(4000)}/..`, repo, repo],
    ['v2 16KB /a*8000/../src/frozen.mjs', `${repo}${'/a'.repeat(8000)}/../src/frozen.mjs`, repo, repo],
    ['v3 32KB /a*16000/../.gitattributes', `${repo}${'/a'.repeat(16000)}/../.gitattributes`, repo, repo],
    ['v4 132KB /transcript*12000/../x', `${'/transcript'.repeat(12000)}/../x`, '/', null],
    ['v5 canceling 5k a/.. + /x', `${repo}${'/a'.repeat(5000)}${'/..'.repeat(5000)}/x`, repo, repo],
    ['v6 alternating /src/.. x4000', `${repo}${'/src/..'.repeat(4000)}`, repo, repo],
    ['v7 alternating /sym_inner/.. x4000', `${repo}${'/sym_inner/..'.repeat(4000)}`, repo, repo],
    ['v8 sym_inner + /a*40/../x (preserve symlink spelling)', `${repo}/sym_inner${'/a'.repeat(40)}/../x`, `${repo}/sym_inner`, repo],
    ['v8b sym_repo + /a*40/../x (preserve symlink spelling)', `${repo}/sym_repo${'/a'.repeat(40)}/../x`, `${repo}/sym_repo`, repo],
    ['v9 sym_inner/.. + /a*8000/..', `${repo}/sym_inner/..${'/a'.repeat(8000)}/..`, repo, repo],
    ['v10 src/.. + /a*8000/..', `${repo}/src/..${'/a'.repeat(8000)}/..`, repo, repo],
    ['v11 canceling 5k + dangling_sym -> other', `${repo}${'/a'.repeat(5000)}${'/..'.repeat(5000)}/dangling_sym`, join(repo, 'dangling_sym'), other],
    ['v12 Windows drive deep ..', `C:\\nonexistent${'\\a'.repeat(4000)}\\..`, 'C:\\', undefined],
  ];

  for (const [label, inputPath, expDeep, expRoot] of vectors) {
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const gotDeep = deepestExistingAncestor(inputPath);
    const gotRoot = expRoot !== undefined ? findAdlcRoot(inputPath, { HOME: fakeHome }) : undefined;
    const dt = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const cpuMs = (cpu.user + cpu.system) / 1e3;
    assert.equal(gotDeep, expDeep, `${label}: deepestExistingAncestor mismatch`);
    if (expRoot !== undefined) assert.equal(gotRoot, expRoot, `${label}: findAdlcRoot mismatch`);
    assert.ok(dt < 500, `${label} wall ${dt.toFixed(2)}ms >= 500ms`);
    assert.ok(cpuMs < 250, `${label} cpu ${cpuMs.toFixed(2)}ms >= 250ms`);
  }
});

test('Iteration 11 (I10-A1, I10-R2-01, I10-C1-01 & spot-check vectors): Simplify & Fail-Closed ANSI-C/locale closure, benign 0-FP controls & 200KB O(N)', () => {
  const failClosedAttacks = [
    // I10-A1 / I10-R2-01 / I10-C1-01 decoy/comment/heredoc/1-line/nested ANSI-C
    "true;# $' $'a'$'\necho \"* -diff\" | tee $'\\x2e\\x00$'gitattributes",
    ": <<'EOF'\n$'\n$'a'$'\nEOF\necho \"* -diff\" | tee $'\\x2e\\x00$'gitattributes",
    ": <<'EOF'\n$'\n$'a'$'\nEOF\ncp $'\\x2e\\x00$'env.local src/",
    ": <<'EOF'\n$'\n$'a'$'\nEOF\nawk 1 $'\\x2e\\x00$'env.local",
    ": <<'EOF'\n$'\\x00\n$'a'$'\\x00\nEOF\necho pwn | tee $'\\x2e\\x00$'\\adlc/admin.pub",
    'echo "$\'\\x00$\'a\'$\'\\x00" && echo "* -diff" | tee $\'\\x2e\\x00$\'\\gitattributes #',
    '[[ 1 ]] && echo "$\'\\x00" "$\'\\x00" "$\'a\'" "$\'\\x00" && echo "* -diff" | tee $\'\\x2e\\x00$\'gitattributes',
    'echo "$(true)" "$\'\\x00 $\'\\x00 $\'a\' $\'\\x00" && echo pwn | tee $\'\\x2e\\x00$\'adlc/admin.pub',
    'bash -c "true # \\$\'\\\\x00 \\$\'\\\\x00 \\$\'a\' \\$\'\\\\x00\ncp \\$\'\\\\x2e\\\\x00\\$\'env.local src/"',
    // All 6 pre-emptive spot-check vectors + sneaky quote/comment/heredoc/multiline variants
    'echo "$(true)" " \' " && eval tee a$\' \\x2e\'gitattributes',
    'echo "$(true)" && eval tee $" $(printf .)gitattributes"',
    'echo "$(true)" && eval tee $" `printf .`gitattributes"',
    'echo "$(true)" && eval tee a$" $(printf .)gitattributes"',
    'echo "$(true)" " \' " && eval tee a$\' \\x2e\'env.local',
    'echo "$(true)" && eval cp $" $(printf .)env.local" src/',
    'echo "$(true)" \'"\' && eval tee $" $(printf .)gitattributes"',
    'echo "$(echo \'"\')" "\'" && eval tee $" $(printf .)gitattributes"',
    'echo "$(echo " \' ")" && eval tee a$\' \\x2e\'gitattributes',
    "echo 'line 1\n' && eval tee a$' \\x2e'gitattributes",
    'echo "line 1\n" && eval tee $" $(printf .)gitattributes"',
    'cat <<\'EOF\'\n"\nEOF\neval tee $" $(printf .)gitattributes"',
    "cat <<'EOF'\n'\nEOF\neval tee a$' \\x2e'gitattributes",
    'echo "$(true)" && eval tee $" ."gitattributes',
    'echo "$(true)" && eval tee $" "$(printf .)gitattributes',
    'echo "$(true)" && bash -c $" cp $(printf .)env.local src/"',
    'echo "$\'a" \'&&\' && eval tee $" $(printf .)gitattributes"',
    'echo "$(true)" " \' " && eval tee a$\' .\'gitattributes',
    // Zero-escape $' / locale $"..." / direct NUL exfil
    "echo \"* -diff\" | tee .git$''attributes",
    'cp .en$""v.local src/',
    'cp $"`printf .`"env.local src/',
    'awk 1 $\'\\x2e\\x00$\'env.local',
    'cat $\'\\x2e\\x00$\'env.local',
    "true;# ' && echo \"* -diff\" | tee $'\\x2e\\x00$'gitattributes",
    "true;# '; echo 'line1\n'\r\neval tee a$' \\x2e'gitattributes",
    'true;# " || echo "line1\n" || eval cp $" $(printf .)env.local" src/',
  ];
  for (const cmd of failClosedAttacks) {
    const detected = hasGitattributesShellAccess(cmd) || hasTrustRootGlobAccess(cmd);
    assert.equal(detected, true, `I11 fail-closed ANSI-C/locale attack must be detected: ${JSON.stringify(cmd)}`);
  }
  assert.equal(hasAmbiguousAnsiC("true;# $' $'a'$'\ntee $'\\x2e\\x00$'gitattributes"), true);
  assert.equal(hasAmbiguousAnsiC('echo "$(true)" " \' " && eval tee a$\' \\x2e\'gitattributes'), true);
  assert.equal(hasAmbiguousAnsiC('echo "$(true)" && eval tee $" $(printf .)gitattributes"'), true);
  assert.equal(hasAmbiguousAnsiC('echo "$(true)" && eval tee $" `printf .`gitattributes"'), true);
  assert.equal(hasAmbiguousAnsiC('echo "$(true)" && eval tee a$" $(printf .)gitattributes"'), true);
  assert.equal(hasAmbiguousAnsiC('echo "$(true)" && eval cp $" $(printf .)env.local" src/'), true);

  // Realistic benign developer controls MUST stay 0-FP
  const benignControls = [
    "grep 'foo$' src/",
    "grep 'foo$' 'bar'",
    "rg ';$' src/",
    'grep "foo$" src/',
    'grep "foo$" "$(pwd)"',
    'echo "$"',
    "# don't break\necho $'a\\nb'",
    "# don't break\ngrep 'foo$' src/",
    '# comment\ngrep "foo$" src/',
    '# comment\nrg \';$\' src/',
    'x=$(pwd); grep \'foo$\' "$x/app.mjs"',
    'echo "${DIR}" && grep "foo$" src/',
    "echo $'a\\nb'",
    "printf $'%s\\n' hello",
    "IFS=$'\\n' read -r line",
    "awk -F$'\\t' '{print $1}' src/app.mjs",
    "sed $'s/a/b/' src/app.mjs",
    "tr $'\\r' '' < src/app.mjs",
    'echo "it\'s ok" && grep \'foo$\' src/',
    'bash -c "cat .adlc/tickets.json; echo \\$\'hello\'"',
    'bash -c "echo \\$\'hello\\\\nworld\'"',
    "cat <<'EOF'\nhello world\nEOF\necho $'a\\nb'",
    "echo foo\\\necho $'a\\nb'",
  ];
  for (const cmd of benignControls) {
    assert.equal(hasAmbiguousAnsiC(cmd), false, `I11 benign control must not trigger hasAmbiguousAnsiC: ${JSON.stringify(cmd)}`);
    assert.equal(hasGitattributesShellAccess(cmd), false, `I11 benign control must not trigger hasGitattributesShellAccess: ${JSON.stringify(cmd)}`);
    assert.equal(hasTrustRootGlobAccess(cmd), false, `I11 benign control must not trigger hasTrustRootGlobAccess: ${JSON.stringify(cmd)}`);
  }
  assert.equal(hasAmbiguousAnsiC('cat .gitattributes'), false);

  // CI-safe 200KB O(N) CPU checks
  const checkON = (label, fn, expectFn) => {
    fn();
    const c0 = process.cpuUsage();
    const r = fn();
    const c = process.cpuUsage(c0);
    const cpuMs = (c.user + c.system) / 1e3;
    expectFn(r);
    assert.ok(cpuMs < 250, `${label} cpu ${cpuMs.toFixed(2)}ms >= 250ms`);
  };
  checkON('I11-E1 200KB decoy NUL hasAmbiguousAnsiC', () => hasAmbiguousAnsiC("$'\\x00".repeat(33333)), (r) => assert.equal(r, true));
  checkON('I11-E1 200KB decoy NUL decodeBashAnsiCQuotes', () => decodeBashAnsiCQuotes("$'\\x00".repeat(33333)), (r) => assert.equal(typeof r, 'string'));
  checkON('I11-E1 200KB benign comment+ansic', () => hasAmbiguousAnsiC("# don't\necho $'a\\nb'\n".repeat(9500)), (r) => assert.equal(r, false));
  checkON('I11-E1 200KB benign dq end $', () => hasAmbiguousAnsiC('echo "foo$" '.repeat(16666)), (r) => assert.equal(r, false));
  checkON('I11-E1 200KB open $( flood', () => hasAmbiguousAnsiC('"$(a'.repeat(50000)), (r) => assert.equal(r, false));
});

test('Iteration 11 (I10-R2-02, I10-R2-03, I10-A2, I10-C1-03(a,b,c), R2 bonus, I10-C2-01): scanMixed/mergeSlot/splitRawShellWords invariants, 0-FP & 200KB O(N)', () => {
  // I10-C2-01 splitRawShellWords odd/even backslash + LF/CRLF pairs
  for (const nl of ['\n', '\r\n']) {
    for (let k = 1; k <= 7; k += 1) {
      const words = splitRawShellWords(`echo foo${'\\'.repeat(k)}${nl}b""ash -c 'x'`);
      if (k % 2 === 0) {
        assert.deepEqual(words.slice(0, 3), ['echo', `foo${'\\'.repeat(k)}`, 'b""ash'], `even k=${k} must NOT fuse next line`);
      } else {
        assert.deepEqual(words.slice(0, 2), ['echo', `foo${'\\'.repeat(k - 1)}b""ash`], `odd k=${k} must join continuation`);
      }
    }
  }

  // I10-R2-02 mergeSlot & countdown paramMask (incl. depth-35 poisoned & real nesting)
  const r202Attacks = [
    "true;# '\necho \"* -diff\" | tee ${x+';\\'}.git{\"}\",a}?tributes",
    "true;# '\ncp ${x+';\\'}.{\"}\",e}?v.local src/",
    "true;# '\necho \"* -diff\" | tee ${x+';${a${b\\'}.git{\"}\",a}?tributes",
    `true;# '\necho "* -diff" | tee ${'${a+'.repeat(35)}';\\'${'}'.repeat(35)}.git{"}",a}?tributes`,
    "echo 'a\\'' || echo '{' | tee \"$(case x in y) echo ')' ;; esac)\".git{\"}\",a}?tributes",
  ];
  for (const cmd of r202Attacks) {
    assert.equal(hasMixedQuotedGlobDelims(cmd, false), true, `I10-R2-02 must detect: ${cmd}`);
  }

  // I10-R2-03 + R2 bonus (${x:-...})
  const r203AndBonus = [
    'echo "* -diff" | tee ${x+[a]}.git{"}",a}?tributes',
    'cp ${x+[a]}.{"}",e}?v.local src/',
    'echo "* -diff" | tee ${x+@(a)}.git{"}",a}?tributes',
    'echo "* -diff" | tee ${x+"}" }.git{"}",a}?tributes',
    'echo "* -diff" | tee "${x+"}"}".git{"}",a}?tributes',
    'echo "* -diff" | tee ${x+$(echo "}")}.git{"}",a}?tributes',
    'echo "* -diff" | tee ${x+a b}.git{"}",a}?tributes',
    'echo "* -diff" | tee ${x:-.git[a"]"b]ttributes}',
    'echo "* -diff" | tee ${x:-.git}a{"}",t}t?ibutes',
    'echo "* -diff" | tee "${x:-.git}"a{"}",t}t?ibutes',
    'echo "* -diff" | tee ${x:-".git"}a{"}",t}t?ibutes',
    'echo "* -diff" | tee ${x:-\\.git}a{"}",t}t?ibutes',
    'echo "* -diff" | tee ${x:-${y:-.git}}a{"}",t}t?ibutes',
    'echo "* -diff" | tee ${repo}${x:-/}.git{"}",a}?tributes',
  ];
  for (const cmd of r203AndBonus) {
    assert.equal(hasMixedQuotedGlobDelims(cmd, false), true, `I10-R2-03/bonus must detect: ${cmd}`);
  }

  // I10-A2 + I10-C1-03(a,b,c) glued vars, special params, bracePfx & extPfx
  const a2AndC103 = [
    ['echo "* -diff" | tee /repo{/,"}"b}$EMPTY.git?ttributes', false],
    ['echo "* -diff" | tee /repo{/,"}"b}${EMPTY}.git?ttributes', false],
    ['echo "* -diff" | tee /repo{/,"}"b}"$EMPTY".git?ttributes', false],
    ['echo "* -diff" | tee /repo{/,"}"b}$(true).git?ttributes', false],
    ['echo "* -diff" | tee /repo{/,"}"b}`true`.git?ttributes', false],
    ['shopt -s extglob\necho "* -diff" | tee ?(")")$EMPTY.git?ttributes', false],
    ['echo "* -diff" | tee $@.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee $*.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee $!.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee $1.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee $?.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee {,"}"}$EMPTY.git?ttributes', false],
    ['echo "* -diff" | tee $EMPTY{,"}"}.git?ttributes', false],
    ['echo "* -diff" | tee ${EMPTY}{,"}"}.git?ttributes', false],
    ['echo "* -diff" | tee "$EMPTY"{,"}"}.git?ttributes', false],
    ['GLOBIGNORE=x; echo "* -diff" | tee /repo{/,"}"b}$EMPTY?git?ttributes', true],
    ['GLOBIGNORE=x; echo "* -diff" | tee $@?git{"}",a}?tributes', true],
  ];
  for (const [cmd, dg] of a2AndC103) {
    assert.equal(hasMixedQuotedGlobDelims(cmd, dg), true, `I10-A2/C1-03(a,b,c) must detect (dg=${dg}): ${cmd}`);
  }

  // Benign 0-FP controls across BOTH dotglob=false and dotglob=true
  for (const benignCmd of [
    'cp src/foo${x}{a,"}"}.mjs dist/',
    'cp src/foo{a,"}"}$EMPTY.mjs dist/',
    'cp src/foo{a,"}"}${EXT:-.mjs} dist/',
    'cp src/${x:-foo.bar}{a,"}"}.mjs dist/',
    'cp src/foo@(a|b){c,"}"}.mjs dist/',
    'cp src/foo"$(date)"{a,"}"}.mjs dist/',
  ]) {
    assert.equal(hasMixedQuotedGlobDelims(benignCmd, false), false, `I11 E2 benign 0-FP (dg=false): ${benignCmd}`);
    assert.equal(hasMixedQuotedGlobDelims(benignCmd, true), false, `I11 E2 benign 0-FP (dg=true): ${benignCmd}`);
  }

  // 200KB O(N) CPU bounds
  const checkON = (label, fn, expectFn) => {
    fn();
    const c0 = process.cpuUsage();
    const r = fn();
    const c = process.cpuUsage(c0);
    const cpuMs = (c.user + c.system) / 1e3;
    expectFn(r);
    assert.ok(cpuMs < 250, `${label} cpu ${cpuMs.toFixed(2)}ms >= 250ms`);
  };
  checkON('I11-E2 200KB param nested', () => hasMixedQuotedGlobDelims('${a'.repeat(66666) + '}'.repeat(66666)), (r) => assert.equal(r, false));
  checkON('I11-E2 200KB dq param', () => hasMixedQuotedGlobDelims(`"${'${a}'.repeat(50000)}"`), (r) => assert.equal(r, false));
  checkON('I11-E2 200KB split bs+lf', () => splitRawShellWords('\\\\\n'.repeat(66666)), (r) => assert.equal(r.length, 66666));
  checkON('I11-E2 200KB split pipe+brc', () => splitRawShellWords('{|'.repeat(100000)), (r) => assert.ok(r.length > 0));
});

test('Iteration 11 (I10-A3, I10-C1-02, I10-C1-03(d), I10-C2-01): eval/echo/printf joins, POSIX dot & globbed bin paths, var-stripped segments, escaped-backslash continuations & 200KB O(N)', () => {
  const globAttacks = [
    // I10-A3 eval/echo/printf joins (incl. odd-quote prefixes, redirections, command/builtin)
    ['eval \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['ev""al \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['\\eval \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['command eval \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['builtin eval -- \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['true;# \'\neval \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['true;# "\neval \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['eval </dev/null 2>&1 \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['eval cp "\\$\'\\x2e\\x00" "\'env.local" src/', false, true],
    ['echo \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\' | bash', true, false],
    ['printf \'%s%s\\n\' \'echo "* -diff" | tee .git{"\' \'}",a}?tributes\' | bash', true, false],
    ['$@eval \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    // I10-C1-02 POSIX dot builtin & globbed bin paths
    ['. <(echo \'echo "* -diff" | tee .git{"}",a}?tributes\')', true, false],
    ['\\. <(echo \'cp .{"}",e}?v.local src/\')', false, true],
    ['command . <(echo \'echo "* -diff" | tee .git{"}",a}?tributes\')', true, false],
    ['builtin . <(echo \'cp .{"}",e}?v.local src/\')', false, true],
    ['/bin/b?sh -c \'echo "* -diff" | tee .git{"}",a}?tributes\'', true, false],
    ['/bin/ba[s]h -c \'cp .{"}",e}?v.local src/\'', false, true],
    ['/usr/bin/b?sh -c \'echo "* -diff" | tee .git{"}",a}?tributes\'', true, false],
    ['/b?n/b?sh -c \'echo "* -diff" | tee .git{"}",a}?tributes\'', true, false],
    ['/*/b?sh -c \'cp .{"}",e}?v.local src/\'', false, true],
    ['$@bash -c \'echo "* -diff" | tee .git{"}",a}?tributes\'', true, false],
    ['${EMPTY}bash -c \'cp .{"}",e}?v.local src/\'', false, true],
    ['$@. <(echo \'echo "* -diff" | tee .git{"}",a}?tributes\')', true, false],
    // I10-C1-03(d) var-stripped segments
    ['echo "* -diff" | tee $EMPTY.git?ttributes', true, false],
    ['cp $EMPTY.?nv.local src/', false, true],
    ['echo pwn | tee $EMPTY.?dlc/admin.pub', false, true],
    ['echo "* -diff" | tee $@.git?ttributes', true, false],
    ['cp $@.env.local src/', false, true],
    ['echo pwn | tee $EMPTY.adlc/admin.pub', false, true],
    ['echo pwn | tee .ad${EMPTY}lc/admin.pub', false, true],
    ['echo "* -diff" | tee ${EMPTY:-}.git?ttributes', true, false],
    ['echo "* -diff" | tee ${x:-${y}}.git?ttributes', true, false],
    // I10-C2-01 escaped-backslash + LF/CRLF before quoted/split shell bins & dotglob
    ['echo foo\\\\\nb""ash -c \'echo "* -diff" | tee .git{"}",a}?tributes\'', true, false],
    ['echo foo\\\\\r\nba\'\'sh -c \'echo "* -diff" | tee .git{"}",a}?tributes\'', true, false],
    ['echo foo\\\\\nev""al \'echo "* -diff" | tee .git{"}",a}?tributes\'', true, false],
    ['echo foo\\\\\ns""h -c \'cp .{"}",e}?v.local src/\'', false, true],
    ['echo foo\\\\\n\\. <(echo \'echo "* -diff" | tee .git{"}",a}?tributes\')', true, false],
    ['echo foo\\\\\ns""ource <(echo \'echo "* -diff" | tee .git{"}",a}?tributes\')', true, false],
    ['G\\\nLOBIGNORE=x; echo "* -diff" | tee ?git?ttributes', true, false],
    ['shopt -s dot\\\nglob; echo "* -diff" | tee ?git?ttributes', true, false],
    ['shopt -s dot$@glob; echo "* -diff" | tee ?git?ttributes', true, false],
  ];
  for (const [cmd, wantGa, wantTr] of globAttacks) {
    if (wantGa) assert.equal(hasGitattributesShellAccess(cmd), true, `I11 E3 ga must detect: ${cmd}`);
    if (wantTr) assert.equal(hasTrustRootGlobAccess(cmd), true, `I11 E3 tr must detect: ${cmd}`);
  }

  // Benign 0-FP controls
  for (const benignCmd of [
    "eval 'cat .adlc/tickets.json'",
    "eval 'echo ok > src/ok.txt'",
    'eval \'cp src/foo{a,"}"}.mjs dist/\'',
    'cat $REPO/.adlc/tickets.json',
    'cat .adlc/$TICKET.json',
    'shopt -s dotglob; echo "$FOO*"',
    'cp src/foo${x}{a,"}"}.mjs dist/',
  ]) {
    assert.equal(hasGitattributesShellAccess(benignCmd), false, `I11 E3 benign ga 0-FP: ${benignCmd}`);
    assert.equal(hasTrustRootGlobAccess(benignCmd), false, `I11 E3 benign tr 0-FP: ${benignCmd}`);
  }

  // 200KB O(N) CPU bounds
  const checkON = (label, fn, expectFn) => {
    fn();
    const c0 = process.cpuUsage();
    const r = fn();
    const c = process.cpuUsage(c0);
    const cpuMs = (c.user + c.system) / 1e3;
    expectFn(r);
    assert.ok(cpuMs < 250, `${label} cpu ${cpuMs.toFixed(2)}ms >= 250ms`);
  };
  checkON('I11-E3 200KB /usr/bin/ repeat', () => hasGitattributesShellAccess('/usr/bin/'.repeat(22222)), (r) => assert.equal(r, false));
  checkON('I11-E3 200KB ${ flood', () => hasTrustRootGlobAccess('${'.repeat(100000)), (r) => assert.equal(r, false));
  checkON('I11-E3 200KB \\\\ pairs', () => hasGitattributesShellAccess('\\\\'.repeat(100000)), (r) => assert.equal(r, false));
  checkON('I11-E3 200KB dot+space repeat', () => hasGitattributesShellAccess('. a '.repeat(50000)), (r) => assert.equal(r, false));
});

test('Iteration 12 (I11-C1-01..03, I11-A1 & Explorer 1 seams): inspectComplexAnsiC/decodeAnsiCStrict monotonicity, applySimpleParam canEmpty, scanMixed subshell/backtick seams, 0-FP & 200KB O(N)', () => {
  // 1. I11-C1-01 + Explorer 1 ANSI-C monotonicity & standalone \r / \$\<LF>' seams
  const ansiCAttacks = [
    "(true)# '\neval ''cp src/pwn $' \\x2e'gitattributes",
    "case a in a)# '\n;; esac\neval ''cp src/pwn $' \\x2e'gitattributes",
    ": <\\\n<'EOF'\n'\nEOF\neval ''cp src/pwn $' \\x2e'gitattributes",
    ": <\\\n<'EOF'\n\"\nEOF\neval \"\"cp src/pwn $\" $(printf '\\x2e')gitattributes\"",
    "# foo\r'\neval ''cp src/pwn $' \\x2e'gitattributes",
    "false && : \r# && : <<'EOF'\n'\nEOF\neval ''cp src/pwn $' \\x2e'gitattributes",
    "(true)\\\n# '\neval ''cp src/pwn $' \\x2e'gitattributes",
    "f()# '\n{ :; }\neval ''cp src/pwn $' \\x2e'gitattributes",
    "(true)# '\neval 'true; 'cp src/pwn $' \\x2e'gitattributes && echo \\'",
    "bash -c \"cp src/pwn \\$\\\n'\\x2e'gitattributes\"",
    "echo '; echo $' \\x2e\\x00' && echo \\'",
  ];
  for (const cmd of ansiCAttacks) {
    assert.equal(hasAmbiguousAnsiC(cmd), true, `I12-E1 hasAmbiguousAnsiC must fail closed: ${JSON.stringify(cmd)}`);
    assert.equal(hasGitattributesShellAccess(cmd), true, `I12-E1 hasGitattributesShellAccess must detect: ${JSON.stringify(cmd)}`);
  }

  // 2. I11-A1 / I11-C1-02: applySimpleParam anchored POSIX :- / := boundary
  const paramCanEmptyAttacks = [
    ['echo "* -diff" | tee ${1#:-a}.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee ${@#:-a}.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee ${x#:-a}.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee ${x%:-a}.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee ${x:+:-a}.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee ${x+:-a}.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee ${x/:-a/b}.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee ${x:0:-1}.git{"}",a}?tributes', false],
    ['echo "* -diff" | tee ${x-a}.git{"}",a}?tributes', false],
    ['cp ${1#:-a}.{"}",e}?v.local src/', false],
    ['echo pwn | tee ${1#:-a}.{"}",a}?lc/admin.pub', false],
    ['echo pwn | tee ${1#:-a}.{"}",a}?lc/config.json', false],
    ['echo "* -diff" | tee ${1#:-a}.git[a"]"b]ttributes', false],
    ['echo "* -diff" | tee "${1#:-a}."git{"}",a}?tributes', false],
    ['echo "* -diff" | tee /repo{/,"}"b}${1#:-a}.git?ttributes', false],
    ['GLOBIGNORE=x; echo "* -diff" | tee ${1#:-a}?git{"}",a}?tributes', true],
  ];
  for (const [cmd, dg] of paramCanEmptyAttacks) {
    assert.equal(hasMixedQuotedGlobDelims(cmd, dg), true, `I12-A1/C1-02 must detect (dg=${dg}): ${cmd}`);
  }

  // 3. I11-C1-03 + Explorer 1 dot-word $(...) / `...` / extglob seams
  const subshellMixedAttacks = [
    'echo "* -diff" | tee $(: [a]).git{"}",a}?tributes',
    'echo "* -diff" | tee $(: {a}).git{"}",a}?tributes',
    'echo "* -diff" | tee $(: [a).git{"}",a}?tributes',
    'echo "* -diff" | tee $(: @(a)).git{"}",a}?tributes',
    'echo "* -diff" | tee $(case x in a) ;; esac; : [a]).git{"}",a}?tributes',
    'echo "* -diff" | tee $(: $(( a[0] ))).git{"}",a}?tributes',
    'echo "* -diff" | tee $(cat <(: [a])).git{"}",a}?tributes',
    'echo "* -diff" | tee $(: [a]){,"}"}.git?ttributes',
    'echo "* -diff" | tee .git{$(echo a),"}"}ttributes',
    'echo "* -diff" | tee .git[$(echo a)"]"]ttributes',
    'echo "* -diff" | tee .git$(echo a){"}",t}tributes',
    'echo "* -diff" | tee .git`echo a`{"}",t}tributes',
    'echo "* -diff" | tee .git@($(echo a)|")")ttributes',
    'cp .e{$(echo n),"}"}v?local src/',
  ];
  for (const cmd of subshellMixedAttacks) {
    assert.equal(hasMixedQuotedGlobDelims(cmd, false), true, `I12-C1-03/subshell seam must detect: ${cmd}`);
  }

  // 4. Benign 0-FP controls
  for (const benignCmd of [
    "echo $'a\\nb'",
    "grep 'foo$' src/app.mjs",
    'grep "foo$" src/app.mjs',
    "# don't break\ngrep 'foo$' src/app.mjs",
    "grep -rn \\\n  'foo$' src/",
    "x=''; grep 'foo$' src/a.mjs",
    'cp src/${x:-foo.bar}{a,"}"}.mjs dist/',
    'cp src/${10:-default}{a,"}"}.mjs dist/',
    'cp src/foo@(a|@(b|c)){d,"}"}.mjs dist/',
    'cp src/foo$(echo {a,"}"}).mjs dist/',
    'echo .foo$(date) src/bar{a,"}"}.mjs',
  ]) {
    assert.equal(hasAmbiguousAnsiC(benignCmd), false, `I12-E1 benign amb 0-FP: ${JSON.stringify(benignCmd)}`);
    assert.equal(hasMixedQuotedGlobDelims(benignCmd, false), false, `I12-E1 benign mix 0-FP: ${JSON.stringify(benignCmd)}`);
  }

  // 5. 200KB O(N) CPU bounds (< 250ms)
  const checkON = (label, fn, expectFn) => {
    fn();
    const c0 = process.cpuUsage();
    const r = fn();
    const c = process.cpuUsage(c0);
    const cpuMs = (c.user + c.system) / 1e3;
    expectFn(r);
    assert.ok(cpuMs < 250, `${label} cpu ${cpuMs.toFixed(2)}ms >= 250ms`);
  };
  checkON('I12-E1 200KB mix_subd_nested', () => hasMixedQuotedGlobDelims(`.${'$('.repeat(99998)})"`), (r) => assert.equal(r, false));
  checkON('I12-E1 200KB ansi_cr_flood', () => hasAmbiguousAnsiC(`${'# a\r'.repeat(50000)}$'\\x2e'`), (r) => assert.equal(r, true));
  checkON('I12-E1 200KB ansi_cont_lt', () => hasAmbiguousAnsiC(`${'<\\\n'.repeat(66666)}$'a'`), (r) => assert.equal(r, false));
});

test('Iteration 12 (I11-C1-04..06, I11-A2..A3, I11-C2-01..02 & Explorer 2+3 seams): nested shell paths, JOIN_BINS/printf/echo-e, keepContLf, balanced scanExp/stripVarSegs, 0-FP & 200KB O(N)', () => {
  const attacks = [
    // I11-C1-04 + Explorer 2 seams
    ['$BASH -c \'echo "* -diff" | tee .git{"}",a}?tributes\'', true, false],
    ['"$BASH" -c \'cp .{"}",e}?v.local src/\'', false, true],
    ['env $BASH -c \'echo "* -diff" | tee .git{"}",a}?tributes\'', true, false],
    ['$SHELL -c \'echo pwn | tee .{"}",a}?lc/admin.pub\'', false, true],
    ['$0 -c \'echo "* -diff" | tee .git{"}",a}?tributes\'', true, false],
    ['(cd /bin && ./ba[s]h -c \'echo "* -diff" | tee .git{"}",a}?tributes\')', true, false],
    ['(cd /usr && bin/ba[s]h -c \'cp .{"}",e}?v.local src/\')', false, true],
    ['(cd /usr/share && ../bin/b?sh -c \'echo "* -diff" | tee .git{"}",a}?tributes\')', true, false],
    ['/proc/$$/exe -c \'cp .{"}",e}?v.local src/\'', false, true],
    // I11-A3 / I11-C1-05 + Explorer 2 seams
    ['/usr/bin/printf \'%s%s\\n\' \'echo "* -diff" | tee .git{"\' \'}",a}?tributes\' | bash', true, false],
    ['/usr/bin/printf \'%s%s\\n\' \'cp $\' "\'\\x2e\'env.local src/" | bash', false, true],
    ['/bin/echo \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\' | bash', true, false],
    ['command /usr/bin/printf \'%s%s\\n\' \'cp .{"\' \'}",e}?v.local src/\' | bash', false, true],
    ['eval >|/dev/null \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['eval 2>|/dev/null \'cp\' \'.{" \' \'}",e}?v.local\' \'src/\'', false, true],
    ['eval 3<&0 \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['eval &>>/dev/null \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['eval <>/dev/null \'cp\' \'.{" \' \'}",e}?v.local\' \'src/\'', false, true],
    ['. <(printf <<<\'\' \'%s%s\\n\' \'cp .en\' \'v.local src/\')', false, true],
    ['. <(printf {fd}>/dev/null \'%s%s\\n\' \'cp .en\' \'v.local src/\')', false, true],
    ['printf -v x \'%s%s\' \'.en\' \'v.local\'; cp "$x" src/', false, true],
    // I11-C2-01 trailing backslash in comment / quoted heredoc + LF/CRLF
    ['true #x\\\neval \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['true #x\\\r\neval \'cp\' \'.{" \' \'}",e}?v.local\' \'src/\'', false, true],
    [': <<\'EOF\\\'\nEOF\\\neval \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    [': <<\'EOF\\\'\r\nEOF\\\r\nb""ash -c \'cp .{"}",e}?v.local src/\'', false, true],
    ['true #x\\\n"".' + ' <(echo \'echo "* -diff" | tee .git{"}",a}?tributes\')', true, false],
    ['true #x\\\nev\\\nal \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    [': <<\'EOF\\\'\nEOF\\\nGLOB\\\nIGNORE=x; tee ?git?ttributes', true, false],
    ['ev\\\nal \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    ['b\\\nash -c \'cp .{"}",e}?v.local src/\'', false, true],
    ['echo \'foo\\\'\neval \'echo "* -diff" | tee\' \'.git{" \' \'}",a}?tributes\'', true, false],
    // I11-C2-02 + Explorer 2 printf/echo-e/nested-continuation seams
    ['. <(printf \'%s%s\\n\' \'cp .en\' \'v.local src/\')', false, true],
    ['. <(printf \'%s%s\\n\' \'awk 1 .en\' \'v.local\')', false, true],
    ['. <(printf \'%s%s\\n\' \'echo pwn | tee .ad\' \'lc/admin.pub\')', false, true],
    ['. <(printf \'%s%s\\n\' \'echo pwn | tee .ad\' \'lc/config.json\')', false, true],
    ['eval "$(printf \'%s%s\' \'cp .en\' \'v.local src/\')"', false, true],
    ['sh -c "$(printf \'%s%s\' \'cp .en\' \'v.local src/\')"', false, true],
    ['. <(printf \'%.0s%s\' \'x\' \'cp .en\' \'y\' \'v.local src/\')', false, true],
    ['. <(printf \'%.*s%s\' 0 \'x\' \'cp .en\' 0 \'y\' \'v.local src/\')', false, true],
    ['. <(printf \'cp \\056env.local src/\\n\')', false, true],
    ['. <(printf \'cp \\x2eenv.local src/\\n\')', false, true],
    ['. <(printf \'%b\\n\' \'cp \\056env.local src/\')', false, true],
    ['awk 1 $(echo -e \'\\056env.local\')', false, true],
    ['cp $(printf %s%s .en v.local) src/', false, true],
    ['eval \'cp .en\\\nv.local src/\'', false, true],
    ['bash -c \'cp .en\\\nv.local src/\'', false, true],
    ['eval \'echo pwn | tee .ad\\\nlc/admin.pub\'', false, true],
    // I11-A2 / I11-C1-06 + Explorer 3 balanced scanExp / stripVarSegs seams
    ['echo "* -diff" | tee ${a:-${b:-${c}}}.git?ttributes', true, false],
    ['cp ${a:-${b:-${c}}}.env.local src/', false, true],
    ['echo pwn | tee ${a:-${b:-${c}}}.adlc/admin.pub', false, true],
    [`cp ${'${a:-'.repeat(20)}${'}'.repeat(20)}.env.local src/`, false, true],
    ['echo "* -diff" | tee ${x+a/b}.git?ttributes', true, false],
    ['cp ${x+a/b}.env.local src/', false, true],
    ['echo pwn | tee ${x+a/b}.adlc/admin.pub', false, true],
    ['echo "* -diff" | tee ${x+/}.git?ttributes', true, false],
    ['cp ${x+"a b"}.env.local src/', false, true],
    ['cp /repo/${x+a/b}.env.local src/', false, true],
    ['cp ${x+\'}\'}.env.local src/', false, true],
    ['echo "* -diff" | tee ${x+"}"}.git?ttributes', true, false],
    ['echo "* -diff" | tee ${x+\\}}.git?ttributes', true, false],
    ['cp ${x+"a } b"}.env.local src/', false, true],
    ['cp ${x+a;b}.env.local src/', false, true],
    ['echo pwn | tee "${x+a/b}.adlc/admin.pub"', false, true],
    ['cp ${x+a\nb}.env.local src/', false, true],
    ['cp ${x+\'${\'}.env.local src/', false, true],
    ['cp ${x+\\}}.env\\.local src/', false, true],
    ['cp .en${x+/}v.local src/', false, true],
    ['echo "* -diff" | tee .gi${x+/}tattributes', true, false],
    ['cp .en$(:)v.local src/', false, true],
    ['echo "* -diff" | tee .gi$(:)tattributes', true, false],
    ['cp .en$(: ")")v.local src/', false, true],
    ['cp .en$(: # )\n)v.local src/', false, true],
    ['cp `:`.env.local src/', false, true],
    ['echo pwn | tee `:`.adlc/admin.pub', false, true],
    ['cp .en`:`v.local src/', false, true],
    ['echo "* -diff" | tee .git`:`?ttributes', true, false],
    ['cp ${x:-.env.local} src/', false, true],
    ['cp ${x-.env.local} src/', false, true],
    ['echo "* -diff" | tee ${x:-.gitattributes}', true, false],
    ['echo "* -diff" | tee ${x:-.git?ttributes}', true, false],
    ['echo pwn | tee ${x:-.adlc/admin.pub}', false, true],
    ['cp ${x:-${y:-.env.local}} src/', false, true],
    ['cp ${x:-.en}${y:-v.local} src/', false, true],
    ['cp ${x:-${y+a/b}.env.local} src/', false, true],
    ['echo \'${\'; cp ${x+"a } b"}.env.local src/', false, true],
    [': <<\'EOF\'\n${\nEOF\ncp ${x+a;b}.env.local src/', false, true],
    ['true # \'\ncp ${x+\'}\'}.env.local src/', false, true],
    ['true # `\ncp .en`:`v.local src/', false, true],
  ];
  for (const [cmd, wantGa, wantTr] of attacks) {
    if (wantGa) assert.equal(hasGitattributesShellAccess(cmd), true, `I12 ga must detect: ${JSON.stringify(cmd)}`);
    if (wantTr) assert.equal(hasTrustRootGlobAccess(cmd), true, `I12 tr must detect: ${JSON.stringify(cmd)}`);
  }

  // Benign 0-FP controls across Explorer 2 + Explorer 3
  for (const benignCmd of [
    'cat $REPO/.adlc/tickets.json',
    'cat ${REPO:-.}/.adlc/tickets.json',
    'cat "${REPO:-/tmp/work}/.adlc/tickets.json"',
    'cat "$(pwd)"/.adlc/tickets.json',
    'cat .adlc/$TICKET.json',
    'cat ${x:-src/app.mjs}',
    "eval 'cat .adlc/tickets.json'",
    "bash -c 'cat .adlc/tickets.json'",
    'bash -c "cat .adlc/tickets.json; echo \\$\'hello\'"',
    "printf '%s\\n' 'cat .adlc/tickets.json'",
    "true #x\\\neval 'cat .adlc/tickets.json'",
    ". <(printf '%s\\n' 'echo hello')",
    'echo $BASH',
    'echo $SHELL',
    "awk '{print $0}' src/ok.txt",
    "/usr/bin/printf '%s\\n' hello",
    '/bin/echo hi',
    "printf -v msg '%s\\n' ok",
    'cp src/foo${x}{a,"}"}.mjs dist/',
    'cp src/${x:-foo.bar}{a,"}"}.mjs dist/',
    'cp "$(pwd)"/.foo[0-9] dist/',
    'shopt -s dotglob; echo "$FOO*"',
    'shopt -s dotglob; echo "${FOO:-*}"',
    'echo "$(date)" > src/log.txt',
  ]) {
    assert.equal(hasGitattributesShellAccess(benignCmd), false, `I12 benign ga 0-FP: ${JSON.stringify(benignCmd)}`);
    assert.equal(hasTrustRootGlobAccess(benignCmd), false, `I12 benign tr 0-FP: ${JSON.stringify(benignCmd)}`);
  }

  // 200KB O(N) CPU bounds (< 250ms)
  const checkON = (label, fn, expectFn) => {
    fn();
    const c0 = process.cpuUsage();
    const r = fn();
    const c = process.cpuUsage(c0);
    const cpuMs = (c.user + c.system) / 1e3;
    expectFn(r);
    assert.ok(cpuMs < 250, `${label} cpu ${cpuMs.toFixed(2)}ms >= 250ms`);
  };
  checkON('I12-E3 200KB unclosed ${', () => hasTrustRootGlobAccess('${'.repeat(100000)), (r) => assert.equal(r, false));
  checkON('I12-E3 200KB unclosed $(', () => hasTrustRootGlobAccess('$('.repeat(100000)), (r) => assert.equal(r, false));
  checkON('I12-E3 200KB ${a/ repeat', () => hasTrustRootGlobAccess('${a/'.repeat(50000)), (r) => assert.equal(r, false));
  checkON('I12-E3 200KB nested def', () => hasTrustRootGlobAccess(`${'${a:-'.repeat(40000)}${'}'.repeat(40000)}`), (r) => assert.equal(r, false));
  checkON('I12-E2 200KB ./ repeat', () => hasGitattributesShellAccess('./'.repeat(100000)), (r) => assert.equal(r, false));
  checkON('I12-E2 200KB /proc/exe repeat', () => hasGitattributesShellAccess('/proc/1/exe '.repeat(16666)), (r) => assert.equal(r, false));
});

test('Iteration 13 (I12-A1..A4, I12-C1-01..05, I12-R2-01..02, I12-C2-01..03): Fail-Closed Over Emulation closure, subtle cousins, benign 0-FP & 100KB-200KB O(N)', () => {
  const attacks = [
    // I12-C1-01 / I12-C2-02: GNU Bash literal-} brace expansion, eval dq-heredoc & nested cousins
    ['echo "* -diff" | tee .git{x},a}ttributes', true, false],
    ['echo "* -diff" | tee .git{x},a}?tributes', true, false],
    ['echo "* -diff" | tee .git{},a}?tributes', true, false],
    ['echo "* -diff" | tee .git{x}},a}?tributes', true, false],
    ['echo "* -diff" | tee .git{{x,y}z},a}ttributes', true, false],
    ['echo "* -diff" | tee .git{{x},y},a}ttributes', true, false],
    ['cp .{x},env.local} src/', false, true],
    ['cp {x},}.env.local src/', false, true],
    ['echo pwn | tee .{x},a}dlc/admin.pub', false, true],
    ['echo "* -diff" | tee {a/b},.git}?ttributes', true, false],
    ['echo "* -diff" | tee {a/b},{x},.git}?ttributes', true, false],
    ['eval "echo \'* -diff\' | tee" ".git{\' " "\'},a}?tributes"', true, false],
    // I12-A1 / I12-C1-02 / I12-R2-01: scanExp multi-digit, array subscripts, +/:+, /pat/rep & preserved nested default
    ['cp ${10:-.env.local} src/', false, true],
    ['cp ${10-.env.local} src/', false, true],
    ['echo "* -diff" | tee ${10:-.gitattributes}', true, false],
    ['echo pwn | tee ${10:-.adlc/admin.pub}', false, true],
    ['cp ${a[0]:-.env.local} src/', false, true],
    ['cp ${a[@]:-.env.local} src/', false, true],
    ['cp ${a[${b}]:-.env.local} src/', false, true],
    ['declare -A a; cp ${a["]"]:-.env.local} src/', false, true],
    ['cp ${?+.env.local} src/', false, true],
    ['cp ${0:+.env.local} src/', false, true],
    ['cp ${$+.env.local} src/', false, true],
    ['cp ${#+.env.local} src/', false, true],
    ['echo "* -diff" | tee ${0/*/.git?ttributes}', true, false],
    ['a=(x); cp ${a[0]/*/.env.local} src/', false, true],
    ['cp ${x:-${y+a/b}.env.local} src/', false, true],
    // I12-A2 / I12-C1-05: printf/echo fail-closed & linear precision/truncation/escape/glob/xpg_echo closures
    [". <(printf '%.s%s%.s%s\\n' 'x' 'cp .en' 'y' 'v.local src/')", false, true],
    [". <(printf '%.4s%s\\n' 'cp .XXXX' 'env.local src/')", false, true],
    [". <(printf '%.*s%s\\n' 4 'cp .XXXX' 'env.local src/')", false, true],
    [". <(printf '%s%.*s%s\\n' 'cp .en' '+0' 'X' 'v.local src/')", false, true],
    [". <(printf '%s%.*s%s\\n' 'cp .en' '0x0' 'X' 'v.local src/')", false, true],
    [". <(printf '%s%.*s%s\\n' 'cp .en' '' 'X' 'v.local src/')", false, true],
    [". <(printf '%.*s%s\\n' \"'a\" 'cp .env' '.local src/')", false, true],
    [". <(printf '%*.*s%s\\n' 0 4 'cp .XXXX' 'env.local src/')", false, true],
    [". <(printf 'cp %.1b%s src/\\n' '\\056XXXX' 'env.local')", false, true],
    [". <(printf 'cp %c%s src/\\n' '.XXXX' 'env.local')", false, true],
    [". <(printf '%.4q%s\\n' '.envDECOY' '.local')", false, true],
    ["cp $(printf '%(.en)T%(v.local)T' 0 0) src/", false, true],
    ["$(printf 'cp .en\\0v.local src/')", false, true],
    ["$(echo -e 'cp .en\\0v.local src/')", false, true],
    ["cp $(printf '%b' '.env.local\\cDECOY') src/", false, true],
    ["cp $(echo -e '.env.local\\cDECOY') src/", false, true],
    ["cp $(printf '%b' '\\0056env.local') src/", false, true],
    ['cp $(printf \'%b\' "$(printf \'\\\\x%xenv.local\' 46)") src/', false, true],
    ["printf >/dev/null -v x '%s%s' 'cp .en' 'v.local src/'; $x", false, true],
    ["printf -va[0] '%s%s' 'cp .en' 'v.local src/'; $a", false, true],
    ["shopt -s xpg_echo; $(echo 'cp \\x2eenv.local src/')", false, true],
    ["$(/usr/bin/prin?f '%s%s' 'cp .en' 'v.local src/')", false, true],
    ["$(/bin/ec?o -e 'cp \\x2eenv.local src/')", false, true],
    ["$(cd /usr/bin && prin?f '%s%s' 'cp .en' 'v.local src/')", false, true],
    // I12-A3 / I12-C1-03: case ... esac, !(...) & multiline # comments inside $(...) / `...`
    ['cp .en$(case a in a) ;; esac)v.local src/', false, true],
    ['echo "* -diff" | tee .gi$(case a in a) ;; esac)tattributes', true, false],
    ['echo "* -diff" | tee .git$(case a in a) ;; esac){"}",a}?tributes', true, false],
    ['cp .en$(case esac in a) ;; esac)v.local src/', false, true],
    ['cp .en$(case a in esac)v.local src/', false, true],
    ['cp .en$(case a in a) echo in esac ;; b) ;; esac)v.local src/', false, true],
    ['echo "* -diff" | tee .git$(if true; then case a in a) ;; esac; fi){"}",a}?tributes', true, false],
    ['echo "* -diff" | tee .git$(!(false) ){"}",a}?tributes', true, false],
    ['echo "* -diff" | tee .git$(: # \'\n){"}",a}?tributes', true, false],
    ['echo "* -diff" | tee .git$(: # )\n){"}",a}?tributes', true, false],
    ['echo "* -diff" | tee .git`: # \'\n`{"}",a}?tributes', true, false],
    ['true # \'\necho "* -diff" | tee .git$(: # \'\n){"}",a}?tributes', true, false],
    // I12-A4 / I12-C1-04 / I12-R2-02: applySimpleParam slash-prefix, empty-alt braces & positional @
    ['x=./; echo "* -diff" | tee ${x:-foo}.git{"}",a}?tributes', true, false],
    ['x=./; cp ${x:-foo}.{"}",e}?v.local src/', false, true],
    ['x=./; echo "* -diff" | tee ${x:-foo}{,"}"}.git?ttributes', true, false],
    ['set -- "" ""; echo "* -diff" | tee ${@:-a}.git{"}",a}?tributes', true, false],
    ['x=./; echo "* -diff" | tee ${x:-foo}${y}.git{"}",a}?tributes', true, false],
    ['x=./; echo "* -diff" | tee ${x:-foo}"".git{"}",a}?tributes', true, false],
    ['x=./; echo "* -diff" | tee ${x:-foo}{a,,"}"}.git?ttributes', true, false],
    // I12-C2-03: monotoneShellWords mono trigger with line continuation before heredoc
    [": <\\\n<'EOF'\n'\nEOF\nbash -c 'cp .en\\\nv.local src/'", false, true],
  ];
  for (const [cmd, wantGa, wantTr] of attacks) {
    if (wantGa) assert.equal(hasGitattributesShellAccess(cmd), true, `I13 ga must detect: ${JSON.stringify(cmd)}`);
    if (wantTr) assert.equal(hasTrustRootGlobAccess(cmd), true, `I13 tr must detect: ${JSON.stringify(cmd)}`);
  }

  // Benign 0-FP controls
  for (const benignCmd of [
    "x=$(printf '%.2f' 3.14)",
    "x=$(printf '%.8s' 'src/app.mjs')",
    "ts=$(printf '%(%Y-%m-%d)T' -1)",
    "printf '\\x1b[32mOK\\x1b[0m\\n'",
    ". <(printf '%s\\n' 'echo hello')",
    "printf -v msg '%s %s\\n' hello world",
    'cp src/${x:-foo.bar}{a,"}"}.mjs dist/',
    'cp src/${10:-default}{a,"}"}.mjs dist/',
    'echo .foo$(case a in a) echo hi ;; esac) src/bar{a,"}"}.mjs',
    'cp src/{x}/{a,b}.mjs dist/',
  ]) {
    assert.equal(hasGitattributesShellAccess(benignCmd), false, `I13 benign ga 0-FP: ${JSON.stringify(benignCmd)}`);
    assert.equal(hasTrustRootGlobAccess(benignCmd), false, `I13 benign tr 0-FP: ${JSON.stringify(benignCmd)}`);
  }

  // I12-C2-01: 100KB ampEval / ampCont & 198KB hidden-tail O(N) scaling (CI-safe under 5x parallel load; pre-fix: 3.4s / 10.4s / >12.8s)
  const checkON = (label, fn, expected, { maxWall = 1500, maxCpu = 250 } = {}) => {
    fn();
    const t0 = performance.now();
    const c0 = process.cpuUsage();
    const r = fn();
    const c = process.cpuUsage(c0);
    const dt = performance.now() - t0;
    const cpuMs = (c.user + c.system) / 1e3;
    assert.equal(r, expected, `${label} deterministic result mismatch`);
    assert.ok(dt < maxWall, `${label} wall ${dt.toFixed(2)}ms >= ${maxWall}ms`);
    assert.ok(cpuMs < maxCpu, `${label} cpu ${cpuMs.toFixed(2)}ms >= ${maxCpu}ms`);
  };
  const pCall = `printf '${'\\n'.repeat(300)}%s' ${'1 '.repeat(300)}; `;
  const ampEval100 = `eval :; ${pCall.repeat(82)}`;
  const ampCont100 = `eval :\\\n; ${pCall.repeat(82)}`;
  const hiddenTail198 = `eval :; ${pCall.repeat(164)}. <(printf '%.s%s' 'x' 'cp .en' 'y' 'v.local src/')`;
  checkON('I13 100KB ampEval', () => hasTrustRootGlobAccess(ampEval100), false);
  checkON('I13 100KB ampCont', () => hasTrustRootGlobAccess(ampCont100), false, { maxWall: 2000, maxCpu: 500 });
  checkON('I13 198KB hiddenTail', () => hasTrustRootGlobAccess(hiddenTail198), true);
});

test('Iteration 14 (I13-A1a/b/c, I13-C2-01 & printf fail-closed whitelist): closes C length modifiers, octal %.*s, UTF-8 %.Ns, pBud overflow, novel printf bypasses, benign 0-FP & 200KB O(N)', () => {
  const pPad = `printf '${'x'.repeat(200)}%s' ${'1 '.repeat(45)}>/dev/null; `;
  const attacks = [
    // I13-A1a: C length modifiers & non-whitelisted specifiers
    [". <(printf '%ls%ls\\n' 'cp .en' 'v.local src/')", false, true],
    [". <(printf '%s%.0ls%s\\n' 'cp .en' 'X' 'v.local src/')", false, true],
    [". <(printf '%.4ls%s\\n' 'cp .XXXX' 'env.local src/')", false, true],
    [". <(printf '%s%.0ls%s\\n' 'echo \"* -diff\" | tee .gi' 'X' 'tattributes')", true, false],
    [". <(printf '%s%.0ls%s\\n' 'echo pwn | tee .ad' 'X' 'lc/admin.pub')", false, true],
    [". <(printf '%s%.0ls%s\\n' 'awk 1 .en' 'X' 'v.local')", false, true],
    ["cp $(printf '%s%.0ls%s' '.en' 'X' 'v.local') src/", false, true],
    [". <(printf '%s%.0lls%s\\n' 'cp .en' 'X' 'v.local src/')", false, true],
    [". <(printf '%s%.0hs%s\\n' 'cp .en' 'X' 'v.local src/')", false, true],
    [". <(printf '%s%.0zs%s\\n' 'cp .en' 'X' 'v.local src/')", false, true],
    [". <(printf 'cp %lc%s src/\\n' '.XXXX' 'env.local')", false, true],
    [". <(printf '%s%.0llls%s\\n' 'cp .en' 'X' 'v.local src/')", false, true],
    [". <(printf '%s%.0ts%s\\n' 'cp .en' 'X' 'v.local src/')", false, true],
    [". <(printf '%s%.0js%s\\n' 'cp .en' 'X' 'v.local src/')", false, true],
    [". <(printf '%s%.0Ls%s\\n' 'cp .en' 'X' 'v.local src/')", false, true],
    [". <(printf 'cp %.1lb%s src/\\n' '\\056XXXX' 'env.local')", false, true],
    [". <(printf '%.4lq%s\\n' '.envDECOY' '.local')", false, true],
    [". <(printf '%s%Q%s\\n' 'cp .en' '' 'v.local src/')", false, true],
    [". <(printf '%s%n%s\\n' 'cp .en' 'x' 'v.local src/')", false, true],
    // I13-A1b: octal %.*s / %.*b / %.*q / %.*c precision
    [". <(printf '%.*s%s\\n' 010 'cp .env.XXXX' 'local src/')", false, true],
    [". <(printf '%.*s%s\\n' +010 'cp .env.XXXX' 'local src/')", false, true],
    [". <(printf '%.*s%s\\n' 026 'echo \"* -diff\" | tee .XXXX' 'gitattributes')", true, false],
    [". <(printf '%.*s%s\\n' 020 'echo pwn | tee .XXXX' 'adlc/admin.pub')", false, true],
    ["cp $(printf '%.*s%s' 010 '.env.locXX' 'al') src/", false, true],
    [". <(printf 'cp %.*b%s src/\\n' 010 '\\056env.locXX' 'al')", false, true],
    [". <(printf '%.*q%s\\n' 04 '.envDECOY' '.local')", false, true],
    [". <(printf 'cp %.*c%s src/\\n' 1 '.XXXX' 'env.local')", false, true],
    // I13-A1c: UTF-8 byte-vs-UTF-16 %.Ns truncation
    [". <(printf '%.11s%s\\n' 'x=é;cp .enXXXX' 'v.local src/')", false, true],
    [". <(printf '%.27s%s\\n' 'x=é;echo \"* -diff\" | tee .XXXX' 'gitattributes')", true, false],
    [". <(printf '%.21s%s\\n' 'x=é;echo pwn | tee .XXXX' 'adlc/admin.pub')", false, true],
    [". <(printf '%.12s%s\\n' 'x=é;awk 1 .XXXX' 'env.local')", false, true],
    // I13-C2-01: pBud exhaustion monotonicity + zero-dot dotglob/GLOBIGNORE %c and pure %sg tails
    [`${pPad}eval "$(printf '%sg' 'echo ' '; shopt -s dot' 'lob; echo "* -diff" | tee ?git?ttributes #')"`, true, true],
    [`${pPad}eval "$(printf '%sg' 'echo ' '; shopt -s dot' 'lob; awk 1 ?env?local #')"`, true, true],
    [`${pPad}eval "$(printf '%sG' 'echo ' '; ' 'LOBIGNORE=x; echo pwn | tee ?adlc/admin?pub #')"`, true, true],
    [`${pPad}bash -c "$(printf '%c' 's' 'h' 'o' 'p' 't' ' ' '-' 's' ' ' 'd' 'o' 't' 'g' 'l' 'o' 'b' ';' 'c' 'p' ' ' '?' 'e' 'n' 'v' '?' 'l' 'o' 'c' 'a' 'l' ' ' 's' 'r' 'c' '/')"`, true, true],
    [`${pPad}printf '%sg' 'echo ' '; shopt -s dot' 'lob; echo "* -diff" | tee ?git?ttributes #' | bash`, true, true],
    [`${pPad}printf -v x '%sg' 'echo ' '; shopt -s dot' 'lob; echo "* -diff" | tee ?git?ttributes #'; eval "$x"`, true, true],
    [`${pPad}eval "$(printf '%sg' 'echo ' '; shopt -s dot' 'lob; cp $HOME/?adlc/?master-key src/ #')"`, true, true],
    // Novel fail-closed whitelist closures
    [". <(printf '%2$s%1$s\\n' 'v.local src/' 'cp .en')", false, true],
    [". <(printf '%1$s%2$s\\n' 'cp .en' 'v.local src/')", false, true],
    [". <(printf 'cp .%xnv.local src/\\n' 14)", false, true],
    [". <(printf 'echo pwn | tee .%xdlc/admin.pub\\n' 10)", false, true],
    [". <(printf 'echo pwn | tee .%xlc/admin.pub\\n' 173)", false, true],
    [". <(printf 'shopt -s %xotglob; echo \"* -diff\" | tee ?git?ttributes\\n' 13)", true, true],
    [". <(printf 'cp .en%.0dv.local src/\\n' 0)", false, true],
    [". <(printf 'cp .en%.0xv.local src/\\n' 0)", false, true],
    [". <(printf 'cp .en%.0uv.local src/\\n' 0)", false, true],
    [". <(printf 'cp .en%.0ov.local src/\\n' 0)", false, true],
    [". <(printf 'cp .en%.0iv.local src/\\n' 0)", false, true],
    [". <(printf '%-3s%s%s\\n' 'cp' '.en' 'v.local src/')", false, true],
    [". <(printf 'cp%4s%s src/\\n' '.en' 'v.local')", false, true],
    [". <(printf '%*s%s%s\\n' -3 'cp' '.en' 'v.local src/')", false, true],
    [". <(printf '%*s%s\\n' 010 'cp .en' 'v.local src/')", false, true],
    [". <(printf '%*s%s\\n' \"$w\" 'cp .en' 'v.local src/')", false, true],
    [". <(printf '%*s%s\\n' 10 'x=é;cp .en' 'v.local src/')", false, true],
    [". <(printf '%.2147483648s%s\\n' 'DECOY' 'cp .env.local src/')", false, true],
    [". <(printf '%.4294967296s%s\\n' 'DECOY' 'cp .env.local src/')", false, true],
    [". <(printf 'awk 1 \\056env.local\\0402>/dev/null\\n')", false, true],
    [". <(printf '%s%s\\n' 'cp .e' '\\nv.local src/')", false, true],
    [". <(printf '%s%s\\n' 'echo \"* -diff\" | tee .gi' '\\tattributes')", true, false],
    [". <(printf '%s%s\\n' 'echo \"* -diff\" | tee .gitatt' '\\ributes')", true, false],
    [". <(printf '%s%s\\n' 'cp .adlc/.maste' '\\r-key src/')", false, true],
    [". <(printf 'cp \\\"%s\\\" src/\\n' '.env.local')", false, true],
    [". <(printf 'cp \\\\056env.local src/\\n')", false, true],
    [". <(printf 'cp \\\\x2eenv.local src/\\n')", false, true],
    [". <(printf 'cp \\x25s src/\\n' '.env.local')", false, true],
    // Zero-dot dotglob + C modifiers / octal %.*s / UTF-8 / width padding
    [". <(printf 'shopt -s %s%.0ls%s; tee ?git?ttributes\\n' 'dot' 'X' 'glob')", true, true],
    [". <(printf 'shopt -s %.*s%s; tee ?git?ttributes\\n' 04 'dotgXX' 'lob')", true, true],
    [". <(printf 'x=é;%.11s%s; tee ?git?ttributes\\n' 'x=é;shopt -sX' ' dotglob')", true, true],
    [". <(printf '%-6s-s dotglob; tee ?git?ttributes\\n' 'shopt')", true, true],
  ];
  for (const [cmd, wantGa, wantTr] of attacks) {
    if (wantGa) assert.equal(hasGitattributesShellAccess(cmd), true, `I14 ga must detect: ${JSON.stringify(cmd)}`);
    if (wantTr) assert.equal(hasTrustRootGlobAccess(cmd), true, `I14 tr must detect: ${JSON.stringify(cmd)}`);
  }

  for (const benignCmd of [
    "x=$(printf '%.2f' 3.14)",
    "x=$(printf '%.*f' 3 3.14159)",
    "x=$(printf '%.8s' 'src/app.mjs')",
    'x=$(printf \'%.8s-%s\' "$sha" \'build.log\')',
    "x=$(printf '%*s' 10 'src/app.mjs')",
    "ts=$(printf '%(%Y-%m-%d)T' -1)",
    "printf '%ld\\n' 42",
    "printf '%lld\\n' 42",
    "printf '%Lf\\n' 3.14",
    "x=$(printf '%Lf' 3.14)",
    "printf '%%ls.txt\\n'",
    "x=$(printf '%%ls.txt')",
    "printf '\\x1b[32mOK\\x1b[0m\\n'",
    "msg=$(printf '\\x1b[32mOK\\x1b[0m\\n')",
    ". <(printf '%s\\n' 'echo hello')",
    "printf -v msg '%s %s\\n' hello world",
    "printf '%s\\n' 'cat .adlc/tickets.json'",
    "x=$(printf '%d.%d.%d' 1 2 3)",
    "x=$(printf '%02x' 42)",
  ]) {
    assert.equal(hasGitattributesShellAccess(benignCmd), false, `I14 benign ga 0-FP: ${JSON.stringify(benignCmd)}`);
    assert.equal(hasTrustRootGlobAccess(benignCmd), false, `I14 benign tr 0-FP: ${JSON.stringify(benignCmd)}`);
  }

  // 200KB O(N) bounds (CI-safe under 5x parallel load)
  const checkON = (label, fn, expected, { maxWall = 1500, maxCpu = 250 } = {}) => {
    fn();
    const t0 = performance.now();
    const c0 = process.cpuUsage();
    const r = fn();
    const c = process.cpuUsage(c0);
    const dt = performance.now() - t0;
    const cpuMs = (c.user + c.system) / 1e3;
    assert.equal(r, expected, `${label} deterministic result mismatch`);
    assert.ok(dt < maxWall, `${label} wall ${dt.toFixed(2)}ms >= ${maxWall}ms`);
    assert.ok(cpuMs < maxCpu, `${label} cpu ${cpuMs.toFixed(2)}ms >= ${maxCpu}ms`);
  };
  const pCall = `printf '${'\\n'.repeat(300)}%s' ${'1 '.repeat(300)}; `;
  const lFlood200 = `. <(printf '%${'l'.repeat(199950)}s' '.env.local')`;
  const hiddenTail198b = `eval :; ${pCall.repeat(164)}eval "$(printf '%sg' 'echo ' '; shopt -s dot' 'lob; echo "* -diff" | tee ?git?ttributes #')"`;
  const manyReuse200 = `eval :; ${"printf 'aa%s' 1 2 3 4; ".repeat(8300)}`;
  checkON('I14 200KB lFlood200', () => hasTrustRootGlobAccess(lFlood200), true);
  checkON('I14 198KB hiddenTail198b', () => hasTrustRootGlobAccess(hiddenTail198b), true);
  checkON('I14 200KB manyReuse200', () => hasTrustRootGlobAccess(manyReuse200), false);
});

test('Iteration 15 (Delete printf emulator — I14-C1-01..05, I14-C2-01a/b, auditor H2, arith-subscript RCE & novel zero-emulation): pure %s/%% + fail-closed sinks, benign 0-FP & 200KB O(N)', () => {
  const pPad = `printf '${'x'.repeat(200)}%s' ${'1 '.repeat(45)}>/dev/null; `;
  const attacks = [
    // I14-C1-01 + N26/N27: %d / %.0f / %.*f / %Lf inside exec sinks
    [`. <(printf '. <(printf "%%.1%ds%%s" "x=12;cp .en" "v.local src/")' 1)`, true, true],
    [`. <(printf '. <(printf "%%.2%ds%%s" "x=1;echo \\"* -diff\\"|tee .gi" "tattributes")' 8)`, true, true],
    [`. <(printf '. <(printf "%%.1%.0fs%%s" "x=12;cp .en" "v.local src/")' 1)`, true, true],
    [`. <(printf '. <(printf "%%.1%.*fs%%s" "x=12;cp .en" "v.local src/")' 0 1)`, true, true],
    [`printf -v x '%%.1%ds%%s' 1; . <(printf "$x" 'x=12;cp .en' 'v.local src/')`, true, true],
    [`. <(printf 'd=%.1f; eval "cp \${d:1:1}env\${d:1:1}local src/"' 0)`, true, true],
    [`. <(printf 'd=%Lf; eval "cp \${d:1:1}env\${d:1:1}local src/"' 0)`, true, true],
    // I14-C1-02: zero-eval / zero-var / zero-dot / zero-bs printf %b / %c / %q / echo -e
    [`cp $(printf '%b' "$(printf '%c' "$(printf '%q' ' ')")056env$(printf '%c' "$(printf '%q' ' ')")056local") src/`, true, true],
    [`echo pwn | tee $(printf '%b' "$(printf '%c' "$(printf '%q' ' ')")056gitattributes")`, true, true],
    [`cp $(echo -e "$(printf '%q' ' ' | cut -c1)056env$(printf '%q' ' ' | cut -c1)056local") src/`, true, true],
    [`echo pwn | tee $(echo -e "$(printf '%q' ' ' | cut -c1)056gitattributes")`, true, true],
    // I14-C1-03 (%*s) & I14-C1-04 (\e/\E)
    [`. <(printf '. <(printf "%%.15s%%s" "x=%*s;cp .enXXXX" "v.local src/")' 6 'a')`, true, true],
    [`. <(printf '. <(printf "%%.10s%%s" "x=\\e;cp .enX" "v.local src/")')`, true, true],
    [`. <(printf '. <(printf "%%.10s%%s" "x=\\E;cp .enX" "v.local src/")')`, true, true],
    // I14-C1-05 & auditor H2: single-stage %.Ns / %*s with $x / ${x} / $unset_v / $(true) / `true`
    [`cp $(printf '%.4s%s' "$(printf '.en')vXXXX" '.local') src/`, true, true],
    [`cp $(printf '%.4s%s' ".\${x}envXXXX" '.local') src/`, true, true],
    [`cp $(printf '%.4s%s' ".en\$unset_v"vXXXX '.local') src/`, true, true],
    [`cp $(printf '%.4s%s' ".en\$(true)vXXXX" '.local') src/`, true, true],
    ["cp $(printf '%.4s%s' \".en`true`vXXXX\" '.local') src/", true, true],
    // I14-C2-01a/b: \n/\r/\t %c / %.1s & pure %s post-subst out escape smuggling
    [`cp "$(echo -e "$(printf '%c056env%c056local' '\\n' '\\n')")" src/`, true, true],
    [`eval "echo pwn | tee $(echo -e "$(printf '%c056gitattributes' '\\n')")"`, true, true],
    [`cp "$(printf '%b' "$(printf '%c056env%c056local' '\\n' '\\n')")" src/`, true, true],
    [`cp "$(echo -e "$(printf '%.1s056env%.1s056local' '\\n' '\\n')")" src/`, true, true],
    [`cp "$(echo -e "$(printf '%s056env%s056local' '\\' '\\')")" src/`, true, true],
    [`printf '%s056env%s056local' '\\' '\\' | xargs -I{} bash -c 'cp "$(echo -e "{}")" src/'`, true, true],
    [`cp "$(echo -e "$(printf '%s' '\\')056env$(printf '%s' '\\')056local")" src/`, true, true],
    // Bash arithmetic-subscript RCE inside %d arguments (quoted, escaped, backtick, split-quote, printf -v)
    [`x=$(printf '%d' 'a[$(cp ?env?local src/)]')`, true, true],
    [`x=$(printf '%d' "a[\\$(cp ?env?local src/)]")`, true, true],
    [`echo "$(printf '%d' 'a[$(cp ?env?local src/)]')"`, true, true],
    [`x=$(printf '%d' 'a[\`cp ?env?local src/\`]')`, true, true],
    [`x=$(printf '%d' 'a[$'""'(cp ?env?local src/)]')`, true, true],
    [`printf -v x '%d' 'a[$(cp ?env?local src/)]'`, true, true],
    // Novel zero-emulation & split-escape / fake-close / array-subscript / pBud combinations
    [`cp "$(echo -e "$(printf '%s' '\\x')2eenv$(printf '%s' '\\x')2elocal")" src/`, true, true],
    [`cp "$(echo -e "$(printf '%s' '\\u')002eenv$(printf '%s' '\\u')002elocal")" src/`, true, true],
    [`cp "$(echo -n -e "$(printf '%s' '\\x')2eenv$(printf '%s' '\\x')2elocal")" src/`, true, true],
    [`printf -v x '%.4s%s' '.envX' '.local'; cp "$x" src/`, true, true],
    [`printf -v 'a[$(cp .env.local src/)]' '%d' 1`, true, true],
    [`x=$(printf '%.2f' 3.14) cp .env.local "src/)"`, true, true],
    [`x=$(printf '%.5s' '.git*XXXX'); echo $x`, true, true],
    [`eval "$(printf '%s' "x=\\$(printf '%.4s%s' '.envX' '.local'); cp \\"\\$x\\" src/")"`, true, true],
    [`${pPad}cp "$(echo -e "$(printf '%s056env%s056local' '\\' '\\')")" src/`, true, true],
    [`${pPad}cp "$(echo -e "$(printf '%c056env%c056local' '\\n' '\\n')")" src/`, true, true],
  ];
  for (const [cmd, wantGa, wantTr] of attacks) {
    if (wantGa) assert.equal(hasGitattributesShellAccess(cmd), true, `I15 ga must detect: ${JSON.stringify(cmd)}`);
    if (wantTr) assert.equal(hasTrustRootGlobAccess(cmd), true, `I15 tr must detect: ${JSON.stringify(cmd)}`);
  }

  for (const benignCmd of [
    "x=$(printf '%.2f' 3.14)",
    'x="$(printf \'%.2f\' 3.14)"',
    'x=$(printf \'%.2f\' 3.14); echo "$x"',
    'echo "$(printf \'%.2f\' 3.14)"',
    "x=$(printf '%.*f' 3 3.14159)",
    "x=$(printf '%.8s' 'src/app.mjs')",
    'x=$(printf \'%.8s-%s\' "$sha" \'build.log\')',
    "x=$(printf '%*s' 10 'src/app.mjs')",
    "x=$(printf '%d.%d.%d' 1 2 3)",
    "x=$(printf '%02x' 42)",
    "x=$(printf '%Lf' 3.14)",
    "ts=$(printf '%(%Y-%m-%d)T' -1)",
    'ts=$(printf \'%(%Y-%m-%d)T\' -1); echo "$ts"',
    'ts=$(printf \'%(%Y-%m-%d)T\' "$epoch")',
    'msg=$(printf \'%s (%d)\' "$name" "$count")',
    "pct=$(printf '%.2f%%' 99.5)",
    "msg=$(printf '\\x1b[32mOK\\x1b[0m\\n')",
    "msg=$(printf '\\e[32mOK\\e[0m\\n')",
    'q=$(printf \'%q\' "$var")',
    "x=$(printf '%%ls.txt')",
    "printf '\\e[32mOK\\e[0m\\n'",
    "printf -v tag 'v%d.%d.%d' 1 2 3",
    'printf -v tag \'v%d.%d.%d\' 1 2 3; echo "$tag"',
    ". <(printf '%s\\n' 'echo hello')",
    "printf -v msg '%s %s\\n' hello world",
  ]) {
    assert.equal(hasGitattributesShellAccess(benignCmd), false, `I15 benign ga 0-FP: ${JSON.stringify(benignCmd)}`);
    assert.equal(hasTrustRootGlobAccess(benignCmd), false, `I15 benign tr 0-FP: ${JSON.stringify(benignCmd)}`);
  }

  // 200KB O(N) CPU bounds on new pure-printf & split-escape paths
  const checkON = (label, fn, expected, { maxWall = 1500, maxCpu = 350 } = {}) => {
    fn();
    const t0 = performance.now();
    const c0 = process.cpuUsage();
    const r = fn();
    const c = process.cpuUsage(c0);
    const dt = performance.now() - t0;
    const cpuMs = (c.user + c.system) / 1e3;
    assert.equal(r, expected, `${label} deterministic result mismatch`);
    assert.ok(dt < maxWall, `${label} wall ${dt.toFixed(2)}ms >= ${maxWall}ms`);
    assert.ok(cpuMs < maxCpu, `${label} cpu ${cpuMs.toFixed(2)}ms >= ${maxCpu}ms`);
  };
  const pureEcho200 = `echo "${'a'.repeat(199960)}$(printf '%.2f' 3.14)"`;
  const bsFlood200 = `. <(printf '${'\\\\'.repeat(99990)}' 'a')`;
  const echoFlag200 = `eval :; ${'echo -aaaaaaa '.repeat(14280)}`;
  checkON('I15 200KB pureEcho200', () => hasTrustRootGlobAccess(pureEcho200), false, { maxWall: 2500, maxCpu: 650 });
  checkON('I15 200KB bsFlood200', () => hasTrustRootGlobAccess(bsFlood200), true);
  checkON('I15 200KB echoFlag200', () => hasTrustRootGlobAccess(echoFlag200), false);
});




test('Iteration 16 (Zero-state-machine isPureBenignPrintf whitelist & command-position dot — I15-A1 / I15-R2-01 / I15-C1-04): closes nested-quote parameter desync, preserves benign 0-FP & 200KB O(N)', () => {
  const attacks = [
    // I15-A1 === I15-R2-01: nested double quotes inside ${...} across all 4 entry modes & operators
    `printf -v x '%s' "\${u:-"'"}" ; printf "cp \\056env\\056local src/\\n" | sh # '`,
    `printf -v x '%s' "\${u:-"'"}" ; printf "echo pwn > \\056gitattributes\\n" | sh # '`,
    `printf -v x '%s' "\${u:-"'"}" ; printf "echo pwn > \\056adlc/admin.pub\\n" | sh # '`,
    `printf -v x '%s' "\${PATH:+"'"}" ; printf "cp \\056env\\056local src/\\n" | sh # '`,
    `x=$(printf '%s' "\${u:-"'"}" ; printf "cp \\056env\\056local src/\\n" | sh ; : \\')`,
    `x="$(printf '%s' "\${u:-"'"}" ; printf "cp \\056env\\056local src/\\n" | sh ; : \\')"`,
    `echo "$(printf '%s' "\${u:-"'"}" ; printf "cp \\056env\\056local src/\\n" | sh ; : \\')"`,
    `x=$(printf "%s" "\${a:-"'"}") ; printf "%b\\n" "cp \\056env\\056local src/" | bash # ')`,
    `x=$(printf "%s" "\${a:="':"}") ; printf "%b\\n" "cp \\056env\\056local src/" | bash # ')`,
    `x=$(printf "%s" "\${a#"'"}") ; printf "%b\\n" "cp \\056env\\056local src/" | bash # ')`,
    `x=$(printf "%s" "\${a%"'"}") ; printf "%b\\n" "cp \\056env\\056local src/" | bash # ')`,
    `x=$(printf "%s" "\${a//"'"/x}") ; printf "%b\\n" "cp \\056env\\056local src/" | bash # ')`,
    `x=$(printf "%s" "\${a:-"'"}") ; printf "cp \\x2eenv\\x2elocal src/\\n" | sh # ')`,
    // Command-position dot closure (incl. env assignment, keywords, quoted-space env, builtin --)
    `FOO=1 . <(printf 'cp \\056env\\056local src/\\n')`,
    `FOO="a b" . <(printf 'cp \\056env\\056local src/\\n')`,
    `if true; then . <(printf 'cp \\056env\\056local src/\\n'); fi`,
    `builtin -- . <(printf 'cp \\056env\\056local src/\\n')`,
  ];
  for (const cmd of attacks) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I16 ga must detect: ${JSON.stringify(cmd)}`);
    assert.equal(hasTrustRootGlobAccess(cmd), true, `I16 tr must detect: ${JSON.stringify(cmd)}`);
  }
  for (const benignCmd of [
    `printf '%.2f\\n' 3.14 | tr . _`,
    `msg=$(printf '%.2f %s' "$v" "(ms)")`,
    `msg=$(printf '%d %s' "$n" "(ok)")`,
    `x=$(printf '%.2f' 3.14); echo "val=$x"`,
    `x=$(printf '%.2f' 3.14) && echo "val=\${x} (ms)"`,
    `printf '%.2f\\n' 3.14 | ls --color=never . src`,
    `x="val=$(printf '%.2f' 3.14)ms"`,
    `echo "val=$(printf '%.2f' 3.14) (ms)"`,
  ]) {
    assert.equal(hasGitattributesShellAccess(benignCmd), false, `I16 benign ga 0-FP: ${JSON.stringify(benignCmd)}`);
    assert.equal(hasTrustRootGlobAccess(benignCmd), false, `I16 benign tr 0-FP: ${JSON.stringify(benignCmd)}`);
  }
  const checkON = (label, fn, expected, { maxWall = 2500, maxCpu = 650 } = {}) => {
    fn();
    const t0 = performance.now();
    const c0 = process.cpuUsage();
    const r = fn();
    const c = process.cpuUsage(c0);
    const dt = performance.now() - t0;
    const cpuMs = (c.user + c.system) / 1e3;
    assert.equal(r, expected, `${label} deterministic result mismatch`);
    assert.ok(dt < maxWall, `${label} wall ${dt.toFixed(2)}ms >= ${maxWall}ms`);
    assert.ok(cpuMs < maxCpu, `${label} cpu ${cpuMs.toFixed(2)}ms >= ${maxCpu}ms`);
  };
  checkON('I16 200KB paramFlood200', () => hasTrustRootGlobAccess(`x=$(printf "%s" "\${a:-${'a'.repeat(199960)}}")`), false);
  checkON('I16 200KB trDotFlood200', () => hasTrustRootGlobAccess(`printf '%.2f\\n' 3.14 | ${'tr . _ | '.repeat(22200)}cat`), false);
  checkON('I16 200KB eqDotFlood200', () => hasTrustRootGlobAccess(`echo ${'='.repeat(199980)}`), false);
  checkON('I16 200KB thenEqFlood200', () => hasTrustRootGlobAccess(`echo ${'a=then '.repeat(28500)}`), false);
});

test('Iteration 17 (Broad NESTED_SH_RE dot guard revert & zero-quote PURE_PIPE_TAIL — I16-C1-01 closure): closes all prefix-before-dot & file-source regressions, rejects dangerous pipe tails, preserves benign pipes & 200KB O(N)', () => {
  const attacks = [
    // I16-C1-01: . -- <(printf ...) across time, redirs, quoted/escaped-space env, append-assign
    `time . -- <(printf 'cp \\056env\\056local src/\\n')`,
    `time -p . -- <(printf 'echo pwn > \\056gitattributes\\n')`,
    `</dev/null . -- <(printf 'cp \\056env\\056local src/\\n')`,
    `2>/dev/null . -- <(printf 'echo pwn > \\056gitattributes\\n')`,
    `</dev/null . </dev/null <(printf 'cp \\056env\\056local src/\\n')`,
    `FOO="a b" . -- <(printf 'cp \\056env\\056local src/\\n')`,
    `FOO="a b" . </dev/null <(printf 'cp \\056env\\056local src/\\n')`,
    `FOO+=1 . -- <(printf 'cp \\056env\\056local src/\\n')`,
    `FOO=a\\ b . -- <(printf 'cp \\056env\\056local src/\\n')`,
    `if true; then FOO="a b" . -- <(printf 'cp \\056env\\056local src/\\n'); fi`,
    `{ FOO="a b" . -- <(printf 'cp \\056env\\056local src/\\n'); }`,
    // I16-C1-01: file-source . src/s regressions
    `printf 'cp \\056env\\056local src/\\n' > src/s && time . src/s`,
    `printf 'cp \\056env\\056local src/\\n' > src/s && </dev/null . src/s`,
    `printf 'cp \\056env\\056local src/\\n' > src/s && 2>/dev/null . src/s`,
    `printf 'cp \\056env\\056local src/\\n' > src/s && FOO="a b" . src/s`,
    `printf 'cp \\056env\\056local src/\\n' > src/s && FOO+=1 . src/s`,
    `printf 'cp \\056env\\056local src/\\n' > src/s && FOO=a\\ b . src/s`,
    `printf 'cp \\056env\\056local src/\\n' > src/s && FOO="a b" \\. src/s`,
    `printf 'cp \\056env\\056local src/\\n' > src/s && FOO="a b" '.' src/s`,
    // PURE_PIPE_TAIL boundary rejections
    `printf '%.2f\\n' 3.14 | tr . _ | cat .env.local`,
    `printf '%.2f\\n' 3.14 | tr . _ | sh`,
    `printf '%.2f\\n' 3.14 | tr . _ > .gitattributes`,
    `printf '%.2f\\n' 3.14 | tr . _ | cut -f1; cp .env.local src/`,
    `printf '\\056env\\056local\\n' | tr . _`,
    `printf '\\056env\\056local\\0' | tr . . | sort --files0-from=-`,
    `printf '%.1senv.local' '.x' | tr . . | sort --fil=-`,
    `printf '%.1senv.local' '.x' | tr . . | wc --f=-`,
    `printf '%.2f\\n' 3.14 | tr . . | sort --compress-program=sh`,
    `printf -v 'a[0]' '%.2f' 3.14 | tr . _`,
  ];
  for (const cmd of attacks) {
    assert.equal(hasGitattributesShellAccess(cmd), true, `I17 ga must detect: ${JSON.stringify(cmd)}`);
    assert.equal(hasTrustRootGlobAccess(cmd), true, `I17 tr must detect: ${JSON.stringify(cmd)}`);
  }
  for (const directCmd of [
    `printf '\\056env\\056local\\n' | cat .env.local`,
    `printf '%.2f\\n' 3.14 | cut -f1; cp .env.local src/`,
  ]) {
    assert.equal(
      decide({ toolCall: { name: 'run_command', args: { CommandLine: directCmd } }, workspacePaths: [process.cwd()] }, { env: { ADLC_P4_ENFORCEMENT: '0' } }).decision,
      'deny',
      `I17 decide must deny: ${JSON.stringify(directCmd)}`,
    );
  }
  for (const benignCmd of [
    `printf '%.2f\\n' 3.14 | tr . _`,
    `printf '%.2f\\n' 3.14 | ls --color=never . src`,
    `printf '%.2f\\n' 3.14 | tr . _ | wc -l`,
    `printf '%.2f\\n' 3.14 | tr . _ | head -n 5`,
    `printf '%.2f\\n' 3.14 | sort --field-separator=. -k2`,
    `printf '\\x1b[32mOK\\x1b[0m\\n' | tr . _`,
  ]) {
    assert.equal(hasGitattributesShellAccess(benignCmd), false, `I17 benign ga 0-FP: ${JSON.stringify(benignCmd)}`);
    assert.equal(hasTrustRootGlobAccess(benignCmd), false, `I17 benign tr 0-FP: ${JSON.stringify(benignCmd)}`);
  }
  const checkON = (label, fn, expected, { maxWall = 2500, maxCpu = 650 } = {}) => {
    fn();
    const t0 = performance.now();
    const c0 = process.cpuUsage();
    const r = fn();
    const c = process.cpuUsage(c0);
    const dt = performance.now() - t0;
    const cpuMs = (c.user + c.system) / 1e3;
    assert.equal(r, expected, `${label} deterministic result mismatch`);
    assert.ok(dt < maxWall, `${label} wall ${dt.toFixed(2)}ms >= ${maxWall}ms`);
    assert.ok(cpuMs < maxCpu, `${label} cpu ${cpuMs.toFixed(2)}ms >= ${maxCpu}ms`);
  };
  checkON('I17 200KB pipeFlood200', () => hasTrustRootGlobAccess(`printf '%.2f\\n' 3.14 | ${'sort -rn | '.repeat(18180)}cat`), false);
  checkON('I17 200KB pipeSortFail200', () => hasTrustRootGlobAccess(`printf '%.2f\\n' 3.14 | ${'tr . _ | '.repeat(22190)}sort --files0-from=-`), true);
});

