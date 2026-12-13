/**
 * Signal 5: Semantic Graph Coupling.
 *
 * Pre-indexes CodeGraph edges scoped to (scopeIndex, edges) so O(|E|) indexing
 * happens once per forecast run without caching stale edges across separate runs.
 */

import { pairKey } from '@adlc/core';
import { createScopeIndex } from './scope-index.mjs';

const edgeIndexByScope = new WeakMap();

function addEndpoint(map, key, entry) {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(entry);
}

function indexEdges(index, edges) {
  let byEdges = edgeIndexByScope.get(index);
  if (!byEdges) {
    byEdges = new WeakMap();
    edgeIndexByScope.set(index, byEdges);
  }
  let cached = byEdges.get(edges);
  if (cached) return cached;

  const scores = [];
  const exactMap = new Map();
  const suffixMap = new Map();

  for (const edge of edges) {
    const src = edge.from ?? edge.source ?? edge.callerFile ?? edge.fromFile;
    const dst = edge.to ?? edge.target ?? edge.calleeFile ?? edge.toFile;
    if (!src || !dst) continue;
    const id = scores.length;
    const weight = typeof edge.weight === 'number' ? Math.min(1.0, edge.weight) : 1.0;
    scores.push(weight * 0.7);

    const srcEntry = [id, 1];
    const dstEntry = [id, 2];
    addEndpoint(exactMap, src, srcEntry);
    addEndpoint(exactMap, dst, dstEntry);
    addEndpoint(suffixMap, src, srcEntry);
    addEndpoint(suffixMap, dst, dstEntry);

    let pos = src.indexOf('/');
    while (pos !== -1) {
      const suf = src.slice(pos + 1);
      if (suf) addEndpoint(suffixMap, suf, srcEntry);
      pos = src.indexOf('/', pos + 1);
    }
    pos = dst.indexOf('/');
    while (pos !== -1) {
      const suf = dst.slice(pos + 1);
      if (suf) addEndpoint(suffixMap, suf, dstEntry);
      pos = dst.indexOf('/', pos + 1);
    }
  }

  const matchesByFiles = new WeakMap();

  function matchFiles(files) {
    let matched = matchesByFiles.get(files);
    if (matched) return matched;
    matched = new Map();
    for (const f of files) {
      const hit1 = suffixMap.get(f);
      if (hit1) {
        for (const [id, bit] of hit1) {
          matched.set(id, (matched.get(id) ?? 0) | bit);
        }
      }
      let pos = f.indexOf('/');
      while (pos !== -1) {
        const suf = f.slice(pos + 1);
        if (suf) {
          const hit2 = exactMap.get(suf);
          if (hit2) {
            for (const [id, bit] of hit2) {
              matched.set(id, (matched.get(id) ?? 0) | bit);
            }
          }
        }
        pos = f.indexOf('/', pos + 1);
      }
    }
    matchesByFiles.set(files, matched);
    return matched;
  }

  cached = { scores, matchFiles };
  byEdges.set(edges, cached);
  return cached;
}

/**
 * Returns graph coupling signal in [0, 0.7].
 * Detects semantic cross-ticket dependencies via pre-computed symbol/call graph
 * (e.g. Spanner Graph, mcp__spannercg, or graph coupling export).
 */
export function signalGraphCoupling(a, b, graphCouplingData, repoFiles, index = createScopeIndex(repoFiles)) {
  if (!graphCouplingData) return 0;
  const aFiles = index.files(a.scope);
  const bFiles = index.files(b.scope);

  // 1. Direct fileCoupling map: { "fileA|fileB": score }
  if (graphCouplingData.fileCoupling && typeof graphCouplingData.fileCoupling === 'object') {
    let maxCoupling = 0;
    for (const fa of aFiles) {
      for (const fb of bFiles) {
        if (fa === fb) continue;
        const s1 = graphCouplingData.fileCoupling[`${fa}|${fb}`] ?? graphCouplingData.fileCoupling[pairKey(fa, fb)];
        const s2 = graphCouplingData.fileCoupling[`${fb}|${fa}`];
        const val = Math.max(s1 ?? 0, s2 ?? 0);
        if (val > maxCoupling) maxCoupling = val;
      }
    }
    if (maxCoupling > 0) return Math.min(0.7, maxCoupling > 1 ? 0.7 : maxCoupling * 0.7);
  }

  // 2. Edges array: [{ from, to, weight? }] or [{ source, target, weight? }]
  const edges = Array.isArray(graphCouplingData.edges)
    ? graphCouplingData.edges
    : Array.isArray(graphCouplingData.links)
    ? graphCouplingData.links
    : Array.isArray(graphCouplingData)
    ? graphCouplingData
    : null;

  if (edges) {
    const { scores, matchFiles } = indexEdges(index, edges);
    const aMatches = matchFiles(aFiles);
    const bMatches = matchFiles(bFiles);
    let maxCoupling = 0;
    for (const [id, maskA] of aMatches) {
      const maskB = bMatches.get(id);
      if (!maskB) continue;
      if (((maskA & 1) && (maskB & 2)) || ((maskA & 2) && (maskB & 1))) {
        const score = scores[id];
        if (score > maxCoupling) maxCoupling = score;
      }
    }
    if (maxCoupling > 0) return maxCoupling;
  }

  return 0;
}
