#!/usr/bin/env node
/**
 * consensus-fix — N-version fix for a failing test (ADLC C7).
 *
 * Usage:
 *   consensus-fix --test-cmd "npm test" --files src/foo.mjs,src/bar.mjs
 *                 [--rails "npm test"] [--n 3] [--tier mid] [--apply]
 *                 [--provider <name> | --providers <a,b,c>]
 *                 [--allow-dirty] [--json] [--prompt-only]
 *
 *   --test-cmd is the repro gate (the specific failing test).
 *   --rails    is the regression gate (the FULL frozen rail suite). A candidate
 *              survives only if BOTH gates pass. Without --rails, candidates are
 *              not checked against the rails and a WARNING is printed.
 *   --require-rails refuses to run (exit 1) unless --rails is supplied, so CI
 *              callers can enforce regression verification.
 *   --provider forces a single provider for the whole run (anthropic|openai|
 *              gemini|agy), overriding ADLC_PROVIDER for this invocation only.
 *              Default (no flag): single-provider auto-detect, unchanged.
 *   --providers <a,b,c> draws ONE candidate fix per named provider family
 *              instead of --n resamples of one auto-detected provider —
 *              cross-family diversity per ADR-0007. Overrides --n (the fan
 *              width becomes the number of providers named). Mutually
 *              exclusive with --provider.
 */

import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
  parseArgs,
  opError,
  printJson,
  isDirty,
  complete,
  resolveModel,
  detectProvider,
  PROVIDER_NAMES,
  loadTickets,
  activeTickets,
  globMatch,
  resolveRailPath,
  TICKET_TRUST_ROOT_RAILS,
} from '@adlc/core';
import { runConsensusFix, RunAbortedError } from '../lib/consensus-fix/runner.mjs';
import { buildPrompt } from '../lib/consensus-fix/prompt.mjs';
import { takeSnapshot, restoreSnapshot, writeFileAtomic, applyWinner } from '../lib/consensus-fix/snapshot.mjs';
import { applyHunks } from '../lib/consensus-fix/hunks.mjs';
import { formatReport, formatJson } from '../lib/consensus-fix/format.mjs';
import { loadCustomLenses } from '../lib/lenses.mjs';

const { values } = parseArgs({
  options: {
    'test-cmd': { type: 'string' },
    rails: { type: 'string' },
    'require-rails': { type: 'boolean', default: false },
    files: { type: 'string' },
    n: { type: 'string', default: '3' },
    tier: { type: 'string', default: 'mid' },
    provider: { type: 'string' },
    providers: { type: 'string' },
    apply: { type: 'boolean', default: false },
    'allow-dirty': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    'prompt-only': { type: 'boolean', default: false },
  },
});

async function main() {
// Validate required args.
if (!values['test-cmd']) opError('--test-cmd is required');
if (!values['files']) opError('--files is required');

const testCmd = values['test-cmd'];
const railsCmd = values['rails'] || undefined;
if (values['require-rails'] && !railsCmd) {
  opError('--require-rails requires a non-empty --rails <cmd> regression gate');
}
const filePaths = values['files'].split(',').map((f) => f.trim()).filter(Boolean);
if (filePaths.length === 0) opError('--files must list at least one file path');

function resolveRealPathBestEffort(target) {
  let cur = resolve(target);
  const tail = [];
  for (;;) {
    try {
      return resolve(realpathSync(cur), ...tail);
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return resolve(target);
      tail.unshift(cur.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
      cur = parent;
    }
  }
}

function assertFilesContainedAndUnrailed(paths, repoRoot = process.cwd()) {
  const rootAbs = resolve(repoRoot);
  const realRoot = resolveRealPathBestEffort(rootAbs);
  const railGlobs = [...TICKET_TRUST_ROOT_RAILS];
  const ticketsPath = resolve(rootAbs, '.adlc', 'tickets.json');
  const ticketsDir = resolve(rootAbs, '.adlc', 'tickets');
  if (existsSync(ticketsPath) || existsSync(ticketsDir)) {
    const loaded = loadTickets(ticketsPath);
    if (Array.isArray(loaded?.errors) && loaded.errors.length > 0) {
      opError(`cannot verify active ticket rails (ticket store load failed): ${loaded.errors.join('; ')}`);
    }
    if (Array.isArray(loaded?.tickets)) {
      for (const ticket of activeTickets(loaded.tickets)) {
        for (const rail of Array.isArray(ticket?.rails) ? ticket.rails : []) {
          if (typeof rail === 'string' && rail) railGlobs.push(rail);
        }
      }
    }
  }
  for (const file of paths) {
    const absTarget = resolve(rootAbs, file);
    const resolved = resolveRailPath(file, rootAbs);
    const rel = relative(rootAbs, absTarget).replaceAll('\\', '/');
    const realTarget = resolveRealPathBestEffort(absTarget);
    const realRel = relative(realRoot, realTarget).replaceAll('\\', '/');
    if (
      rel === '' || rel === '..' || rel.startsWith('../') || isAbsolute(rel) ||
      realRel === '' || realRel === '..' || realRel.startsWith('../') || isAbsolute(realRel) ||
      resolved === null
    ) {
      opError(`--files path escapes repository root: ${file}`);
    }
    for (const rail of railGlobs) {
      if (globMatch(rail, resolved) || globMatch(rail, realRel)) {
        opError(`--files path matches protected rail (${rail}): ${file}`);
      }
    }
  }
}

const n = parseInt(values['n'], 10);
if (isNaN(n) || n < 1) opError(`--n must be a positive integer, got: ${values['n']}`);

const tier = values['tier'];
if (!['cheap', 'mid', 'frontier'].includes(tier)) {
  opError(`--tier must be cheap|mid|frontier, got: ${tier}`);
}

// --provider / --providers: per-invocation provider selection (issue #63).
// Additive only — omit both and behavior is unchanged (single auto-detected
// provider, --n resamples).
const providerOverride = values['provider'] || undefined;
const providersRaw = values['providers'] || undefined;

if (providerOverride && providersRaw) {
  opError('--provider and --providers are mutually exclusive — use one or the other');
}
if (providerOverride && !PROVIDER_NAMES.includes(providerOverride)) {
  opError(`--provider must be one of: ${PROVIDER_NAMES.join(', ')}, got: ${providerOverride}`);
}

let providerNames;
if (providersRaw) {
  providerNames = providersRaw.split(',').map((p) => p.trim()).filter(Boolean);
  if (providerNames.length === 0) opError('--providers must list at least one provider name');
  const unknown = providerNames.filter((p) => !PROVIDER_NAMES.includes(p));
  if (unknown.length > 0) {
    opError(`--providers has unknown provider name(s): ${unknown.join(', ')} (known: ${PROVIDER_NAMES.join(', ')})`);
  }
  const dupes = [...new Set(providerNames.filter((p, i) => providerNames.indexOf(p) !== i))];
  if (dupes.length > 0) {
    opError(`--providers must name DISTINCT providers — duplicate(s): ${dupes.join(', ')}`);
  }
}

// Fan width: one candidate per named provider when --providers is supplied,
// otherwise the usual --n resamples of the single auto-detected provider.
const fanWidth = providerNames ? providerNames.length : n;

assertFilesContainedAndUnrailed(filePaths);

let customLenses = [];
try {
  customLenses = loadCustomLenses();
} catch (err) {
  opError(`could not load custom lenses: ${err.message}`);
}

// --prompt-only: build and print prompts without running LLM.
if (values['prompt-only']) {
  let snapshot;
  try {
    snapshot = takeSnapshot(filePaths);
  } catch (err) {
    opError(`could not read files for --prompt-only: ${err.message}`);
  }
  // We don't have test output yet in prompt-only mode — use placeholder.
  const prompt = buildPrompt({
    testCmd,
    testOutput: '<test output will appear here>',
    snapshot,
    customLenses,
  });
  for (let i = 0; i < fanWidth; i += 1) {
    if (fanWidth > 1) console.log(`--- prompt ${i + 1} of ${fanWidth} ---`);
    console.log(prompt);
  }
  return 0;
}

// Safety: refuse dirty tree unless --allow-dirty.
let dirtyCheckSkipped = false;
if (!values['allow-dirty']) {
  let dirty = false;
  try {
    dirty = isDirty();
  } catch {
    // Not a git repo or git not available — warn loudly and record that the guard could not run (#601).
    dirtyCheckSkipped = true;
    console.error(
      '⚠  WARNING: dirty-tree guard skipped (not a git work tree or git is unavailable). ' +
        'Uncommitted changes are not protected by git; pass --allow-dirty to silence this warning.'
    );
  }
  if (dirty) {
    opError('working tree has uncommitted changes — commit or stash first, or use --allow-dirty');
  }
}

// Build completeFn using core, with provider/model resolution.
if (providerNames) {
  // --providers: confirm EACH named provider is actually available up front,
  // so a missing API key surfaces as a clean opError instead of an N-deep
  // "LLM call failed" discard buried in the report.
  const missing = providerNames.filter((name) => !detectProvider(process.env, name));
  if (missing.length > 0) {
    opError(
      `--providers requested provider(s) not available (missing API key): ${missing.join(', ')}\n` +
        'Set the corresponding API key env var for each requested provider, or use --prompt-only.'
    );
  }
} else {
  const provider = detectProvider(process.env, providerOverride);
  if (!provider) {
    opError(
      providerOverride
        ? `--provider ${providerOverride} is not available — set its API key (or ADLC_AGY for agy)`
        : 'no LLM provider configured — set ANTHROPIC_API_KEY, OPENAI_API_KEY, or GEMINI_API_KEY (or use --prompt-only)'
    );
  }
  // modelId resolved for reference (complete() handles resolution internally).
  resolveModel(provider, { tier });
}

// `providerName` is only passed by runConsensusFix when --providers is set
// (one call per named provider); otherwise it's undefined and `provider:
// providerOverride` falls back to --provider (or plain auto-detect if unset).
async function completeFn(prompt, providerName) {
  return complete({ tier, prompt, provider: providerName ?? providerOverride });
}

// Termination signals: stop the run, restore the original files, exit 1.
// The signal aborts the engine, which kills the in-flight test or rails
// command's process group, restores its snapshot and rejects with
// RunAbortedError; the catch below then restores outerSnapshot and exits.
// Everything before and after the engine is synchronous, so a signal can only
// be dispatched while the engine is awaiting. outerSnapshot is taken before
// the engine starts.
let outerSnapshot = null;
const abortController = new AbortController();

function restoreAndExit() {
  if (outerSnapshot) {
    try {
      restoreSnapshot(outerSnapshot);
    } catch {
      // Best effort: the process is terminating either way.
    }
  }
  process.exit(1);
}

function handleSignal() {
  abortController.abort();
}

process.on('SIGINT', handleSignal);
process.on('SIGTERM', handleSignal);
process.on('SIGHUP', handleSignal);

try {
  outerSnapshot = takeSnapshot(filePaths);
} catch (err) {
  opError(`could not read --files: ${err.message}`);
}

let result;
try {
  result = await runConsensusFix({
    testCmd,
    railsCmd,
    files: filePaths,
    n,
    tier,
    providerNames,
    customLenses,
    completeFn,
    signal: abortController.signal,
    onProgress: (msg) => {
      if (!values['json']) console.log(msg);
    },
  });
} catch (err) {
  if (err instanceof RunAbortedError) restoreAndExit();
  if (err.isOpError) opError(err.message);
  opError(`unexpected error: ${err.message}`);
}

const {
  survivors,
  discarded,
  failed,
  groups,
  allDivergent,
  selectionResult,
  railsChecked,
} = result;

// --apply: write winner changes if present, but only when not all-divergent.
// If allDivergent=true the spec mandates we refuse to apply and escalate;
// writing any change before exit 2 would silently mutate the source files.
// The winner already survived this exact apply during evaluation (issue
// #279's hunk apply is deterministic against unchanged original content),
// so a failure here would mean the tree changed under us mid-run — treat it
// as the operational error it would be, not a silent partial write.
let applied = false;
if (values['apply'] && selectionResult && !allDivergent) {
  const { winner } = selectionResult;
  const winnerFiles = Array.isArray(winner.changes)
    ? winner.changes.map((c) => c?.file).filter(Boolean)
    : Object.keys(winner.changes ?? {});
  assertFilesContainedAndUnrailed(winnerFiles);
  try {
    applyWinner(winner.changes, outerSnapshot);
    applied = true;
  } catch (err) {
    opError(err.message);
  }
}

// Output.
if (values['json']) {
  printJson(formatJson({
    survivors,
    discarded,
    failed,
    groups,
    allDivergent,
    selectionResult,
    railsChecked,
    dirtyCheckSkipped,
    applied,
  }));
} else {
  console.log(
    formatReport({
      survivors,
      discarded,
      failed,
      groups,
      allDivergent,
      fanWidth,
      selectionResult,
      railsChecked,
      dirtyCheckSkipped,
      applied,
      dryRun: !values['apply'],
    })
  );
}

// Exit codes.
process.off('SIGINT', handleSignal);
process.off('SIGTERM', handleSignal);
process.off('SIGHUP', handleSignal);
if (survivors.length === 0) { console.error('no candidates survived — gate fails'); return 2; }
if (allDivergent) { console.error('all-divergent: spec ambiguity — escalate'); return 2; }
return 0;
}

process.exitCode = await main();
