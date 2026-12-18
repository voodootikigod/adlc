// hollow-test/lib/gate-plan.mjs
// Pure diff classification and mutant budget planning for the mutation gate.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isMutableSource } from './targets.mjs';
import {
  ROOT,
  resolveConfiguredTestTarget,
  testTargetFor,
  collectTestGlobs,
  findSiblingScriptTests,
} from './gate-targets.mjs';

export {
  ROOT,
  resolveConfiguredTestTarget,
  testTargetFor,
  collectTestGlobs,
  findSiblingScriptTests,
};

// Source classification lives in ONE place — packages/hollow-test/lib/targets.mjs
// — and is imported, not re-stated.
export const SOURCE_GLOBS = ['**/hollow-test.mjs', '**/spec-lint.mjs'];

export function hollowTestWouldMutate(file) {
  return isMutableSource(file, { sourceGlobs: SOURCE_GLOBS });
}

/**
 * From a raw `git diff --name-only` set, keep only paths still present on disk
 * under `root`.
 *
 * @param {string[]} changed  repo-relative paths from the diff
 * @param {string} [root]  repo root
 * @returns {string[]} the subset that still exists on disk
 */
export function mutableChangedFiles(changed, root = ROOT) {
  return changed.filter((f) => existsSync(join(root, f)));
}

/**
 * Pure classification: given the set of changed files, decide the test
 * command and mutant budget. No I/O beyond testTargetFor's existsSync checks.
 *
 * @param {string[]} changed  repo-relative changed file paths
 * @param {number} requestedMax
 * @param {string} [root]
 * @returns {
 *   | { kind: 'nothing', skipped: string[] }
 *   | { kind: 'fast', testCmd: string, max: number, files: string[], skipped: string[] }
 *   | { kind: 'slow', testCmd: string, max: number, uncovered: string[], skipped: string[] }
 * }
 */
export function classify(changed, requestedMax, root = ROOT) {
  const eligible = changed.filter(hollowTestWouldMutate);
  const skipped = changed.filter((f) => !hollowTestWouldMutate(f));
  if (eligible.length === 0) return { kind: 'nothing', skipped };

  const covered = [];
  const uncovered = [];
  for (const file of eligible) {
    const target = testTargetFor(file, root);
    if (target) covered.push([file, target]);
    else uncovered.push(file);
  }

  if (uncovered.length === 0) {
    const targets = [...new Set(covered.map(([, t]) => t))].sort();
    return {
      kind: 'fast',
      testCmd: targets.map((t) => `node --test ${t}`).join(' && '),
      max: requestedMax,
      files: eligible,
      skipped,
    };
  }

  return {
    kind: 'slow',
    testCmd: 'node scripts/run-tests.mjs',
    max: Math.min(requestedMax, 3),
    uncovered,
    skipped,
  };
}

/** Build a per-file `{ [file]: 'node --test <target>' }` map for fast-path mutation runs. */
export function fileTestCmdsFor(files, root = ROOT) {
  const out = {};
  for (const file of files) {
    const target = testTargetFor(file, root);
    if (target) out[file] = `node --test ${target}`;
  }
  return out;
}

/** Assemble the CLI arguments passed to `hollow-test.mjs` for a classified diff. */
export function hollowTestArgsFor(decision, { base, budget, root = ROOT, extraArgs = [] }) {
  const bin = join(root, 'packages', 'hollow-test', 'bin', 'hollow-test.mjs');
  const fastExtraArgs = decision.kind === 'fast'
    ? [
      '--skip-baseline',
      '--file-test-map', JSON.stringify(fileTestCmdsFor(decision.files, root)),
    ]
    : [];
  return [
    bin,
    '--base', base,
    '--test-cmd', decision.testCmd,
    '--max', String(budget.draw),
    '--timeout-ms', String(decision.kind === 'fast' ? FAST_RUN_TIMEOUT_MS : SLOW_RUN_TIMEOUT_MS),
    ...fastExtraArgs,
    ...extraArgs,
  ];
}

export const MUTANTS_PER_CHANGED_FILE = 2;

/** The ONE spawnSync window hollow-test gets: its baseline run plus every mutant run must fit. */
export const HOLLOW_WINDOW_MS = 45 * 60_000;
/** Per-run timeout hollow-test is handed on the fast path (the slow path keeps its own 10 minutes). */
export const FAST_RUN_TIMEOUT_MS = 180_000;
export const SLOW_RUN_TIMEOUT_MS = 600_000;

/** How many &&-joined fast targets a command runs (at least one). */
function fastTargetCount(testCmd) {
  return typeof testCmd === 'string' ? testCmd.split(' && ').length : 1;
}

/**
 * Measure a fast-path `testCmd` by running each `&&`-joined target individually
 * so every target gets the full per-run timeout (`FAST_RUN_TIMEOUT_MS`).
 *
 * @param {string} testCmd
 * @param {(targetCmd: string) => { ok: boolean, runMs: number, output: string, reason?: string }} runOne
 * @returns {{ ok: boolean, runMs: number, maxTargetMs: number, output: string, reason?: string }}
 */
export function measureTargets(testCmd, runOne) {
  const targets = typeof testCmd === 'string' ? testCmd.split(' && ') : [testCmd];
  let maxTargetMs = 0;
  let output = '';
  for (const target of targets) {
    const r = runOne(target);
    if (r.runMs > maxTargetMs) maxTargetMs = r.runMs;
    if (r.output) output += r.output;
    if (!r.ok) {
      return { ok: false, runMs: maxTargetMs * targets.length, maxTargetMs, output, reason: r.reason };
    }
  }
  return { ok: true, runMs: maxTargetMs * targets.length, maxTargetMs, output };
}

/**
 * Size the hollow-test draw.
 *
 * @returns {{ ok: boolean, draw: number, want: number, fits: number|null, capped: boolean, reason?: string }}
 */
export function mutantBudget(decision, { runMs = null, windowMs = HOLLOW_WINDOW_MS, perRunTimeoutMs = FAST_RUN_TIMEOUT_MS } = {}) {
  const files = decision.files ?? [];
  if (decision.kind === 'slow') return { ok: true, draw: decision.max, want: decision.max, fits: null, capped: false };
  const want = Math.max(decision.max, files.length * MUTANTS_PER_CHANGED_FILE);
  if (runMs == null) return { ok: true, draw: want, want, fits: null, capped: false };
  const trialMs = Math.ceil(runMs / fastTargetCount(decision.testCmd));
  if (trialMs > perRunTimeoutMs) {
    return { ok: false, draw: 0, want, fits: 0, capped: true, reason: `one run of the fast target command takes ${runMs} ms, past the ${perRunTimeoutMs} ms per-run timeout hollow-test is handed — every run would time out` };
  }
  const fits = Math.max(0, Math.floor(windowMs / trialMs) - 1);
  if (fits < decision.max) {
    return { ok: false, draw: 0, want, fits, capped: true, reason: `one run of the fast target command takes ${runMs} ms; ${fits} draw(s) fit the ${windowMs} ms window after the baseline, fewer than the requested floor of ${decision.max}` };
  }
  const draw = Math.min(want, fits);
  return { ok: true, draw, want, fits, capped: draw < want };
}

/**
 * What an author should do about a surviving mutant.
 * Exported so tests can assert the claim, not the prose.
 */
export const SURVIVOR_GUIDANCE = Object.freeze([
  'There is no SUPPORTED way to suppress this gate for one line — no annotation, pragma, or',
  'comment marker is honoured, and do not add a test that merely asserts the source text says',
  'what it says (that is a hollow test bolted on to placate the hollow-test gate). If the mutant',
  'is genuinely EQUIVALENT — no test could ever observe the difference, e.g. one extra millisecond',
  'on a subprocess timeout — then generating it is a mutation-OPERATOR bug: fix the operator so it',
  'is never produced, and say why at its definition; the off-by-one tuning-constant mask in',
  '@adlc/core is the worked example.',
]);
