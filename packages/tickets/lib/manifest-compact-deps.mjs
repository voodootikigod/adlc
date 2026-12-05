// manifest-compact-deps.mjs — partition selection, anchor + Ed25519 checkpoint
// retirement dependency closure, and crash-safe topological prune ordering.

import { conflict, invalid } from './errors.mjs';
import {
  compactedMatchesPinned,
  compactedMatchesRetained,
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

function addAbsentPin(pinnedByHolder, holder, segment, pin) {
  let list = pinnedByHolder.get(holder);
  if (!list) {
    list = [];
    pinnedByHolder.set(holder, list);
  }
  list.push({ segment, pin });
}

function addPresentPin(presentPinnedByHolder, holder, segment) {
  let set = presentPinnedByHolder.get(holder);
  if (!set) {
    set = new Set();
    presentPinnedByHolder.set(holder, set);
  }
  set.add(segment);
}

export function collectCheckpointRetirementDeps({ rootRaw, segmentRawByName, allSegments, key, publicKey }) {
  const pinnedByHolder = new Map();
  const presentPinnedByHolder = new Map();
  const proofsBySegment = new Map();
  const hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key);
  const allSegmentsSet = new Set(allSegments);

  if (hasEd25519Verifier) {
    const cpExtract = extractValidEpochCheckpoints({ rootRaw, segmentRawByName, key, publicKey });
    if (cpExtract.ok) {
      for (const cp of cpExtract.checkpoints) {
        if (cp.source !== 'epoch-checkpoint') continue;
        for (const [pinnedSeg, pinnedInfo] of Object.entries(cp.data.segments)) {
          if (allSegmentsSet.has(pinnedSeg)) {
            addPresentPin(presentPinnedByHolder, cp.segment, pinnedSeg);
          } else {
            addAbsentPin(pinnedByHolder, cp.segment, pinnedSeg, {
              kind: 'epoch',
              sha256: pinnedInfo.sha256,
              lines: pinnedInfo.lines,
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
      segProofs.set(rec.segment, {
        holder: segName,
        sha256: rec.sha256,
        lines: rec.entries,
        preEd25519Sha256: rec.preEd25519Sha256 ?? null,
        preEd25519Lines: rec.preEd25519Lines ?? null,
        isEd25519: parsed.isVerifiedEd25519,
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
        });
      }
    }
  }
  return { pinnedByHolder, presentPinnedByHolder, proofsBySegment };
}

function proverMatchesPin(prover, pin) {
  if (!prover || !pin) return false;
  if (pin.kind === 'epoch') return prover.isEd25519 && compactedMatchesPinned(prover, pin);
  return compactedMatchesRetained(prover, pin, { holderIsEd25519: pin.holderIsEd25519 });
}

function findProvingSegments(pinnedSeg, pin, candidatePool, proofsBySegment) {
  const out = [];
  for (const cand of candidatePool) {
    if (proverMatchesPin(proofsBySegment.get(cand)?.get(pinnedSeg), pin)) {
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
      const pins = pinnedByHolder.get(holder);
      if (!pins) continue;
      for (const { segment: pinnedSeg, pin } of pins) {
        if (findProvingSegments(pinnedSeg, pin, retainedSet, proofsBySegment).length > 0) continue;
        const removedProvers = findProvingSegments(pinnedSeg, pin, targetSet, proofsBySegment);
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
    const pins = pinnedByHolder.get(holder);
    if (!pins) return;
    for (const { segment: pinnedSeg, pin } of pins) {
      if (findProvingSegments(pinnedSeg, pin, retainedSet, proofsBySegment).length > 0) continue;
      const provers = findProvingSegments(pinnedSeg, pin, allSegments, proofsBySegment).sort(compareByUlid);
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

  // 2. Hard checkpoint retirement constraints: holders strictly before provers
  //    of already-absent segments (epoch checkpoints & compaction retained records).
  for (const seg of eligible) {
    const pins = pinnedByHolder.get(seg);
    if (!pins) continue;
    for (const { segment: pinnedSeg, pin } of pins) {
      if (findProvingSegments(pinnedSeg, pin, retainedSet, proofsBySegment).length > 0) continue;
      for (const prover of findProvingSegments(pinnedSeg, pin, eligible, proofsBySegment)) {
        addEdge(seg, prover);
      }
    }
  }

  // 3. On-disk pinned retained & unpruned compacted targets before their holders.
  for (const seg of eligible) {
    const presentPinned = presentPinnedByHolder.get(seg);
    if (presentPinned) {
      for (const pinnedSeg of presentPinned) {
        addEdge(pinnedSeg, seg);
      }
    }
    const segProofs = proofsBySegment.get(seg);
    if (segProofs) {
      for (const provedSeg of segProofs.keys()) {
        addEdge(provedSeg, seg);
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
