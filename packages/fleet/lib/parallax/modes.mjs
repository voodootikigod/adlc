// Mode implementations for parallax: spec, edge, route.
// Handles LLM orchestration (single-provider `fan` and cross-family `fanProviders`).

import { fan, fanProviders, complete, extractJson } from '@adlc/core';
import {
  buildSpecReaderPrompt,
  buildDivergencePrompt,
  buildEdgePrompt,
  buildRouteAnswerPrompt,
  buildRouteJudgePrompt,
} from './prompts.mjs';
import { computeScore, normalizeDivergences } from './scoring.mjs';
import { parseProvidersFlag, expandProviderFanList, resolveProviderFamily } from './providers.mjs';

/**
 * Parse raw fan results into readings, collecting per-call errors.
 * Pure function — testable without network.
 */
export function parseFanResults(fanResults) {
  const readings = [];
  const errors = [];
  for (const result of fanResults) {
    if (!result.ok) {
      errors.push(result.error);
      continue;
    }
    try {
      const parsed = extractJson(result.value);
      readings.push(parsed);
    } catch (err) {
      errors.push(`parse error: ${err.message}`);
    }
  }
  return { readings, errors };
}

/**
 * Parse raw route fan results (plain text answers), collecting per-call errors.
 */
export function parseFanAnswers(fanResults) {
  const rawAnswers = [];
  const errors = [];
  for (const result of fanResults) {
    if (!result.ok) {
      errors.push(result.error);
    } else {
      rawAnswers.push(result.value);
    }
  }
  return { rawAnswers, errors };
}

/** Validate a divergence-analysis payload (issue #705). */
export function divergencePayloadError(result) {
  const expected = 'expected {agreements:[...], divergences:[...]}';
  if (result === null || typeof result !== 'object' || Array.isArray(result)) {
    return `divergence analysis returned an off-schema payload (${expected}, got ${describe(result)})`;
  }
  const missing = [];
  if (!Array.isArray(result.agreements)) missing.push('agreements');
  if (!Array.isArray(result.divergences)) missing.push('divergences');
  if (missing.length === 0) return null;
  return `divergence analysis returned an off-schema payload (${expected}; ${missing.join(' and ')} missing or not an array)`;
}

/** Validate the route-mode equivalence judge's payload. */
export function judgePayloadError(result) {
  const prefix = 'route judge returned an off-schema payload';
  if (result === null || typeof result !== 'object' || Array.isArray(result)) {
    return `${prefix} (expected an object, got ${describe(result)})`;
  }
  if (typeof result.equivalent !== 'boolean') {
    return `${prefix} (equivalent must be a boolean, got ${describe(result.equivalent)})`;
  }
  if (result.equivalent) {
    return typeof result.answer === 'string' && result.answer.trim() !== ''
      ? null
      : `${prefix} (equivalent:true needs a non-empty string answer)`;
  }
  const { variants } = result;
  const listed = Array.isArray(variants) && variants.length > 0 && variants.every((v) => typeof v === 'string');
  return listed ? null : `${prefix} (equivalent:false needs a non-empty array of string variants)`;
}

function describe(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value;
}

/** Validate the effective fan width (issue #706). */
export function fanWidthError({ requested, used, errors = [], allowPartialFan = false }) {
  if (allowPartialFan) return null;
  if (used >= requested) return null;
  const detail = errors.length > 0 ? ` Errors: ${errors.join('; ')}` : '';
  return (
    `fan shrank to ${used} of ${requested} requested readings; refusing a verdict ` +
    `(pass --allow-partial-fan to accept a narrowed sample).${detail}`
  );
}

/**
 * Resolve the LLM callables the modes use.
 * Accepts explicit `{ fan | fanProviders, complete }`, test-only ADLC_GATE_MOCK_RESPONSE,
 * or production `{ fan, fanProviders, complete }` from `@adlc/core`.
 */
export function resolveDeps(deps, env = process.env) {
  if ((deps?.fan || deps?.fanProviders) && deps?.complete) return deps;
  const mockEnv = env.ADLC_GATE_MOCK_RESPONSE;
  if (mockEnv !== undefined && env.NODE_ENV === 'test') return buildMockDeps(mockEnv);
  return { fan, fanProviders, complete };
}

function buildMockDeps(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`ADLC_GATE_MOCK_RESPONSE is not valid JSON (${err.message})`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ADLC_GATE_MOCK_RESPONSE must be an object of {fan, divergence|judge}');
  }
  if (!Array.isArray(parsed.fan)) {
    throw new Error('ADLC_GATE_MOCK_RESPONSE.fan must be an array of fan results');
  }
  const single = parsed.divergence ?? parsed.judge;
  if (single === undefined) {
    throw new Error('ADLC_GATE_MOCK_RESPONSE must carry a `divergence` or `judge` payload');
  }
  return {
    async fan() {
      return parsed.fan;
    },
    async fanProviders(_opts, providerNames) {
      return parsed.fan.map((r, i) => ({ ...r, provider: r.provider ?? providerNames[i] }));
    },
    async complete() {
      return JSON.stringify(single);
    },
  };
}

function survivingFamiliesFor(providersList, tier, env) {
  return [...new Set(providersList.map((p) => resolveProviderFamily(p, { tier, env })).filter(Boolean))].sort();
}

/**
 * Run the shared divergence analysis over N fan readings (single-provider or cross-family).
 */
export async function runDivergenceAnalysis(
  fanPrompt,
  {
    n,
    tier = 'cheap',
    divergenceTier = 'mid',
    allowPartialFan = false,
    providers,
    onCompleteMeta,
    deps,
    env = process.env,
  } = {}
) {
  const llm = resolveDeps(deps, env);
  const metaOpt = onCompleteMeta !== undefined ? { onCompleteMeta } : {};
  const crossFamilyRequested = Array.isArray(providers) && providers.length > 0;

  let requested;
  let fanResults;
  let fanList = null;
  let validated = null;

  if (crossFamilyRequested) {
    validated = parseProvidersFlag(providers.join(','), { tier, env });
    fanList = expandProviderFanList(validated.providers, n);
    requested = fanList.length;
    if (typeof llm.fanProviders !== 'function') {
      throw new Error('cross-family parallax requires fanProviders');
    }
    fanResults = await llm.fanProviders({ prompt: fanPrompt, tier, ...metaOpt }, fanList, env);
  } else {
    requested = n ?? 3;
    fanResults = await llm.fan({ prompt: fanPrompt, tier, ...metaOpt }, requested, env);
  }

  const readings = [];
  const errors = [];
  const survivingProviders = [];
  for (let i = 0; i < fanResults.length; i++) {
    const result = fanResults[i];
    if (!result.ok) {
      errors.push(result.error);
      continue;
    }
    try {
      const parsed = extractJson(result.value);
      readings.push(parsed);
      if (crossFamilyRequested) survivingProviders.push(result.provider ?? fanList[i]);
    } catch (err) {
      errors.push(`parse error: ${err.message}`);
    }
  }

  const widthError = fanWidthError({ requested, used: readings.length, errors, allowPartialFan });
  if (widthError) throw new Error(widthError);

  if (readings.length < 2) {
    throw new Error(
      `need at least 2 successful readings, got ${readings.length}. Errors: ${errors.join('; ')}`
    );
  }

  let survivingFamilies = null;
  let judgeProviderOpt = {};
  if (crossFamilyRequested) {
    survivingFamilies = survivingFamiliesFor(survivingProviders, tier, env);
    if (survivingFamilies.length < 2) {
      throw new Error(
        `cross-family parallax collapsed to ${survivingFamilies.length} surviving vendor family ` +
        `(${survivingFamilies.join(', ') || 'none'}); refusing single-family convergence`
      );
    }
    judgeProviderOpt = { provider: survivingProviders[0] ?? validated.providers[0] };
  }

  const divergencePrompt = buildDivergencePrompt(readings);
  const divergenceRaw = await llm.complete({
    prompt: divergencePrompt,
    tier: divergenceTier,
    ...judgeProviderOpt,
    ...metaOpt,
  }, env);
  const divergenceResult = extractJson(divergenceRaw);

  const payloadError = divergencePayloadError(divergenceResult);
  if (payloadError) throw new Error(payloadError);

  const agreements = divergenceResult.agreements;
  const rawDivergences = divergenceResult.divergences;
  const divergences = normalizeDivergences(rawDivergences);
  if (rawDivergences.length > 0 && divergences.length === 0) {
    throw new Error('divergence analysis returned an off-schema payload (divergences entries must carry a non-empty point string)');
  }
  const score = computeScore(divergences.length, agreements.length);

  return {
    agreements,
    divergences,
    score,
    readings,
    errors,
    requested,
    used: readings.length,
    ...(crossFamilyRequested
      ? { providers: fanList, families: survivingFamilies, crossFamily: true }
      : {}),
  };
}

/** SPEC MODE: fan agents on the feature request, then divergence-analyse. */
export async function runSpecMode(request, opts = {}) {
  const fanPrompt = buildSpecReaderPrompt(request, { repoFacts: opts.repoFacts });
  return runDivergenceAnalysis(fanPrompt, opts);
}

/** EDGE MODE: fan agents on the pair of tickets, then divergence-analyse. */
export async function runEdgeMode(ticketA, ticketB, opts = {}) {
  const fanPrompt = buildEdgePrompt(ticketA, ticketB, {
    bodyCap: opts.bodyCap,
    repoFacts: opts.repoFacts,
  });
  return runDivergenceAnalysis(fanPrompt, opts);
}

/** ROUTE MODE: fan agents to answer the question, then judge equivalence. */
export async function runRouteMode(question, contextFiles = [], opts = {}) {
  const {
    n,
    tier = 'cheap',
    allowPartialFan = false,
    providers,
    repoFacts,
    onCompleteMeta,
    deps,
    contextCap,
    env = process.env,
  } = opts;
  const llm = resolveDeps(deps, env);
  const metaOpt = onCompleteMeta !== undefined ? { onCompleteMeta } : {};
  const crossFamilyRequested = Array.isArray(providers) && providers.length > 0;

  const answerPrompt = buildRouteAnswerPrompt(question, contextFiles, { contextCap, repoFacts });

  let requested;
  let fanResults;
  let fanList = null;
  let validated = null;

  if (crossFamilyRequested) {
    validated = parseProvidersFlag(providers.join(','), { tier, env });
    fanList = expandProviderFanList(validated.providers, n);
    requested = fanList.length;
    if (typeof llm.fanProviders !== 'function') {
      throw new Error('cross-family parallax requires fanProviders');
    }
    fanResults = await llm.fanProviders({ prompt: answerPrompt, tier, ...metaOpt }, fanList, env);
  } else {
    requested = n ?? 3;
    fanResults = await llm.fan({ prompt: answerPrompt, tier, ...metaOpt }, requested, env);
  }

  const rawAnswers = [];
  const errors = [];
  const survivingProviders = [];
  for (let i = 0; i < fanResults.length; i++) {
    const result = fanResults[i];
    if (!result.ok) {
      errors.push(result.error);
    } else {
      rawAnswers.push(result.value);
      if (crossFamilyRequested) survivingProviders.push(result.provider ?? fanList[i]);
    }
  }

  const widthError = fanWidthError({ requested, used: rawAnswers.length, errors, allowPartialFan });
  if (widthError) throw new Error(widthError);

  if (rawAnswers.length < 2) {
    throw new Error(
      `need at least 2 successful answers, got ${rawAnswers.length}. Errors: ${errors.join('; ')}`
    );
  }

  let survivingFamilies = null;
  let judgeProviderOpt = {};
  if (crossFamilyRequested) {
    survivingFamilies = survivingFamiliesFor(survivingProviders, tier, env);
    if (survivingFamilies.length < 2) {
      throw new Error(
        `cross-family parallax collapsed to ${survivingFamilies.length} surviving vendor family ` +
        `(${survivingFamilies.join(', ') || 'none'}); refusing single-family convergence`
      );
    }
    judgeProviderOpt = { provider: survivingProviders[0] ?? validated.providers[0] };
  }

  const judgePrompt = buildRouteJudgePrompt(question, rawAnswers);
  const judgeRaw = await llm.complete({
    prompt: judgePrompt,
    tier,
    ...judgeProviderOpt,
    ...metaOpt,
  }, env);
  const judgeResult = extractJson(judgeRaw);

  const payloadError = judgePayloadError(judgeResult);
  if (payloadError) throw new Error(payloadError);

  return {
    equivalent: judgeResult.equivalent,
    answer: judgeResult.equivalent ? judgeResult.answer : '',
    variants: judgeResult.variants ?? [],
    rawAnswers,
    errors,
    requested,
    used: rawAnswers.length,
    ...(crossFamilyRequested
      ? { providers: fanList, families: survivingFamilies, crossFamily: true }
      : {}),
  };
}
