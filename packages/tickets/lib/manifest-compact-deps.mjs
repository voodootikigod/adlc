// manifest-compact-deps.mjs — partition selection, anchor + checkpoint
// retirement dependency closure, hard-cycle detection, and crash-safe
// topological prune ordering.

import { conflict, invalid, operational } from './errors.mjs';
import {
  compactedMatchesPinned,
  compactedMatchesRetained,
  parseAndValidateCompactionSegment,
  parseRawManifestEntries,
} from './manifest-compaction-verify.mjs';
import { extractValidEpochCheckpoints, isEd25519PrivateKey, ulidOf } from './manifest-primitives.mjs';

export function compareByUlid(a, b) {
  const ua = ulidOf(a);
  const ub = ulidOf(b);
  if (ua !== ub) return ua < ub ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function addAbsentPin(map, holder, segment, pin) {
  const list = map.get(holder);
  if (list) list.push({ segment, pin });
  else map.set(holder, [{ segment, pin }]);
}

function addPresentPin(map, holder, segment) {
  const set = map.get(holder);
  if (set) set.add(segment);
  else map.set(holder, new Set([segment]));
}

export function collectCheckpointRetirementDeps({
  rootRaw, segmentRawByName, allSegments, key, publicKey, forestSawEd25519 = false,
}) {
  const pinnedByHolder = new Map();
  const presentPinnedByHolder = new Map();
  const proofsBySegment = new Map();
  const hasHmacKey = key !== null && !isEd25519PrivateKey(key);
  const hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key);
  const allSegmentsSet = new Set(allSegments);
  const attestedSegments = new Set();

  if (hasEd25519Verifier) {
    const cpExtract = extractValidEpochCheckpoints({ rootRaw, segmentRawByName, key, publicKey });
    if (cpExtract.ok) {
      for (const cp of cpExtract.checkpoints) {
        for (const [pinnedSeg, pinnedInfo] of Object.entries(cp.data.segments)) {
          if (allSegmentsSet.has(pinnedSeg)) {
            attestedSegments.add(pinnedSeg);
            if (cp.source === 'epoch-checkpoint') addPresentPin(presentPinnedByHolder, cp.segment, pinnedSeg);
          } else if (cp.source === 'epoch-checkpoint') {
            addAbsentPin(pinnedByHolder, cp.segment, pinnedSeg, {
              kind: 'epoch', sha256: pinnedInfo.sha256, lines: pinnedInfo.lines,
            });
          }
        }
      }
    }
  }

  for (const [segName, raw] of segmentRawByName.entries()) {
    const entries = parseRawManifestEntries(raw);
    const parsed = parseAndValidateCompactionSegment(segName, entries, { key, publicKey, requireEd25519: false });
    if (!parsed.ok || !parsed.isCompaction) continue;

    const segProofs = new Map();
    for (const rec of parsed.compactedRecords) {
      if (parsed.isVerifiedEd25519 && allSegmentsSet.has(rec.segment)) attestedSegments.add(rec.segment);
      segProofs.set(rec.segment, {
        holder: segName,
        sha256: rec.sha256,
        lines: rec.entries,
        preEd25519Sha256: rec.preEd25519Sha256 ?? null,
        preEd25519Lines: rec.preEd25519Lines ?? null,
        isEd25519: parsed.isVerifiedEd25519,
        isHmac: parsed.isVerifiedHmac,
        hasSigField: parsed.hasSigField,
      });
    }
    proofsBySegment.set(segName, segProofs);

    for (const rec of parsed.retainedRecords) {
      if (allSegmentsSet.has(rec.segment)) {
        addPresentPin(presentPinnedByHolder, segName, rec.segment);
      } else {
        addAbsentPin(pinnedByHolder, segName, rec.segment, {
          kind: 'retained',
          entries: rec.entries,
          sha256: rec.sha256,
          preEd25519Lines: Number.isInteger(rec.preEd25519Lines) && rec.preEd25519Lines >= 1 ? rec.preEd25519Lines : null,
          preEd25519Sha256: rec.preEd25519Sha256 ?? null,
          holderIsEd25519: parsed.isVerifiedEd25519,
          holderIsHmac: parsed.isVerifiedHmac,
          holderHasSig: parsed.isVerifiedHmac || parsed.hasSigField,
        });
      }
    }
  }
  return {
    pinnedByHolder,
    presentPinnedByHolder,
    proofsBySegment,
    hasHmacKey,
    requireEd25519OrAttested: hasEd25519Verifier && forestSawEd25519,
    attestedSegments,
  };
}

function proverMatchesPin(prover, pin, checkpointDeps) {
  if (!prover || !pin) return false;
  if (pin.kind === 'epoch') return prover.isEd25519 && compactedMatchesPinned(prover, pin);
  return compactedMatchesRetained(prover, pin, {
    holderIsEd25519: pin.holderIsEd25519,
    holderIsHmac: pin.holderIsHmac,
    holderHasSig: pin.holderHasSig,
    hasHmacKey: Boolean(checkpointDeps?.hasHmacKey),
    requireEd25519OrAttested: Boolean(checkpointDeps?.requireEd25519OrAttested),
    attestedSegments: checkpointDeps?.attestedSegments ?? null,
  });
}

function findProvingSegments(pinnedSeg, pin, candidatePool, checkpointDeps) {
  const proofsBySegment = checkpointDeps?.proofsBySegment ?? new Map();
  const out = [];
  for (const cand of candidatePool) {
    if (proverMatchesPin(proofsBySegment.get(cand)?.get(pinnedSeg), pin, checkpointDeps)) out.push(cand);
  }
  return out;
}

function buildHardPruneGraph(eligible, segInfoMap, retainedSet, checkpointDeps) {
  const eligibleSet = new Set(eligible);
  // Edge u -> v means "u depends on v", so u MUST be pruned strictly BEFORE v.
  const depsOf = new Map(eligible.map((s) => [s, new Set()]));
  const dependentsOf = new Map(eligible.map((s) => [s, new Set()]));
  const addHardEdge = (u, v) => {
    if (u === v || !eligibleSet.has(u) || !eligibleSet.has(v)) return;
    depsOf.get(u).add(v);
    dependentsOf.get(v).add(u);
  };

  // Phase 1 (hard): anchor children strictly before anchor ancestors.
  for (const seg of eligible) {
    const anchorSeg = segInfoMap.get(seg)?.firstAnchor?.segment;
    if (anchorSeg && anchorSeg !== 'root' && eligibleSet.has(anchorSeg)) addHardEdge(seg, anchorSeg);
  }

  // Phase 2 (hard): holders of absent-segment pins strictly before their provers.
  const pinnedByHolder = checkpointDeps?.pinnedByHolder ?? new Map();
  for (const seg of eligible) {
    for (const { segment: pinnedSeg, pin } of pinnedByHolder.get(seg) ?? []) {
      if (findProvingSegments(pinnedSeg, pin, retainedSet, checkpointDeps).length > 0) continue;
      for (const prover of findProvingSegments(pinnedSeg, pin, eligible, checkpointDeps)) {
        addHardEdge(seg, prover);
      }
    }
  }
  return { eligibleSet, depsOf, dependentsOf };
}

function findGraphCycle(nodes, depsOf) {
  const ordered = [...nodes].sort(compareByUlid);
  const state = new Map(); // 1 = on active path, 2 = fully explored
  for (const start of ordered) {
    if (state.has(start)) continue;
    const path = [start];
    const frames = [{ node: start, nexts: [...(depsOf.get(start) ?? [])].sort(compareByUlid), idx: 0 }];
    state.set(start, 1);
    while (frames.length > 0) {
      const top = frames[frames.length - 1];
      if (top.idx >= top.nexts.length) {
        frames.pop();
        path.pop();
        state.set(top.node, 2);
        continue;
      }
      const next = top.nexts[top.idx];
      top.idx += 1;
      const st = state.get(next);
      if (st === 1) return path.slice(path.indexOf(next));
      if (st === undefined) {
        state.set(next, 1);
        path.push(next);
        frames.push({ node: next, nexts: [...(depsOf.get(next) ?? [])].sort(compareByUlid), idx: 0 });
      }
    }
  }
  return null;
}

export function selectCompactionPartitions(
  allSegments,
  segInfoMap,
  { openLineage, keepRecent, explicitSegments, checkpointDeps = null },
) {
  const pinnedByHolder = checkpointDeps?.pinnedByHolder ?? new Map();
  const retainedSet = new Set();
  const skippedMap = new Map();
  const addRetained = (name, reason) => {
    retainedSet.add(name);
    if (!skippedMap.has(name)) skippedMap.set(name, reason);
  };

  if (explicitSegments !== null) {
    const validSet = new Set(allSegments);
    for (const seg of explicitSegments) {
      if (!validSet.has(seg)) throw invalid('UNKNOWN_SEGMENT', `segment not found in manifest.d/: ${seg}`);
      if (seg === openLineage) throw conflict('SEGMENT_IN_USE', `cannot compact active lineage segment ${openLineage}`);
    }
    const targetSet = new Set(explicitSegments);
    for (const seg of allSegments) {
      if (!targetSet.has(seg)) retainedSet.add(seg);
    }
    const queue = [...retainedSet];
    const visited = new Set(retainedSet);
    while (queue.length > 0) {
      const cur = queue.shift();
      const anchorSeg = segInfoMap.get(cur)?.firstAnchor?.segment;
      if (anchorSeg && anchorSeg !== 'root' && segInfoMap.has(anchorSeg)) {
        if (targetSet.has(anchorSeg)) {
          throw conflict('ANCHOR_DEPENDENCY', `cannot compact segment ${anchorSeg}: retained segment ${cur} anchors into it`);
        }
        if (!visited.has(anchorSeg)) {
          visited.add(anchorSeg);
          queue.push(anchorSeg);
        }
      }
    }
    for (const holder of ['root', ...retainedSet]) {
      for (const { segment: pinnedSeg, pin } of pinnedByHolder.get(holder) ?? []) {
        if (findProvingSegments(pinnedSeg, pin, retainedSet, checkpointDeps).length > 0) continue;
        const removedProvers = findProvingSegments(pinnedSeg, pin, targetSet, checkpointDeps);
        const culpable = removedProvers[0] ?? [...targetSet][0];
        throw conflict(
          'CHECKPOINT_DEPENDENCY',
          `cannot compact segment ${culpable}: retained checkpoint ${holder} depends on its compaction record for ${pinnedSeg}`,
        );
      }
    }
    const eligible = [...explicitSegments].sort(compareByUlid);
    const { depsOf } = buildHardPruneGraph(eligible, segInfoMap, retainedSet, checkpointDeps);
    const cycle = findGraphCycle(eligible, depsOf);
    if (cycle) {
      throw conflict('CHECKPOINT_DEPENDENCY', `cannot compact cyclic dependency group [${cycle.join(' -> ')}]: no crash-safe prune order exists`);
    }
    const skippedSegments = [...retainedSet].sort().map((segment) => ({ segment, reason: segment === openLineage ? 'open-lineage' : 'not-selected' }));
    return { eligible, retainedSet, skippedSegments };
  }

  if (openLineage && segInfoMap.has(openLineage)) addRetained(openLineage, 'open-lineage');
  const candidates = allSegments.filter((s) => !retainedSet.has(s)).sort(compareByUlid);
  if (keepRecent > 0) {
    for (const seg of candidates.slice(-keepRecent)) addRetained(seg, 'keep-recent');
  }

  const queue = [...retainedSet];
  const protectPinnedForHolder = (holder) => {
    for (const { segment: pinnedSeg, pin } of pinnedByHolder.get(holder) ?? []) {
      if (findProvingSegments(pinnedSeg, pin, retainedSet, checkpointDeps).length > 0) continue;
      const chosen = findProvingSegments(pinnedSeg, pin, allSegments, checkpointDeps).sort(compareByUlid).at(-1);
      if (chosen && !retainedSet.has(chosen)) {
        addRetained(chosen, 'checkpoint-dependency');
        queue.push(chosen);
      }
    }
  };
  const drainClosure = () => {
    while (queue.length > 0) {
      const cur = queue.shift();
      const anchorSeg = segInfoMap.get(cur)?.firstAnchor?.segment;
      if (anchorSeg && anchorSeg !== 'root' && segInfoMap.has(anchorSeg) && !retainedSet.has(anchorSeg)) {
        addRetained(anchorSeg, 'anchor-dependency');
        queue.push(anchorSeg);
      }
      protectPinnedForHolder(cur);
    }
  };

  protectPinnedForHolder('root');
  drainClosure();

  for (;;) {
    const eligibleNow = allSegments.filter((s) => !retainedSet.has(s)).sort(compareByUlid);
    const { depsOf } = buildHardPruneGraph(eligibleNow, segInfoMap, retainedSet, checkpointDeps);
    const cycle = findGraphCycle(eligibleNow, depsOf);
    if (!cycle) break;
    const chosen = [...cycle].sort(compareByUlid).at(-1);
    addRetained(chosen, 'checkpoint-dependency');
    queue.push(chosen);
    drainClosure();
  }

  const eligible = allSegments.filter((s) => !retainedSet.has(s)).sort(compareByUlid);
  const skippedSegments = [...skippedMap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([segment, reason]) => ({ segment, reason }));
  return { eligible, retainedSet, skippedSegments };
}

export function computePruneOrder(eligible, segInfoMap, retainedSet, checkpointDeps) {
  const { eligibleSet, depsOf, dependentsOf } = buildHardPruneGraph(eligible, segInfoMap, retainedSet, checkpointDeps);
  const hardCycle = findGraphCycle(eligible, depsOf);
  if (hardCycle) {
    throw operational('PRUNE_ORDER_CYCLE', `cannot compute crash-safe prune order: cyclic hard dependencies [${hardCycle.join(' -> ')}]`);
  }

  const canReach = (start, target) => {
    const stack = [start];
    const seen = new Set();
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur === target) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const next of depsOf.get(cur) ?? []) stack.push(next);
    }
    return false;
  };
  const addSoftEdge = (u, v) => {
    if (u === v || !eligibleSet.has(u) || !eligibleSet.has(v)) return;
    if (depsOf.get(u).has(v) || canReach(v, u)) return;
    depsOf.get(u).add(v);
    dependentsOf.get(v).add(u);
  };

  // Phase 3 (soft): on-disk pinned retained & unpruned compacted targets before their holders.
  const presentPinnedByHolder = checkpointDeps?.presentPinnedByHolder ?? new Map();
  const proofsBySegment = checkpointDeps?.proofsBySegment ?? new Map();
  for (const seg of eligible) {
    for (const pinnedSeg of presentPinnedByHolder.get(seg) ?? []) addSoftEdge(pinnedSeg, seg);
    for (const provedSeg of proofsBySegment.get(seg)?.keys() ?? []) addSoftEdge(provedSeg, seg);
  }

  const inDegree = new Map(eligible.map((s) => [s, dependentsOf.get(s).size]));
  const ready = eligible.filter((s) => inDegree.get(s) === 0).sort(compareByUlid).reverse();
  const order = [];
  while (ready.length > 0) {
    const cur = ready.shift();
    order.push(cur);
    for (const dep of depsOf.get(cur)) {
      const next = inDegree.get(dep) - 1;
      inDegree.set(dep, next);
      if (next === 0) {
        ready.push(dep);
        ready.sort(compareByUlid).reverse();
      }
    }
  }
  if (order.length !== eligible.length) {
    throw operational('PRUNE_ORDER_CYCLE', 'cannot compute crash-safe prune order: topological sort incomplete');
  }
  return order;
}
