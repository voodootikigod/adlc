import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendManifestEntry } from '@adlc/gate-manifest';
import { ticketHash, writeActiveTicket } from '@adlc/tickets';
import {
  CANONICAL_IN_SESSION_TRUST_ROOT_RAILS,
  classifyManifestEntryVerdict,
  discoverLinkedWorktrees,
  evaluatePreTool,
  evaluateStop,
  filterVerifiedPassingEntries,
  hasManifestEvidence,
  isDirectEntry,
  isReadonlyCommand,
  resolveTrustedAdlcCommand,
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
