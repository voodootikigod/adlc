// Tier 4 — Scenario 4: Multi-Worktree Fleet + Owner-Token Locks + Autopilot Canonical Denylist
// Exercises real linked git worktrees, createWorktree cleanup on failure, rebase/merge --abort recovery,
// worktree-scoped flail, real recordGate -> adlc gate-manifest, 3-package owner-token lock contention,
// and autopilot loadDenylist across legacy & canonical trust-roots.json BASE_OIDs.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importTarget, targetExists } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir } from '../lib/git-repo.mjs';
import { generateSyntheticHmacKey } from '../lib/crypto.mjs';
import { runTargetBin } from '../lib/proc.mjs';

const tempDirs = [];
function track(dir) {
  tempDirs.push(dir);
  return dir;
}

function makeGitFn(cwd) {
  return (...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
}

function makeGitCtx(repoDir, baseOid) {
  return {
    repoRoot: repoDir,
    baseOid,
    config: {},
    git: {
      local: (cwd, args) => {
        const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
        return {
          status: res.status ?? 1,
          stdout: res.stdout ?? '',
          stderr: res.stderr ?? '',
          truncated: false,
        };
      },
    },
  };
}

describe('Tier 4 — Scenario 4: Multi-Worktree Fleet, Owner-Token Locks & Autopilot Denylist', () => {
  let repo;
  let legacyOid;
  let canonicalOid;
  let intWt;
  let wt1;
  let repoGit;
  let gitAt;

  let worktreesMod;
  let liveDepsMod;
  let primitivesMod;
  let ticketsMod;
  let fleetLockMod;
  let selectionMod;

  before(async () => {
    worktreesMod = await importTarget('packages/fleet/lib/worktrees.mjs');
    liveDepsMod = await importTarget('packages/fleet/lib/live-deps.mjs');
    primitivesMod = await importTarget('packages/core/lib/primitives.mjs');
    ticketsMod = await importTarget('packages/tickets/index.mjs');
    fleetLockMod = await importTarget('packages/fleet/lib/lock.mjs');
    selectionMod = await importTarget('packages/autopilot/lib/selection.mjs');

    repo = createScratchRepo({
      prefix: 'adlc-e2e-t4-s4-',
      initialFiles: {
        'src/shared.mjs': "export const val = 'base';\n",
        'src/helper.mjs': 'export const h = 1;\n',
        '.gitignore': '/.worktrees/\n.adlc/tmp/\n',
        'packages/rails-guard/lib/ci/trust-roots.mjs':
          "export const DEFAULT_IMMUTABLE_TRUST_ROOTS = Object.freeze(['.adlc/admin.pub', 'CODEOWNERS', 'scripts/legacy-only-root.mjs']);\n",
        'scripts/rails-guard-ci.mjs':
          "const REPO_TRUST_ROOTS = ['.github/workflows/ci.yml'];\n",
      },
    });
    track(repo.dir);
    legacyOid = repo.headSha();

    // Commit 2: canonical packages/core/trust-roots.json + thin re-export stubs
    repo.writeFile(
      'packages/core/trust-roots.json',
      `${JSON.stringify({
        immutableDefaults: ['.gitattributes', '.adlc/admin.pub', 'packages/rails-guard/lib/**'],
        repoTrustRoots: ['.github/workflows/cross-model-gate.yml', 'scripts/custom-canonical-root.mjs'],
        inSessionTrustRoots: ['.adlc/admin.pub', '.adlc/manifest.jsonl', '.adlc/manifest.d/**', '.gitattributes'],
        crossModelFiles: ['.gitattributes', '.adlc/admin.pub', '.adlc/config.json'],
        crossModelPrefixes: ['packages/prosecute/', 'packages/gate-manifest/'],
        ciControlPrefixes: ['.github/workflows/'],
        policyPrefixes: ['docs/review-lenses/', 'skills/'],
        producerPrefixes: ['packages/rails-guard/lib/'],
      }, null, 2)}\n`,
    );
    repo.writeFile(
      'packages/rails-guard/lib/ci/trust-roots.mjs',
      ['import { TRUST_ROOTS }', "'@adlc/core';"].join(' from ') + '\nexport const DEFAULT_IMMUTABLE_TRUST_ROOTS = TRUST_ROOTS.immutableDefaults;\n',
    );
    repo.writeFile(
      'scripts/rails-guard-ci.mjs',
      ['import { TRUST_ROOTS }', "'@adlc/core';"].join(' from ') + '\nconst REPO_TRUST_ROOTS = TRUST_ROOTS.repoTrustRoots;\n',
    );
    canonicalOid = repo.commit('canonical trust-roots.json');

    repoGit = makeGitFn(repo.dir);
    gitAt = (cwd) => makeGitFn(cwd);

    intWt = worktreesMod.ensureIntegrationWorktree(repo.dir, 'fleet/int-s4', {
      baseSha: canonicalOid,
      git: repoGit,
      gitAt,
    });
    wt1 = worktreesMod.createWorktree(repo.dir, 'T-WT-1', {
      integrationBranch: 'fleet/int-s4',
      git: repoGit,
    });

    // Create real conflicting commits in BOTH wt1 and intWt
    writeFileSync(join(wt1.path, 'src/shared.mjs'), "export const val = 'from-ticket-1';\n", 'utf8');
    gitAt(wt1.path)('add', 'src/shared.mjs');
    gitAt(wt1.path)('commit', '-m', 'ticket 1 edit');

    writeFileSync(join(intWt.path, 'src/shared.mjs'), "export const val = 'from-integration';\n", 'utf8');
    gitAt(intWt.path)('add', 'src/shared.mjs');
    gitAt(intWt.path)('commit', '-m', 'integration conflicting edit');
  });

  after(() => {
    // Abort any leftover rebase/merge states and cleanly remove all linked worktrees before rmSync
    for (const wtPath of [wt1?.path, intWt?.path].filter(Boolean)) {
      if (existsSync(wtPath)) {
        try { gitAt(wtPath)('rebase', '--abort'); } catch { /* none */ }
        try { gitAt(wtPath)('merge', '--abort'); } catch { /* none */ }
      }
    }
    if (repo?.dir && existsSync(repo.dir)) {
      try { worktreesMod.removeWorktree(repo.dir, wt1?.path, { git: repoGit }); } catch { /* none */ }
      try { worktreesMod.removeWorktree(repo.dir, intWt?.path, { git: repoGit }); } catch { /* none */ }
      try { repoGit('worktree', 'prune'); } catch { /* none */ }
    }
    while (tempDirs.length > 0) {
      cleanupDir(tempDirs.pop());
    }
  });

  it('Scenario 4a: createWorktree failure cleanup, rebase/merge --abort recovery, worktree-scoped flail & real recordGate manifest entry', async () => {
    const hmacKey = generateSyntheticHmacKey();
    const flailCwds = [];

    const adlcHandler = (argv, opts = {}) => {
      if (argv[0] === 'flail-detector') {
        flailCwds.push(opts.cwd);
        return { status: 0, stdout: JSON.stringify({ verdict: 'clean', signals: [] }), stderr: '' };
      }
      if (argv[0] === 'gate-manifest') {
        return runTargetBin('packages/cli/bin/adlc.mjs', argv, {
          cwd: opts.cwd ?? repo.dir,
          env: { ADLC_MANIFEST_KEY: hmacKey },
        });
      }
      return { status: 0, stdout: '{}', stderr: '' };
    };

    const makeBaseIo = (spawnWorker) => ({
      git: (cwd) => makeGitFn(cwd),
      adlc: adlcHandler,
      spawnWorker,
      exists: (p) => existsSync(p),
      readFile: (p) => readFileSync(p, 'utf8'),
      isFile: (p) => existsSync(p),
      mkdirp: (p) => mkdirSync(p, { recursive: true }),
      writeJson: (p, obj) => writeFileSync(p, `${JSON.stringify(obj, null, 2)}\n`, 'utf8'),
      appendLog: () => {},
      ensureGitignore: () => {},
      copyTree: () => {},
      now: () => Date.now(),
      env: process.env,
      hasGh: () => false,
    });

    const okDeps = liveDepsMod.buildLiveDeps({
      repo: repo.dir,
      config: { adapter: 'claude-code', init: 'echo ok' },
      sandboxSpec: { mode: 'none' },
      io: makeBaseIo(async () => ({ status: 0, stdout: 'ok', stderr: '' })),
    });

    // Positive control 1: createWorktree with succeeding init creates worktree cleanly
    const okWt = await okDeps.createWorktree({ ticket: { id: 'T-WT-OK' }, integrationBranch: 'fleet/int-s4' });
    assert.ok(existsSync(okWt.path), 'positive control: createWorktree created T-WT-OK worktree');
    try {
      repoGit('worktree', 'remove', '--force', okWt.path);
    } catch { /* best effort */ }

    // Positive control 2: out-of-scope transcript triggers scope-violation flail
    const transcriptDir = join(repo.dir, '.adlc', 'tmp', 'fleet-transcripts');
    mkdirSync(transcriptDir, { recursive: true });
    writeFileSync(
      join(transcriptDir, 'T-WT-1-strike-2.jsonl'),
      `${JSON.stringify({ tool: 'Edit', input: { file_path: join(wt1.path, 'docs/outside.md') } })}\n`,
      'utf8',
    );
    const outScopeRes = await okDeps.flail({
      ticket: { id: 'T-WT-1', scope: ['src/**'] },
      strike: 2,
      worktree: wt1.path,
    });
    assert.equal(outScopeRes.flail, true, `positive control: out-of-scope edit triggers flail (got ${JSON.stringify(outScopeRes)})`);

    // Bug checks (all 5 evaluated non-maskingly):
    const failures = [];

    // 1. F16: createWorktree init failure must clean up the newly created worktree
    const failDeps = liveDepsMod.buildLiveDeps({
      repo: repo.dir,
      config: { adapter: 'claude-code', init: 'exit 1' },
      sandboxSpec: { mode: 'none' },
      io: makeBaseIo(async () => ({ status: 1, stdout: '', stderr: 'init boom' })),
    });
    let initRejected = false;
    try {
      await failDeps.createWorktree({ ticket: { id: 'T-WT-FAIL' }, integrationBranch: 'fleet/int-s4' });
    } catch {
      initRejected = true;
    }
    const wtListAfterFail = repoGit('worktree', 'list', '--porcelain');
    if (!initRejected || wtListAfterFail.includes('t-wt-fail')) {
      failures.push(`F16 createWorktree leaked worktree after init failure (rejected=${initRejected}, list has t-wt-fail=${wtListAfterFail.includes('t-wt-fail')})`);
      try { repoGit('worktree', 'remove', '--force', join(repo.dir, '.worktrees', 'fleet-t-wt-fail')); } catch { /* none */ }
    }

    // 2. F16: mergeToIntegration rebase conflict must run rebase --abort
    let rebaseThrew = false;
    try {
      worktreesMod.mergeToIntegration({
        branch: wt1.branch,
        integrationBranch: 'fleet/int-s4',
        ticketGit: gitAt(wt1.path),
        integrationGit: gitAt(intWt.path),
      });
    } catch {
      rebaseThrew = true;
    }
    try {
      const wt1Status = gitAt(wt1.path)('status', '--porcelain');
      const wt1GitDir = gitAt(wt1.path)('rev-parse', '--git-dir');
      const absWt1GitDir = wt1GitDir.startsWith('/') ? wt1GitDir : join(wt1.path, wt1GitDir);
      if (!rebaseThrew || wt1Status !== '' || existsSync(join(absWt1GitDir, 'rebase-merge')) || existsSync(join(absWt1GitDir, 'rebase-apply'))) {
        failures.push(`F16 mergeToIntegration left dirty rebase state in ticket worktree (threw=${rebaseThrew}, status=${JSON.stringify(wt1Status)})`);
      }
    } finally {
      try { gitAt(wt1.path)('rebase', '--abort'); } catch { /* already clean */ }
    }

    // 3. F16: mergeToIntegration merge conflict must run merge --abort
    let mergeThrew = false;
    try {
      worktreesMod.mergeToIntegration({
        branch: wt1.branch,
        integrationBranch: 'fleet/int-s4',
        ticketGit: () => '',
        integrationGit: gitAt(intWt.path),
      });
    } catch {
      mergeThrew = true;
    }
    try {
      const intStatus = gitAt(intWt.path)('status', '--porcelain');
      const intGitDir = gitAt(intWt.path)('rev-parse', '--git-dir');
      const absIntGitDir = intGitDir.startsWith('/') ? intGitDir : join(intWt.path, intGitDir);
      if (!mergeThrew || intStatus !== '' || existsSync(join(absIntGitDir, 'MERGE_HEAD'))) {
        failures.push(`F16 mergeToIntegration left dirty merge state in integration worktree (threw=${mergeThrew}, status=${JSON.stringify(intStatus)})`);
      }
    } finally {
      try { gitAt(intWt.path)('merge', '--abort'); } catch { /* already clean */ }
    }

    // 4. F16: worktree-scoped flail must pass cwd: worktree and NOT false-positive scope-violation on 2 in-scope files
    flailCwds.length = 0;
    writeFileSync(
      join(transcriptDir, 'T-WT-1-strike-1.jsonl'),
      [
        JSON.stringify({ tool: 'Edit', input: { file_path: join(wt1.path, 'src/shared.mjs') } }),
        JSON.stringify({ tool: 'Edit', input: { file_path: join(wt1.path, 'src/helper.mjs') } }),
      ].join('\n') + '\n',
      'utf8',
    );
    const inScopeRes = await okDeps.flail({
      ticket: { id: 'T-WT-1', scope: ['src/**'] },
      strike: 1,
      worktree: wt1.path,
    });
    if (inScopeRes.flail !== false || !flailCwds.includes(wt1.path)) {
      failures.push(`F16 flail ignored worktree cwd and false-positived (res=${JSON.stringify(inScopeRes)}, cwds=${JSON.stringify(flailCwds)})`);
    }

    // 5. F16: recordGate must invoke real adlc gate-manifest successfully and append signed p4 entry
    try {
      await okDeps.recordGate({
        ticket: { id: 'T-WT-1' },
        phase: 'p4',
        ok: true,
        data: { firstPass: true },
      });
    } catch (err) {
      failures.push(`F16 recordGate threw: ${err.message}`);
    }
    const manifestPath = join(repo.dir, '.adlc', 'manifest.jsonl');
    const manifestEntries = existsSync(manifestPath)
      ? readFileSync(manifestPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];
    const hasRecorded = manifestEntries.some(
      (e) => e.gate === 'p4' && e.ticket === 'T-WT-1' && e.data?.firstPass === true && typeof e.sig === 'string' && e.sig.length > 0,
    );
    if (!hasRecorded) {
      failures.push(`F16 recordGate failed to write signed p4 entry to .adlc/manifest.jsonl (entries=${JSON.stringify(manifestEntries)})`);
    }

    assert.deepEqual(failures, [], `Scenario 4a fleet multi-worktree failures:\n- ${failures.join('\n- ')}`);
  });

  it('Scenario 4b: Owner-token lock contention (core/primitives + tickets/lock + fleet/lock) & autopilot loadDenylist on canonical trust-roots.json', async () => {
    const lockDir = track(makeTempDir('adlc-e2e-t4-s4-locks-'));
    const adlcDir = join(lockDir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });

    // Positive controls (run FIRST — all pass GREEN on origin/main):
    const res1 = primitivesMod.withDirLock(join(lockDir, 'core.lock'), () => 'ok-core');
    assert.equal(res1, 'ok-core', 'positive control: uncontended core withDirLock succeeds');

    const tkPos = ticketsMod.acquireTicketLock(lockDir);
    assert.ok(tkPos?.path, 'positive control: acquireTicketLock acquires cleanly');
    ticketsMod.releaseTicketLock(tkPos);
    assert.equal(existsSync(tkPos.path), false, 'positive control: releaseTicketLock cleans up');

    const flPos = fleetLockMod.acquireLock(adlcDir, { pid: process.pid });
    assert.equal(flPos.acquired, true, 'positive control: fleet acquireLock acquires cleanly');
    fleetLockMod.releaseLock(adlcDir, flPos.owner);
    assert.equal(existsSync(join(adlcDir, 'fleet.lock')), false, 'positive control: fleet releaseLock cleans up');

    const legacyDeny = await selectionMod.loadDenylist({ ctx: makeGitCtx(repo.dir, legacyOid) });
    assert.equal(legacyDeny.matches('scripts/legacy-only-root.mjs'), true, 'positive control: legacy BASE_OID denylist matches');

    // Bug checks (all 5 evaluated non-maskingly):
    const failures = [];

    // 1. F05: core/primitives withDirLock stale-reclaim race must not delete concurrent winner
    const raceLockDir = join(lockDir, 'race.lock');
    mkdirSync(raceLockDir, { recursive: true });
    writeFileSync(
      join(raceLockDir, 'owner.json'),
      JSON.stringify({ pid: 999999, token: 'stale-tok-1', createdAt: Date.now() - 60_000 }),
      'utf8',
    );
    let ranCallback = false;
    let raceThrew = false;
    try {
      primitivesMod.withDirLock(
        raceLockDir,
        () => { ranCallback = true; },
        {
          staleMs: 1000,
          retries: 0,
          delayMs: 1,
          isPidAlive: () => {
            // Simulate concurrent winner replacing owner.json right before loser reclaims
            writeFileSync(
              join(raceLockDir, 'owner.json'),
              JSON.stringify({ pid: process.pid, token: 'winner-tok-9999', createdAt: Date.now() }),
              'utf8',
            );
            return false;
          },
        },
      );
    } catch {
      raceThrew = true;
    }
    const survivingOwner = existsSync(join(raceLockDir, 'owner.json'))
      ? JSON.parse(readFileSync(join(raceLockDir, 'owner.json'), 'utf8'))
      : null;
    if (!raceThrew || ranCallback || survivingOwner?.token !== 'winner-tok-9999') {
      failures.push(
        `F05 core withDirLock clobbered concurrent winner during stale reclaim (threw=${raceThrew}, ran=${ranCallback}, owner=${JSON.stringify(survivingOwner)})`,
      );
    }

    // 2. F05: tickets/lock UUID token release safety (same timestamp & same pid)
    const tkDir = track(makeTempDir('adlc-e2e-t4-s4-tklock-'));
    const fixedNow = Date.now();
    const lockA = ticketsMod.acquireTicketLock(tkDir, { now: () => fixedNow });
    // Simulate lockA expired/replaced by lockB at identical timestamp + PID
    cleanupDir(lockA.path);
    const lockB = ticketsMod.acquireTicketLock(tkDir, { now: () => fixedNow });
    const relA = ticketsMod.releaseTicketLock(lockA);
    if (relA?.released !== false || !existsSync(lockB.path)) {
      failures.push(`F05 releaseTicketLock(lockA) clobbered lockB acquired at same timestamp/pid (relA=${JSON.stringify(relA)}, lockBExists=${existsSync(lockB.path)})`);
    }
    ticketsMod.releaseTicketLock(lockB);

    // 3. F16: fleet/lock owner-token release safety
    const flDir = join(track(makeTempDir('adlc-e2e-t4-s4-fllock-')), '.adlc');
    mkdirSync(flDir, { recursive: true });
    const flA = fleetLockMod.acquireLock(flDir, { pid: process.pid });
    const flOwnerPath = join(flDir, 'fleet.lock', 'owner.json');
    const replacedOwner = { pid: process.pid, token: 'fleet-winner-tok', startedAt: new Date().toISOString() };
    writeFileSync(flOwnerPath, JSON.stringify(replacedOwner), 'utf8');
    fleetLockMod.releaseLock(flDir, flA.owner);
    if (!existsSync(flOwnerPath) || JSON.parse(readFileSync(flOwnerPath, 'utf8')).token !== 'fleet-winner-tok') {
      failures.push('F16 fleet releaseLock unconditionally deleted another owner token');
    }

    // 4. F17: autopilot loadDenylist reads canonical packages/core/trust-roots.json at BASE_OID
    try {
      const modernDeny = await selectionMod.loadDenylist({ ctx: makeGitCtx(repo.dir, canonicalOid) });
      for (const p of ['.gitattributes', '.adlc/admin.pub', 'scripts/custom-canonical-root.mjs']) {
        if (!modernDeny.matches(p)) {
          failures.push(`F17 autopilot loadDenylist(canonicalOid) missed "${p}"`);
        }
      }
    } catch (err) {
      failures.push(`F17 autopilot loadDenylist(canonicalOid) threw: ${err.message}`);
    }

    // 5. F04: canonical packages/core/trust-roots.json exists in TARGET
    if (!targetExists('packages/core/trust-roots.json')) {
      failures.push('F04 TARGET is missing packages/core/trust-roots.json');
    }

    assert.deepEqual(failures, [], `Scenario 4b locks & denylist failures:\n- ${failures.join('\n- ')}`);
  });
});
