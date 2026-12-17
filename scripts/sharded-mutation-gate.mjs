#!/usr/bin/env node
// sharded-mutation-gate — CI matrix planner and per-shard runner for large diffs.
// Plans 1 shard for normal diffs (letting CI invoke scripts/mutation-gate.mjs
// directly) and fans large fast-path diffs across deterministic SHA-256 shards
// so every changed source file receives mutation budget without #657 starvation.

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  ROOT,
  MUTANTS_PER_CHANGED_FILE,
  HOLLOW_WINDOW_MS,
  SURVIVOR_GUIDANCE,
  mutableChangedFiles,
  classify,
  hollowTestArgsFor,
  mutantBudget,
} from '../packages/hollow-test/lib/gate-plan.mjs';
import { parseShardSpec, selectShardFiles, planShards } from '../packages/hollow-test/lib/shard.mjs';
import { declarationArgs, measureRun } from './mutation-gate.mjs';

/**
 * Parse CLI arguments for `scripts/sharded-mutation-gate.mjs`.
 *
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 */
export function parseCliArgs(argv, env = process.env) {
  let base = env.MUTATION_BASE || 'origin/main';
  let requestedMax = 12;
  let planMode = false;
  let shard = null;
  let seenBase = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--plan-shards') {
      planMode = true;
    } else if (arg === '--shard') {
      if (i + 1 >= argv.length) throw new Error('--shard requires a value (<index>/<total>)');
      shard = parseShardSpec(argv[i + 1]);
      i += 1;
    } else if (arg === '--max') {
      if (i + 1 >= argv.length) throw new Error('--max requires a positive integer');
      requestedMax = Number(argv[i + 1]);
      i += 1;
    } else if (!arg.startsWith('--') && !seenBase) {
      base = arg;
      seenBase = true;
    } else {
      throw new Error(`unknown or duplicate argument: ${arg}`);
    }
  }

  if (!Number.isSafeInteger(requestedMax) || requestedMax < 1) {
    throw new Error(`--max must be a positive integer (got ${requestedMax})`);
  }
  if (planMode && shard !== null) {
    throw new Error('pass either --plan-shards or --shard, not both');
  }
  if (!planMode && shard === null) {
    throw new Error('pass --plan-shards or --shard <index>/<total>');
  }

  return { base, requestedMax, planMode, shard };
}

/**
 * Narrow a classified diff decision to one shard.
 *
 * @param {ReturnType<typeof classify>} decision
 * @param {{ index: number, total: number }} shard
 * @param {string} [root]
 */
export function sliceDecisionForShard(decision, shard, root = ROOT) {
  if (decision.kind === 'nothing') {
    return { action: 'noop', reason: 'no source files changed — nothing to mutate.' };
  }
  if (decision.kind === 'slow') {
    if (shard.index === 1) {
      return { action: 'run', decision, extraShardArgs: [] };
    }
    return {
      action: 'noop',
      reason: `shard ${shard.index}/${shard.total} skipped (slow path runs on shard 1)`,
    };
  }
  const shardFiles = selectShardFiles(decision.files, shard);
  if (shardFiles.length === 0) {
    return {
      action: 'noop',
      reason: `shard ${shard.index}/${shard.total} has no mutable files`,
    };
  }
  return {
    action: 'run',
    decision: classify(shardFiles, decision.max, root),
    extraShardArgs: ['--shard', `${shard.index}/${shard.total}`],
  };
}

/**
 * Build exact `hollow-test.mjs` argv for a sliced shard decision.
 */
export function buildShardedHollowArgs(sliced, { base, budget, root = ROOT }) {
  return hollowTestArgsFor(sliced.decision, {
    base,
    budget,
    root,
    extraArgs: [...declarationArgs(), ...sliced.extraShardArgs],
  });
}

/**
 * Execute either `--plan-shards` or `--shard <i/n>` and return an exit code (0/1/2).
 */
export function runShardedGate(
  argv = process.argv.slice(2),
  {
    root = ROOT,
    env = process.env,
    spawn = spawnSync,
    measure = measureRun,
    log = console.log,
    error = console.error,
    writeStderr = (chunk) => process.stderr.write(chunk),
  } = {},
) {
  const fail = (msg) => {
    error(`sharded-mutation-gate: ${msg}`);
    return 1;
  };

  let opts;
  try {
    opts = parseCliArgs(argv, env);
  } catch (err) {
    return fail(err.message);
  }

  const runGit = (gitArgs) => {
    const res = spawn('git', gitArgs, { encoding: 'utf8', cwd: root, timeout: 60_000 });
    if (res.error) throw new Error(`git ${gitArgs[0]} failed: ${res.error.message}`);
    return res;
  };

  let rev;
  let diff;
  try {
    rev = runGit(['rev-parse', '--verify', '--quiet', `${opts.base}^{commit}`]);
    if (rev.status !== 0) {
      return fail(`base ref '${opts.base}' does not resolve — fetch it or pass the correct base`);
    }
    diff = runGit(['diff', '--name-only', '-z', opts.base, '--']);
    if (diff.status !== 0) {
      return fail('git diff failed');
    }
  } catch (err) {
    return fail(err.message);
  }

  const changed = mutableChangedFiles(diff.stdout.split('\0').filter(Boolean), root);
  const decision = classify(changed, opts.requestedMax, root);

  if (opts.planMode) {
    log(JSON.stringify(planShards(decision)));
    return 0;
  }

  const sliced = sliceDecisionForShard(decision, opts.shard, root);
  log(`sharded-mutation-gate: base=${opts.base} shard=${opts.shard.index}/${opts.shard.total}`);
  if (sliced.action === 'noop') {
    log(`sharded-mutation-gate: ${sliced.reason}`);
    return 0;
  }

  let budget;
  if (sliced.decision.kind === 'fast') {
    log(`sharded-mutation-gate: ${sliced.decision.files.length} file(s) in shard → ${sliced.decision.testCmd}`);
    const measured = measure(sliced.decision.testCmd, { cwd: root });
    if (!measured.ok) {
      writeStderr(measured.output.slice(-8000));
      return fail(`${measured.reason} — the baseline suite is not green; fix the suite / the fast target command first`);
    }
    budget = mutantBudget(sliced.decision, { runMs: measured.runMs });
    log(`sharded-mutation-gate: one run took ${(measured.runMs / 1000).toFixed(1)} s; window ${HOLLOW_WINDOW_MS / 60_000} min → ${budget.ok ? `${budget.draw} draw(s)` : 'does not fit'} (wanted ${budget.want} = ${MUTANTS_PER_CHANGED_FILE} × ${sliced.decision.files.length} file(s))`);
    if (!budget.ok) return fail(`${budget.reason}. Make the fast target command cheaper or increase shard count.`);
  } else {
    budget = mutantBudget(sliced.decision);
  }

  const result = spawn(
    process.execPath,
    buildShardedHollowArgs(sliced, { base: opts.base, budget, root }),
    { stdio: 'inherit', cwd: root, timeout: HOLLOW_WINDOW_MS + 60_000 },
  );

  if (result.error) return fail(`could not run hollow-test: ${result.error.message}`);
  if (result.signal) return fail(`hollow-test timed out or was killed by ${result.signal}`);

  if (result.status === 2) {
    error('');
    error('sharded-mutation-gate: a mutant SURVIVED — add a behavioral test that kills it.');
    for (const line of SURVIVOR_GUIDANCE) error(line);
  }
  return typeof result.status === 'number' ? result.status : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(runShardedGate());
}
