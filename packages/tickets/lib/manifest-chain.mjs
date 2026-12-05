// manifest-chain.mjs — chain verification, anchor resolution, ordering,
// and signed/Ed25519 era monotonicity checks for ADLC gate manifests.

import { sha256 } from './canonical.mjs';
import {
  SIG_ALG_ED25519,
  isEd25519PrivateKey,
  entrySigValid,
} from './manifest-crypto.mjs';
import { ulidOf } from './manifest-layout.mjs';

export function resolveAnchor(anchor, chainsBySeq, rootExists) {
  if (anchor === null) {
    if (rootExists) return { ok: false, reason: 'anchor: null is not permitted once a root exists' };
    return { ok: true };
  }
  if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) {
    return { ok: false, reason: 'anchor must be an object or null' };
  }
  const { segment, seq, lineHash } = anchor;
  if (typeof segment !== 'string' || segment === '') {
    return { ok: false, reason: 'anchor.segment must be a non-empty string' };
  }
  if (!Number.isInteger(seq) || seq < 1) {
    return { ok: false, reason: 'anchor.seq must be a positive integer' };
  }
  if (typeof lineHash !== 'string' || lineHash === '') {
    return { ok: false, reason: 'anchor.lineHash must be a non-empty string' };
  }
  const target = chainsBySeq.get(segment);
  if (!target) return { ok: false, reason: `dangling anchor: no such segment '${segment}' in the forest` };
  const rawLine = target.get(seq);
  if (rawLine === undefined) return { ok: false, reason: `dangling anchor: segment '${segment}' has no entry with seq ${seq}` };
  if (sha256(rawLine) !== lineHash) return { ok: false, reason: `anchor lineHash mismatch for '${segment}' seq ${seq}` };
  return { ok: true };
}

export function detectAnchorCycle(anchorBySegment) {
  const state = new Map();
  for (const start of anchorBySegment.keys()) {
    if (state.get(start) === 'done') continue;
    const path = [];
    let current = start;
    while (current !== undefined) {
      if (state.get(current) === 'visiting') return { ok: false, segment: current };
      if (state.get(current) === 'done') break;
      if (!anchorBySegment.has(current)) break;
      state.set(current, 'visiting');
      path.push(current);
      const anchor = anchorBySegment.get(current);
      current = anchor === null ? undefined : anchor.segment;
    }
    for (const seg of path) state.set(seg, 'done');
  }
  return { ok: true };
}

export function orderSegmentNames(segmentNames, anchorBySegment) {
  const depthCache = new Map();
  function depthOf(name, seen = new Set()) {
    if (depthCache.has(name)) return depthCache.get(name);
    if (seen.has(name)) return 0;
    seen.add(name);
    const anchor = anchorBySegment.get(name);
    const target = anchor?.segment;
    const depth = target && target !== 'root' && anchorBySegment.has(target) ? depthOf(target, seen) + 1 : 0;
    depthCache.set(name, depth);
    return depth;
  }

  return [...segmentNames].sort((a, b) => {
    const depthDiff = depthOf(a) - depthOf(b);
    if (depthDiff !== 0) return depthDiff;
    const aa = anchorBySegment.get(a);
    const bb = anchorBySegment.get(b);
    const aSeg = aa?.segment ?? '';
    const bSeg = bb?.segment ?? '';
    if (aSeg !== bSeg) return aSeg < bSeg ? -1 : 1;
    const aSeq = aa?.seq ?? 0;
    const bSeq = bb?.seq ?? 0;
    if (aSeq !== bSeq) return aSeq - bSeq;
    const aUlid = ulidOf(a);
    const bUlid = ulidOf(b);
    if (aUlid !== bUlid) return aUlid < bUlid ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

export function checkForestSignedEra({
  declaredAuth = null,
  rootEmpty = false,
  rootCutover = false,
  segmentNames,
  anchorBySegment,
  rootSawSigned,
  rootFirstUnsigned = null,
  segmentResults,
}) {
  if (declaredAuth === 'keyed' && !rootSawSigned && rootFirstUnsigned) {
    return { ok: false, segment: 'root', firstUnsigned: rootFirstUnsigned };
  }
  const ordered = orderSegmentNames(segmentNames, anchorBySegment);
  const anySegmentSigned = ordered.some((name) => Boolean(segmentResults.get(name)?.sawSignedEntry));
  const keyedForest =
    declaredAuth === 'keyed' ||
    (declaredAuth === null && Boolean(rootCutover) && Boolean(rootSawSigned)) ||
    (declaredAuth !== 'keyless' && Boolean(rootEmpty) && anySegmentSigned);
  const signedSegments = new Set();
  for (const name of ordered) {
    const res = segmentResults.get(name);
    const anchor = anchorBySegment.get(name);
    const parentSeg = anchor && anchor.segment !== 'root' ? anchor.segment : null;
    const parentInSignedEra = keyedForest || (parentSeg !== null && signedSegments.has(parentSeg));
    if (parentInSignedEra && res?.firstUnsigned) {
      return { ok: false, segment: name, firstUnsigned: res.firstUnsigned };
    }
    if (parentInSignedEra || res?.sawSignedEntry) {
      signedSegments.add(name);
    }
  }
  return { ok: true };
}

export function checkForestEd25519Era({
  segmentNames,
  anchorBySegment,
  rootSawEd25519,
  rootNonEd25519Count = 0,
  segmentResults,
  forestSawEd25519 = false,
  attestedSegments = null,
}) {
  const ordered = orderSegmentNames(segmentNames, anchorBySegment);
  const ed25519InheritedSegments = new Set();
  for (const name of ordered) {
    const res = segmentResults.get(name);
    const anchor = anchorBySegment.get(name);
    const parentSeg = anchor && anchor.segment !== 'root' ? anchor.segment : null;
    const parentRes = parentSeg !== null ? segmentResults.get(parentSeg) : null;
    const parentInEd25519Era =
      (anchor?.segment === 'root' && Boolean(rootSawEd25519) && anchor.seq > rootNonEd25519Count) ||
      (parentSeg !== null && (
        ed25519InheritedSegments.has(parentSeg) ||
        (Boolean(parentRes?.sawEd25519Entry) && anchor.seq > (parentRes?.nonEd25519Count ?? 0))
      ));
    if (parentInEd25519Era && res?.firstNonEd25519) {
      return { ok: false, segment: name, firstNonEd25519: res.firstNonEd25519 };
    }
    if (forestSawEd25519 && res?.firstNonEd25519 && !(attestedSegments && attestedSegments.has(name))) {
      return { ok: false, segment: name, firstNonEd25519: res.firstNonEd25519, unattested: true };
    }
    if (parentInEd25519Era) {
      ed25519InheritedSegments.add(name);
    }
  }
  return { ok: true };
}

export function isUnsignedKeyedRoot(declaredAuth, _key, _requireSignatures, rootResult) {
  return (
    declaredAuth === 'keyed' &&
    Boolean(rootResult?.valid) &&
    rootResult.count > 0 &&
    !rootResult.sawSignedEntry &&
    !rootResult.sawSigField &&
    rootResult.firstUnsigned !== null
  );
}

export function verifyChain(
  nonEmpty,
  {
    key = null,
    publicKey = null,
    requireSignatures = false,
    anchorOnFirst = false,
    allowPreEd25519Only = false,
  } = {},
) {
  if (nonEmpty.length === 0) {
    if (anchorOnFirst) {
      return {
        valid: false,
        message: 'empty segment file has no first entry to carry the required anchor',
        count: 0,
        signed: false,
        break: { seq: null, lineNo: null, reason: 'empty segment file' },
        lastRawLine: null,
        firstAnchor: undefined,
        sawSignedEntry: false,
        firstUnsigned: null,
        sawEd25519Entry: false,
        firstNonEd25519: null,
        sawSigField: false,
        nonEd25519Count: 0,
      };
    }
    return {
      valid: true,
      message: 'empty manifest',
      count: 0,
      signed: false,
      break: null,
      lastRawLine: null,
      firstAnchor: undefined,
      sawSignedEntry: false,
      firstUnsigned: null,
      sawEd25519Entry: false,
      firstNonEd25519: null,
      sawSigField: false,
      nonEd25519Count: 0,
    };
  }

  const hasHmacKey = key !== null && !isEd25519PrivateKey(key);
  const hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key);
  const hasAnyVerifier = hasHmacKey || hasEd25519Verifier;

  let prevRawLine = null;
  let prevSeq = null;
  let firstAnchor;
  let seenSignedEntry = false;
  let seenSigField = false;
  let seenEd25519Entry = false;
  let firstUnsigned = null;
  let firstNonEd25519 = null;
  let nonEd25519Count = 0;

  for (const { line, lineNo } of nonEmpty) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return fail(lineNo - 1, { seq: null, lineNo, reason: 'malformed JSON' }, `chain broken at line ${lineNo}: malformed JSON`);
    }

    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return fail(lineNo - 1, { seq: null, lineNo, reason: 'entry must be an object' }, `chain broken at line ${lineNo}: entry must be an object`);
    }

    if (!Number.isInteger(entry.seq) || entry.seq < 1) {
      return fail(lineNo - 1, { seq: entry.seq ?? null, lineNo, reason: 'invalid seq' }, `chain broken at line ${lineNo}: seq must be a positive integer`);
    }

    const isFirst = prevRawLine === null;

    if (isFirst) {
      if (entry.prev !== null) {
        return fail(0, { seq: entry.seq, lineNo, reason: 'first entry prev must be null' }, `chain broken at seq ${entry.seq} (line ${lineNo}): first entry prev must be null`);
      }
    } else {
      const expected = sha256(prevRawLine);
      if (entry.prev !== expected) {
        return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'prev hash mismatch' }, `chain broken at seq ${entry.seq} (line ${lineNo}): prev hash mismatch`);
      }
    }

    if (isFirst) {
      if (entry.seq !== 1) {
        return fail(0, { seq: entry.seq, lineNo, reason: 'first entry seq must be 1' }, `chain broken at seq ${entry.seq} (line ${lineNo}): first entry seq must be 1`);
      }
    } else if (entry.seq !== prevSeq + 1) {
      return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'seq not contiguous' }, `chain broken at seq ${entry.seq} (line ${lineNo}): seq must be contiguous (+1 from previous)`);
    }

    const hasAnchor = Object.hasOwn(entry, 'anchor');
    if (isFirst) {
      firstAnchor = hasAnchor ? entry.anchor : undefined;
      if (anchorOnFirst && !hasAnchor) {
        return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'segment first entry missing required anchor field' }, `chain broken at seq ${entry.seq} (line ${lineNo}): segment first entry missing required anchor field`);
      }
      if (!anchorOnFirst && hasAnchor) {
        return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'root entry must not carry an anchor field' }, `chain broken at seq ${entry.seq} (line ${lineNo}): root entry must not carry an anchor field`);
      }
    } else if (hasAnchor) {
      return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'only a segment\'s first entry may carry an anchor field' }, `chain broken at seq ${entry.seq} (line ${lineNo}): only a segment's first entry may carry an anchor field`);
    }

    const hasSig = entry.sig !== undefined && entry.sig !== null;
    const hasNonEmptyStringSig = typeof entry.sig === 'string' && entry.sig.length > 0;

    if (hasAnyVerifier) {
      if (entry.sigAlg === SIG_ALG_ED25519) {
        if (!hasSig) {
          return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'unsigned entry' }, `chain broken at seq ${entry.seq} (line ${lineNo}): unsigned entry`);
        }
        if (!entrySigValid(key, entry, { publicKey })) {
          return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'signature invalid' }, `chain broken at seq ${entry.seq} (line ${lineNo}): signature invalid`);
        }
        seenSignedEntry = true;
        seenSigField = true;
        seenEd25519Entry = true;
      } else if (entry.sigAlg !== undefined) {
        return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'signature invalid' }, `chain broken at seq ${entry.seq} (line ${lineNo}): unsupported signature algorithm`);
      } else {
        if (seenEd25519Entry) {
          return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'downgrade after ed25519 entry' }, `chain broken at seq ${entry.seq} (line ${lineNo}): non-ed25519 entry after ed25519 era`);
        }
        if (firstNonEd25519 === null) firstNonEd25519 = { seq: entry.seq, lineNo };
        nonEd25519Count += 1;
        if (!hasSig) {
          if (firstUnsigned === null) firstUnsigned = { seq: entry.seq, lineNo };
          if (hasHmacKey) {
            const toleratedLegacyPrefix = !requireSignatures && !seenSignedEntry;
            if (!toleratedLegacyPrefix) {
              return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'unsigned entry' }, `chain broken at seq ${entry.seq} (line ${lineNo}): unsigned entry`);
            }
          } else if (seenSigField) {
            return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'unsigned entry' }, `chain broken at seq ${entry.seq} (line ${lineNo}): unsigned entry`);
          }
        } else {
          if (!hasNonEmptyStringSig) {
            return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'signature invalid' }, `chain broken at seq ${entry.seq} (line ${lineNo}): signature invalid`);
          }
          seenSigField = true;
          if (hasHmacKey) {
            if (!entrySigValid(key, entry, { publicKey })) {
              return fail(lineNo - 1, { seq: entry.seq, lineNo, reason: 'signature invalid' }, `chain broken at seq ${entry.seq} (line ${lineNo}): signature invalid`);
            }
            seenSignedEntry = true;
          }
        }
      }
    } else {
      if (entry.sigAlg !== SIG_ALG_ED25519) {
        if (firstNonEd25519 === null) firstNonEd25519 = { seq: entry.seq, lineNo };
        nonEd25519Count += 1;
      }
      if (!hasNonEmptyStringSig) {
        if (firstUnsigned === null) firstUnsigned = { seq: entry.seq, lineNo };
      } else {
        seenSigField = true;
      }
    }

    prevRawLine = line;
    prevSeq = entry.seq;
  }

  if (requireSignatures && !hasHmacKey && hasEd25519Verifier && !allowPreEd25519Only && !seenEd25519Entry) {
    const target = firstNonEd25519 ?? { seq: null, lineNo: null };
    return fail(
      nonEmpty.length,
      { seq: target.seq, lineNo: target.lineNo, reason: 'no valid ed25519 signatures' },
      'chain broken: no valid ed25519 signatures found',
    );
  }

  const signed = requireSignatures && (hasHmacKey || (hasEd25519Verifier && seenEd25519Entry));
  return {
    valid: true,
    message: signed ? `manifest ok, signed (${nonEmpty.length} entries)` : `manifest ok (${nonEmpty.length} entries)`,
    count: nonEmpty.length,
    signed,
    break: null,
    lastRawLine: prevRawLine,
    firstAnchor,
    sawSignedEntry: seenSignedEntry,
    firstUnsigned,
    sawEd25519Entry: seenEd25519Entry,
    firstNonEd25519,
    sawSigField: seenSigField,
    nonEd25519Count,
  };

  function fail(count, breakInfo, message) {
    return {
      valid: false,
      message,
      count,
      signed: false,
      break: breakInfo,
      lastRawLine: null,
      firstAnchor: undefined,
      sawSignedEntry: false,
      firstUnsigned: null,
      sawEd25519Entry: false,
      firstNonEd25519: null,
      sawSigField: false,
      nonEd25519Count: 0,
    };
  }
}
