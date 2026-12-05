// manifest-compact-plan.mjs — pure planning, partitioning, entry assembly,
// and digest reconstruction for ADR-0015 manifest segment compaction.

import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { canonicalJson, sha256 } from './canonical.mjs';
import { conflict, invalid } from './errors.mjs';
import {
  SIG_ALG_ED25519,
  canonicalEntryBytes,
  isEd25519PrivateKey,
  rawPrefixBytesForLineCount,
  readRawLines,
  segmentPath,
  signEntryEd25519,
  ulidOf,
  verifyChain,
} from './manifest-primitives.mjs';

export const COMPACTION_GATE = 'manifest-compaction';
export const COMPACTION_BATCH_GATE = 'manifest-compaction-batch';
export const COMPACTION_RETAINED_BATCH_GATE = 'manifest-compaction-retained-batch';
export const COMPACTION_SCHEMA_VERSION = 1;

const MAX_INLINE_RECORDS = 50;
const BATCH_SIZE = 50;
const LINE1_BUDGET_BYTES = 48 * 1024;
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;

export function compareByUlid(a, b) {
  const ua = ulidOf(a);
  const ub = ulidOf(b);
  if (ua !== ub) return ua < ub ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function signCompactionEntry(entry, key) {
  if (key === null) return entry;
  const signed = { ...entry, sigVersion: 2 };
  if (isEd25519PrivateKey(key)) {
    signed.sigAlg = SIG_ALG_ED25519;
    signed.sig = signEntryEd25519(key, signed);
  } else {
    signed.sig = createHmac('sha256', key).update(canonicalEntryBytes(signed)).digest('hex');
  }
  return signed;
}

export function validateCompactionOptions(opts) {
  const {
    dryRun = true,
    keepRecent = 0,
    segments = null,
    minSegments = undefined,
    reason = 'manifest segment compaction',
    now = Date.now,
    ulid = undefined,
    faultInjector = null,
  } = opts;
  if (typeof dryRun !== 'boolean') throw invalid('INVALID_COMPACTION_OPTIONS', 'dryRun must be a boolean');
  if (!Number.isInteger(keepRecent) || keepRecent < 0) throw invalid('INVALID_COMPACTION_OPTIONS', 'keepRecent must be an integer >= 0');
  const effectiveMin = minSegments ?? (segments !== null ? 1 : 2);
  if (!Number.isInteger(effectiveMin) || effectiveMin < 1) throw invalid('INVALID_COMPACTION_OPTIONS', 'minSegments must be an integer >= 1');
  if (typeof reason !== 'string' || reason.trim().length === 0) throw invalid('INVALID_COMPACTION_OPTIONS', 'reason must be a non-empty string');
  if (segments !== null) {
    if (!Array.isArray(segments) || segments.some((s) => typeof s !== 'string' || s.length === 0)) {
      throw invalid('INVALID_COMPACTION_OPTIONS', 'segments must be null or an array of non-empty strings');
    }
    if (new Set(segments).size !== segments.length) {
      throw invalid('INVALID_COMPACTION_OPTIONS', 'segments must not contain duplicates');
    }
  }
  if (ulid !== undefined && (typeof ulid !== 'string' || !ULID_RE.test(ulid))) {
    throw invalid('INVALID_COMPACTION_OPTIONS', 'ulid must be a 26-character Crockford Base32 ULID');
  }
  if (faultInjector !== null && typeof faultInjector !== 'function') {
    throw invalid('INVALID_COMPACTION_OPTIONS', 'faultInjector must be a function or null');
  }
  return { dryRun, keepRecent, segments, minSegments: effectiveMin, reason, now, ulid, faultInjector };
}

export function inspectSegment(dir, name, key, publicKey) {
  const filePath = segmentPath(dir, name);
  const rawBytes = readFileSync(filePath);
  const rawLines = readRawLines(filePath);
  const entries = rawLines.map(({ line }) => JSON.parse(line));
  const check = verifyChain(rawLines, { key, publicKey, requireSignatures: false, anchorOnFirst: true });
  let preEd25519Sha256 = null;
  let preEd25519Lines = 0;
  if (check.nonEd25519Count > 0) {
    preEd25519Lines = check.nonEd25519Count;
    if (preEd25519Lines === rawLines.length) {
      preEd25519Sha256 = sha256(rawBytes);
    } else {
      const prefix = rawPrefixBytesForLineCount(filePath, preEd25519Lines);
      if (prefix !== null) preEd25519Sha256 = sha256(prefix);
    }
  }
  return {
    name, filePath, rawBytes, rawLines, entries,
    firstAnchor: entries[0]?.anchor ?? null,
    sawEd25519Entry: check.sawEd25519Entry,
    preEd25519Lines,
    preEd25519Sha256,
  };
}

export function selectCompactionPartitions(allSegments, segInfoMap, { openLineage, keepRecent, explicitSegments }) {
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
  while (queue.length > 0) {
    const cur = queue.shift();
    const anchorSeg = segInfoMap.get(cur)?.firstAnchor?.segment;
    if (anchorSeg && anchorSeg !== 'root' && segInfoMap.has(anchorSeg) && !retainedSet.has(anchorSeg)) {
      addRetained(anchorSeg, 'anchor-dependency');
      queue.push(anchorSeg);
    }
  }
  const eligible = allSegments.filter((s) => !retainedSet.has(s)).sort(compareByUlid);
  const skippedSegments = [...skippedMap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([segment, reason]) => ({ segment, reason }));
  return { eligible, retainedSet, skippedSegments };
}

export function buildCompactionEntries({
  eligibleInfos, retainedInfos, rootLines, rootSha256, anchor, reason, ts, key,
}) {
  const gateCounts = {};
  const revocations = [];
  const seenRevocations = new Set();
  let hasBypass = false;
  let compactedEntryCount = 0;
  let compactedBytes = 0;

  const compactedRecords = eligibleInfos.map((info) => {
    compactedEntryCount += info.rawLines.length;
    compactedBytes += info.rawBytes.length;
    for (const entry of info.entries) {
      const gateName = String(entry.gate ?? entry.type ?? 'unknown');
      gateCounts[gateName] = (gateCounts[gateName] ?? 0) + 1;
      if (entry?.data?.bypass === true || entry?.gate === 'rails-bypass') hasBypass = true;
      if ((entry.gate ?? entry.type) === 'cross-model-review' && entry.data?.verdict === 'needs-attention') {
        const provider = String(entry.data?.provider ?? '').trim();
        const revision = String(entry.data?.revision ?? '');
        const ticket = entry.ticket ?? null;
        const dedupeKey = [provider.toLowerCase(), revision, ticket ?? ''].join('\u0000');
        if (!seenRevocations.has(dedupeKey)) {
          seenRevocations.add(dedupeKey);
          revocations.push({ provider, authorProvider: entry.data?.authorProvider ?? null, revision, ticket, sourceSegment: info.name });
        }
      }
    }
    return {
      segment: info.name,
      entries: info.rawLines.length,
      bytes: info.rawBytes.length,
      sha256: sha256(info.rawBytes),
      firstSeq: info.entries[0].seq,
      lastSeq: info.entries.at(-1).seq,
      firstLineHash: sha256(info.rawLines[0].line),
      lastLineHash: sha256(info.rawLines.at(-1).line),
      anchor: info.firstAnchor,
      ...(info.preEd25519Lines > 0 && info.preEd25519Lines < info.rawLines.length && info.preEd25519Sha256
        ? { preEd25519Lines: info.preEd25519Lines, preEd25519Sha256: info.preEd25519Sha256 }
        : {}),
    };
  });

  const retainedSegmentDigests = [...retainedInfos]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((info) => ({
      segment: info.name,
      entries: info.rawLines.length,
      bytes: info.rawBytes.length,
      sha256: sha256(info.rawBytes),
      ...(info.preEd25519Lines > 0 && info.preEd25519Sha256
        ? { preEd25519Lines: info.preEd25519Lines, preEd25519Sha256: info.preEd25519Sha256 }
        : {}),
    }));

  const compactedDigest = sha256(canonicalJson(compactedRecords));
  const retainedDigest = sha256(canonicalJson(retainedSegmentDigests));
  let inlineCompacted = compactedRecords.length <= MAX_INLINE_RECORDS;
  let inlineRetained = retainedSegmentDigests.length <= MAX_INLINE_RECORDS;

  const makeLine1 = (useInlineCompacted, useInlineRetained) => {
    const batchCount = useInlineCompacted ? 0 : Math.ceil(compactedRecords.length / BATCH_SIZE);
    const retainedBatchCount = useInlineRetained ? 0 : Math.ceil(retainedSegmentDigests.length / BATCH_SIZE);
    return signCompactionEntry({
      seq: 1,
      anchor,
      gate: COMPACTION_GATE,
      ts,
      data: {
        schemaVersion: COMPACTION_SCHEMA_VERSION,
        reason,
        rootLines,
        rootSha256,
        compactedSegmentCount: compactedRecords.length,
        compactedEntryCount,
        compactedBytes,
        compactedDigest,
        retainedSegmentCount: retainedSegmentDigests.length,
        retainedDigest,
        ...(useInlineRetained ? { retainedSegmentDigests } : { retainedBatchCount }),
        gateCounts,
        preservedRevocations: revocations.length,
        preservedBypassMarker: hasBypass,
        ...(hasBypass ? { bypass: true } : {}),
        batchCount,
        ...(useInlineCompacted ? { compactedSegments: compactedRecords } : {}),
      },
      files: {},
      prev: null,
    }, key);
  };

  let line1 = makeLine1(inlineCompacted, inlineRetained);
  if (Buffer.byteLength(JSON.stringify(line1), 'utf8') > LINE1_BUDGET_BYTES && inlineCompacted) {
    inlineCompacted = false;
    line1 = makeLine1(inlineCompacted, inlineRetained);
  }
  if (Buffer.byteLength(JSON.stringify(line1), 'utf8') > LINE1_BUDGET_BYTES && inlineRetained) {
    inlineRetained = false;
    line1 = makeLine1(inlineCompacted, inlineRetained);
  }

  const entries = [line1];
  let prevRaw = JSON.stringify(line1);
  let seq = 2;
  const appendChained = (gate, data, ticket = null) => {
    const entry = signCompactionEntry({
      seq, gate, ts, ...(ticket ? { ticket } : {}), data, files: {}, prev: sha256(prevRaw),
    }, key);
    entries.push(entry);
    prevRaw = JSON.stringify(entry);
    seq += 1;
  };

  if (!inlineCompacted) {
    const batchCount = Math.ceil(compactedRecords.length / BATCH_SIZE);
    for (let i = 0; i < batchCount; i += 1) {
      appendChained(COMPACTION_BATCH_GATE, {
        schemaVersion: COMPACTION_SCHEMA_VERSION,
        compactionDigest: compactedDigest,
        batchIndex: i,
        batchCount,
        segments: compactedRecords.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE),
      });
    }
  }
  if (!inlineRetained) {
    const retainedBatchCount = Math.ceil(retainedSegmentDigests.length / BATCH_SIZE);
    for (let i = 0; i < retainedBatchCount; i += 1) {
      appendChained(COMPACTION_RETAINED_BATCH_GATE, {
        schemaVersion: COMPACTION_SCHEMA_VERSION,
        compactionDigest: retainedDigest,
        batchIndex: i,
        batchCount: retainedBatchCount,
        segments: retainedSegmentDigests.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE),
      });
    }
  }
  for (const rev of revocations) {
    appendChained('cross-model-review', {
      verdict: 'needs-attention',
      provider: rev.provider,
      ...(rev.authorProvider ? { authorProvider: rev.authorProvider } : {}),
      revision: rev.revision,
      preservedByCompaction: true,
      sourceSegment: rev.sourceSegment,
    }, rev.ticket);
  }

  return {
    entries, compactedRecords, compactedEntryCount, compactedBytes,
    preservedRevocations: revocations.length, preservedBypassMarker: hasBypass,
  };
}

export function readCompactedSegments(entries) {
  if (!Array.isArray(entries) || entries.length === 0 || entries[0]?.gate !== COMPACTION_GATE) {
    throw invalid('INVALID_COMPACTION_SEGMENT', `expected entries starting with ${COMPACTION_GATE}`);
  }
  const header = entries[0].data;
  if (!header || typeof header !== 'object' || typeof header.compactedDigest !== 'string' || !HEX64_RE.test(header.compactedDigest)) {
    throw invalid('INVALID_COMPACTION_SEGMENT', 'compaction header missing valid compactedDigest');
  }
  let records;
  const batchCount = header.batchCount ?? 0;
  if (batchCount === 0) {
    if (!Array.isArray(header.compactedSegments)) {
      throw invalid('INVALID_COMPACTION_SEGMENT', 'compaction header missing compactedSegments array');
    }
    records = header.compactedSegments;
  } else {
    const batches = new Map();
    for (const entry of entries.slice(1)) {
      if (entry?.gate !== COMPACTION_BATCH_GATE) continue;
      if (entry.data?.compactionDigest !== header.compactedDigest) continue;
      const idx = entry.data?.batchIndex;
      if (!Number.isInteger(idx) || idx < 0 || idx >= batchCount || batches.has(idx) || !Array.isArray(entry.data?.segments)) {
        throw invalid('INVALID_COMPACTION_SEGMENT', 'invalid or duplicate compaction batch entry');
      }
      batches.set(idx, entry.data.segments);
    }
    if (batches.size !== batchCount) {
      throw invalid('INVALID_COMPACTION_SEGMENT', `missing compaction batch entries (found ${batches.size}, expected ${batchCount})`);
    }
    records = [];
    for (let i = 0; i < batchCount; i += 1) records.push(...batches.get(i));
  }
  if (sha256(canonicalJson(records)) !== header.compactedDigest) {
    throw invalid('COMPACTION_DIGEST_MISMATCH', 'compactedSegments digest does not match header compactedDigest');
  }
  return records;
}
