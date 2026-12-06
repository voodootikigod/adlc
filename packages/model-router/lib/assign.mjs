/**
 * Model assignment logic.
 *
 * ASSIGNMENT RULES:
 *
 * 1. FRONTIER / DIRECT
 *    - ticket.category is one of ['contract', 'spec', 'architecture']
 *    - OR railDensity < floor
 *    → tier: 'frontier', mode: 'direct'
 *    → reason includes which condition triggered
 *
 * 2. DIRECT (mid or best-prior tier, critical path)
 *    - float === 0 (ticket is on the critical path)
 *    → mode: 'direct'
 *    → tier: best tier from prior data with >= 3 samples, else 'mid'
 *
 * 3. LADDER (has slack → cost-optimal)
 *    - float > 0
 *    → mode: 'ladder'
 *    → startTier: railDensity >= CHEAP_TIER_MIN_DENSITY (0.5) ? 'cheap' : 'mid'
 *
 * The `floor` is consulted ONLY by Rule 1b. It is the frontier/P3 cutoff, not
 * the cheap-tier threshold: a ticket that clears it starts its ladder according
 * to CHEAP_TIER_MIN_DENSITY, which no flag moves (#700).
 */

import {
  railDensity as computeRailDensity,
  behavioralRailDensity,
  createDensityContext,
} from './density.mjs';
import { bestTierFromPriors } from './priors.mjs';
import { assertFloor, DEFAULT_FLOOR } from './floor.mjs';

const FRONTIER_CATEGORIES = new Set(['contract', 'spec', 'architecture']);

/** Rail density at or above which a ladder ticket starts on the cheap tier. */
export const CHEAP_TIER_MIN_DENSITY = 0.5;

/**
 * Default per-tier token ceilings (ADLC.md D1: model-router emits
 * `{model, mode, budget}`; ADLC.md Principle 8: every loop carries "a token
 * budget"). These are a conservative starting point, NOT measured priors —
 * once gate-manifest records real per-phase spend, these can be replaced by
 * empirical per-category/per-tier priors.
 */
export const DEFAULT_TIER_BUDGET = Object.freeze({
  cheap: 50_000,
  mid: 150_000,
  frontier: 400_000,
});

/**
 * Default ladder token ceilings. Ladder starts must stay strictly below
 * frontier direct (`400_000`) for `cheap` and `mid` starts while covering the
 * starting rung plus bounded escalation:
 * - `cheap` ladder: cheap (50k) + mid regeneration (150k) = 200k
 * - `mid` ladder: mid (150k) + bounded escalation (200k) = 350k (< 400k frontier)
 */
export const DEFAULT_LADDER_BUDGET = Object.freeze({
  cheap: DEFAULT_TIER_BUDGET.cheap + DEFAULT_TIER_BUDGET.mid,
  mid: 350_000,
  frontier: DEFAULT_TIER_BUDGET.frontier,
});

/**
 * Resolve the token budget to emit for a ticket assignment.
 *
 * - An explicit positive finite `ticket.budget` always wins.
 * - `direct` mode gets the assigned tier's default ceiling.
 * - `ladder` mode gets the tier's bounded ladder ceiling, clamped at or below
 *   `DEFAULT_TIER_BUDGET.frontier`.
 */
function resolveBudget(ticket, tier, mode) {
  if (typeof ticket.budget === 'number' && Number.isFinite(ticket.budget) && ticket.budget > 0) {
    return ticket.budget;
  }
  if (mode === 'ladder') {
    return Math.min(
      DEFAULT_LADDER_BUDGET[tier] ?? DEFAULT_TIER_BUDGET.frontier,
      DEFAULT_TIER_BUDGET.frontier,
    );
  }
  return DEFAULT_TIER_BUDGET[tier];
}

/**
 * Assign routing for one ticket.
 *
 * @param {object} ticket
 * @param {number} float - CPM float for this ticket
 * @param {object} priors - { global, byCategory } from buildPriors()
 * @param {number} floor - rail density floor (default 0.2); must be in (0, 1] — see floor.mjs
 * @param {object} [opts] - optional `{ root, densityContext, repoFiles, assertionCache }`
 * @returns {{ id, tier, mode, railDensity, float, budget, reason }}
 */
export function assignTicket(ticket, float, priors, floor = DEFAULT_FLOOR, opts = {}) {
  assertFloor(floor);
  const density = opts?.root || opts?.densityContext
    ? behavioralRailDensity(ticket, opts)
    : computeRailDensity(ticket);
  const id = ticket.id;

  // Rule 1: Frontier categories
  if (FRONTIER_CATEGORIES.has(ticket.category)) {
    return {
      id,
      tier: 'frontier',
      mode: 'direct',
      railDensity: density,
      float,
      budget: resolveBudget(ticket, 'frontier', 'direct'),
      reason: `category '${ticket.category}' requires frontier model`,
    };
  }

  // Rule 1b: Below rail density floor
  if (density < floor) {
    return {
      id,
      tier: 'frontier',
      mode: 'direct',
      railDensity: density,
      float,
      budget: resolveBudget(ticket, 'frontier', 'direct'),
      reason: `railDensity ${density.toFixed(3)} < floor ${floor} → frontier (P3 finding)`,
    };
  }

  // Rule 2: Critical path (float === 0)
  if (float === 0) {
    const tier = bestTierFromPriors(priors, ticket.category);
    return {
      id,
      tier,
      mode: 'direct',
      railDensity: density,
      float,
      budget: resolveBudget(ticket, tier, 'direct'),
      reason: `critical path (float=0) → direct with best-prior tier '${tier}'`,
    };
  }

  // Rule 3: Has float → ladder (cost-optimal)
  const startTier = density >= CHEAP_TIER_MIN_DENSITY ? 'cheap' : 'mid';
  return {
    id,
    tier: startTier,
    mode: 'ladder',
    railDensity: density,
    float,
    budget: resolveBudget(ticket, startTier, 'ladder'),
    reason: `float=${float} → ladder starting at '${startTier}' (railDensity=${density.toFixed(3)})`,
  };
}

/**
 * Assign routing for all tickets, hoisting repository file discovery and
 * assertion caching across the batch when `opts.root` is set.
 *
 * @param {Array} tickets
 * @param {{ floats: object }} cpmResult
 * @param {object} priors
 * @param {number} floor
 * @param {object} [opts]
 * @returns {Array<{ id, tier, mode, railDensity, float, budget, reason }>}
 */
export function assignAll(tickets, cpmResult, priors, floor = DEFAULT_FLOOR, opts = {}) {
  // Validated here as well as per ticket: an EMPTY ticket list must not let a
  // disabling floor through unnoticed (#697).
  assertFloor(floor);
  let sharedOpts = opts;
  if (opts?.root) {
    const densityContext = opts.densityContext
      ?? createDensityContext(opts.root, typeof opts.walk === 'function' ? { walk: opts.walk } : undefined);
    sharedOpts = {
      ...opts,
      densityContext,
      ...(opts.assertionCache instanceof Map ? { assertionCache: opts.assertionCache } : {}),
      ...(Array.isArray(opts.repoFiles) ? { repoFiles: opts.repoFiles } : {}),
    };
  }
  return tickets.map((ticket) => {
    const float = cpmResult.floats[ticket.id] ?? 0;
    return assignTicket(ticket, float, priors, floor, sharedOpts);
  });
}

export { FRONTIER_CATEGORIES };
