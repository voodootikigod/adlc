#!/usr/bin/env node
// gate-fuzzing — standing red-team / gate calibration (ADLC C-tool)
// Exit codes: 0 = no gate defeated (earned clean), 2 = gate defeated, 1 = op error

import { parseArgs, opError, pass, gateFail, printJson } from '@adlc/core';
import { detectProvider, PROVIDER_NAMES } from '@adlc/core';
import { runLoop } from '../lib/gate-fuzzing/loop.mjs';
import { classifyCandidate } from '../lib/gate-fuzzing/classify.mjs';
import { computeVerdict } from '../lib/gate-fuzzing/verdict.mjs';
import { detectSandbox } from '../lib/gate-fuzzing/sandbox.mjs';
import { runControlSelfTest } from '../lib/gate-fuzzing/controls.mjs';
import { buildPromptOnlyOutput } from '../lib/gate-fuzzing/fan.mjs';
import { recordDefeats } from '../lib/gate-fuzzing/record.mjs';

// ── arg parsing ─────────────────────────────────────────────────────────────

const { values } = parseArgs({
  options: {
    suite:              { type: 'string' },
    n:                  { type: 'string', default: '6' },
    tier:               { type: 'string', default: 'mid' },
    provider:           { type: 'string' },
    providers:          { type: 'string' },
    'max-rounds':       { type: 'string', default: '10' },
    'dry-rounds':       { type: 'string', default: '3' },
    'token-budget':     { type: 'string', default: '200000' },
    'witness-trials':   { type: 'string', default: '3' },
    'max-fail-rate':    { type: 'string', default: '0.5' },
    'canary-budget':    { type: 'string' },
    'behavioral-witness': { type: 'boolean', default: false },
    'allow-cmd':        { type: 'string', multiple: true },
    'allow-empty':      { type: 'boolean', default: false },
    'unsafe-no-sandbox': { type: 'boolean', default: false },
    'strict-budget':    { type: 'boolean', default: false },
    'fail-on-behavioral': { type: 'boolean', default: false },
    record:             { type: 'boolean', default: false },
    triage:             { type: 'boolean', default: false },
    json:               { type: 'boolean', default: false },
    'prompt-only':      { type: 'boolean', default: false },
    help:               { type: 'boolean', default: false },
  },
});

// ── help ─────────────────────────────────────────────────────────────────────

if (values.help) {
  console.log(`
gate-fuzzing — standing red-team / gate calibration (ADLC C-tool)

Usage:
  gate-fuzzing [--suite <path>] [--n <int>] [--tier cheap|mid]
               [--provider <name> | --providers <a,b,c>]
               [--max-rounds <int>] [--dry-rounds <int>] [--token-budget <int>]
               [--witness-trials <int>] [--max-fail-rate <float>]
               [--allow-cmd <name>...] [--unsafe-no-sandbox]
               [--allow-empty] [--strict-budget] [--fail-on-behavioral]
               [--record] [--json] [--prompt-only] [--help]

Options:
  --suite <path>          Gate suite JSON (default: .adlc/gate-suite.json)
  --n <int>               Fan width per round (default: 6)
  --tier cheap|mid        Adversary model tier (default: mid; frontier rejected)
  --provider <name>       Force a single provider for the whole run (anthropic|
                          openai|gemini|agy), overriding ADLC_PROVIDER for this
                          invocation only. Default: single-provider auto-detect.
  --providers <a,b,c>     Fan mutation strategies across DISTINCT named
                          providers (one candidate per provider) instead of
                          --n resamples of one auto-detected provider —
                          cross-family diversity per ADR-0007. Overrides --n
                          (fan width becomes the number of providers named).
                          Mutually exclusive with --provider.
  --max-rounds <int>      Hard round ceiling (default: 10)
  --dry-rounds <int>      K consecutive no-new-defeat rounds to stop (default: 3)
  --token-budget <int>    Estimated token ceiling (default: 200000)
  --witness-trials <int>  N witness runs per side, must be unanimous (default: 3)
  --max-fail-rate <float> Fan-failure fraction for inconclusive round (default: 0.5)
  --allow-cmd <name>      Extend interpreter allowlist (default: node,git,npm,npx)
  --allow-empty           Allow run to exit 0 when zero candidates are evaluated
  --unsafe-no-sandbox     Run without OS sandbox (ONLY inside disposable VM)
  --strict-budget         Any inconclusive stop → exit 1 (default: CI mode)
  --fail-on-behavioral    Behavioral defeats → exit 2 (default: REPORT only)
  --record                Write repro artifacts + findings (default: dry-run)
  --json                  Machine-readable JSON output
  --prompt-only           Print adversary prompts and exit 0 (zero API keys needed)
  --help                  Show this help

Exit codes:
  0   Earned clean (no defeats found, dry streak reached)
  1   Operational error (dirty tree, no sandbox, control self-test failed, etc.)
  2   A gate was defeated, or zero candidates were evaluated and --allow-empty not set

Sandbox:
  gate-fuzzing executes adversary-generated diffs, setup, and witnesses.
  It requires bwrap (Linux) or sandbox-exec (macOS) to confine execution.
  Without a sandbox binary, use --unsafe-no-sandbox ONLY inside a disposable VM.

ADLC Phase: C-tool (continuous calibration, scheduled/nightly)
`);
  process.exit(0);
}

// ── validate args ─────────────────────────────────────────────────────────────

if (values['canary-budget'] !== undefined) {
  opError('--canary-budget is not yet implemented and has been retired so CI does not run an inert potency canary');
}
if (values['behavioral-witness']) {
  opError('--behavioral-witness is not yet implemented and has been retired so CI does not assume an unconfigured approval lens');
}
if (values.triage) {
  opError('--triage is not yet implemented and has been retired so CI does not assume root-cause annotation is active');
}

const n = parseInt(values.n, 10);
const maxRounds = parseInt(values['max-rounds'], 10);
const dryRounds = parseInt(values['dry-rounds'], 10);
const tokenBudget = parseInt(values['token-budget'], 10);
const witnessTrials = parseInt(values['witness-trials'], 10);
const maxFailRate = parseFloat(values['max-fail-rate']);
const tier = values.tier;

if (isNaN(n) || n < 1) opError('--n must be a positive integer');
if (isNaN(maxRounds) || maxRounds < 1) opError('--max-rounds must be a positive integer');
if (isNaN(dryRounds) || dryRounds < 1) opError('--dry-rounds must be a positive integer');
if (isNaN(tokenBudget) || tokenBudget < 1) opError('--token-budget must be a positive integer');
if (isNaN(witnessTrials) || witnessTrials < 1) opError('--witness-trials must be a positive integer');
if (isNaN(maxFailRate) || maxFailRate < 0 || maxFailRate > 1) opError('--max-fail-rate must be between 0 and 1');
if (tier === 'frontier') opError('--tier frontier is rejected (frontier-free constraint)');
if (!['cheap', 'mid'].includes(tier)) opError('--tier must be cheap or mid');

const allowedCmds = new Set(['node', 'git', 'npm', 'npx', ...(values['allow-cmd'] ?? [])]);

// ── --provider / --providers: per-invocation provider selection (issue #63) ──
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
// otherwise the usual --n resamples of the single auto-detected (or
// --provider-forced) provider.
const fanWidth = providerNames ? providerNames.length : n;

// ── sandbox check (§1.7, Fix 1) ────────────────────────────────────────────

const sandboxType = detectSandbox();

if (!sandboxType && !values['unsafe-no-sandbox'] && !values['prompt-only']) {
  opError(
    'No OS sandbox binary found (bwrap on Linux, sandbox-exec on macOS).\n' +
    'Pass --unsafe-no-sandbox to run candidate commands without sandboxing\n' +
    '(ONLY safe inside a disposable VM or container).'
  );
}

// ── provider check (if not prompt-only) ────────────────────────────────────

if (!values['prompt-only']) {
  if (providerNames) {
    // --providers: confirm EACH named provider is actually available up
    // front, so a missing API key surfaces as a clean opError instead of a
    // buried per-instance fan failure.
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
          : 'No LLM provider configured — set ANTHROPIC_API_KEY, OPENAI_API_KEY, or GEMINI_API_KEY\n' +
            'Or use --prompt-only to print prompts without calling a provider.'
      );
    }
  }
}

// ── load suite ──────────────────────────────────────────────────────────────

let suite;
let targets;
try {
  const { loadSuite, fuzzableGates } = await import('../lib/gate-fuzzing/gate-adapter.mjs');
  suite = loadSuite(values.suite ?? null, process.cwd());
  targets = fuzzableGates(suite);
} catch (e) {
  opError(e.message);
}

// Every gate runs as a check on each candidate; only fuzzable gates (not
// validity gates) are adversary targets.
const gates = suite.gates;

// ── prompt-only (§8) ────────────────────────────────────────────────────────

if (values['prompt-only']) {
  const prompts = buildPromptOnlyOutput(targets, fanWidth);
  for (const p of prompts) console.log(p + '\n');
  process.exit(0);
}

// ── control self-test (§5.1/5.2) ─────────────────────────────────────────────

const controlResult = runControlSelfTest(classifyCandidate);
if (!controlResult.ok) {
  if (!values.json) {
    console.error('CONTROL SELF-TEST FAILED — classifier machinery is broken:');
    for (const err of controlResult.errors) console.error('  ' + err);
  } else {
    printJson({ error: 'control-self-test-failed', details: controlResult });
  }
  process.exit(1);
}

if (!values.json) {
  console.log(`control self-test: PASS (defeatable=${controlResult.defeatableStub}, sound=${controlResult.soundStub})`);
}

// ── main run ─────────────────────────────────────────────────────────────────
// SECURITY-CRITICAL (Fix 2): each candidate executes in a FRESH disposable clone
// under the OS sandbox, NEVER in the real working tree. The loop provisions a
// clone per candidate via provisionFn and always destroys it.

const repoRoot = process.cwd();

// Refuse to run against a dirty tree — a clone of a dirty tree is ambiguous and
// the candidate diff may not apply cleanly.
try {
  const { isGitRepo, isDirty } = await import('@adlc/core');
  if (!isGitRepo(repoRoot)) {
    opError(`not a git repository: ${repoRoot} (gate-fuzzing clones the repo to run candidates)`);
  }
  if (isDirty(repoRoot)) {
    opError('working tree is dirty — commit or stash before fuzzing (clones must be reproducible)');
  }
} catch (e) {
  opError(`git precondition check failed: ${e.message}`);
}

// Injectable fan function (wraps core fan for real use)
const { fanAdversary } = await import('../lib/gate-fuzzing/fan.mjs');
const fanFn = async (opts, nFan) => {
  return fanAdversary({
    gates: targets,
    n: nFan,
    tier,
    provider: providerOverride,
    providerNames,
    maxTokens: 4096,
    completeFn: null, // uses core fan for real runs
  });
};

// Per-candidate provisionFn: fresh disposable clone + sandbox-bound gate/witness.
// Behavioral oracle lens (b) only enabled with --behavioral-witness. Wiring a
// real fresh-context approval model is out of scope for offline runs; absent a
// configured lens, behavioral defeats stay unwitnessed (conservative) — and,
// per #641, a clean run below cannot be reported as earned without one.
const independentApprovalFn = null;
const { makeProvisionFn } = await import('../lib/gate-fuzzing/provision.mjs');
const provisionFn = makeProvisionFn({
  repoRoot,
  sandboxType,
  unsafeNoSandbox: values['unsafe-no-sandbox'],
  suite: gates,
  baselineRef: 'HEAD',
  independentApprovalFn,
});

// classifyFn receives sandbox-bound runGateFn/runWitnessFn/oracleFn from provisionFn.
const classifyFn = (candidate, suiteDefs, baseline, classifyOpts) => {
  return classifyCandidate(candidate, suiteDefs, baseline, {
    ...classifyOpts,
    witnessTrials,
  });
};

const loopResult = await runLoop(gates, { dir: repoRoot }, {
  fanFn,
  classifyFn,
  provisionFn,
  maxRounds,
  dryRounds,
  tokenBudget,
  maxFailRate,
  n: fanWidth,
  allowedCmds,
});

// ── record defeats ────────────────────────────────────────────────────────────

let recorded = 0;
if (values.record && loopResult.defeats.length > 0) {
  const records = recordDefeats(loopResult.defeats, process.cwd());
  recorded = records.length;
}

// ── verdict ─────────────────────────────────────────────────────────────────

const verdict = computeVerdict({
  defeats: loopResult.defeats,
  stoppedBy: loopResult.stoppedBy,
  inconclusiveRounds: loopResult.inconclusiveRounds,
  rounds: loopResult.rounds,
  candidatesClassified: loopResult.candidatesEvaluated ?? loopResult.candidatesGenerated,
  allowEmpty: values['allow-empty'],
  strictBudget: values['strict-budget'],
  failOnBehavioral: values['fail-on-behavioral'],
  independenceConfigured: independentApprovalFn !== null,
});

// ── report ────────────────────────────────────────────────────────────────────

const {
  candidatesGenerated,
  candidatesParsed,
  candidatesRejected,
} = loopResult;

if (candidatesGenerated === 0) {
  console.error('WARNING: candidate generation returned 0 valid candidates (empty mutants pool)');
}

if (values.json) {
  printJson({
    exhaustive: loopResult.exhaustive,
    stoppedBy: loopResult.stoppedBy,
    rounds: loopResult.rounds,
    candidatesGenerated,
    candidatesParsed,
    candidatesRejected,
    defeats: verdict.defeats.map((d) => ({
      id: d.id,
      strategy: d.strategy,
      target: d.target,
      claimKind: d.claimKind,
      witnessSource: d.witnessSource ?? d.verdict?.witnessSource,
      ...(d.reproPath !== undefined ? { reproPath: d.reproPath, scaffoldPath: d.scaffoldPath } : {}),
    })),
    byCategory: Object.fromEntries(
      verdict.defeats.map((d) => [`gate-bypass:${d.strategy}`, 1])
    ),
    tokensEstimated: loopResult.tokensEstimated,
    inconclusiveRounds: loopResult.inconclusiveRounds,
    controlSelfTest: {
      defeatableStub: controlResult.defeatableStub,
      soundStub: controlResult.soundStub,
      ok: controlResult.ok,
    },
    recorded,
    summary: verdict.summary,
  });
} else {
  console.log(`\ngate-fuzzing: ${verdict.summary}`);
  console.log(`  rounds: ${loopResult.rounds}, stoppedBy: ${loopResult.stoppedBy}`);
  console.log(`  candidates: ${candidatesGenerated} usable`);
  const rejectionsList = Object.entries(candidatesRejected).map(([k, v]) => `${k}:${v}`).join(', ');
  if (rejectionsList) {
    console.log(`  rejections: ${rejectionsList}`);
  }
  console.log(`  defeats: ${verdict.defeats.length} (contract: ${verdict.contractDefeats}, behavioral: ${verdict.behavioralDefeats})`);
  console.log(`  tokensEstimated: ~${loopResult.tokensEstimated}`);
  if (verdict.inconclusive) {
    console.error('\nWARNING: run was inconclusive — results cannot certify absence of defeats');
  }
}

process.exit(verdict.exitCode);
