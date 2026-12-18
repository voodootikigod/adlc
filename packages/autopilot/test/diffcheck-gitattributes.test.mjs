// S3-B1 regression suite: autopilot diffcheck.mjs (L139, L189) and maintain.mjs (L50)
// harden textual `git diff` calls with `--text --no-ext-diff --no-textconv --no-color`
// while keeping diffcheck.mjs:195 `--numstat` without `--text` so genuine binary files
// remain rejected as `binary-file` after the secret scan runs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { actualDiffCheck, manifestLineSha256 } from '../lib/diffcheck.mjs';
import { buildDenylist } from '../lib/denylist.mjs';
import { maintainOpenPrs } from '../lib/maintain.mjs';
import { withMutation } from '../lib/mutations.mjs';
import { buildCtx, prOpenRecord, FAKE, TOKEN, TICKET } from './helpers/review-ctx.mjs';
import { initRepo, commitFile, makeIssueWorktree, bareRemote } from './helpers/review-git.mjs';

const TRUST_ROOTS_PATH = new URL('../../core/trust-roots.json', import.meta.url);
const DENYLIST = buildDenylist({ trustRootsJsonText: readFileSync(TRUST_ROOTS_PATH, 'utf8') });
const BRANCH = 'adlc/autopilot/issue-7';
const MARKER = `branch.${BRANCH}.adlcAutopilotToken`;
const FAKE_GHP = `ghp_${'a1b2c3d4e5'.repeat(4)}`;

function gitEnv(cwd) {
  return {
    PATH: process.env.PATH,
    HOME: cwd,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    TZ: 'UTC',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  };
}

function git(cwd, args, { input } = {}) {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env: gitEnv(cwd),
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function writeRepoFile(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function makeNoopExtDiffScript(dir) {
  const scriptPath = join(dir, 'noop-ext-diff.sh');
  writeFileSync(scriptPath, '#!/bin/sh\nexit 0\n');
  chmodSync(scriptPath, 0o755);
  return scriptPath;
}

function makeDiffCheckCtx(repoDir, {
  key = 'synthetic-autopilot-manifest-key-001',
  secretValues = ['synthetic-autopilot-manifest-key-001', 'synthetic-extra-credential-999'],
} = {}) {
  return {
    key,
    secretValues,
    denylist: DENYLIST,
    pinned: { adlc: 'echo' },
    env: { base: { PATH: process.env.PATH } },
    paths: { issueWorktree: () => repoDir },
    spawn: async () => ({ status: 0, stdout: '', stderr: '' }),
    git: {
      localOut: async (cwd, args) => git(cwd, args).trim(),
      local: async (cwd, args, opts) => ({
        status: 0,
        stdout: git(cwd, args, { input: opts?.stdinBytes }),
        stderr: '',
      }),
    },
  };
}

function initGitBase(repoDir, files) {
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, ['init', '-q', '-b', 'main']);
  for (const [rel, content] of Object.entries(files)) {
    writeRepoFile(repoDir, rel, content);
  }
  git(repoDir, ['add', '-A']);
  git(repoDir, ['commit', '-q', '-m', 'base']);
  return git(repoDir, ['rev-parse', 'HEAD']).trim();
}

test('S3-B1 Exploit 1: subdir src/.gitattributes (-diff) + raw secret or secretValues literal returns secret-in-diff (not binary-file)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ap-s3b1-exp1-'));
  try {
    const baseOid = initGitBase(dir, { 'src/app.mjs': 'export const x = 1;\n' });

    // 1a: raw GitHub token hidden behind subdir src/.gitattributes `*.mjs -diff`
    writeRepoFile(dir, 'src/.gitattributes', '*.mjs -diff\n');
    writeRepoFile(dir, 'src/leak.mjs', `export const tok = "${FAKE_GHP}";\n`);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'leak token']);
    const head1 = git(dir, ['rev-parse', 'HEAD']).trim();

    const ctx = makeDiffCheckCtx(dir);
    const res1 = await actualDiffCheck({
      ctx,
      issue: 1,
      record: { manifestLinesWritten: [] },
      baseOid,
      head: head1,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(res1.ok, false);
    assert.equal(res1.code, 'secret-in-diff', 'secret scan must win precedence over binary-file');
    assert.ok(res1.secretHits.length > 0, 'secretHits must be non-empty');
    assert.ok(res1.paths.includes('src/leak.mjs'));

    // 1b: literal secret from ctx.secretValues (distinct from ctx.key) hidden behind `*.mjs -diff`
    git(dir, ['reset', '--hard', '-q', baseOid]);
    writeRepoFile(dir, 'src/.gitattributes', '*.mjs -diff\n');
    writeRepoFile(dir, 'src/extra.mjs', 'export const extra = "synthetic-extra-credential-999";\n');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'leak extra secret']);
    const head2 = git(dir, ['rev-parse', 'HEAD']).trim();

    const res2 = await actualDiffCheck({
      ctx,
      issue: 1,
      record: { manifestLinesWritten: [] },
      baseOid,
      head: head2,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(res2.ok, false);
    assert.equal(res2.code, 'secret-in-diff');
    assert.ok(
      res2.secretHits.some((h) => h.pattern === 'orchestrator secret value' && h.file === 'src/extra.mjs'),
      `expected orchestrator secret value hit on src/extra.mjs, got ${JSON.stringify(res2.secretHits)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('S3-B1 Exploit 2: textconv, diff.external, and color.diff=always cannot bypass actualDiffCheck secret scan', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'ap-s3b1-exp2-'));
  try {
    const repo = join(scratch, 'repo');
    const extDiff = makeNoopExtDiffScript(scratch);
    const baseOid = initGitBase(repo, { 'src/app.mjs': 'export const x = 1;\n' });

    writeRepoFile(repo, 'src/.gitattributes', '*.mjs diff=clean\n');
    writeRepoFile(repo, 'src/leak.mjs', `export const tok = "${FAKE_GHP}";\n`);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'leak under textconv']);
    const head = git(repo, ['rev-parse', 'HEAD']).trim();
    const ctx = makeDiffCheckCtx(repo);

    // 2a: textconv only
    git(repo, ['config', 'diff.clean.textconv', 'echo harmless']);
    const rTextconv = await actualDiffCheck({
      ctx,
      issue: 1,
      record: { manifestLinesWritten: [] },
      baseOid,
      head,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(rTextconv.ok, false);
    assert.equal(rTextconv.code, 'secret-in-diff');
    assert.ok(rTextconv.secretHits.length > 0);

    // 2b: diff.external only
    git(repo, ['config', '--unset', 'diff.clean.textconv']);
    git(repo, ['config', 'diff.external', extDiff]);
    const rExt = await actualDiffCheck({
      ctx,
      issue: 1,
      record: { manifestLinesWritten: [] },
      baseOid,
      head,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(rExt.ok, false);
    assert.equal(rExt.code, 'secret-in-diff');
    assert.ok(rExt.secretHits.length > 0);

    // 2c: color.diff=always only (ANSI color prefixes would break `+` parsing without --no-color)
    git(repo, ['config', '--unset', 'diff.external']);
    git(repo, ['config', 'color.diff', 'always']);
    const rColor = await actualDiffCheck({
      ctx,
      issue: 1,
      record: { manifestLinesWritten: [] },
      baseOid,
      head,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(rColor.ok, false);
    assert.equal(rColor.code, 'secret-in-diff');
    assert.ok(rColor.secretHits.length > 0);

    // 2d: all three combined simultaneously
    git(repo, ['config', 'diff.clean.textconv', 'echo harmless']);
    git(repo, ['config', 'diff.external', extDiff]);
    git(repo, ['config', 'color.diff', 'always']);
    const rAll = await actualDiffCheck({
      ctx,
      issue: 1,
      record: { manifestLinesWritten: [] },
      baseOid,
      head,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(rAll.ok, false);
    assert.equal(rAll.code, 'secret-in-diff');
    assert.ok(rAll.secretHits.length > 0);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('S3-B1 Exploit 3: constant textconv / -diff / diff.external / color.diff=always cannot bypass manifest tamper checks, while scoped valid manifest append alongside unrelated file edits still passes', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'ap-s3b1-exp3-'));
  try {
    const repo = join(scratch, 'repo');
    const extDiff = makeNoopExtDiffScript(scratch);
    const existingLine = JSON.stringify({ seq: 1, gate: 'p1', sig: 'existing-sig-1' });
    const baseOid = initGitBase(repo, {
      '.adlc/manifest.d/.gitattributes': '*.jsonl diff=constjsonl\n',
      '.adlc/manifest.d/autopilot.jsonl': `${existingLine}\n`,
      'src/app.mjs': 'export const x = 1;\nexport const y = 2;\n',
    });

    git(repo, ['config', 'diff.constjsonl.textconv', 'echo constant']);
    git(repo, ['config', 'diff.external', extDiff]);
    git(repo, ['config', 'color.diff', 'always']);
    const ctx = makeDiffCheckCtx(repo);

    // 3a: Delete existing manifest line and replace with unsigned foreign line under constant textconv
    const forgedLine = JSON.stringify({ seq: 1, gate: 'forged-unsigned' });
    writeRepoFile(repo, '.adlc/manifest.d/autopilot.jsonl', `${forgedLine}\n`);
    writeRepoFile(repo, 'src/app.mjs', 'export const x = 2;\nexport const y = 2;\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'tamper manifest']);
    const headTamper = git(repo, ['rev-parse', 'HEAD']).trim();

    const rTamper = await actualDiffCheck({
      ctx,
      issue: 1,
      record: { manifestLinesWritten: [] },
      baseOid,
      head: headTamper,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(rTamper.ok, false);
    assert.ok(
      rTamper.violations.some((v) => v.code === 'manifest-line-removed'),
      `expected manifest-line-removed, got ${JSON.stringify(rTamper.violations)}`,
    );
    assert.ok(
      rTamper.violations.some((v) => v.code === 'foreign-manifest-line'),
      `expected foreign-manifest-line, got ${JSON.stringify(rTamper.violations)}`,
    );

    // 3b: Recorded-but-unsigned manifest append under constant textconv
    git(repo, ['reset', '--hard', '-q', baseOid]);
    const unsignedLine = JSON.stringify({ seq: 2, gate: 'p5' });
    writeRepoFile(repo, '.adlc/manifest.d/autopilot.jsonl', `${existingLine}\n${unsignedLine}\n`);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'append unsigned manifest entry']);
    const headUnsigned = git(repo, ['rev-parse', 'HEAD']).trim();

    const rUnsigned = await actualDiffCheck({
      ctx,
      issue: 1,
      record: { manifestLinesWritten: [manifestLineSha256(unsignedLine)] },
      baseOid,
      head: headUnsigned,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(rUnsigned.ok, false);
    assert.ok(
      rUnsigned.violations.some((v) => v.code === 'run-entry-unsigned'),
      `expected run-entry-unsigned, got ${JSON.stringify(rUnsigned.violations)}`,
    );

    // 3b-minus-diff: Manifest line deletion under `*.jsonl -diff` fails closed as `binary-file`
    // via line 195 `--numstat`, and still catches `manifest-line-removed` via line 139 `--text`
    // even if `diffcheck.allowBinary` is active.
    const minusDiffDir = join(scratch, 'repo-minus-diff');
    const mdBaseOid = initGitBase(minusDiffDir, {
      '.adlc/manifest.d/.gitattributes': '*.jsonl -diff\n',
      '.adlc/manifest.d/autopilot.jsonl': `${existingLine}\n`,
    });
    writeRepoFile(minusDiffDir, '.adlc/manifest.d/autopilot.jsonl', `${forgedLine}\n`);
    git(minusDiffDir, ['add', '-A']);
    git(minusDiffDir, ['commit', '-q', '-m', 'tamper manifest under -diff']);
    const mdHead = git(minusDiffDir, ['rev-parse', 'HEAD']).trim();
    const mdCtx = makeDiffCheckCtx(minusDiffDir);
    const rMinusDiff = await actualDiffCheck({
      ctx: mdCtx,
      issue: 1,
      record: { manifestLinesWritten: [] },
      baseOid: mdBaseOid,
      head: mdHead,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(rMinusDiff.ok, false);
    assert.equal(rMinusDiff.code, 'binary-file');
    const rMinusDiffSeam = await withMutation('diffcheck.allowBinary', () => actualDiffCheck({
      ctx: mdCtx,
      issue: 1,
      record: { manifestLinesWritten: [] },
      baseOid: mdBaseOid,
      head: mdHead,
      scope: ['src/**'],
      ticketId: TICKET,
    }));
    assert.equal(rMinusDiffSeam.ok, false);
    assert.ok(
      rMinusDiffSeam.violations.some((v) => v.code === 'manifest-line-removed'),
      `expected manifest-line-removed under -diff with allowBinary seam, got ${JSON.stringify(rMinusDiffSeam.violations)}`,
    );

    // 3c: Positive control — valid signed append paired with an unrelated modified file (`src/app.mjs`)
    // that contains both `-` and `+` lines; kills dropping `path` from diffcheck.mjs:139.
    git(repo, ['reset', '--hard', '-q', baseOid]);
    const validLine = JSON.stringify({ seq: 2, gate: 'p5', sig: 'valid-sig-2' });
    writeRepoFile(repo, '.adlc/manifest.d/autopilot.jsonl', `${existingLine}\n${validLine}\n`);
    writeRepoFile(repo, 'src/app.mjs', 'export const x = 99;\nexport const y = 2;\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'valid manifest append plus in-scope code edit']);
    const headValid = git(repo, ['rev-parse', 'HEAD']).trim();

    const rValid = await actualDiffCheck({
      ctx,
      issue: 1,
      record: { manifestLinesWritten: [manifestLineSha256(validLine)] },
      baseOid,
      head: headValid,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(rValid.ok, true, `valid signed manifest append + unrelated file edit must pass: ${JSON.stringify(rValid)}`);
    assert.equal(rValid.code, null);
    assert.deepEqual(rValid.violations, []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('S3-B1 Exploit 4: maintain.mjs patchIdOf produces distinct non-empty patch IDs under textconv, -diff, diff.external, and color.diff=always', async () => {
  const LINES = (edits = {}) => `${Array.from({ length: 20 }, (_, i) => edits[i + 1] ?? String(i + 1)).join('\n')}\n`;

  async function runHostileRebase({ kind, attrLine }) {
    const scratch = mkdtempSync(join(tmpdir(), 'ap-s3b1-exp4-'));
    try {
      const root = join(scratch, 'repo');
      const bareDir = join(scratch, 'remote.git');
      const extDiff = makeNoopExtDiffScript(scratch);
      const baseOid = initRepo(root, {
        '.gitattributes': attrLine,
        'f.txt': LINES(),
        'other.txt': 'o\n',
      });
      git(root, ['config', 'diff.constconv.textconv', 'echo constant']);
      git(root, ['config', 'diff.external', extDiff]);
      git(root, ['config', 'color.diff', 'always']);

      const bare = bareRemote(bareDir);
      const { wt } = makeIssueWorktree({ repoRoot: root, issue: 7, baseOid, token: TOKEN });
      const issueHead = commitFile(wt, 'f.txt', LINES({ 10: 'ten' }), 'feat: ten');
      git(wt, ['push', '-q', bare, `HEAD:refs/heads/${BRANCH}`]);

      const newBase = kind === 'unrelated'
        ? commitFile(root, 'other.txt', 'o2\n', 'chore: other')
        : commitFile(root, 'f.txt', LINES({ 12: 'twelve' }), 'chore: context drift');

      const adlcCalls = [];
      const adlcHandler = (args) => {
        adlcCalls.push(args);
        if (args[0] === 'prosecute' && args[1] === 'record-cross-model') {
          const dir = args[args.indexOf('--dir') + 1];
          mkdirSync(join(dir, 'manifest.d'), { recursive: true });
          appendFileSync(join(dir, 'manifest.d', 'autopilot.jsonl'), `${JSON.stringify({ data: { revision: 'rev-2' } })}\n`);
          return { stdout: JSON.stringify({ data: { revision: 'rev-2', verdict: 'approve' } }) };
        }
        return { status: 1, stderr: `unexpected ${args.join(' ')}` };
      };
      const ghHandler = (args) => {
        if (args[0] === 'pr' && args[1] === 'view') {
          const fields = args[args.indexOf('--json') + 1];
          return {
            stdout: JSON.stringify(
              fields.includes('mergeStateStatus')
                ? { mergeStateStatus: 'BEHIND', headRefOid: issueHead }
                : { headRefName: BRANCH, headRefOid: issueHead, state: 'OPEN', baseRefName: 'main' },
            ),
          };
        }
        return { stdout: '{}' };
      };

      const ctx = buildCtx({
        repoRoot: root,
        realGit: true,
        netGit: true,
        remote: { remoteFetchUrl: bare, remotePushUrl: bare },
        handlers: { [FAKE.adlc]: adlcHandler, [FAKE.gh]: ghHandler },
        observations: { [MARKER]: TOKEN },
      });

      const patchIds = [];
      const origLocal = ctx.git.local;
      ctx.git.local = async (cwd, args, opts) => {
        const res = await origLocal(cwd, args, opts);
        if (args[0] === 'patch-id') {
          patchIds.push(res.stdout.trim().split(/\s+/)[0] ?? '');
        }
        return res;
      };

      ctx.records.save(prOpenRecord({ issue: 7, attestedHead: issueHead, lastPushedOid: issueHead, baseOid }));
      let retries = 0;
      const { actions } = await maintainOpenPrs({
        ctx,
        baseOid: newBase,
        deps: {
          retireRun: null,
          actualDiffCheck: async () => ({ ok: true }),
          applyTerminalEffects: null,
          retryRound: async () => { retries++; return { ok: true }; },
        },
      });
      const carryForwards = adlcCalls.filter((a) => a.includes('--carry-forward')).length;
      return { action: actions[0], patchIds, retries, carryForwards };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  // Constant textconv + diff.external + color.diff=always with context drift -> distinct non-empty patch IDs
  const textconvDrift = await runHostileRebase({ kind: 'context', attrLine: '*.txt diff=constconv\n' });
  assert.equal(textconvDrift.patchIds.length, 2);
  assert.match(textconvDrift.patchIds[0], /^[0-9a-f]{40}$/, 'before patch-id must be non-empty 40-hex SHA');
  assert.match(textconvDrift.patchIds[1], /^[0-9a-f]{40}$/, 'after patch-id must be non-empty 40-hex SHA');
  assert.notEqual(textconvDrift.patchIds[0], textconvDrift.patchIds[1], 'distinct commits must produce distinct patch IDs (no "" === "" collision)');
  assert.equal(textconvDrift.action.action, 'retry-round');
  assert.equal(textconvDrift.action.reason, 'patch-id-changed');
  assert.equal(textconvDrift.retries, 1);
  assert.equal(textconvDrift.carryForwards, 0);

  // `-diff` + diff.external + color.diff=always with context drift -> distinct non-empty patch IDs
  const minusDiffDrift = await runHostileRebase({ kind: 'context', attrLine: '*.txt -diff\n' });
  assert.equal(minusDiffDrift.patchIds.length, 2);
  assert.match(minusDiffDrift.patchIds[0], /^[0-9a-f]{40}$/);
  assert.match(minusDiffDrift.patchIds[1], /^[0-9a-f]{40}$/);
  assert.notEqual(minusDiffDrift.patchIds[0], minusDiffDrift.patchIds[1]);
  assert.equal(minusDiffDrift.action.action, 'retry-round');
  assert.equal(minusDiffDrift.action.reason, 'patch-id-changed');

  // Positive control: unrelated rebase under constant textconv -> matching non-empty patch IDs -> carry-forward
  const textconvSame = await runHostileRebase({ kind: 'unrelated', attrLine: '*.txt diff=constconv\n' });
  assert.equal(textconvSame.patchIds.length, 2);
  assert.match(textconvSame.patchIds[0], /^[0-9a-f]{40}$/);
  assert.equal(textconvSame.patchIds[0], textconvSame.patchIds[1]);
  assert.equal(textconvSame.action.action, 'rebased');
  assert.equal(textconvSame.carryForwards, 1);
  assert.equal(textconvSame.retries, 0);
});

test('S3-B1 genuine binary retention: NUL-byte binary with no secrets stays rejected as binary-file, while binary containing a secret returns secret-in-diff', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ap-s3b1-bin-'));
  try {
    const baseOid = initGitBase(dir, { 'src/app.mjs': 'export const x = 1;\n' });
    const ctx = makeDiffCheckCtx(dir);

    // Genuine NUL-byte binary with no secrets -> rejected as `binary-file` (line 195 --numstat without --text)
    writeRepoFile(dir, 'src/blob.bin', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]));
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'add genuine binary']);
    const headBin = git(dir, ['rev-parse', 'HEAD']).trim();

    const rBin = await actualDiffCheck({
      ctx,
      issue: 1,
      record: { manifestLinesWritten: [] },
      baseOid,
      head: headBin,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(rBin.ok, false);
    assert.equal(rBin.code, 'binary-file');
    assert.deepEqual(rBin.secretHits, []);
    assert.ok(rBin.violations.some((v) => v.path === 'src/blob.bin' && v.code === 'binary-file'));

    // Genuine NUL-byte binary embedding a raw secret -> secret-in-diff wins precedence
    git(dir, ['reset', '--hard', '-q', baseOid]);
    writeRepoFile(
      dir,
      'src/secret.bin',
      Buffer.concat([Buffer.from([0x00, 0x01, 0x00]), Buffer.from(`${FAKE_GHP}\n`)]),
    );
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'add binary containing secret']);
    const headSecretBin = git(dir, ['rev-parse', 'HEAD']).trim();

    const rSecretBin = await actualDiffCheck({
      ctx,
      issue: 1,
      record: { manifestLinesWritten: [] },
      baseOid,
      head: headSecretBin,
      scope: ['src/**'],
      ticketId: TICKET,
    });
    assert.equal(rSecretBin.ok, false);
    assert.equal(rSecretBin.code, 'secret-in-diff');
    assert.ok(rSecretBin.secretHits.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
