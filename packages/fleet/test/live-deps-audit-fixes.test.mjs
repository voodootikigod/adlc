// F16 regression tests for live-deps: recordGate real gate-manifest CLI contract,
// worktree-scoped flail, signal-killed child handling across sandboxFor/openPR/railsGuard/preStrike,
// createWorktree leak cleanup & mirror gateWorktree parity, and 12-export facade preservation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp, gitRepo } from '@adlc/core/test-kit';
import * as liveDepsMod from '../lib/live-deps.mjs';
import { buildLiveDeps, fleetTranscriptPath } from '../lib/live-deps.mjs';
import { serializeStrikeTranscriptJsonl } from '../lib/adapters/_shared.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const GATE_MANIFEST_BIN = join(HERE, '..', '..', 'gate-manifest', 'bin', 'gate-manifest.mjs');
const TICKET = { id: 'T-F16', title: 'Test', scope: ['src/**'], body: 'work', edges: [] };

test('live-deps.mjs preserves all 12 exports and split modules stay under 400 lines', () => {
  const expectedExports = [
    'defaultBoundedReadOnlyPaths',
    'ensureLocalExclude',
    'flailExec',
    'fleetLogPath',
    'fleetTranscriptPath',
    'defaultIo',
    'PRE_STRIKE_MAX_MS',
    'PRE_STRIKE_MAX_OUTPUT_BYTES',
    'STATUS_ARGS',
    'parseStatusPaths',
    'buildLiveDeps',
    'PROTECTED_PREFIXES',
  ];
  for (const name of expectedExports) {
    assert.ok(name in liveDepsMod, `missing export ${name} from lib/live-deps.mjs`);
  }
  const files = [
    '../lib/live-deps.mjs',
    '../lib/live-deps/io.mjs',
    '../lib/live-deps/sandboxes.mjs',
    '../lib/live-deps/dispatch.mjs',
    '../lib/live-deps/gates-prosecute.mjs',
    '../lib/live-deps/evidence-pr.mjs',
  ];
  for (const rel of files) {
    const lines = readFileSync(join(HERE, rel), 'utf8').split('\n').length;
    assert.ok(lines < 400, `${rel} must be < 400 lines, got ${lines}`);
  }
});

test('recordGate drives real gate-manifest CLI cleanly and reports failures on non-zero/signal exit', (t) => {
  const repo = tmp(t, 'fleet-record-gate-');
  const adlcDir = join(repo, '.adlc');
  mkdirSync(adlcDir, { recursive: true });
  writeFileSync(join(adlcDir, 'tickets.json'), JSON.stringify({ tickets: [TICKET] }));

  const realIo = {
    git: () => () => 'deadbeef',
    adlc: (args) => {
      assert.equal(args[0], 'gate-manifest');
      return spawnSync(process.execPath, [GATE_MANIFEST_BIN, ...args.slice(1), '--dir', adlcDir], {
        cwd: repo,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: repo, ADLC_MANIFEST_KEY: '' },
      });
    },
    adlcAsync: async () => ({ status: 0, stdout: '', stderr: '' }),
    spawnWorker: async () => ({ status: 0, stdout: '', stderr: '' }),
    readFile: (p) => readFileSync(p, 'utf8'),
    exists: (p) => existsSync(p),
    mkdirp: (p) => mkdirSync(p, { recursive: true }),
    writeJson: () => {},
    appendLog: () => {},
    ensureGitignore: () => {},
    copyTree: () => {},
    now: () => Date.now(),
    env: { HOME: repo, PATH: process.env.PATH },
    hasGh: () => false,
  };

  const deps = buildLiveDeps({
    repo,
    statusDir: adlcDir,
    sandboxSpec: { mode: 'unsandboxed', backend: null },
    reviewRunner: () => ({ ok: true, findings: [] }),
    config: { adapter: 'claude-code', gate: { test: 'true' }, prosecuteFailOn: 'medium', timeoutMinutes: 1 },
    io: realIo,
  });

  const okRes = deps.recordGate({ ticket: TICKET, phase: 'p4', ok: true, data: { usageStatus: 'unreported' } });
  assert.equal(okRes.ok, true);
  const failRes = deps.recordGate({ ticket: TICKET, phase: 'p5', ok: false });
  assert.equal(failRes.ok, true);

  const lines = readFileSync(join(adlcDir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0].data, { usageStatus: 'unreported', pass: true, verdict: 'pass' });
  assert.deepEqual(lines[1].data, { pass: false, verdict: 'fail' });

  // Signal-killed and non-zero exits return { ok: false, reason } without throwing
  const killedIo = { ...realIo, adlc: () => ({ status: null, signal: 'SIGKILL', stdout: '', stderr: '' }) };
  const killedDeps = buildLiveDeps({
    repo,
    statusDir: adlcDir,
    sandboxSpec: { mode: 'unsandboxed', backend: null },
    reviewRunner: () => ({ ok: true, findings: [] }),
    config: { adapter: 'claude-code', gate: { test: 'true' }, prosecuteFailOn: 'medium', timeoutMinutes: 1 },
    io: killedIo,
  });
  const sigRes = killedDeps.recordGate({ ticket: TICKET, phase: 'p4', ok: true });
  assert.equal(sigRes.ok, false);
  assert.match(sigRes.reason, /SIGKILL/);
});

test('flail uses worktree as cwd (not repo) preventing false-positive scope-violation on worktree paths', (t) => {
  const repo = tmp(t, 'fleet-flail-cwd-');
  const adlcDir = join(repo, '.adlc');
  const worktree = join(repo, '.worktrees', 'fleet-t-f16');
  mkdirSync(join(worktree, 'src'), { recursive: true });
  mkdirSync(join(worktree, 'outside'), { recursive: true });

  const capturedAdlcOpts = [];
  const io = {
    git: () => () => 'deadbeef',
    adlc: (_args, opts) => { capturedAdlcOpts.push(opts); return { status: 0, stdout: JSON.stringify({ flail: false }) }; },
    adlcAsync: async () => ({ status: 0, stdout: '', stderr: '' }),
    spawnWorker: async () => ({ status: 0, stdout: '', stderr: '' }),
    readFile: (p) => readFileSync(p, 'utf8'),
    exists: (p) => existsSync(p),
    mkdirp: (p) => mkdirSync(p, { recursive: true }),
    writeJson: () => {},
    appendLog: () => {},
    ensureGitignore: () => {},
    copyTree: () => {},
    now: () => Date.now(),
    env: { HOME: repo, PATH: process.env.PATH },
    hasGh: () => false,
  };

  const deps = buildLiveDeps({
    repo,
    statusDir: adlcDir,
    sandboxSpec: { mode: 'unsandboxed', backend: null },
    reviewRunner: () => ({ ok: true, findings: [] }),
    config: { adapter: 'claude-code', gate: { test: 'true' }, prosecuteFailOn: 'medium', timeoutMinutes: 1 },
    io,
  });

  // In-scope file inside worktree must NOT trigger scope-violation
  const tPath1 = fleetTranscriptPath(adlcDir, repo, TICKET.id, 1);
  mkdirSync(dirname(tPath1), { recursive: true });
  writeFileSync(
    tPath1,
    serializeStrikeTranscriptJsonl({
      ticketId: TICKET.id,
      strike: 1,
      adapter: 'claude-code',
      output: '',
      exitCode: 0,
      timedOut: false,
      toolEvents: [{ name: 'Write', input: { file_path: join(worktree, 'src', 'a.mjs') } }],
    }),
  );
  const cleanRes = deps.flail({ ticket: TICKET, worktree, strike: 1 });
  assert.equal(cleanRes.flail, false, 'in-scope worktree edit must not trigger false scope-violation');
  assert.equal(capturedAdlcOpts[0]?.cwd, worktree, 'flailExec must receive worktree as cwd');

  // Out-of-scope file inside worktree MUST still trigger scope-violation
  const tPath2 = fleetTranscriptPath(adlcDir, repo, TICKET.id, 2);
  writeFileSync(
    tPath2,
    serializeStrikeTranscriptJsonl({
      ticketId: TICKET.id,
      strike: 2,
      adapter: 'claude-code',
      output: '',
      exitCode: 0,
      timedOut: false,
      toolEvents: [{ name: 'Write', input: { file_path: join(worktree, 'outside', 'b.mjs') } }],
    }),
  );
  const badRes = deps.flail({ ticket: TICKET, worktree, strike: 2 });
  assert.equal(badRes.flail, true, 'out-of-scope worktree edit must be caught');
});

test('signal-killed and null-status children fail cleanly in sandboxFor, openPR, railsGuard, and preStrike', async (t) => {
  const repo = tmp(t, 'fleet-signals-');
  const makeDeps = (spawnResult, adlcAsyncResult = { status: 0, stdout: '', stderr: '' }) => buildLiveDeps({
    repo,
    statusDir: join(repo, '.adlc'),
    sandboxSpec: { mode: 'unsandboxed', backend: null },
    reviewRunner: () => ({ ok: true, findings: [] }),
    config: {
      adapter: 'claude-code',
      gate: { test: 'echo hi' },
      prosecuteFailOn: 'medium',
      timeoutMinutes: 1,
      preStrikeArgv: ['echo', 'check'],
    },
    io: {
      git: () => () => 'src/a.mjs',
      adlc: () => ({ status: 0, stdout: '' }),
      adlcAsync: async () => adlcAsyncResult,
      spawnWorker: async () => spawnResult,
      readFile: () => '',
      exists: () => false,
      mkdirp: () => {},
      writeJson: () => {},
      appendLog: () => {},
      ensureGitignore: () => {},
      copyTree: () => {},
      now: () => Date.now(),
      env: { HOME: repo, PATH: process.env.PATH },
      hasGh: () => true,
    },
  });

  for (const badRes of [
    { status: null, signal: 'SIGKILL', timedOut: false, stdout: '', stderr: '' },
    { status: null, signal: null, timedOut: false, stdout: '', stderr: '' },
    { status: null, signal: null, timedOut: true, stdout: '', stderr: '' },
  ]) {
    const deps = makeDeps(badRes, badRes);

    const pr = await deps.openPR({ integrationBranch: 'fleet/run-1', base: 'main' });
    assert.equal(pr.opened, false, `openPR must fail on ${JSON.stringify(badRes)}`);

    const pre = await deps.preStrike({ ticket: TICKET, strike: 1 });
    assert.equal(pre.ok, false, `preStrike must fail on ${JSON.stringify(badRes)}`);

    const gateRes = await deps.gate({ ticket: TICKET, worktree: repo, startSha: 'abc' });
    assert.equal(gateRes.ok, false, `gate/sandboxFor/railsGuard must fail on ${JSON.stringify(badRes)}`);
  }
});

test('createWorktree cleans up newly created worktree when config.init fails in shared and mirror modes', async (t) => {
  const { dir: repo, git } = gitRepo(t, { prefix: 'fleet-wt-leak-' });
  writeFileSync(join(repo, 'a.mjs'), 'export const a = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('branch', 'fleet/run-leak');

  const failingInitIo = {
    ...liveDepsMod.defaultIo(),
    spawnWorker: async () => ({ status: 1, signal: null, timedOut: false, stdout: '', stderr: 'init boom' }),
  };

  // Shared mode: worktree is removed on init failure
  const sharedDeps = buildLiveDeps({
    repo,
    statusDir: join(repo, '.adlc'),
    sandboxSpec: { mode: 'unsandboxed', backend: null },
    reviewRunner: () => ({ ok: true, findings: [] }),
    config: { adapter: 'claude-code', init: 'exit 1', gate: { test: 'true' }, prosecuteFailOn: 'medium', timeoutMinutes: 1 },
    io: failingInitIo,
  });
  await assert.rejects(
    () => sharedDeps.createWorktree({ ticket: { id: 'T-LEAK1' }, integrationBranch: 'fleet/run-leak' }),
    /worktree init failed/,
  );
  assert.equal(existsSync(join(repo, '.worktrees', 'fleet-t-leak1')), false, 'shared worktree must be cleaned up on init failure');

  // Mirror mode: worktree in mirror is removed on init failure
  const mirrorDir = join(tmp(t, 'fleet-mirror-leak-'), 'mirror.git');
  execFileSync('git', ['init', '--bare', '-q', mirrorDir]);
  execFileSync('git', ['push', '-q', mirrorDir, 'HEAD:refs/heads/main'], { cwd: repo });
  const mirrorDeps = buildLiveDeps({
    repo,
    statusDir: join(repo, '.adlc'),
    sandboxSpec: { mode: 'unsandboxed', backend: null },
    reviewRunner: () => ({ ok: true, findings: [] }),
    config: {
      adapter: 'claude-code',
      init: 'exit 1',
      modelPlaneGit: 'mirror',
      modelPlaneGitMirror: mirrorDir,
      gate: { test: 'true' },
      prosecuteFailOn: 'medium',
      timeoutMinutes: 1,
    },
    io: failingInitIo,
  });
  await assert.rejects(
    () => mirrorDeps.createWorktree({ ticket: { id: 'T-LEAK2' }, integrationBranch: 'fleet/run-leak' }),
    /worktree init failed/,
  );
  const mirrorList = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: mirrorDir, encoding: 'utf8' });
  assert.doesNotMatch(mirrorList, /fleet-t-leak2/, 'mirror worktree must be cleaned up on init failure');
});
