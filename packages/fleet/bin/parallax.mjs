#!/usr/bin/env node
// parallax — measured-ambiguity interrogation (ADLC D3)
// Thin CLI: parse args, call lib, record post-verdict evidence, exit.

import { readFileSync, existsSync, statSync } from 'node:fs';
import {
  parseArgs,
  pass,
  gateFail,
  opError,
  printJson,
  readStdin,
  promptOnly,
  loadTickets,
  reasonList,
} from '@adlc/core';
import {
  buildSpecReaderPrompt,
  buildEdgePrompt,
  buildRouteAnswerPrompt,
  buildRouteJudgePrompt,
  buildDivergencePrompt,
} from '../lib/parallax/prompts.mjs';
import { buildRepoFacts } from '../lib/parallax/repo-context.mjs';
import {
  renderReport,
  renderRouteConflict,
  renderQuestionsJson,
  renderRouteQuestionsJson,
} from '../lib/parallax/scoring.mjs';
import { runSpecMode, runEdgeMode, runRouteMode } from '../lib/parallax/modes.mjs';
import { parseProvidersFlag, expandProviderFanList } from '../lib/parallax/providers.mjs';
import { isFailingRecordedVerdict, recordLiveManifest } from '../lib/parallax/live-manifest.mjs';
import { getKey } from '@adlc/gate-manifest/lib/sign.mjs';

const USAGE = `parallax — measured-ambiguity interrogation (ADLC D3)

Usage:
  parallax --request "feature request text"
  parallax --file req.md
  echo "request" | parallax
  parallax --edge T1 T2 [--tickets path]
  parallax --route "question" [--context file ...]

Flags:
  --n <int>           fan width (default 3, minimum 2)
  --providers <a,b>   cross-family fan providers (comma-separated, >= 2 distinct vendor families)
  --allow-partial-fan accept a verdict computed from fewer readings than --n
                      requested (some fan calls failed). Off by default: a
                      narrowed sample biases the score toward a pass.
  --threshold <0-1>   ambiguity gate threshold (default 0.25)
  --tier cheap|mid|frontier  override LLM tier
  --json              machine-readable output
  --questions-json    emit open questions as structured JSON
                      ({questions: [{point, options}]}) for interrogation
                      consumers; live mode only, mutually exclusive with
                      --json and --prompt-only
  --prompt-only       print prompts and exit 0 (no API key needed)
  --record-verdict <file|->  with --prompt-only: read the operator's answer
                      from <file> (or stdin when '-') and record it into
                      .adlc/manifest.jsonl via gate-manifest.
                      Requires --ticket — an unbound record can satisfy any
                      ticket's P1 gate
  --ticket <id>       ticket this run is evidence for; binds --record-verdict
  --tickets <path>    tickets file (default .adlc/tickets.json)
  --repo <dir>        ground prompts in deterministic repository facts from <dir>
  --dir <path>        .adlc manifest directory (default .adlc)
  --context <file>    context file(s) for --route mode (repeatable)
  --context-cap <n>   max chars embedded per --context file (default 6000)

Exit codes: 0 = gate passes, 1 = operational error, 2 = gate fails`;

const { values, positionals } = parseArgs({
  usage: USAGE,
  options: {
    request: { type: 'string', short: 'r' },
    file: { type: 'string', short: 'f' },
    edge: { type: 'boolean', default: false },
    tickets: { type: 'string' },
    route: { type: 'string' },
    context: { type: 'string', multiple: true },
    'context-cap': { type: 'string' },
    n: { type: 'string' },
    providers: { type: 'string' },
    'allow-partial-fan': { type: 'boolean', default: false },
    ticket: { type: 'string' },
    repo: { type: 'string' },
    dir: { type: 'string', default: '.adlc' },
    threshold: { type: 'string', default: '0.25' },
    tier: { type: 'string' },
    json: { type: 'boolean', default: false },
    'questions-json': { type: 'boolean', default: false },
    'prompt-only': { type: 'boolean', default: false },
    'record-verdict': { type: 'string' },
  },
});

const VALID_TIERS = ['cheap', 'mid', 'frontier'];
if (values.tier !== undefined && !VALID_TIERS.includes(values.tier)) {
  opError(`--tier must be cheap|mid|frontier, got: ${values.tier}`);
}
const tierOverride = values.tier ?? undefined;
const effectiveTier = tierOverride ?? 'cheap';

const explicitN = values.n !== undefined ? parseInt(values.n, 10) : undefined;
if (explicitN !== undefined && (!Number.isInteger(explicitN) || explicitN < 2)) {
  opError('--n must be an integer >= 2 (a divergence analysis needs at least two readings to compare)');
}

let parsedProviders = null;
if (values.providers !== undefined) {
  try {
    parsedProviders = parseProvidersFlag(values.providers, { tier: effectiveTier, env: process.env });
    expandProviderFanList(parsedProviders.providers, explicitN);
  } catch (err) {
    opError(err.message);
  }
}

const n = explicitN ?? (parsedProviders ? parsedProviders.providers.length : 3);

const threshold = parseFloat(values.threshold);
if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
  opError('--threshold must be a number between 0 and 1');
}

if (values['record-verdict'] !== undefined && !values['prompt-only']) {
  opError('--record-verdict requires --prompt-only');
}
if (values['record-verdict'] !== undefined && values.ticket === undefined) {
  opError('--record-verdict requires --ticket — an unbound record can satisfy any ticket\'s P1 gate');
}
if (values['questions-json'] && values['prompt-only']) {
  opError('--questions-json needs a live divergence analysis; with --prompt-only the questions come from your own answer to the printed prompt');
}
if (values['questions-json'] && values.json) {
  opError('--questions-json and --json are mutually exclusive; pick one output contract');
}

let contextCap;
if (values['context-cap'] !== undefined) {
  contextCap = parseInt(values['context-cap'], 10);
  if (!Number.isInteger(contextCap) || contextCap < 0) {
    opError(`--context-cap must be a non-negative integer, got: ${values['context-cap']}`);
  }
}

let repoFacts;
if (values.repo !== undefined) {
  if (!values.repo.trim() || !existsSync(values.repo)) {
    opError(`repo directory not found: ${values.repo}`);
  }
  if (!statSync(values.repo).isDirectory()) {
    opError(`--repo must be a directory: ${values.repo}`);
  }
  repoFacts = buildRepoFacts(values.repo);
}

const metas = [];
const onCompleteMeta = (m) => metas.push(m);
const usingTestMock = process.env.ADLC_GATE_MOCK_RESPONSE !== undefined && process.env.NODE_ENV === 'test';
const providerExtra = parsedProviders
  ? { providers: parsedProviders.providers, families: parsedProviders.families }
  : {};

async function recordLiveVerdict(mode, passed, verdictDetails, result) {
  if (values['prompt-only'] || usingTestMock || !values.ticket || metas.length === 0) {
    return;
  }
  await recordLiveManifest({
    mode,
    ticket: values.ticket,
    dir: values.dir || '.adlc',
    key: getKey(),
    metas,
    passed,
    verdictDetails,
    providers: result?.providers ?? null,
    families: result?.families ?? null,
  });
}

async function recordPromptOnlyVerdict(prompts, extra) {
  for (const [i, p] of prompts.entries()) {
    if (prompts.length > 1) console.log(`--- prompt ${i + 1} of ${prompts.length} ---`);
    console.log(p);
  }
  const { readVerdictSource, recordVerdict } = await import('../lib/parallax/verdict.mjs');
  const verdict = await readVerdictSource(values['record-verdict']);
  const entry = recordVerdict({
    ticket: values.ticket,
    verdict,
    extra: { ...extra, ...providerExtra },
    dir: values.dir || '.adlc',
    key: getKey(),
  });
  const signed = typeof entry.sig === 'string' ? ' (signed)' : ' (unsigned)';
  console.log(`gate-manifest: recorded seq=${entry.seq} gate=${entry.gate}${signed}`);
  process.exit(isFailingRecordedVerdict(verdict) ? 2 : 0);
}

function placeholderReadings(count) {
  return Array.from({ length: count }, (_, i) => ({
    spec: `<reading ${i + 1} spec>`,
    assumptions: [`<assumption ${i + 1}>`],
    decisions: [{ point: `<point ${i + 1}>`, choice: `<choice ${i + 1}>` }],
  }));
}

function crossFamilyFields(result) {
  return result?.providers
    ? { providers: result.providers, families: result.families, crossFamily: result.crossFamily }
    : {};
}

// EDGE MODE: parallax --edge T1 T2 [--tickets path]
if (values.edge) {
  if (positionals.length < 2) opError('--edge requires two ticket IDs as positional arguments: parallax --edge T1 T2');
  const [idA, idB] = positionals;
  const { tickets, errors: loadErrors } = loadTickets(values.tickets ?? '.adlc/tickets.json');
  if (loadErrors.length > 0) opError(`ticket load errors:\n  ${loadErrors.join('\n  ')}`);
  const ticketA = tickets.find((t) => t.id === idA);
  const ticketB = tickets.find((t) => t.id === idB);
  if (!ticketA) opError(`ticket not found: ${idA}`);
  if (!ticketB) opError(`ticket not found: ${idB}`);

  if (values['prompt-only']) {
    const prompts = [buildEdgePrompt(ticketA, ticketB, { repoFacts }), buildDivergencePrompt(placeholderReadings(n))];
    if (values['record-verdict'] !== undefined) await recordPromptOnlyVerdict(prompts, { mode: 'edge', tickets: [idA, idB] });
    promptOnly(prompts);
  }

  let result;
  try {
    result = await runEdgeMode(ticketA, ticketB, { n, tier: effectiveTier, allowPartialFan: values['allow-partial-fan'], providers: parsedProviders?.providers, repoFacts, onCompleteMeta });
  } catch (err) {
    opError(err.message);
  }

  const { agreements, divergences, score, errors, requested, used } = result;
  const gatePassed = score <= threshold;
  await recordLiveVerdict('edge', gatePassed, { score, threshold }, result);
  const report = renderReport({ agreements, divergences, score, threshold });

  if (values['questions-json']) {
    printJson({ ...renderQuestionsJson({ mode: 'edge', divergences, score, threshold }), tickets: [idA, idB], requested, used, warnings: errors, ...crossFamilyFields(result) });
  } else if (values.json) {
    printJson({ mode: 'edge', tickets: [idA, idB], agreements, divergences, score, threshold, gate: gatePassed, requested, used, warnings: errors, ...crossFamilyFields(result) });
  } else {
    console.log(`# Edge contract: ${idA} ↔ ${idB}\n`);
    console.log(report);
    if (errors.length > 0) console.error(`\n${reasonList('warnings:', errors)}`);
  }

  if (gatePassed) pass();
  else gateFail(`edge ambiguity score ${score.toFixed(2)} exceeds threshold ${threshold.toFixed(2)}`);
}

// --------------------------------------------------------------------------
// ROUTE MODE: parallax --route "question" [--context file ...]
// --------------------------------------------------------------------------
if (values.route) {
  const question = values.route;
  const contextFiles = [];
  for (const p of values.context ?? []) {
    if (!existsSync(p)) opError(`context file not found: ${p}`);
    contextFiles.push({ path: p, content: readFileSync(p, 'utf8') });
  }

  if (values['prompt-only']) {
    const answerPrompt = buildRouteAnswerPrompt(question, contextFiles, { contextCap, repoFacts });
    const placeholderAnswers = Array.from({ length: n }, (_, i) => `<answer ${i + 1}>`);
    const judgePrompt = buildRouteJudgePrompt(question, placeholderAnswers);
    if (values['record-verdict'] !== undefined) {
      await recordPromptOnlyVerdict([answerPrompt, judgePrompt], { mode: 'route', question });
    }
    promptOnly([answerPrompt, judgePrompt]);
  }

  let result;
  try {
    result = await runRouteMode(question, contextFiles, {
      n,
      tier: effectiveTier,
      contextCap,
      allowPartialFan: values['allow-partial-fan'],
      providers: parsedProviders?.providers,
      repoFacts,
      onCompleteMeta,
    });
  } catch (err) {
    opError(err.message);
  }

  const { equivalent, answer, variants, errors, requested, used } = result;
  const gatePassed = equivalent === true;
  await recordLiveVerdict('route', gatePassed, { equivalent: gatePassed }, result);

  if (values['questions-json']) {
    printJson(
      gatePassed
        ? { mode: 'route', questions: [], gate: true, answer, requested, used, warnings: errors, ...crossFamilyFields(result) }
        : { ...renderRouteQuestionsJson(question, variants), requested, used, warnings: errors, ...crossFamilyFields(result) }
    );
  } else if (values.json) {
    printJson({ mode: 'route', question, equivalent, answer, variants, requested, used, warnings: errors, ...crossFamilyFields(result) });
  } else if (gatePassed) {
    console.log(answer);
    if (errors.length > 0) console.error(`\n${reasonList('warnings:', errors)}`);
  } else {
    console.log(renderRouteConflict(question, variants));
    if (errors.length > 0) console.error(`\n${reasonList('warnings:', errors)}`);
  }

  if (gatePassed) pass();
  else gateFail('route answers diverge — human decision required');
}

// --------------------------------------------------------------------------
// SPEC MODE (default): --request / --file / stdin
// --------------------------------------------------------------------------
let request = values.request ?? null;
if (!request && values.file) {
  if (!existsSync(values.file)) opError(`file not found: ${values.file}`);
  request = readFileSync(values.file, 'utf8').trim();
}
if (!request && !process.stdin.isTTY) {
  if (values['record-verdict'] === '-') {
    opError(
      "--record-verdict - can't be combined with reading the request from stdin (both would read the same stream). " +
        'Pass the request via --request/--file, or write the verdict to a file and use --record-verdict <file> instead.'
    );
  }
  request = (await readStdin()).trim();
}
if (!request) {
  process.stderr.write(USAGE + '\n');
  process.exit(1);
}

if (values['prompt-only']) {
  const specFanPrompt = buildSpecReaderPrompt(request, { repoFacts });
  const placeholderSpecReadings = Array.from({ length: n }, (_, i) => ({
    spec: `<reading ${i + 1} spec>`,
    assumptions: [`<assumption ${i + 1}>`],
    decisions: [{ point: `<point ${i + 1}>`, choice: `<choice ${i + 1}>` }],
  }));
  const divergencePrompt = buildDivergencePrompt(placeholderSpecReadings);
  if (values['record-verdict'] !== undefined) {
    await recordPromptOnlyVerdict([specFanPrompt, divergencePrompt], { mode: 'spec', request });
  }
  promptOnly([specFanPrompt, divergencePrompt]);
}

let result;
try {
  result = await runSpecMode(request, {
    n,
    tier: effectiveTier,
    allowPartialFan: values['allow-partial-fan'],
    providers: parsedProviders?.providers,
    repoFacts,
    onCompleteMeta,
  });
} catch (err) {
  opError(err.message);
}

const { agreements, divergences, score, errors, requested, used } = result;
const gatePassed = score <= threshold;
await recordLiveVerdict('spec', gatePassed, { score, threshold }, result);
const report = renderReport({ agreements, divergences, score, threshold });

if (values['questions-json']) {
  printJson({ ...renderQuestionsJson({ mode: 'spec', divergences, score, threshold }), requested, used, warnings: errors, ...crossFamilyFields(result) });
} else if (values.json) {
  printJson({
    mode: 'spec',
    agreements,
    divergences,
    score,
    threshold,
    gate: gatePassed,
    requested,
    used,
    warnings: errors,
    ...crossFamilyFields(result),
  });
} else {
  console.log('# Parallax spec analysis\n');
  console.log(report);
  if (errors.length > 0) console.error(`\n${reasonList('warnings:', errors)}`);
}

if (gatePassed) pass();
else gateFail(`spec ambiguity score ${score.toFixed(2)} exceeds threshold ${threshold.toFixed(2)}`);
