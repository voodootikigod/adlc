/**
 * Core merge-forecast logic: orchestrates signals, width calculations,
 * and schedule construction.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parallelEligiblePairs, topoWaves, mergeOrder } from './reachability.mjs';
import { pairScore } from './signals.mjs';
import { walkTree } from './signals.mjs';
import { createScopeIndex } from './scope-index.mjs';
import { isGitRepo, coChange, topoSort, globMatch } from '@adlc/core';

/**
 * Run the full forecast.
 *
 * @param {object} opts
 * @param {Array}  opts.tickets           — loaded ticket objects
 * @param {string} opts.root              — repo root (for file walking + git)
 * @param {number} opts.coChangeLimit     — git log limit (default 500)
 * @param {number} opts.conflictThreshold — score >= this is a "conflict risk" (default 0.5)
 * @param {number|null} opts.width        — --width flag value (null if not given)
 * @param {number|null} opts.buildMin     — --build-min (null if not given)
 * @param {number|null} opts.mergeMin     — --merge-min (null if not given)
 * @returns {object} forecast result
 */
export async function runForecast(opts) {
  const {
    tickets,
    coChangeLimit = 500,
    conflictThreshold = 0.5,
    width = null,
    buildMin = null,
    mergeMin = null,
    strict = false,
  } = opts;
  const root = resolve(opts.root ?? process.cwd());

  // Validate the ticket DAG (Spec D2): a dependency cycle makes the schedule
  // undefined. topoWaves drains indegree-0 nodes and silently DROPS any node
  // trapped in a cycle, producing an empty/partial schedule with a clean exit.
  // Detect that here and fail the gate instead, naming the offending tickets.
  const { cycle } = topoSort(tickets);
  if (cycle && cycle.length > 0) {
    return {
      pairs: [],
      waves: [],
      mergeOrder: [],
      firstWaveWidth: 0,
      scheduleWidth: 0,
      certifiedWidth: 0,
      backpressureWidth: null,
      recommendedWidth: 0,
      signalsEvaluated: {
        scopeOverlap: false,
        namespaceCollision: false,
        importRadius: false,
        coChange: false,
        graphCoupling: false,
      },
      warnings: [],
      gateFailures: [
        `dependency cycle in ticket DAG — cannot schedule: ` +
          cycle.join(', '),
      ],
      pullQueueNote: 'idle builders claim next unblocked',
    };
  }

  // Walk the repo tree once and normalize to POSIX separators for glob matching
  const repoFiles = walkTree(root).map((f) => f.replaceAll('\\', '/'));
  // Each ticket's matched files, computed once for the whole run instead of
  // once per pair: re-filtering every file per pair dominated the run time.
  const scopeIndex = createScopeIndex(repoFiles);

  // Validate ticket scopes (#680)
  const warnings = [];
  const unscopedTicketIds = new Set();
  for (const t of tickets) {
    if (!Array.isArray(t.scope) || t.scope.length === 0) {
      warnings.push(`ticket "${t.id}" has no scope defined`);
      unscopedTicketIds.add(t.id);
    } else if (scopeIndex.files(t.scope).length === 0) {
      warnings.push(`ticket "${t.id}" scope matches 0 files in repo`);
      unscopedTicketIds.add(t.id);
    }
  }

  // Warn on declared edge contracts that are not frozen in targetTicket.rails
  for (const srcTicket of tickets) {
    for (const edge of srcTicket.edges ?? []) {
      const contract = typeof edge?.contract === 'string' ? edge.contract.trim() : '';
      if (!contract) continue;
      const targetTicket = tickets.find((t) => t.id === edge.to);
      if (!targetTicket) continue;
      const targetRails = targetTicket.rails ?? [];
      const isCovered = targetRails.some((r) => typeof r === 'string' && globMatch(r, contract));
      if (!isCovered) {
        warnings.push(
          `Unrailed edge contract: ${srcTicket.id} -> ${targetTicket.id} contract '${contract}' is not covered by ${targetTicket.id} rails`,
        );
      }
    }
  }

  // Co-change data — degrade gracefully if not a git repo or shallow
  let coChangeData = null;
  if (isGitRepo(root)) {
    try {
      coChangeData = coChange(coChangeLimit, root);
      if (Object.keys(coChangeData.fileCounts).length === 0) {
        warnings.push('co-change: zero commits or empty file history');
      } else if (Object.keys(coChangeData.pairCounts).length === 0) {
        warnings.push('co-change: empty co-change pairs in history');
      }
    } catch (err) {
      const msg = err.message ?? String(err);
      if (msg.includes('shallow') || msg.includes('no commits')) {
        warnings.push('co-change skipped: shallow clone or no history');
      } else {
        warnings.push(`co-change skipped: ${msg}`);
      }
    }
  } else {
    warnings.push('co-change skipped: not a git repo');
  }

  // Graph coupling data — load from explicit option, env var, or conventional paths
  let graphCouplingData = opts.graphCouplingData ?? null;
  if (!graphCouplingData) {
    const explicitCouplingFile = opts.graphCouplingFile;
    if (explicitCouplingFile) {
      if (existsSync(explicitCouplingFile) === false) {
        warnings.push(`graph-coupling skipped: explicit file not found: ${explicitCouplingFile}`);
      } else {
        try {
          graphCouplingData = JSON.parse(readFileSync(explicitCouplingFile, 'utf8'));
        } catch (err) {
          warnings.push(`graph-coupling skipped: failed to parse ${explicitCouplingFile}: ${err.message}`);
        }
      }
    } else {
      const candidatePaths = [
        process.env.ADLC_GRAPH_COUPLING_FILE,
        join(root, '.adlc', 'graph-coupling.json'),
        join(root, '.sdlc', 'artifacts', 'codebase_graph.json'),
        join(root, '.sdlc', 'artifacts', 'graph_coupling.json'),
      ].filter(Boolean);

      for (const p of candidatePaths) {
        if (existsSync(p)) {
          try {
            graphCouplingData = JSON.parse(readFileSync(p, 'utf8'));
            break;
          } catch (err) {
            warnings.push(`graph-coupling skipped: failed to parse ${p}: ${err.message}`);
          }
        }
      }
    }
  }

  // Compute parallel-eligible pairs
  const pairs = parallelEligiblePairs(tickets);

  // Score each pair
  const pairResults = pairs.map(([a, b]) => {
    if (unscopedTicketIds.has(a.id) || unscopedTicketIds.has(b.id)) {
      return {
        pair: `${a.id}–${b.id}`,
        a: a.id,
        b: b.id,
        score: 1.0,
        signal: 'unscoped',
        verdict: 'SEQUENCE',
        hardVeto: false,
      };
    }
    const { score, signal, hardVeto } = pairScore(a, b, {
      repoFiles,
      root,
      coChangeData,
      graphCouplingData,
      scopeIndex,
    });
    const verdict = hardVeto
      ? 'VETO'
      : score >= conflictThreshold
      ? 'SEQUENCE'
      : 'PARALLEL';
    return {
      pair: `${a.id}–${b.id}`,
      a: a.id,
      b: b.id,
      score: Math.round(score * 1000) / 1000,
      signal,
      verdict,
      hardVeto,
    };
  });

  // Build topological waves
  const waves = topoWaves(tickets);
  const order = mergeOrder(tickets);

  // Two different questions, two different numbers (#997).
  //
  // firstWaveWidth answers "how wide can I dispatch RIGHT NOW" — the greedy
  // largest set of pairwise-below-threshold tickets in wave 1. It is what the
  // --width gate has always measured, and it stays that way.
  //
  // scheduleWidth answers "how wide can this schedule EVER go" — the same
  // computation over every wave, taking the widest. For a foundation-first DAG
  // (ADLC.md D2) wave 1 holds one ticket, so firstWaveWidth is 1 while the
  // fan-out wave behind it may support many; reporting only the former told
  // operators the graph was serial when it was not.
  const wave1 = waves[0] ?? [];
  const firstWaveWidth = computeWaveWidth(wave1, pairResults, conflictThreshold);
  const scheduleWidth = waves.reduce(
    (widest, wave) =>
      Math.max(widest, computeWaveWidth(wave, pairResults, conflictThreshold)),
    0
  );

  // BackpressureWidth — finite positive timings only; always at least 1 so a
  // slow merge queue recommends serial execution (1), never halting dispatch (0).
  const backpressureWidth =
    typeof buildMin === 'number' && Number.isFinite(buildMin) && buildMin > 0 &&
    typeof mergeMin === 'number' && Number.isFinite(mergeMin) && mergeMin > 0
      ? Math.max(1, Math.round(buildMin / mergeMin))
      : null;

  // RecommendedWidth — 0 only when wave 1 itself is empty; otherwise >= 1.
  const candidates = [firstWaveWidth];
  if (backpressureWidth !== null) candidates.push(backpressureWidth);
  if (typeof width === 'number' && Number.isFinite(width)) {
    candidates.push(Math.max(1, Math.floor(width)));
  }
  const recommendedWidth = firstWaveWidth === 0 ? 0 : Math.max(1, Math.min(...candidates));

  const signalsEvaluated = {
    scopeOverlap: true,
    namespaceCollision: true,
    importRadius: true,
    coChange: coChangeData !== null,
    graphCoupling: graphCouplingData !== null,
  };

  // Gate failures
  const gateFailures = [];

  if (strict && !signalsEvaluated.coChange) {
    gateFailures.push('co-change signal could not be evaluated (--strict requires git history)');
  }

  // Fail if --width exceeds the wave-1 number (see #997: the gate is
  // deliberately measured against wave 1, not scheduleWidth)
  if (width !== null && width > firstWaveWidth) {
    gateFailures.push(
      `--width ${width} exceeds firstWaveWidth ${firstWaveWidth} — this gate ` +
        `measures wave 1 only (what can be dispatched now), not the whole ` +
        `schedule, whose widest wave is scheduleWidth ${scheduleWidth}`
    );
  }

  // Fail if any vetoed pair would be scheduled concurrently (both in same wave)
  const waveMap = new Map();
  for (let w = 0; w < waves.length; w++) {
    for (const id of waves[w]) waveMap.set(id, w);
  }
  const concurrentVetoes = pairResults.filter((pr) => {
    // Unscoped/zero-match pairs are treated as SEQUENCE so computeWaveWidth
    // excludes them from parallel wave width (firstWaveWidth / scheduleWidth).
    // They emit warnings rather than hard vetoes, so width analysis bounds
    // safe concurrency without gate-failing an unconfigured fan-out.
    if (pr.signal === 'unscoped') return false;
    // A hard-vetoed pair (score 1.0, scope-overlap) is always high-risk; any
    // OTHER pair whose score has reached the conflict threshold (namespace
    // collision, import-radius, co-change) is high-risk too — the README's
    // documented contract ("vetoed/high-risk pair scheduled concurrently")
    // covers both, not only the hard veto.
    if (!pr.hardVeto && pr.score < conflictThreshold) return false;
    // Check if both tickets in the pair land in the same wave.
    const wA = waveMap.get(pr.a);
    const wB = waveMap.get(pr.b);
    return wA !== undefined && wB !== undefined && wA === wB;
  });
  if (concurrentVetoes.length > 0) {
    gateFailures.push(
      `${concurrentVetoes.length} high-risk pair(s) would run concurrently: ` +
        concurrentVetoes
          .map((p) => `${p.pair} (score ${p.score}, ${p.signal})`)
          .join(', ')
    );
  }

  return {
    pairs: pairResults,
    waves,
    mergeOrder: order,
    firstWaveWidth,
    scheduleWidth,
    // Deprecated alias of firstWaveWidth, kept because external consumers read
    // it (see README). It tracks wave 1, NOT scheduleWidth — repointing it
    // would silently change the meaning of every existing reader.
    certifiedWidth: firstWaveWidth,
    backpressureWidth,
    recommendedWidth,
    signalsEvaluated,
    warnings,
    gateFailures,
    pullQueueNote: 'idle builders claim next unblocked',
  };
}

/**
 * Greedy largest set of pairwise-below-threshold tickets from ONE wave.
 * Build the conflict graph among that wave's tickets, then find a greedy
 * independent set. Nothing here is specific to wave 1 — it is called once for
 * wave 1 (firstWaveWidth) and once per wave (scheduleWidth).
 */
function computeWaveWidth(waveIds, pairResults, threshold) {
  if (waveIds.length === 0) return 0;

  // Build conflict adjacency set among this wave's tickets
  const conflicted = new Set();
  for (const pr of pairResults) {
    if (pr.score >= threshold || pr.hardVeto) {
      if (waveIds.includes(pr.a) && waveIds.includes(pr.b)) {
        conflicted.add(`${pr.a}|${pr.b}`);
        conflicted.add(`${pr.b}|${pr.a}`);
      }
    }
  }

  function hasConflict(id, chosen) {
    return chosen.some((c) => conflicted.has(`${id}|${c}`));
  }

  // Greedy: try each ticket as a starting point and build the largest set
  let best = 0;
  for (let start = 0; start < waveIds.length; start++) {
    const chosen = [];
    // Start from `start` index to vary greedy seed
    const order = [
      ...waveIds.slice(start),
      ...waveIds.slice(0, start),
    ];
    for (const id of order) {
      if (!hasConflict(id, chosen)) chosen.push(id);
    }
    if (chosen.length > best) best = chosen.length;
  }
  return best;
}
