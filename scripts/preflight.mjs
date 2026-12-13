#!/usr/bin/env node
// preflight — run every gate that BLOCKS a pull request, locally, in one command.
//
// WHY THIS EXISTS. CONTRIBUTING told contributors to run `npm test` before
// pushing, but CI blocks a PR on three independent required gates: the test
// suite, the rail-freeze trust-root check, and the diff-scoped mutation gate.
// Two of the three were documented nowhere and had no local entry point, so
// doing exactly what CONTRIBUTING said still left you surprised by CI.
//
// WHAT IT DEFENDS — the near-miss that motivated it. `adlc rails-guard` and
// `scripts/rails-guard-ci.mjs` sound interchangeable and are not: the CI script
// additionally forbids any change to an EXISTING ticket's contract in
// .adlc/tickets.json (the rail trust root). A PR authored against a stale view
// of the ticket store reused an id another branch had already claimed, silently
// rewriting that ticket's contract. The friendlier `adlc rails-guard` reported
// "all checks passed" the whole time, because it answers a different and weaker
// question. The weaker check was the more discoverable one — so the fix is to
// make the STRONGER set the thing you actually run.
//
// Gates run in CI's order, cheapest first, and the run STOPS at the first
// failure: a red suite makes the later gates' output noise.
//
// Live-canary jobs (codex/opencode) are deliberately excluded — they need
// network and provider credentials, so they cannot be a local precondition.
// Everything here is hermetic.

import { spawnSync, execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkGlobal as checkToolkitFloor } from './toolkit-floor-check.mjs';

/** Base branch name (not a ref) — `--base <name>`, default `main`. */
export function parseBase(argv) {
  const i = argv.indexOf('--base');
  return i !== -1 && argv[i + 1] ? argv[i + 1] : 'main';
}

/**
 * The gates that block a PR, in the order CI runs them.
 *
 * Each argv MIRRORS ci.yml exactly. That is load-bearing, and getting it subtly
 * wrong is the very failure this script exists to prevent: mutation-gate reads
 * its base as the first NON-FLAG positional (`args.find(a => !a.startsWith('--'))`,
 * defaulting to `origin/main`), so passing `--base main` would silently hand it
 * the bare branch name and diff against a different ref than CI does.
 */
export function buildGates(base) {
  return [
    {
      name: 'tests',
      why: 'the full workspace suite',
      argv: ['node', ['scripts/run-tests.mjs']],
    },
    {
      name: 'rail-freeze',
      why: 'no frozen rail edited, and no EXISTING ticket contract changed',
      argv: ['node', ['scripts/rails-guard-ci.mjs', `origin/${base}`]],
    },
    {
      name: 'mutation-gate',
      why: 'changed code has tests that notice it being broken',
      argv: ['node', ['scripts/mutation-gate.mjs', `origin/${base}`, '--max', '12']],
    },
    {
      name: 'findings-ledger',
      why: 'the committed findings ledger carries no secret or raw dump (git-boundary backstop, ADR 0014)',
      argv: ['node', ['scripts/scan-findings-ledger.mjs']],
    },
    {
      name: 'findings-append-only',
      why: 'the durable findings ledger is only extended, never deleted/truncated/rewritten (ADR 0014)',
      argv: ['node', ['scripts/guard-findings-ledger-append-only.mjs', `origin/${base}`]],
    },
    {
      name: 'reviewer-directed-comments',
      why: 'no added comment instructs a future reviewer how to classify a finding (round-reference + classification phrase)',
      argv: ['node', ['scripts/check-reviewer-directed-comments.mjs', `origin/${base}`]],
    },
  ];
}

/**
 * Committed P7 compounding lesson guards (.adlc/lessons/check-*.mjs).
 * Kept separate from buildGates(base) so CI gate-order introspection stays
 * pinned to the 6 required CI gates while local preflight enforces both.
 */
export function buildLessonGates() {
  return [
    {
      name: 'lesson-checks',
      why: 'committed P7 lesson checks (.adlc/lessons/check-*.mjs) pass',
      argv: ['node', ['scripts/run-lesson-checks.mjs']],
    },
  ];
}

const BASE = parseBase(process.argv);
const GATES = buildGates(BASE);

/**
 * The rail-freeze, mutation, and findings-append-only gates all diff against
 * `origin/<base>`. A stale or missing remote ref makes them compare against the
 * wrong tree and quietly pass — the exact "green locally, red in CI" gap this
 * script exists to close.
 */
export function refreshBase(base = BASE, run = defaultFetch) {
  const raw = String(base ?? '');
  const branch = raw.startsWith('origin/') ? raw.slice('origin/'.length) : raw;
  if (!branch || branch.startsWith('-')) {
    console.error(`preflight: invalid base ref ${JSON.stringify(base)} — refusing to fetch.`);
    return false;
  }
  try {
    run(base);
    return true;
  } catch (e) {
    console.error(`preflight: could not fetch origin/${base} — gates would compare against a stale base.`);
    console.error(`  ${String(e.stderr ?? e.message).trim()}`);
    return false;
  }
}

function defaultFetch(base) {
  execFileSync('git', ['fetch', '--no-tags', 'origin', `${base}:refs/remotes/origin/${base}`], { stdio: 'pipe' });
}

export function isDirectEntry(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return metaUrl === pathToFileURL(argv1).href;
  }
}

/**
 * Execute an ordered gate list, failing closed on spawn error, signal kill
 * (`r.status === null` -> exit 1, never 0), or non-zero exit status.
 */
export function runGateList(gates, { spawn = spawnSync, log = console.log, error = console.error } = {}) {
  for (const [i, gate] of gates.entries()) {
    log(`── [${i + 1}/${gates.length}] ${gate.name} — ${gate.why}`);
    const [cmd, args] = gate.argv;
    const bin = cmd === 'node' ? process.execPath : cmd;
    const r = spawn(bin, args, { stdio: 'inherit' });

    if (r.error) {
      error(`\npreflight: FAILED to run ${gate.name}: ${r.error.message}`);
      return 1;
    }
    if (r.signal || r.status !== 0) {
      const exitCode = r.status || 1;
      const detail = r.signal ? `signal ${r.signal}` : `exit ${r.status}`;
      error(`\n✖ preflight: ${gate.name} FAILED (${detail}) — this gate blocks the PR.`);
      if (gate.name === 'rail-freeze') {
        error('  Note: this is STRICTER than `adlc rails-guard`. As well as frozen-rail');
        error('  edits it rejects any change to an existing ticket in .adlc/tickets.json.');
        error('  A ticket id claimed by another branch is the usual cause — re-read the');
        error('  store after fetching and pick a genuinely free id.');
      }
      return exitCode;
    }
    log(`✔ ${gate.name}\n`);
  }
  return 0;
}

// Importable for tests; only the direct invocation runs the gates.
if (isDirectEntry()) {
  main();
}

function main() {
  const allGates = [...GATES, ...buildLessonGates()];
  console.log(`preflight: running the ${allGates.length} gates that block a PR (base: origin/${BASE})\n`);

  // Precondition, not a gate: with the repo in segmented-manifest (forest) mode,
  // a stale GLOBAL adlc CLI predates the forest contract — the oldest write
  // evidence to the frozen manifest root and only discover it at PR time. Fail
  // here, before any gate runs, with the floor from scripts/toolkit-floor.json.
  // A missing global adlc passes — in-tree code is what the gates below run.
  const floor = checkToolkitFloor(process.cwd());
  if (!floor.ok) {
    console.error(floor.message);
    process.exit(1);
  }

  if (!refreshBase()) process.exit(1);

  const started = Date.now();
  const code = runGateList(allGates);
  if (code !== 0) process.exit(code);

  console.log(`✔ preflight: all ${allGates.length} PR-blocking gates passed in ${Math.round((Date.now() - started) / 1000)}s`);
}
