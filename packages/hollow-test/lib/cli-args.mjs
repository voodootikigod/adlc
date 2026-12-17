// hollow-test/lib/cli-args.mjs
// CLI flag parsing, usage text, and --audit-rails mode for hollow-test.

import { parseArgs, pass, gateFail, opError, printJson } from '@adlc/core';
import { auditRailAdequacy } from './rail-audit.mjs';
import { parseShardSpec } from './shard.mjs';

export const USAGE_EXAMPLE = 'hollow-test --test-cmd "node --test test/*.test.mjs" [options]';

export function printUsage() {
  console.log(`
hollow-test — diff-scoped mutation gate (ADLC C4)

Usage:
  ${USAGE_EXAMPLE}
  hollow-test --audit-rails <file> [--audit-rails <file>...] [--json]

Options:
  --test-cmd <cmd>      (required for mutation) Shell command to run the test suite
  --base <ref>          Git base ref for diff (default: merge-base with
                        main/master; fails closed if none can be resolved)
  --max <n>             Max mutants across all files (default: 20)
  --timeout-ms <n>      Test command timeout in ms (default: 120000)
  --target <file>       Mutate this file directly, independent of the diff
                        (repeatable; bypasses the test/spec path exclusion).
                        Use for characterization/rails-authoring tickets
                        where the behavior file isn't in the diff. Must
                        resolve inside the repository root; paths that
                        escape it (e.g. via ../../) are refused.
  --rails <ticket-file> Path to a ticket JSON file; its declared "rails"
                        globs are expanded against tracked files and added
                        as mutation targets (repeatable).
  --audit-rails <file>  Audit test rail file(s) for missing assertions,
                        tautological-only assertions, and unbacked internal
                        relative module mocks without running --test-cmd
                        (repeatable).
  --polyglot            Enable Python (.py), Go (.go), and Rust (.rs) mutation
                        and isolated temp-file toolchain syntax checks.
  --structural          Enable structural call-site option-drop fallback mutants.
  --exclude-glob <glob> Exclude matching paths from diff-derived mutation
                        (repeatable; dist/**, build/**, *.bundle.mjs, and
                        *.min.js are excluded by default).
  --shard <i/n>         Mutate deterministic shard i of n (1-based) over
                        diff-derived files.
  --json                Machine-readable JSON output
  --help                Show this help

Source files: JavaScript (.js/.mjs/.cjs) and the TypeScript family
(.ts/.mts/.cts/.tsx/.jsx), not declaration files (plus .py/.go/.rs with --polyglot).

Exit codes:
  0  All mutants killed / rail audit passes (gate passes)
  1  Operational error (dirty tree, not a git repo, bad args, nothing to mutate,
     the in-flight record could not be written)
  2  One or more mutants survived (hollow coverage) or rail audit failed
`);
}

export function runAuditRailsMode(values, cwd = process.cwd()) {
  let report;
  try {
    report = auditRailAdequacy(values['audit-rails'], { root: cwd });
  } catch (err) {
    opError(err.message);
  }
  const hasMutationRun = Boolean(values['test-cmd']);
  if (!report.ok) {
    if (values.json) {
      printJson(report);
    } else {
      for (const v of report.violations) {
        console.log(`[${v.reason}] ${v.file}: ${v.detail}`);
      }
    }
    gateFail(`rail adequacy audit failed (${report.violations.length} violation(s))`);
  }
  if (!hasMutationRun) {
    if (values.json) {
      printJson(report);
    } else {
      console.log(`rail-audit: ${report.audited} rail file(s) passed adequacy audit`);
    }
    pass();
  } else if (!values.json) {
    console.log(`rail-audit: ${report.audited} rail file(s) passed adequacy audit`);
  }
}

export function parseHollowTestArgs(argv = process.argv.slice(2), cwd = process.cwd()) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'test-cmd':      { type: 'string' },
      base:            { type: 'string' },
      max:             { type: 'string', default: '20' },
      'timeout-ms':    { type: 'string', default: '120000' },
      target:          { type: 'string', multiple: true },
      rails:           { type: 'string', multiple: true },
      'audit-rails':   { type: 'string', multiple: true },
      polyglot:        { type: 'boolean', default: false },
      structural:      { type: 'boolean', default: false },
      'test-glob':     { type: 'string', multiple: true },
      'source-glob':   { type: 'string', multiple: true },
      'exclude-glob':  { type: 'string', multiple: true },
      generated:       { type: 'string', multiple: true },
      'skip-baseline': { type: 'boolean', default: false },
      'file-test-map': { type: 'string' },
      shard:           { type: 'string' },
      json:            { type: 'boolean', default: false },
      help:            { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    printUsage();
    process.exit(0);
  }

  if (values['audit-rails'] !== undefined) {
    runAuditRailsMode(values, cwd);
  }

  if (!values['test-cmd']) {
    printUsage();
    process.exit(1);
  }

  const polyglot = values.polyglot === true;
  if (polyglot && process.env.PYTHONDONTWRITEBYTECODE === undefined) {
    process.env.PYTHONDONTWRITEBYTECODE = '1';
  }

  let fileTestMap = null;
  if (values['file-test-map'] !== undefined) {
    try {
      const parsed = JSON.parse(values['file-test-map']);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        opError('--file-test-map must be a JSON object mapping repo-relative paths to test commands');
      }
      fileTestMap = parsed;
    } catch (err) {
      opError(`--file-test-map is not valid JSON: ${err.message}`);
    }
  }

  let shard = null;
  if (values.shard !== undefined) {
    try {
      shard = parseShardSpec(values.shard);
    } catch (err) {
      opError(err.message);
    }
  }

  const maxMutants = parseInt(values.max, 10);
  const timeoutMs = parseInt(values['timeout-ms'], 10);
  if (isNaN(maxMutants) || maxMutants < 1) opError('--max must be a positive integer');
  if (isNaN(timeoutMs) || timeoutMs < 1) opError('--timeout-ms must be a positive integer');

  return {
    testCmd: values['test-cmd'],
    baseArg: values.base,
    maxMutants,
    timeoutMs,
    targets: values.target ?? [],
    rails: values.rails ?? [],
    polyglot,
    includeStructural: values.structural === true,
    testGlobs: values['test-glob'] ?? [],
    sourceGlobs: values['source-glob'] ?? [],
    excludeGlobs: values['exclude-glob'] ?? [],
    generatedFiles: new Set(values.generated ?? []),
    skipBaseline: values['skip-baseline'] === true,
    fileTestMap,
    shard,
    useJson: values.json === true,
    cwd,
  };
}
