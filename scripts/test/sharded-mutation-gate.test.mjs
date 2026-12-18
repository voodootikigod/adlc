// scripts/test/sharded-mutation-gate.test.mjs
// Tests for sharded CI mutation-gate planning, slicing, orchestration, and CLI behavior.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import { HOLLOW_WINDOW_MS } from '../../packages/hollow-test/lib/gate-plan.mjs';
import { shardIndexForPath } from '../../packages/hollow-test/lib/shard.mjs';
import {
  parseCliArgs,
  sliceDecisionForShard,
  buildShardedHollowArgs,
  runShardedGate,
} from '../sharded-mutation-gate.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = join(REPO, 'scripts', 'sharded-mutation-gate.mjs');

describe('parseCliArgs', () => {
  it('parses --plan-shards, --shard, positional base, env fallback, and --max', () => {
    assert.deepEqual(parseCliArgs(['--plan-shards'], {}), {
      base: 'origin/main',
      requestedMax: 12,
      planMode: true,
      shard: null,
    });
    assert.deepEqual(parseCliArgs(['refs/heads/main', '--max', '8', '--shard', '2/4'], { MUTATION_BASE: 'ignored' }), {
      base: 'refs/heads/main',
      requestedMax: 8,
      planMode: false,
      shard: { index: 2, total: 4 },
    });
    assert.deepEqual(parseCliArgs(['--plan-shards'], { MUTATION_BASE: 'origin/release' }).base, 'origin/release');
  });

  it('rejects missing mode, conflicting modes, bad --max, missing flag values, and extra positionals', () => {
    for (const bad of [
      [],
      ['--plan-shards', '--shard', '1/2'],
      ['--shard'],
      ['--max'],
      ['--max', '0', '--plan-shards'],
      ['--max', 'abc', '--plan-shards'],
      ['base1', 'base2', '--plan-shards'],
      ['--bogus', '--plan-shards'],
      ['--shard', '3/2'],
    ]) {
      assert.throws(() => parseCliArgs(bad, {}), Error, `expected error for ${JSON.stringify(bad)}`);
    }
  });
});

describe('sliceDecisionForShard and buildShardedHollowArgs', () => {
  it('handles nothing, slow (shard 1 vs shard >1), empty fast bucket, and non-empty fast bucket', (t) => {
    const dir = tmp(t, 'smg-slice-');
    mkdirSync(join(dir, 'packages/alpha/test'), { recursive: true });
    mkdirSync(join(dir, 'packages/beta/test'), { recursive: true });

    assert.equal(sliceDecisionForShard({ kind: 'nothing', skipped: [] }, { index: 1, total: 2 }, dir).action, 'noop');

    const slow = { kind: 'slow', testCmd: 'node scripts/run-tests.mjs', max: 3, uncovered: ['x.mjs'], skipped: [] };
    assert.deepEqual(sliceDecisionForShard(slow, { index: 1, total: 3 }, dir), {
      action: 'run',
      decision: slow,
      extraShardArgs: [],
    });
    assert.equal(sliceDecisionForShard(slow, { index: 2, total: 3 }, dir).action, 'noop');

    const fAlpha = 'packages/alpha/lib/a.mjs';
    let fBeta = 'packages/beta/lib/b.mjs';
    const sAlpha = shardIndexForPath(fAlpha, 2);
    for (let i = 0; i < 50; i += 1) {
      const cand = `packages/beta/lib/b_${i}.mjs`;
      if (shardIndexForPath(cand, 2) !== sAlpha) {
        fBeta = cand;
        break;
      }
    }
    const otherShard = sAlpha === 1 ? 2 : 1;
    const fast = { kind: 'fast', testCmd: 'ignored', max: 12, files: [fAlpha], skipped: [] };
    assert.equal(sliceDecisionForShard(fast, { index: otherShard, total: 2 }, dir).action, 'noop');

    const two = { kind: 'fast', testCmd: 'ignored', max: 12, files: [fAlpha, fBeta], skipped: [] };
    const sliced = sliceDecisionForShard(two, { index: sAlpha, total: 2 }, dir);
    assert.equal(sliced.action, 'run');
    assert.deepEqual(sliced.decision.files, [fAlpha]);
    assert.equal(sliced.decision.testCmd, 'node --test packages/alpha/test/*.test.mjs');
    assert.deepEqual(sliced.extraShardArgs, ['--shard', `${sAlpha}/2`]);

    const hollowArgs = buildShardedHollowArgs(sliced, {
      base: 'origin/main',
      budget: { draw: 12 },
      root: dir,
    });
    assert.ok(hollowArgs.includes('--skip-baseline'));
    assert.ok(hollowArgs.includes('--file-test-map'));
    const shardFlagIdx = hollowArgs.indexOf('--shard');
    assert.notEqual(shardFlagIdx, -1);
    assert.equal(hollowArgs[shardFlagIdx + 1], `${sAlpha}/2`);
    assert.ok(hollowArgs.includes('--source-glob'));
    assert.ok(hollowArgs.includes('--generated'));
  });
});

describe('runShardedGate orchestration', () => {
  function setupTempGit(t, files) {
    const dir = tmp(t, 'smg-git-');
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(dir, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, 'utf8');
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    return { dir, git };
  }

  it('handles plan mode, noop shards, git errors, baseline/budget failures, and hollow-test exit codes', (t) => {
    const errors = [];
    assert.equal(runShardedGate(['--bad'], { error: (m) => errors.push(m) }), 1);
    assert.match(errors[0], /sharded-mutation-gate:/);

    // Git spawn error, missing base, git diff failure
    assert.equal(runShardedGate(['origin/main', '--plan-shards'], {
      spawn: () => ({ error: new Error('no git'), status: null }),
      error: () => {},
    }), 1);
    assert.equal(runShardedGate(['missing-ref', '--plan-shards'], {
      spawn: () => ({ status: 1, stdout: '', stderr: '' }),
      error: () => {},
    }), 1);
    assert.equal(runShardedGate(['origin/main', '--plan-shards'], {
      spawn: (cmd, args) => (args[0] === 'rev-parse' ? { status: 0, stdout: 'abc\n' } : { status: 2, stdout: '' }),
      error: () => {},
    }), 1);

    // Real git fixture with multiple files
    const { dir, git } = setupTempGit(t, {
      'packages/demo/lib/a.mjs': 'export const a = 1;\n',
      'packages/demo/test/a.test.mjs': '// test\n',
    });
    writeFileSync(join(dir, 'packages/demo/lib/a.mjs'), 'export const a = 2;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'edit a');

    // --plan-shards
    const logs = [];
    const planCode = runShardedGate(['HEAD~1', '--plan-shards'], {
      root: dir,
      log: (m) => logs.push(m),
      error: () => {},
    });
    assert.equal(planCode, 0);
    assert.deepEqual(JSON.parse(logs.at(-1)), { total: 1, shards: [1] });

    // Empty shard noop
    const targetShard = shardIndexForPath('packages/demo/lib/a.mjs', 5);
    const other = targetShard === 1 ? 2 : 1;
    assert.equal(runShardedGate(['HEAD~1', '--shard', `${other}/5`], { root: dir, log: () => {}, error: () => {} }), 0);

    // Failed baseline measurement (verify cwd passed to measure)
    const stderrChunks = [];
    let measuredCwd = null;
    assert.equal(runShardedGate(['HEAD~1', '--shard', `${targetShard}/5`], {
      root: dir,
      log: () => {},
      error: () => {},
      writeStderr: (c) => stderrChunks.push(c),
      measure: (_cmd, mOpts) => {
        measuredCwd = mOpts?.cwd;
        return { ok: false, runMs: 100, output: 'baseline red', reason: 'exited 1' };
      },
    }), 1);
    assert.equal(stderrChunks.join(''), 'baseline red');
    assert.equal(measuredCwd, dir);

    // Budget overflow (exceeds HOLLOW_WINDOW_MS)
    assert.equal(runShardedGate(['HEAD~1', '--shard', `${targetShard}/5`], {
      root: dir,
      log: () => {},
      error: () => {},
      measure: () => ({ ok: true, runMs: HOLLOW_WINDOW_MS }),
    }), 1);

    // Hollow-test spawn outcomes: error, signal, survivor exit 2, null status, clean pass exit 0
    const fastMeasure = () => ({ ok: true, runMs: 500, output: '' });
    const withFakeHollow = (hollowRes) => {
      const errLines = [];
      let capturedArgs = null;
      let capturedOpts = null;
      const code = runShardedGate(['HEAD~1', '--shard', `${targetShard}/5`], {
        root: dir,
        log: () => {},
        error: (m) => errLines.push(m),
        measure: fastMeasure,
        spawn: (cmd, args, opts) => {
          if (cmd === 'git') return spawnSync('git', args, opts);
          capturedArgs = args;
          capturedOpts = opts;
          return hollowRes;
        },
      });
      return { code, errLines, capturedArgs, capturedOpts };
    };

    assert.equal(withFakeHollow({ error: new Error('ENOENT'), status: null }).code, 1);
    assert.equal(withFakeHollow({ signal: 'SIGTERM', status: null }).code, 1);
    assert.equal(withFakeHollow({ status: null }).code, 1);

    const surv = withFakeHollow({ status: 2 });
    assert.equal(surv.code, 2);
    assert.match(surv.errLines.join('\n'), /SURVIVED/);

    const ok = withFakeHollow({ status: 0 });
    assert.equal(ok.code, 0);
    assert.ok(ok.capturedArgs.includes('--shard'));
    assert.ok(ok.capturedArgs.includes(`${targetShard}/5`));
    assert.equal(ok.capturedOpts.cwd, dir);
    assert.equal(ok.capturedOpts.timeout, HOLLOW_WINDOW_MS + 60_000);

    // Slow path on shard 1 skips fast measurement
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    writeFileSync(join(dir, 'scripts/uncovered.mjs'), 'export const u = 2;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'uncovered');
    let measuredOnSlow = false;
    let slowMax = null;
    const slowCode = runShardedGate(['HEAD~2', '--shard', '1/2'], {
      root: dir,
      log: () => {},
      error: () => {},
      measure: () => { measuredOnSlow = true; return { ok: true, runMs: 100 }; },
      spawn: (cmd, args, opts) => {
        if (cmd === 'git') return spawnSync('git', args, opts);
        slowMax = args[args.indexOf('--max') + 1];
        return { status: 0 };
      },
    });
    assert.equal(slowCode, 0);
    assert.equal(measuredOnSlow, false);
    assert.equal(slowMax, '3');
  });

  it('CLI entrypoint exits 1 on invalid flags and unresolvable base', () => {
    const missingMode = spawnSync(process.execPath, [SCRIPT, 'HEAD'], { cwd: REPO, encoding: 'utf8' });
    assert.equal(missingMode.status, 1);
    assert.match(missingMode.stderr, /--plan-shards or --shard/);

    const badBase = spawnSync(process.execPath, [SCRIPT, 'no-such-base-ref-xyz', '--plan-shards'], { cwd: REPO, encoding: 'utf8' });
    assert.equal(badBase.status, 1);
    assert.match(badBase.stderr, /does not resolve/);
  });
});
