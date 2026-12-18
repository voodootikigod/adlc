#!/usr/bin/env node
// Target-parameterized opaque-box E2E test runner for ADLC audit remediation.
// Usage: node test/e2e-audit/run.mjs --target <worktree> [--tier <1|2|3|4|all>] [--json]

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrubEnv } from './lib/proc.mjs';

const SUITE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)));
const REPORTER_PATH = join(SUITE_ROOT, 'lib', 'json-reporter.mjs');
const VALID_TIERS = new Set(['1', '2', '3', '4', 'all']);

function getDefaultConcurrency() {
  const parallelism = typeof os.availableParallelism === 'function'
    ? os.availableParallelism()
    : os.cpus().length;
  return Math.min(4, Math.max(2, parallelism));
}

function printHelp() {
  const defaultConcurrency = getDefaultConcurrency();
  console.log(`Usage: node test/e2e-audit/run.mjs [options]

Options:
  --target <path>       Target ADLC worktree/checkout (env: ADLC_E2E_TARGET, default: cwd)
  --tier <1|2|3|4|all>  Tier to execute (default: all)
  --concurrency <n>     node:test file concurrency (default: min(4, max(2, availableParallelism)) = ${defaultConcurrency}; override e.g. --concurrency 1)
  --json                Emit machine-readable JSON summary to stdout
  -h, --help            Show this help message

Exit codes:
  0  All tests passed (total > 0 && failed === 0)
  2  One or more tests failed or were cancelled
  1  Operational error (invalid args/target, missing tests, loader/syntax crash)`);
}

function parseCliArgs(argv) {
  const opts = {
    target: null,
    tier: 'all',
    json: false,
    help: false,
    concurrency: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--target') {
      if (i + 1 >= argv.length) return { error: 'Missing value for --target' };
      const val = argv[++i];
      if (!val || !val.trim()) return { error: 'Empty value for --target' };
      opts.target = val;
    } else if (arg.startsWith('--target=')) {
      const val = arg.slice('--target='.length);
      if (!val || !val.trim()) return { error: 'Empty value for --target' };
      opts.target = val;
    } else if (arg === '--tier') {
      if (i + 1 >= argv.length) return { error: 'Missing value for --tier' };
      opts.tier = argv[++i];
    } else if (arg.startsWith('--tier=')) {
      opts.tier = arg.slice('--tier='.length);
    } else if (arg === '--concurrency') {
      if (i + 1 >= argv.length) return { error: 'Missing value for --concurrency' };
      opts.concurrency = argv[++i];
    } else if (arg.startsWith('--concurrency=')) {
      opts.concurrency = arg.slice('--concurrency='.length);
    } else {
      return { error: `Unknown argument: ${arg}` };
    }
  }
  if (!VALID_TIERS.has(String(opts.tier))) {
    return { error: `Invalid --tier "${opts.tier}" (expected 1, 2, 3, 4, or all)` };
  }
  if (opts.concurrency !== null) {
    const n = Number(opts.concurrency);
    if (!Number.isInteger(n) || n < 1) {
      return { error: `Invalid --concurrency "${opts.concurrency}" (expected positive integer)` };
    }
    opts.concurrency = n;
  }
  return { opts };
}

function emitOperationalError(message, { json, target, tier }) {
  if (json) {
    console.log(JSON.stringify({
      target: target ?? null,
      tier: tier ?? null,
      error: message,
      operationalError: true,
      total: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      durationMs: 0,
      tiers: {},
      failures: [],
    }, null, 2));
  } else {
    console.error(`e2e-audit operational error: ${message}`);
  }
  process.exitCode = 1;
}

function discoverTierFiles(tierNum) {
  const dir = join(SUITE_ROOT, `tier${tierNum}`);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.test.mjs'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((f) => join(dir, f));
}

function buildChildEnv(resolvedTarget, isolatedTmpDir) {
  const targetBin = join(resolvedTarget, 'node_modules', '.bin');
  const nextPath = process.env.PATH ? `${targetBin}:${process.env.PATH}` : targetBin;
  return scrubEnv(process.env, {
    ADLC_E2E_TARGET: resolvedTarget,
    ADLC_E2E_SUITE_ROOT: SUITE_ROOT,
    TMPDIR: isolatedTmpDir,
    TMP: isolatedTmpDir,
    TEMP: isolatedTmpDir,
    PATH: nextPath,
  });
}

function main() {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.error) {
    emitOperationalError(parsed.error, { json: process.argv.includes('--json') });
    return;
  }
  const { opts } = parsed;
  if (opts.help) {
    printHelp();
    process.exitCode = 0;
    return;
  }

  let rawTarget = opts.target;
  if (rawTarget === null) {
    if (Object.hasOwn(process.env, 'ADLC_E2E_TARGET')) {
      if (!String(process.env.ADLC_E2E_TARGET ?? '').trim()) {
        emitOperationalError('Empty value for ADLC_E2E_TARGET', { json: opts.json, target: null, tier: opts.tier });
        return;
      }
      rawTarget = process.env.ADLC_E2E_TARGET;
    } else {
      rawTarget = process.cwd();
    }
  }
  const absTarget = resolve(rawTarget);
  if (!existsSync(absTarget)) {
    emitOperationalError(`Target directory does not exist: ${absTarget}`, { json: opts.json, target: absTarget, tier: opts.tier });
    return;
  }
  let resolvedTarget;
  try {
    resolvedTarget = realpathSync(absTarget);
  } catch {
    resolvedTarget = absTarget;
  }
  if (!existsSync(join(resolvedTarget, 'package.json'))) {
    emitOperationalError(`Target is missing package.json: ${resolvedTarget}`, { json: opts.json, target: resolvedTarget, tier: opts.tier });
    return;
  }
  if (!existsSync(join(resolvedTarget, 'node_modules', '@adlc', 'core'))) {
    emitOperationalError(
      `Target is missing node_modules/@adlc/core: ${resolvedTarget} (run npm ci --ignore-scripts in the target worktree first)`,
      { json: opts.json, target: resolvedTarget, tier: opts.tier },
    );
    return;
  }

  const requestedTiers = opts.tier === 'all' ? ['1', '2', '3', '4'] : [String(opts.tier)];
  const tierPlan = [];
  for (const t of requestedTiers) {
    const files = discoverTierFiles(t);
    if (files.length === 0) {
      if (opts.tier !== 'all') {
        emitOperationalError(`No *.test.mjs files found for tier ${t} in ${join(SUITE_ROOT, `tier${t}`)}`, {
          json: opts.json,
          target: resolvedTarget,
          tier: opts.tier,
        });
        return;
      }
      continue;
    }
    tierPlan.push({ tier: t, files });
  }
  if (tierPlan.length === 0) {
    emitOperationalError(`No *.test.mjs files discovered under ${SUITE_ROOT}`, {
      json: opts.json,
      target: resolvedTarget,
      tier: opts.tier,
    });
    return;
  }

  const runTmpBase = mkdtempSync(join(os.tmpdir(), 'adlc-e2e-run-'));
  const startMs = Date.now();

  let total = 0;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let cancelled = 0;
  let operationalError = false;
  const operationalMessages = [];
  const tiersSummary = {};
  const allFailures = [];

  try {
    const reportDir = join(runTmpBase, 'reports');
    const isolatedTmp = join(runTmpBase, 'tmp');
    mkdirSync(reportDir, { recursive: true });
    mkdirSync(isolatedTmp, { recursive: true });
    const runEnv = buildChildEnv(resolvedTarget, isolatedTmp);

    const effectiveConcurrency = opts.concurrency ?? getDefaultConcurrency();

    for (const { tier, files } of tierPlan) {
      const reportFile = join(reportDir, `tier${tier}.json`);
      const nodeArgs = [
        '--test',
        `--test-concurrency=${effectiveConcurrency}`,
        `--test-reporter=${REPORTER_PATH}`,
        `--test-reporter-destination=${reportFile}`,
        ...files,
      ];

      const res = spawnSync(process.execPath, nodeArgs, {
        cwd: isolatedTmp,
        env: runEnv,
        encoding: 'utf8',
        timeout: 180_000,
        killSignal: 'SIGKILL',
        maxBuffer: 20 * 1024 * 1024,
      });

      if (res.error) {
        operationalError = true;
        operationalMessages.push(`tier ${tier}: spawn error: ${res.error.message}`);
        tiersSummary[`tier${tier}`] = { total: 0, passed: 0, failed: 0, skipped: 0, durationMs: 0, operationalError: true };
        continue;
      }

      if (!existsSync(reportFile)) {
        operationalError = true;
        operationalMessages.push(`tier ${tier}: reporter output missing (status=${res.status}, signal=${res.signal}) ${res.stderr.trim()}`);
        tiersSummary[`tier${tier}`] = { total: 0, passed: 0, failed: 0, skipped: 0, durationMs: 0, operationalError: true };
        continue;
      }

      let report;
      try {
        report = JSON.parse(readFileSync(reportFile, 'utf8'));
      } catch (err) {
        operationalError = true;
        operationalMessages.push(`tier ${tier}: corrupt reporter JSON: ${err.message}`);
        tiersSummary[`tier${tier}`] = { total: 0, passed: 0, failed: 0, skipped: 0, durationMs: 0, operationalError: true };
        continue;
      }

      let tierOperational = false;
      if (Array.isArray(report.operationalErrors) && report.operationalErrors.length > 0) {
        tierOperational = true;
        for (const oe of report.operationalErrors) {
          operationalMessages.push(`tier ${tier} (${oe.file}): ${oe.error}`);
        }
      }
      if (res.signal !== null) {
        tierOperational = true;
        operationalMessages.push(`tier ${tier}: test runner terminated by signal ${res.signal}`);
      } else if (res.status !== 0 && !tierOperational && report.failed === 0 && (report.cancelled ?? 0) === 0) {
        tierOperational = true;
        const detail = res.stderr.trim() ? `: ${res.stderr.trim()}` : '';
        operationalMessages.push(`tier ${tier}: node --test exited ${res.status} with 0 recorded failures${detail}`);
      }
      if (report.total === 0) {
        tierOperational = true;
        operationalMessages.push(`tier ${tier}: 0 tests executed`);
      } else if (report.passed === 0 && report.failed === 0 && (report.cancelled ?? 0) === 0) {
        tierOperational = true;
        operationalMessages.push(`tier ${tier}: 0 tests executed (${report.skipped} skipped/todo, 0 passed, 0 failed)`);
      }
      if (tierOperational) operationalError = true;

      total += report.total;
      passed += report.passed;
      failed += report.failed;
      skipped += report.skipped;
      cancelled += report.cancelled ?? 0;

      tiersSummary[`tier${tier}`] = {
        total: report.total,
        passed: report.passed,
        failed: report.failed,
        skipped: report.skipped,
        durationMs: report.durationMs,
        ...(tierOperational ? { operationalError: true } : {}),
      };

      for (const f of report.failures ?? []) {
        allFailures.push({
          tier: Number(tier),
          file: f.file,
          name: f.name,
          error: f.error,
        });
      }
    }
  } finally {
    try {
      rmSync(runTmpBase, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }

  const durationMs = Date.now() - startMs;
  const output = {
    target: resolvedTarget,
    tier: opts.tier,
    total,
    passed,
    failed,
    skipped,
    durationMs,
    tiers: tiersSummary,
    failures: allFailures,
    operationalError,
    ...(operationalError ? { operationalMessages } : {}),
  };

  if (opts.json) {
    console.log(JSON.stringify(output, null, 2));
  } else {
    console.log(`ADLC E2E Audit Suite — target=${resolvedTarget} tier=${opts.tier}`);
    for (const [k, v] of Object.entries(tiersSummary)) {
      console.log(`  ${k}: total=${v.total} passed=${v.passed} failed=${v.failed} skipped=${v.skipped} (${v.durationMs}ms)`);
    }
    console.log(`Summary: total=${total} passed=${passed} failed=${failed} skipped=${skipped} (${durationMs}ms)`);
    if (allFailures.length > 0) {
      console.log('\nFailures:');
      for (const f of allFailures) {
        console.log(`  [tier${f.tier}] ${f.file} :: ${f.name}\n    ${f.error}`);
      }
    }
    if (operationalMessages.length > 0) {
      console.error('\nOperational errors:');
      for (const m of operationalMessages) {
        console.error(`  ${m}`);
      }
    }
  }

  if (operationalError || total === 0 || (passed === 0 && failed === 0 && cancelled === 0)) {
    process.exitCode = 1;
    return;
  }
  if (failed > 0 || cancelled > 0) {
    process.exitCode = 2;
    return;
  }
  process.exitCode = 0;
}

main();
