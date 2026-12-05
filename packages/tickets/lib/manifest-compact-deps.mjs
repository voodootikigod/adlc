// manifest-compact-deps.mjs — partition selection, anchor + Ed25519 checkpoint
// retirement dependency closure, and crash-safe topological prune ordering.

import { conflict, invalid } from './errors.mjs';
import {
  compactedMatchesPinned,
  parseAndValidateCompactionSegment,
  parseRawManifestEntries,
} from './manifest-compaction-verify.mjs';
import {
  extractValidEpochCheckpoints,
  isEd25519PrivateKey,
  ulidOf,
} from './manifest-primitives.mjs';

export function compareByUlid(a, b) {
  const ua = ulidOf(a);
  const ub = ulidOf(b);
  if (ua !== ub) return ua < ub ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function collectCheckpointRetirementDeps({ rootRaw, segmentRawByName, allSegments, key, publicKey }) {
  const pinnedByHolder = new Map();
  const presentPinnedByHolder = new Map();
  const proofsBySegment = new Map();
  const hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key);
  if (!hasEd25519Verifier) return { pinnedByHolder, presentPinnedByHolder, proofsBySegment };

  const allSegmentsSet = new Set(allSegments);
  const cpExtract = extractValidEpochCheckpoints({ rootRaw, segmentRawByName, key, publicKey });
  if (cpExtract.ok) {
    for (const cp of cpExtract.checkpoints) {
      for (const [pinnedSeg, pinnedInfo] of Object.entries(cp.data.segments)) {
        const targetMap = allSegmentsSet.has(pinnedSeg) ? presentPinnedByHolder : pinnedByHolder;
        let holderPins = targetMap.get(cp.segment);
        if (!holderPins) {
          holderPins = new Map();
          targetMap.set(cp.segment, holderPins);
        }
        holderPins.set(pinnedSeg, pinnedInfo);
      }
    }
  }

  for (const [segName, raw] of segmentRawByName.entries()) {
    const entries = parseRawManifestEntries(raw);
    const parsed = parseAndValidateCompactionSegment(segName, entries, { key, publicKey, requireEd25519: true });
    if (!parsed.ok || !parsed.isCompaction) continue;
    const segProofs = new Map();
    for (const rec of parsed.compactedRecords) {
      segProofs.set(rec.segment, {
        sha256: rec.sha256,
        lines: rec.entries,
        preEd25519Sha256: rec.preEd25519Sha256 ?? null,
        preEd25519Lines: rec.preEd25519Lines ?? null,
      });
    }
    proofsBySegment.set(segName, segProofs);
  }
  return { pinnedByHolder, presentPinnedByHolder, proofsBySegment };
}

function findProvingSegments(pinnedSeg, pinnedInfo, candidatePool, proofsBySegment) {
  const out = [];
  for (const cand of candidatePool) {
    if (compactedMatchesPinned(proofsBySegment.get(cand)?.get(pinnedSeg), pinnedInfo)) {
      out.push(cand);
    }
  }
  return out;
}

export function selectCompactionPartitions(
  allSegments,
  segInfoMap,
  { openLineage, keepRecent, explicitSegments, checkpointDeps = null },
) {
  const pinnedByHolder = checkpointDeps?.pinnedByHolder ?? new Map();
  const proofsBySegment = checkpointDeps?.proofsBySegment ?? new Map();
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
      const pinnedMap = pinnedByHolder.get(holder);
      if (!pinnedMap) continue;
      for (const [pinnedSeg, pinnedInfo] of pinnedMap.entries()) {
        if (findProvingSegments(pinnedSeg, pinnedInfo, retainedSet, proofsBySegment).length > 0) continue;
        const removedProvers = findProvingSegments(pinnedSeg, pinnedInfo, targetSet, proofsBySegment);
        const culpable = removedProvers[0] ?? [...targetSet][0];
        throw conflict(
          'CHECKPOINT_DEPENDENCY',
          `cannot compact segment ${culpable}: retained checkpoint ${holder} depends on its compaction record for ${pinnedSeg}`,
        );
      }
    }
    const eligible = [...explicitSegments].sort(compareByUlid);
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
    const pinnedMap = pinnedByHolder.get(holder);
    if (!pinnedMap) return;
    for (const [pinnedSeg, pinnedInfo] of pinnedMap.entries()) {
      if (findProvingSegments(pinnedSeg, pinnedInfo, retainedSet, proofsBySegment).length > 0) continue;
      const provers = findProvingSegments(pinnedSeg, pinnedInfo, allSegments, proofsBySegment).sort(compareByUlid);
      const chosen = provers.at(-1);
      if (chosen && !retainedSet.has(chosen)) {
        addRetained(chosen, 'checkpoint-dependency');
        queue.push(chosen);
      }
    }
  };

  protectPinnedForHolder('root');
  while (queue.length > 0) {
    const cur = queue.shift();
    const anchorSeg = segInfoMap.get(cur)?.firstAnchor?.segment;
    if (anchorSeg && anchorSeg !== 'root' && segInfoMap.has(anchorSeg) && !retainedSet.has(anchorSeg)) {
      addRetained(anchorSeg, 'anchor-dependency');
      queue.push(anchorSeg);
    }
    protectPinnedForHolder(cur);
  }

  const eligible = allSegments.filter((s) => !retainedSet.has(s)).sort(compareByUlid);
  const skippedSegments = [...skippedMap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([segment, reason]) => ({ segment, reason }));
  return { eligible, retainedSet, skippedSegments };
}

export function computePruneOrder(eligible, segInfoMap, retainedSet, checkpointDeps) {
  const eligibleSet = new Set(eligible);
  // Edge u -> v means "u depends on v", so u MUST be pruned strictly BEFORE v.
  const depsOf = new Map(eligible.map((s) => [s, new Set()]));
  const dependentsOf = new Map(eligible.map((s) => [s, new Set()]));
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
  const addEdge = (u, v) => {
    if (u === v || !eligibleSet.has(u) || !eligibleSet.has(v)) return;
    if (depsOf.get(u).has(v) || canReach(v, u)) return;
    depsOf.get(u).add(v);
    dependentsOf.get(v).add(u);
  };

  const pinnedByHolder = checkpointDeps?.pinnedByHolder ?? new Map();
  const presentPinnedByHolder = checkpointDeps?.presentPinnedByHolder ?? new Map();
  const proofsBySegment = checkpointDeps?.proofsBySegment ?? new Map();

  // 1. Hard anchor constraints first: children strictly before anchor ancestors.
  for (const seg of eligible) {
    const anchorSeg = segInfoMap.get(seg)?.firstAnchor?.segment;
    if (anchorSeg && anchorSeg !== 'root' && eligibleSet.has(anchorSeg)) {
      addEdge(seg, anchorSeg);
    }
  }

  // 2. Checkpoint retirement constraints: holders before provers of already-absent
  //    segments, and on-disk pinned pre-Ed25519 segments before holders attesting them.
  for (const seg of eligible) {
    const pinnedMap = pinnedByHolder.get(seg);
    if (pinnedMap) {
      for (const [pinnedSeg, pinnedInfo] of pinnedMap.entries()) {
        if (findProvingSegments(pinnedSeg, pinnedInfo, retainedSet, proofsBySegment).length > 0) continue;
        for (const prover of findProvingSegments(pinnedSeg, pinnedInfo, eligible, proofsBySegment)) {
          addEdge(seg, prover);
        }
      }
    }
    const presentPinned = presentPinnedByHolder.get(seg);
    if (presentPinned) {
      for (const pinnedSeg of presentPinned.keys()) {
        addEdge(pinnedSeg, seg);
      }
    }
    const segProofs = proofsBySegment.get(seg);
    if (segProofs) {
      for (const provedSeg of segProofs.keys()) {
        if (segInfoMap.get(provedSeg)?.preEd25519Lines > 0) {
          addEdge(provedSeg, seg);
        }
      }
    }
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
  for (const seg of eligible) {
    if (!order.includes(seg)) order.push(seg);
  }
  return order;
}
