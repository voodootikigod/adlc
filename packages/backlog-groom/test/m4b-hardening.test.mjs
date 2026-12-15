import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { revalidateAction } from '../lib/apply.mjs';
import { contentHash } from '../lib/content-hash.mjs';
import { acquireApplyLock, STALE_LOCK_MS } from '../lib/io.mjs';
import { buildPromptOnlyOutput } from '../lib/prompt-only.mjs';

const BIN = resolve(fileURLToPath(import.meta.url), '../../bin/backlog-groom.mjs');

// ── Fail-closed updatedAt revalidation ───────────────────────────────────────

test('revalidateAction fails closed on missing, empty, whitespace, non-string, or mismatched updatedAt', () => {
  const files = { 'src/a.mjs': 'something else\n' };
  const io = {
    readFile: (f) => {
      if (!(f in files)) throw new Error('ENOENT');
      return files[f];
    },
    pathKind: (f) => (f in files ? 'blob' : null),
    lastCommitFor: () => 'abc1234',
  };
  const hash = contentHash(['src/a.mjs'], io);
  const makeAction = (overrides = {}) => ({
    number: 42,
    action: 'close',
    verdict: 'fixed',
    contentHash: hash,
    updatedAt: '2026-01-01T00:00:00Z',
    citedPaths: ['src/a.mjs'],
    ...overrides,
  });
  const makeIssue = (overrides = {}) => ({
    number: 42,
    state: 'OPEN',
    title: 'Fix widget',
    body: '**Location** `src/a.mjs:1`\n\n```\ngone\n```\n',
    labels: [],
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  });

  // Matching non-empty updatedAt passes
  const okRes = revalidateAction(makeAction(), {
    fetchIssue: () => makeIssue(),
    profile: { autonomyFloor: ['close'], frozenPaths: [] },
    io,
  });
  assert.equal(okRes.ok, true, `expected ok: true, got: ${okRes.reason}`);

  // Missing / empty / whitespace / non-string issue.updatedAt MUST fail closed
  for (const badUpdatedAt of [undefined, null, '', '   ', 12345]) {
    const res = revalidateAction(makeAction(), {
      fetchIssue: () => makeIssue({ updatedAt: badUpdatedAt }),
      profile: { autonomyFloor: ['close'], frozenPaths: [] },
      io,
    });
    assert.equal(res.ok, false, `issue.updatedAt=${JSON.stringify(badUpdatedAt)} must fail closed`);
    assert.match(res.reason, /updatedAt/);
  }

  // Whitespace or non-string action.updatedAt MUST fail closed
  for (const badActionTs of ['', '   ', null, 999]) {
    const res = revalidateAction(makeAction({ updatedAt: badActionTs }), {
      fetchIssue: () => makeIssue(),
      profile: { autonomyFloor: ['close'], frozenPaths: [] },
      io,
    });
    assert.equal(res.ok, false, `action.updatedAt=${JSON.stringify(badActionTs)} must fail closed`);
    assert.match(res.reason, /updatedAt/);
  }

  // Mismatched updatedAt MUST fail closed
  const changed = revalidateAction(makeAction(), {
    fetchIssue: () => makeIssue({ updatedAt: '2026-01-02T00:00:00Z' }),
    profile: { autonomyFloor: ['close'], frozenPaths: [] },
    io,
  });
  assert.equal(changed.ok, false);
  assert.match(changed.reason, /changed since/);
});

// ── Core-backed acquireApplyLock invariants ──────────────────────────────────

test('acquireApplyLock writes atomic owner.json with 0600 mode, UUID token, and distinguishes non-EEXIST errors', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-m4b-lock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const lockPath = join(dir, 'ledger.json.lock');
  const release = acquireApplyLock(lockPath);
  const ownerPath = join(lockPath, 'owner.json');
  const owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
  assert.equal(owner.pid, process.pid);
  assert.equal(typeof owner.token, 'string');
  assert.ok(owner.token.length >= 16);
  assert.equal(owner.hostname, hostname());
  assert.equal(typeof owner.createdAt, 'number');
  if (process.platform !== 'win32') {
    assert.equal(statSync(ownerPath).mode & 0o777, 0o600);
  }
  release();
  assert.equal(existsSync(lockPath), false);

  // Non-EEXIST: parent is a regular file (ENOTDIR)
  const fileParent = join(dir, 'not-a-dir');
  writeFileSync(fileParent, 'file');
  assert.throws(
    () => acquireApplyLock(join(fileParent, 'ledger.json.lock')),
    (err) => err.isOpError === true && err.code === 'ENOTDIR' && !/another apply run holds the lock/.test(err.message),
  );

  // Non-EEXIST: missing parent (ENOENT)
  assert.throws(
    () => acquireApplyLock(join(dir, 'missing-dir', 'ledger.json.lock')),
    (err) => err.isOpError === true && err.code === 'ENOENT' && !/another apply run holds the lock/.test(err.message),
  );

  // Symlinked owner.json fails closed
  mkdirSync(lockPath);
  const outside = join(dir, 'outside-owner.json');
  writeFileSync(outside, JSON.stringify({ pid: 999999, hostname: hostname(), token: 'sym', createdAt: 0 }));
  symlinkSync(outside, join(lockPath, 'owner.json'));
  assert.throws(
    () => acquireApplyLock(lockPath, { staleMs: 0, isPidAlive: () => false }),
    (err) => err.isOpError === true && err.code === 'EEXIST',
  );
  rmSync(lockPath, { recursive: true, force: true });
});

// ── Offline --prompt-only CLI contract ───────────────────────────────────────

test('backlog-groom --prompt-only runs completely offline with zero gh/git/reviewer/fs side effects', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-prompt-only-'));
  const shimDir = mkdtempSync(join(tmpdir(), 'groom-shim-bin-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(shimDir, { recursive: true, force: true });
  });

  const callLog = join(shimDir, 'invocations.log');
  for (const tool of ['gh', 'git', 'adversarial-review']) {
    const p = join(shimDir, tool);
    writeFileSync(p, `#!/bin/sh\necho "${tool} $*" >> ${JSON.stringify(callLog)}\nexit 99\n`);
    chmodSync(p, 0o755);
  }

  const env = {
    ...process.env,
    PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
    ANTHROPIC_API_KEY: '',
    OPENAI_API_KEY: '',
    GEMINI_API_KEY: '',
    ADLC_MANIFEST_KEY: '',
    ADLC_MANIFEST_PRIVATE_KEY: '',
  };

  // 1. --help documents --prompt-only
  const helpRes = spawnSync(process.execPath, [BIN, '--help'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /--prompt-only/);

  // 2. Bare --prompt-only in empty dir
  const bare = spawnSync(process.execPath, [BIN, '--prompt-only'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(bare.status, 0, bare.stderr);
  assert.ok(bare.stdout.trim().length > 50);
  assert.equal(existsSync(join(dir, '.adlc')), false, 'must create no .adlc artifacts');

  // 3. --prompt-only --json
  const bareJson = spawnSync(process.execPath, [BIN, '--prompt-only', '--json'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(bareJson.status, 0, bareJson.stderr);
  const parsedBare = JSON.parse(bareJson.stdout);
  assert.equal(parsedBare.promptOnly, true);
  assert.equal(parsedBare.mode, 'template');
  assert.ok(Array.isArray(parsedBare.prompts) && parsedBare.prompts.length >= 1);

  // 4. --prompt-only --set <file> and --apply --set <file> --prompt-only
  const setFile = join(dir, 'groomed-set.json');
  writeFileSync(
    setFile,
    JSON.stringify({
      generatedFor: 'deadbeef',
      issues: [
        {
          number: 7,
          title: 'Remove obsolete helper',
          body: 'Drop `src/old.mjs`.',
          verdict: 'fixed',
          contentHash: 'h1',
          updatedAt: '2026-01-01T00:00:00Z',
          proposedAction: 'close',
          citedPaths: ['src/old.mjs'],
        },
        {
          number: 8,
          title: 'Ambiguous behavior',
          body: 'Maybe broken in `src/app.mjs`.',
          route: 'model',
          citedPaths: ['src/app.mjs'],
        },
      ],
    }),
  );

  for (const args of [
    [BIN, '--prompt-only', '--set', setFile, '--json'],
    [BIN, '--apply', '--set', setFile, '--prompt-only', '--json'],
  ]) {
    const res = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', env });
    assert.equal(res.status, 0, `args=${args.join(' ')}: ${res.stderr}`);
    const out = JSON.parse(res.stdout);
    assert.equal(out.promptOnly, true);
    assert.equal(out.mode, 'set');
    assert.ok(out.prompts.some((p) => p.kind === 'action-review' && p.number === 7));
    assert.ok(out.prompts.some((p) => p.kind === 'model-verdict' && p.number === 8));
  }

  // 5. --prompt-only --set /nonexistent.json exits 1
  const missing = spawnSync(process.execPath, [BIN, '--prompt-only', '--set', join(dir, 'nope.json')], {
    cwd: dir,
    encoding: 'utf8',
    env,
  });
  assert.equal(missing.status, 1);

  // 5b. --prompt-only --apply enforces validateApplyArgs (missing --set and disallowed --profile)
  const missingSet = spawnSync(process.execPath, [BIN, '--prompt-only', '--apply'], {
    cwd: dir,
    encoding: 'utf8',
    env,
  });
  assert.equal(missingSet.status, 1);
  assert.match(missingSet.stderr, /--apply requires --set/);

  const customProfile = join(dir, 'custom-profile.json');
  writeFileSync(customProfile, JSON.stringify({ schemaVersion: 1, autonomyFloor: ['label'], frozenPaths: [] }));
  const withProfile = spawnSync(
    process.execPath,
    [BIN, '--prompt-only', '--apply', '--set', setFile, '--profile', customProfile],
    { cwd: dir, encoding: 'utf8', env },
  );
  assert.equal(withProfile.status, 1);
  assert.match(withProfile.stderr, /--profile cannot be used with --apply/);

  // 6. Confirm ZERO gh / git / adversarial-review invocations across all runs
  assert.equal(existsSync(callLog), false, 'no external gh/git/reviewer tool may be invoked under --prompt-only');
});

test('buildPromptOnlyOutput formats non-empty autonomyFloor and falls back to (none — proposal-only) when empty', () => {
  const nonEmpty = buildPromptOnlyOutput({
    set: null,
    profile: { autonomyFloor: ['label', 'close'] },
    threshold: 0.25,
  });
  assert.ok(nonEmpty.prompts[0].prompt.includes('Declared autonomy floor: label, close'));
  assert.equal(nonEmpty.prompts[0].prompt.includes('(none — proposal-only)'), false);

  const empty = buildPromptOnlyOutput({
    set: null,
    profile: { autonomyFloor: [] },
    threshold: 0.2,
  });
  assert.ok(empty.prompts[0].prompt.includes('Declared autonomy floor: (none — proposal-only)'));
});

