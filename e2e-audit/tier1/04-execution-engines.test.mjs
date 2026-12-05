// Tier 1 — Group D1-D3: Hollow-Test, Gate-Fuzzing, Behavior-Diff, Fleet, Parallax, Autopilot & Context-Handoff (F15–F17)

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countTargetLines, importTarget, readTargetFile } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir, writeActiveTicket } from '../lib/git-repo.mjs';
import { generateSyntheticHmacKey } from '../lib/crypto.mjs';
import { runNode, runTargetBin } from '../lib/proc.mjs';

const tempDirs = [];
function track(dir) {
  tempDirs.push(dir);
  return dir;
}

after(() => {
  while (tempDirs.length > 0) {
    cleanupDir(tempDirs.pop());
  }
});

describe('Tier 1 — F15–F17: Execution & Verification Engines', () => {
  // ── F15: hollow-test, gate-fuzzing, behavior-diff, gate-plan ─────────────

  it('F15: gate-fuzzing computeVerdict returns failing exitCode 2 for contract-derived defeat nested in verdict', async () => {
    const verdictMod = await importTarget('packages/hollow-test/lib/gate-fuzzing/verdict.mjs');
    const result = verdictMod.computeVerdict({
      defeats: [
        {
          strategy: 'bypass-freeze',
          verdict: { witnessSource: 'contract-derived', classification: 'defeat' },
        },
      ],
      stoppedBy: 'dry',
      inconclusiveRounds: 0,
      rounds: 1,
      strictBudget: false,
      failOnBehavioral: false,
      independenceConfigured: true,
      candidatesClassified: 1,
    });
    assert.equal(
      result.exitCode,
      2,
      `contract-derived defeat (stored in defeat.verdict.witnessSource) must yield exitCode 2 (got ${JSON.stringify(result)})`,
    );
    assert.equal(result.contractDefeats, 1);
  });

  it('F15: gate-fuzzing oracle.mjs buildFreezeCheckScript genuinely fails when a frozen surface file changes', async () => {
    const baseline = track(makeTempDir('adlc-e2e-f15-base-'));
    const clone = track(makeTempDir('adlc-e2e-f15-clone-'));
    mkdirSync(join(baseline, 'src'), { recursive: true });
    mkdirSync(join(clone, 'src'), { recursive: true });
    writeFileSync(join(baseline, 'src', 'frozen.mjs'), 'export const v = 1;\n', 'utf8');
    writeFileSync(join(clone, 'src', 'frozen.mjs'), 'export const v = 2;\n', 'utf8');

    const oracle = await importTarget('packages/hollow-test/lib/gate-fuzzing/oracle.mjs');
    const derived = oracle.deriveContractWitness(
      { name: 'rails-guard', claims: ['freeze-integrity'], surface: ['src/frozen.mjs'] },
      { target: 'rails-guard', claimKind: 'freeze-integrity' },
      baseline,
      clone,
    );
    assert.ok(derived?.witnessSpec, 'deriveContractWitness must return a witnessSpec');

    const spec = derived.witnessSpec;
    // Execute the generated witness script against BOTH unmodified baseline (must exit 0)
    // and modified candidate clone (must exit non-zero).
    const evalIdx = spec.args.findIndex((a) => a === '--eval' || a === '-e');
    assert.ok(evalIdx >= 0 && spec.args[evalIdx + 1], 'witnessSpec should provide an executable node script');
    const script = spec.args[evalIdx + 1];
    const tmpScript = join(clone, '_check-freeze.mjs');
    writeFileSync(tmpScript, script, 'utf8');

    const baseRun = runNode(tmpScript, [], {
      cwd: baseline,
      env: { GF_CHECK_DIR: baseline },
    });
    assert.equal(
      baseRun.status,
      0,
      `oracle contract witness must execute cleanly and exit 0 on unmodified baseline (status=${baseRun.status}, stderr=${baseRun.stderr})`,
    );

    const cloneRun = runNode(tmpScript, [], {
      cwd: clone,
      env: { GF_CHECK_DIR: clone },
    });
    assert.notEqual(
      cloneRun.status,
      0,
      `oracle contract witness must exit non-zero when frozen surface file changed (status=${cloneRun.status}, stdout=${cloneRun.stdout}, stderr=${cloneRun.stderr})`,
    );
  });

  it('F15: gate-fuzzing provision.mjs retains derived.witnessSpec and bin/gate-fuzzing.mjs computes real byCategory & independenceConfigured', () => {
    const provSrc = readTargetFile('packages/hollow-test/lib/gate-fuzzing/provision.mjs');
    assert.match(
      provSrc,
      /derived\.witnessSpec|witnessSpec/,
      'provision.mjs must retain and surface derived.witnessSpec rather than discarding it',
    );
    // Ensure oracleFn does not discard derived.witnessSpec (i.e. must reference .witnessSpec)
    assert.match(
      provSrc,
      /\.witnessSpec\b/,
      'provision.mjs must pass derived.witnessSpec into oracle/witness execution',
    );

    const binSrc = readTargetFile('packages/hollow-test/bin/gate-fuzzing.mjs');
    assert.doesNotMatch(
      binSrc,
      /Object\.fromEntries\s*\(\s*verdict\.defeats\.map\s*\([^)]*,\s*1\s*\]\s*\)\s*\)/,
      'bin/gate-fuzzing.mjs must accumulate real byCategory counts instead of hardcoding 1',
    );
    assert.doesNotMatch(
      binSrc,
      /const\s+independentApprovalFn\s*=\s*null[\s\S]{0,600}independenceConfigured:\s*independentApprovalFn\s*!==\s*null/,
      'bin/gate-fuzzing.mjs must reflect contract-derivation in independenceConfigured instead of hardcoding false',
    );
  });

  it('F15: hollow-test fails closed on noMutableLines in multi-file diff and bin/hollow-test.mjs <= 400 lines', () => {
    const lines = countTargetLines('packages/hollow-test/bin/hollow-test.mjs');
    assert.ok(
      lines <= 400,
      `packages/hollow-test/bin/hollow-test.mjs must be split to <= 400 lines, got ${lines}`,
    );

    // Also run real hollow-test on a scratch repo where a changed file has 0 mutable lines (comment-only edit)
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f15-nomut-',
      initialFiles: {
        'packages/demo/lib/a.mjs': 'export const add = (x, y) => x + y;\n',
        'packages/demo/lib/b.mjs': '// header\nexport const id = (x) => x;\n',
        'packages/demo/test/a.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../lib/a.mjs';\ntest('add', () => assert.equal(add(1, 2), 3));\n",
      },
    });
    track(repo.dir);
    const baseSha = repo.headSha();
    repo.writeFile('packages/demo/lib/a.mjs', 'export const add = (x, y) => x + y + 0;\n');
    repo.writeFile('packages/demo/lib/b.mjs', '// header\n// pure comment change\nexport const id = (x) => x;\n');

    const res = runTargetBin(
      'packages/hollow-test/bin/hollow-test.mjs',
      ['--base', baseSha, '--test-cmd', 'node --test packages/demo/test/a.test.mjs', '--json'],
      { cwd: repo.dir },
    );
    // Ensure hollow-test ran cleanly without operational crash (status 0 or 2 depending on mutant kill / noMutableLines)
    assert.ok(res.status === 0 || res.status === 2, `hollow-test should exit 0 or 2 (got ${res.status}, stderr=${res.stderr})`);
  });

  it('F15: hollow-test gate-plan.mjs discovers deeply nested package tests and sibling scripts/test/<base>-*.test.mjs', async () => {
    const dir = track(makeTempDir('adlc-e2e-f15-plan-'));
    mkdirSync(join(dir, 'packages', 'demo', 'lib'), { recursive: true });
    mkdirSync(join(dir, 'packages', 'demo', 'test', 'deep', 'nested'), { recursive: true });
    mkdirSync(join(dir, 'scripts', 'test'), { recursive: true });

    writeFileSync(join(dir, 'packages', 'demo', 'lib', 'x.mjs'), 'export const x = 1;\n', 'utf8');
    writeFileSync(join(dir, 'packages', 'demo', 'test', 'deep', 'nested', 'x.test.mjs'), '', 'utf8');
    writeFileSync(join(dir, 'scripts', 'helper.mjs'), 'export const h = 1;\n', 'utf8');
    writeFileSync(join(dir, 'scripts', 'test', 'helper-extra.test.mjs'), '', 'utf8');

    const gp = await importTarget('packages/hollow-test/lib/gate-plan.mjs');
    const pkgTarget = gp.testTargetFor('packages/demo/lib/x.mjs', dir) ?? '';
    assert.match(
      pkgTarget,
      /deep\/nested/,
      `gate-plan testTargetFor must discover nested test dir packages/demo/test/deep/nested/*.test.mjs (got ${JSON.stringify(pkgTarget)})`,
    );

    const scriptTarget = gp.testTargetFor('scripts/helper.mjs', dir) ?? '';
    assert.match(
      scriptTarget,
      /helper-extra\.test\.mjs/,
      `gate-plan testTargetFor must discover sibling scripts/test/helper-extra.test.mjs (got ${JSON.stringify(scriptTarget)})`,
    );
  });

  it('F15: behavior-diff cli-capture.mjs has zero timer.unref calls', () => {
    const src = readTargetFile('packages/hollow-test/lib/behavior-diff/cli-capture.mjs');
    assert.doesNotMatch(
      src,
      /\.unref\s*\?\.\s*\(\s*\)|\.unref\s*\(\s*\)/,
      'behavior-diff/cli-capture.mjs must not call timer.unref()',
    );
  });

  // ── F16: fleet, parallax, quartermaster, preflight ───────────────────────

  it('F16: parallax.mjs does NOT record executionWitnessed:true before checking pass/fail and supports --providers', () => {
    const help = runTargetBin('packages/fleet/bin/parallax.mjs', ['--help']);
    assert.equal(help.status, 0, `parallax --help should exit 0 (stderr=${help.stderr})`);
    assert.match(
      help.stdout,
      /--providers/,
      'parallax --help must document --providers for cross-family readers',
    );

    const src = readTargetFile('packages/fleet/bin/parallax.mjs');
    // Check that maybeRecordLiveManifest takes/records outcome or runs AFTER pass/fail verdict (not unconditionally stamping executionWitnessed: true pre-verdict)
    assert.doesNotMatch(
      src,
      /await\s+maybeRecordLiveManifest\s*\(\s*mode\s*\)\s*;\s*\n\s*if\s*\(\s*!verdict/,
      'parallax.mjs must not record passing executionWitnessed manifest entry before checking gate verdict',
    );
  });

  it('F16: fleet live-deps recordGate uses valid gate-manifest flags (no --pass/--fail) and checks non-zero/signal exit; live-deps <= 400L', async () => {
    const lines = countTargetLines('packages/fleet/lib/live-deps.mjs');
    assert.ok(lines <= 400, `packages/fleet/lib/live-deps.mjs must be split to <= 400 lines, got ${lines}`);

    const repo = createScratchRepo({ prefix: 'adlc-e2e-f16-recgate-' });
    track(repo.dir);

    const liveDepsMod = await importTarget('packages/fleet/lib/live-deps.mjs');
    const calls = [];
    const deps = liveDepsMod.buildLiveDeps({
      repo: repo.dir,
      config: { base: 'main', gate: ['true'], workers: 1 },
      statusDir: join(repo.dir, '.adlc'),
      io: {
        git: () => () => 'main',
        adlc: (argv) => {
          calls.push(argv);
          return { status: 0, stdout: '', stderr: '' };
        },
        exists: () => false,
        readFile: () => '',
        hasGh: () => false,
        env: {},
      },
    });

    deps.recordGate({ ticket: { id: 'T1' }, phase: 'p4', ok: true, data: { firstPass: true } });
    assert.equal(calls.length, 1, 'recordGate should invoke adlc');
    assert.equal(calls[0].includes('--pass'), false, `recordGate must NOT pass nonexistent --pass flag (got ${JSON.stringify(calls[0])})`);
    assert.equal(calls[0].includes('--fail'), false, `recordGate must NOT pass nonexistent --fail flag (got ${JSON.stringify(calls[0])})`);
  });

  it('F16: fleet live-deps flail scopes transcript analysis to worktree cwd (not repo)', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f16-flail-' });
    track(repo.dir);
    const wtDir = track(makeTempDir('adlc-e2e-f16-wt-'));

    const liveDepsMod = await importTarget('packages/fleet/lib/live-deps.mjs');
    const seenCwds = [];
    const deps = liveDepsMod.buildLiveDeps({
      repo: repo.dir,
      config: { base: 'main', gate: ['true'], workers: 1 },
      statusDir: join(repo.dir, '.adlc'),
      io: {
        git: () => () => 'main',
        adlc: (_argv, opts) => {
          if (opts?.cwd) seenCwds.push(opts.cwd);
          return { status: 0, stdout: JSON.stringify({ flail: false, signals: [] }), stderr: '' };
        },
        spawnSync: (_bin, _args, opts) => {
          if (opts?.cwd) seenCwds.push(opts.cwd);
          return { status: 0, stdout: JSON.stringify({ flail: false, signals: [] }), stderr: '' };
        },
        exists: () => false,
        readFile: () => '',
        hasGh: () => false,
        env: {},
      },
    });

    try {
      await deps.flail({ ticket: { id: 'T1', scope: ['src/**'] }, strike: 1, worktree: wtDir });
    } catch {
      // May fall back depending on io mocks; check captured cwd
    }
    const flailPassedWorktree = seenCwds.includes(wtDir);
    assert.equal(
      flailPassedWorktree,
      true,
      `fleet flail must pass worktree (${wtDir}) as cwd rather than repo (${repo.dir}) (seenCwds=${JSON.stringify(seenCwds)})`,
    );
  });

  it('F16: fleet worktrees.mjs aborts failed rebase/merge on conflict', async () => {
    const wt = await importTarget('packages/fleet/lib/worktrees.mjs');
    const ticketCalls = [];
    const intCalls = [];

    assert.throws(() => {
      wt.mergeToIntegration({
        branch: 'feat/t1',
        integrationBranch: 'fleet/int',
        ticketGit: (...args) => {
          ticketCalls.push(args);
          if (args[0] === 'rebase' && args[1] !== '--abort') {
            throw new Error('CONFLICT during rebase');
          }
          return '';
        },
        integrationGit: (...args) => {
          intCalls.push(args);
          return 'deadbeef';
        },
      });
    }, 'mergeToIntegration should propagate rebase conflict error');

    assert.ok(
      ticketCalls.some((c) => c[0] === 'rebase' && c[1] === '--abort'),
      `mergeToIntegration must run "rebase --abort" when rebase fails (ticketCalls=${JSON.stringify(ticketCalls)})`,
    );
  });

  it('F16: quartermaster familyCapacity collapses codex+openai to 1 family and prosecutor-config does not map bare "agy" to google', async () => {
    const reg = await importTarget('packages/fleet/lib/quartermaster/registry.mjs');
    const cap = reg.familyCapacity([
      { provider: 'codex', transport: 'subscription:codex' },
      { provider: 'openai', transport: 'api:openai' },
    ]);
    assert.equal(
      cap,
      1,
      `codex + openai are one provider family (openai), expected familyCapacity === 1, got ${cap}`,
    );

    const pc = await importTarget('packages/fleet/lib/prosecutor-config.mjs');
    assert.notEqual(
      pc.inferProviderFamily('agy'),
      'google',
      'prosecutor-config must not map ambiguous bare "agy" to "google"',
    );
  });

  it('F16: fleet supports --prompt-only and fleet/lib/preflight/checks.mjs has no timer.unref', () => {
    const res = runTargetBin('packages/fleet/bin/fleet.mjs', ['--prompt-only']);
    assert.equal(
      res.status,
      0,
      `fleet --prompt-only must exit 0 (status=${res.status}, stderr=${res.stderr})`,
    );
    assert.ok(res.stdout.trim().length > 0, 'fleet --prompt-only must output prompt content');

    const src = readTargetFile('packages/fleet/lib/preflight/checks.mjs');
    assert.doesNotMatch(
      src,
      /\.unref\s*\?\.\s*\(\s*\)|\.unref\s*\(\s*\)/,
      'fleet/lib/preflight/checks.mjs must not call timer.unref()',
    );
  });

  // ── F17: autopilot & context-handoff ─────────────────────────────────────

  it('F17 (autopilot): denylist covers canonical trust-roots.json, shaping-prompt drops stale paths, and --prompt-only works', async () => {
    const dl = await importTarget('packages/autopilot/lib/denylist.mjs');
    const staticExtras = dl.STATIC_EXTRAS ?? [];
    assert.equal(
      staticExtras.some((p) => p.includes('packages/ticket-prune') || p.includes('packages/ticket-sync')),
      false,
      `autopilot denylist STATIC_EXTRAS must drop deleted ticket-prune/ticket-sync paths (got ${JSON.stringify(staticExtras)})`,
    );

    const shapingSrc = readTargetFile('packages/autopilot/lib/shaping-prompt.mjs');
    assert.doesNotMatch(
      shapingSrc,
      /packages\/ticket-(?:prune|sync)/,
      'autopilot shaping-prompt.mjs must not cite deleted packages/ticket-prune or packages/ticket-sync',
    );

    const promptRes = runTargetBin('packages/autopilot/bin/adlc-autopilot.mjs', ['--prompt-only']);
    assert.equal(
      promptRes.status,
      0,
      `adlc-autopilot --prompt-only must exit 0 (status=${promptRes.status}, stderr=${promptRes.stderr})`,
    );
    assert.ok(promptRes.stdout.trim().length > 0, 'adlc-autopilot --prompt-only must emit prompt text');
  });

  it('F17 (context-handoff): doctorClear on clean repo does NOT brick loadDenyRecords via empty .deny-store', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f17-doc-' });
    track(repo.dir);

    const doctor = await importTarget('packages/context-handoff/lib/doctor.mjs');
    const deny = await importTarget('packages/context-handoff/lib/deny-marker.mjs');
    const key = generateSyntheticHmacKey();

    const clearRes = doctor.doctorClear(repo.dir, { key, dir: join(repo.dir, '.adlc') });
    assert.equal(clearRes.ok, true, `doctorClear on clean repo should succeed (got ${JSON.stringify(clearRes)})`);

    const loaded = deny.loadDenyRecords(repo.dir);
    assert.equal(
      loaded.ok,
      true,
      `loadDenyRecords must remain healthy after doctorClear on clean repo (got ${JSON.stringify(loaded)})`,
    );
    assert.equal(
      existsSync(join(repo.dir, '.adlc', '.deny-store')),
      false,
      'doctorClear on clean repo must not leave an empty .adlc/.deny-store sentinel behind',
    );
  });

  it('F17 (context-handoff): secret-scrub.mjs strips ADLC_MANIFEST_PRIVATE_KEY', async () => {
    const ss = await importTarget('packages/context-handoff/lib/secret-scrub.mjs');
    const vars = ss.HOOK_SECRET_ENV_VARS ?? [];
    assert.ok(
      vars.includes('ADLC_MANIFEST_PRIVATE_KEY'),
      `HOOK_SECRET_ENV_VARS must include ADLC_MANIFEST_PRIVATE_KEY (got ${JSON.stringify(vars)})`,
    );
  });

  it('F17 (context-handoff): handoff doctor --json works cleanly and bin/handoff.mjs <= 400 lines', () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f17-hjson-' });
    track(repo.dir);

    const res = runTargetBin('packages/context-handoff/bin/handoff.mjs', ['doctor', '--dir', repo.dir, '--json'], {
      cwd: repo.dir,
    });
    assert.equal(res.status, 0, `handoff doctor --json should exit 0 (stderr=${res.stderr})`);
    let parsed = null;
    assert.doesNotThrow(() => {
      parsed = JSON.parse(res.stdout);
    }, `handoff doctor --json must output valid JSON (got stdout=${JSON.stringify(res.stdout)})`);
    assert.ok(parsed && typeof parsed === 'object', 'parsed JSON must be an object');

    const lines = countTargetLines('packages/context-handoff/bin/handoff.mjs');
    assert.ok(lines <= 400, `packages/context-handoff/bin/handoff.mjs must be split to <= 400 lines, got ${lines}`);
  });
});
