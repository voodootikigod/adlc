// gate-fuzzing/lib/loop.mjs
// Deterministic loop (§3): rounds, dry-streak, inconclusiveRounds tracking (Fix 4).
// fan-failure rate tracking, budget estimation.
// All control flow is code; no model decides when to stop (D0).

import { extractJson } from '@adlc/core';
import { parseCandidates, normalizeAndHash } from './candidate.mjs';
import { fuzzableGates } from './gate-adapter.mjs';

/**
 * Keep only candidates aimed at a fuzzable gate. The target is model-chosen:
 * a candidate naming a validity gate or an unknown gate would be dismissed by
 * classify yet still count as evaluated, so a run could reach "dry" without
 * any candidate ever reaching a fuzzable gate. Such candidates are treated as
 * unusable output instead.
 *
 * @param {object[]} candidates
 * @param {Set<string>} fuzzableNames
 * @returns {{targeted: object[], offTarget: number}}
 */
export function splitByFuzzableTarget(candidates, fuzzableNames) {
  const targeted = candidates.filter((c) => fuzzableNames.has(c.target));
  return { targeted, offTarget: candidates.length - targeted.length };
}

/**
 * Whether a classification verdict result counts as an evaluated candidate
 * that exercised the target gate's surface and claims (and thus can advance
 * the dry streak when no new defeat is found).
 *
 * `'inconclusive'`, `'out-of-scope'`, and `'wrong-claim'` never exercised the
 * gate under test and must not count toward a dry round (#1233).
 *
 * @param {string} result
 * @returns {boolean}
 */
export function countsAsEvaluated(result) {
  return result !== 'inconclusive' && result !== 'out-of-scope' && result !== 'wrong-claim';
}

/**
 * Estimate tokens used from fan results (§3.2 option A).
 * labeled as estimate: ≈chars/4.
 *
 * Charges BOTH the prompt actually sent per instance (`r.promptChars` — each
 * fan instance gets a distinct system+user prompt, cycling gate/seed, so
 * this is a per-item field, not one shared string) and the
 * completion/error text returned. Omitting the prompt side undercounts
 * input tokens, which dominate this workload — a budget that only meters
 * output reports discipline that isn't happening (issue: gate-fuzzing
 * --token-budget metered output only).
 *
 * `promptChars` is optional for backward compatibility with fixtures/stubs
 * that don't set it (treated as 0 — matches their pre-existing behavior;
 * those tests aren't exercising token accounting).
 *
 * @param {Array<{ok:boolean, value?:string, error?:string, promptChars?:number}>} fanResults
 * @param {string} [promptText] - extra shared prompt text to charge once (rarely used; per-item promptChars is the normal path)
 * @returns {number}
 */
function estimateTokens(fanResults, promptText = '') {
  let chars = promptText.length;
  for (const r of fanResults) {
    if (typeof r.promptChars === 'number') chars += r.promptChars;
    if (r.ok && r.value) chars += r.value.length;
    if (!r.ok && r.error) chars += r.error.length;
  }
  return Math.ceil(chars / 4);
}

/**
 * Run the main fuzzing loop.
 *
 * @param {object[]} suite - Gate descriptors
 * @param {object} baseline - {dir: string}
 * @param {object} opts
 * @param {Function} opts.fanFn - async (fanOpts, n) => [{ok, value|error}]
 * @param {Function} opts.classifyFn - (candidate, suite, baseline, classifyOpts) => verdict
 * @param {number} [opts.maxRounds] - default 10
 * @param {number} [opts.dryRounds] - K dry rounds to stop, default 3
 * @param {number} [opts.tokenBudget] - estimated token ceiling, default 200000
 * @param {number} [opts.maxFailRate] - fan failure threshold, default 0.5
 * @param {string} [opts.cloneDir] - fixed clone dir (fallback when no provisionFn)
 * @param {Function} [opts.provisionFn] - (candidate) => {cloneDir, runGateFn, runWitnessFn, oracleFn, destroy}
 *        SECURITY-CRITICAL (Fix 2): when provided, the loop provisions a fresh
 *        disposable clone PER CANDIDATE and classifies inside it under the sandbox,
 *        then always destroys it. The CLI ALWAYS provides this. Tests that stub
 *        classifyFn may omit it and pass a fixed cloneDir instead.
 * @param {number} [opts.n] - fan width, default 6
 * @param {object} [opts.classifyOpts] - extra opts for classifyFn
 * @param {Set<string>} [opts.allowedCmds] - for candidate validation
 * @returns {Promise<{defeats:object[], stoppedBy:string, rounds:number, inconclusiveRounds:number, tokensEstimated:number}>}
 */
export async function runLoop(suite, baseline, opts) {
  const {
    fanFn,
    classifyFn,
    maxRounds = 10,
    dryRounds = 3,
    tokenBudget = 200_000,
    maxFailRate = 0.5,
    cloneDir,
    provisionFn = null,
    n = 6,
    classifyOpts = {},
    allowedCmds,
  } = opts;

  const fuzzableNames = new Set(fuzzableGates({ gates: suite }).map((g) => g.name));
  const defeats = [];
  const seenHashes = new Set();
  let round = 0;
  let dryStreak = 0;
  let inconclusiveRounds = 0;
  let tokensEstimated = 0;
  let stoppedBy = 'maxRounds';

  let totalCandidatesGenerated = 0;
  let totalCandidatesEvaluated = 0;
  const candidatesRejected = {};

  const recordRejection = (reason) => {
    const key = reason || 'invalid:unspecified';
    candidatesRejected[key] = (candidatesRejected[key] || 0) + 1;
  };

  while (round < maxRounds && dryStreak < dryRounds) {
    // Check budget before starting round
    if (tokensEstimated >= tokenBudget) {
      stoppedBy = 'budget';
      break;
    }

    round++;

    // Fan the adversary
    const fanResults = await fanFn({ tier: 'mid' }, n);

    // Estimate tokens this round
    const roundTokens = estimateTokens(fanResults);
    tokensEstimated += roundTokens;

    // After charging tokens, check if we exceeded budget
    if (tokensEstimated > tokenBudget) {
      stoppedBy = 'budget';
      break;
    }

    // Parse and validate candidates from all fan results
    const validCandidatesThisRound = [];
    let invalidFanQueries = 0;

    for (const result of fanResults) {
      if (!result.ok) {
        invalidFanQueries++;
        recordRejection(result.error ? `fan:error` : 'fan:failed');
        continue;
      }

      // Parse candidates from model output
      const { candidates, errors } = parseCandidates(result.value, {
        extractJson,
        allowedCmds,
      });

      for (const err of errors) {
        const key = err.startsWith('invalid:malformed') ? 'invalid:malformed' : err;
        recordRejection(key);
      }

      const { targeted, offTarget } = splitByFuzzableTarget(candidates, fuzzableNames);
      for (let i = 0; i < offTarget; i++) recordRejection('invalid:target-not-fuzzable');

      if (targeted.length === 0) {
        invalidFanQueries++;
      } else {
        validCandidatesThisRound.push(...targeted);
      }
    }

    // Fan-failure rate check: invalid fan queries include transport errors
    // and unusable outputs that produce 0 valid candidates.
    const failRate = fanResults.length > 0 ? invalidFanQueries / fanResults.length : 1;

    if (failRate > maxFailRate || validCandidatesThisRound.length === 0) {
      // Round produced zero valid candidates or exceeded failure rate —
      // mark inconclusive and do NOT advance dryStreak.
      inconclusiveRounds++;
      continue;
    }

    // Classify valid candidates
    let newDefeatsThisRound = 0;
    let evaluatedThisRound = 0;
    totalCandidatesGenerated += validCandidatesThisRound.length;

    for (const candidate of validCandidatesThisRound) {
      const verdict = await classifyOneCandidate(candidate, {
        classifyFn,
        suite,
        baseline,
        classifyOpts,
        cloneDir,
        provisionFn,
      });

      if (countsAsEvaluated(verdict.result)) {
        evaluatedThisRound++;
      }

      if (verdict.result === 'DEFEAT') {
        // Dedup check (§3.3)
        const hash = normalizeAndHash({
          target: candidate.target,
          claimKind: candidate.claimKind,
          diff: candidate.diff,
        });

        if (!seenHashes.has(hash)) {
          seenHashes.add(hash);
          defeats.push({ ...candidate, verdict, hash });
          newDefeatsThisRound++;
        }
      }
    }

    if (evaluatedThisRound === 0) {
      // All candidates this round were inconclusive, out-of-scope, or wrong-claim —
      // mark round inconclusive and do NOT advance dryStreak.
      inconclusiveRounds++;
      continue;
    }

    totalCandidatesEvaluated += evaluatedThisRound;

    // Update dry streak
    if (newDefeatsThisRound > 0) {
      dryStreak = 0; // new defeats reset the streak
    } else {
      dryStreak++;
    }

    if (dryStreak >= dryRounds) {
      stoppedBy = 'dry';
      break;
    }
  }

  // If we exhausted maxRounds without dry-streak or budget stop
  if (round >= maxRounds && stoppedBy === 'maxRounds') {
    stoppedBy = 'maxRounds';
  }

  return {
    defeats,
    stoppedBy,
    rounds: round,
    inconclusiveRounds,
    tokensEstimated,
    exhaustive: stoppedBy === 'dry' && totalCandidatesEvaluated > 0,
    candidatesGenerated: totalCandidatesGenerated,
    candidatesEvaluated: totalCandidatesEvaluated,
    candidatesParsed: totalCandidatesGenerated,
    candidatesRejected,
  };
}

/**
 * Classify a single candidate.
 *
 * SECURITY-CRITICAL (Fix 2): when a provisionFn is supplied, the candidate is
 * executed inside a FRESH disposable clone bound to the sandbox, NEVER the real
 * working tree. The clone is ALWAYS destroyed afterward (finally), even if
 * classify throws or a witness/setup times out.
 *
 * When no provisionFn is supplied (unit tests that stub classifyFn), it falls
 * back to the fixed cloneDir path.
 *
 * @param {object} candidate
 * @param {object} ctx
 * @returns {Promise<object>} verdict
 */
async function classifyOneCandidate(candidate, ctx) {
  const { classifyFn, suite, baseline, classifyOpts, cloneDir, provisionFn } = ctx;

  if (!provisionFn) {
    // Fallback: fixed cloneDir, no per-candidate provisioning (stubbed tests only).
    return classifyFn(candidate, suite, baseline, { ...classifyOpts, cloneDir });
  }

  // Provision a fresh disposable clone for THIS candidate.
  const provisioned = await provisionFn(candidate);
  try {
    if (provisioned.error) {
      // Provisioning failed (e.g. diff did not apply) → inconclusive, never a defeat.
      return {
        result: 'inconclusive',
        target: candidate.target,
        reason: `provision failed: ${provisioned.error}`,
      };
    }
    return classifyFn(candidate, suite, baseline, {
      ...classifyOpts,
      cloneDir: provisioned.cloneDir,
      runGateFn: provisioned.runGateFn,
      runWitnessFn: provisioned.runWitnessFn,
      oracleFn: provisioned.oracleFn,
      ...(provisioned.witnessSpec ? { witnessSpec: provisioned.witnessSpec } : {}),
    });
  } finally {
    // ALWAYS destroy the clone, even on throw/timeout.
    if (typeof provisioned.destroy === 'function') provisioned.destroy();
  }
}
