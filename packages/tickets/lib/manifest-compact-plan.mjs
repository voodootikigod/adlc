// manifest-compact-plan.mjs — option validation, segment inspection, entry
// assembly (with preservedRevocationsDigest & MAX_FIRST_LINE_BYTES cap), and
// compacted-record reconstruction for ADR-0015 manifest segment compaction.

import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { canonicalJson, sha256 } from './canonical.mjs';
import { invalid } from './errors.mjs';
import {
  MANIFEST_COMPACTION_BATCH_GATE,
  MANIFEST_COMPACTION_GATE,
  MANIFEST_COMPACTION_RETAINED_BATCH_GATE,
  computePreservedRevocationsDigest,
} from './manifest-compaction-verify.mjs';
import {
  MAX_FIRST_LINE_BYTES,
  SIG_ALG_ED25519,
  canonicalEntryBytes,
  isEd25519PrivateKey,
  rawPrefixBytesForLineCount,
  readRawLines,
  segmentPath,
  signEntryEd25519,
  verifyChain,
} from './manifest-primitives.mjs';

export const COMPACTION_GATE = MANIFEST_COMPACTION_GATE;
export const COMPACTION_BATCH_GATE = MANIFEST_COMPACTION_BATCH_GATE;
export const COMPACTION_RETAINED_BATCH_GATE = MANIFEST_COMPACTION_RETAINED_BATCH_GATE;
export const COMPACTION_SCHEMA_VERSION = 1;

const MAX_INLINE_RECORDS = 50;
const BATCH_SIZE = 50;
const LINE1_BUDGET_BYTES = 48 * 1024;
const MAX_REASON_LENGTH = 4096;
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;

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
  if (reason.length > MAX_REASON_LENGTH) throw invalid('INVALID_COMPACTION_OPTIONS', `reason must be at most ${MAX_REASON_LENGTH} characters`);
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
    sawSignedEntry: check.sawSignedEntry,
    sawSigField: check.sawSigField,
    preEd25519Lines,
    preEd25519Sha256,
  };
}

export function buildCompactionEntries({
  eligibleInfos, retainedInfos, rootLines, rootSha256, anchor, reason, ts, key,
}) {
  const gateCounts = Object.create(null);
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
        const authorProvider = typeof entry.data?.authorProvider === 'string' && entry.data.authorProvider.length > 0
          ? entry.data.authorProvider
          : null;
        const revision = String(entry.data?.revision ?? '');
        const ticket = typeof entry.ticket === 'string' && entry.ticket.length > 0 ? entry.ticket : null;
        const dedupeKey = [provider.toLowerCase(), revision, ticket ?? ''].join('\u0000');
        if (!seenRevocations.has(dedupeKey)) {
          seenRevocations.add(dedupeKey);
          revocations.push({ provider, authorProvider, revision, ticket, sourceSegment: info.name });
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
  const preservedRevocationsDigest = computePreservedRevocationsDigest(revocations);
  let inlineCompacted = compactedRecords.length <= MAX_INLINE_RECORDS;
  let inlineRetained = retainedSegmentDigests.length <= MAX_INLINE_RECORDS;
  let includeGateCounts = true;

  const makeLine1 = (useInlineCompacted, useInlineRetained, useGateCounts) => {
    const inlineComp = useInlineCompacted || compactedRecords.length === 0;
    const inlineRet = useInlineRetained || retainedSegmentDigests.length === 0;
    const batchCount = inlineComp ? 0 : Math.ceil(compactedRecords.length / BATCH_SIZE);
    const retainedBatchCount = inlineRet ? 0 : Math.ceil(retainedSegmentDigests.length / BATCH_SIZE);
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
        ...(inlineRet ? { retainedSegmentDigests } : { retainedBatchCount }),
        gateCounts: useGateCounts ? gateCounts : Object.create(null),
        ...(useGateCounts ? {} : { gateCountsOmitted: true }),
        preservedRevocations: revocations.length,
        preservedRevocationsDigest,
        preservedBypassMarker: hasBypass,
        ...(hasBypass ? { bypass: true } : {}),
        batchCount,
        ...(inlineComp ? { compactedSegments: compactedRecords } : {}),
      },
      files: {},
      prev: null,
    }, key);
  };

  let line1 = makeLine1(inlineCompacted, inlineRetained, includeGateCounts);
  if (Buffer.byteLength(JSON.stringify(line1), 'utf8') > LINE1_BUDGET_BYTES && inlineCompacted && compactedRecords.length > 0) {
    inlineCompacted = false;
    line1 = makeLine1(inlineCompacted, inlineRetained, includeGateCounts);
  }
  if (Buffer.byteLength(JSON.stringify(line1), 'utf8') > LINE1_BUDGET_BYTES && inlineRetained && retainedSegmentDigests.length > 0) {
    inlineRetained = false;
    line1 = makeLine1(inlineCompacted, inlineRetained, includeGateCounts);
  }
  if (Buffer.byteLength(JSON.stringify(line1), 'utf8') >= MAX_FIRST_LINE_BYTES && includeGateCounts) {
    includeGateCounts = false;
    line1 = makeLine1(inlineCompacted, inlineRetained, includeGateCounts);
  }
  if (Buffer.byteLength(JSON.stringify(line1), 'utf8') >= MAX_FIRST_LINE_BYTES) {
    throw invalid('OVERSIZED_COMPACTION_HEADER', `compaction header entry exceeds ${MAX_FIRST_LINE_BYTES}-byte limit`);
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
      ...(rev.authorProvider !== null ? { authorProvider: rev.authorProvider } : {}),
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
  if (entries.slice(1).some((entry) => entry?.gate === COMPACTION_GATE)) {
    throw invalid('INVALID_COMPACTION_SEGMENT', `${COMPACTION_GATE} may appear only at index 0`);
  }
  const header = entries[0].data;
  if (!header || typeof header !== 'object' || Array.isArray(header) || typeof header.compactedDigest !== 'string' || !HEX64_RE.test(header.compactedDigest)) {
    throw invalid('INVALID_COMPACTION_SEGMENT', 'compaction header missing valid compactedDigest');
  }
  const batchCount = header.batchCount === undefined ? 0 : header.batchCount;
  if (!Number.isInteger(batchCount) || batchCount < 0) {
    throw invalid('INVALID_COMPACTION_SEGMENT', 'compaction header has invalid batchCount');
  }
  let records;
  if (batchCount === 0) {
    if (!Array.isArray(header.compactedSegments)) {
      throw invalid('INVALID_COMPACTION_SEGMENT', 'compaction header missing compactedSegments array');
    }
    if (entries.slice(1).some((entry) => entry?.gate === COMPACTION_BATCH_GATE)) {
      throw invalid('INVALID_COMPACTION_SEGMENT', `unexpected ${COMPACTION_BATCH_GATE} when batchCount is 0`);
    }
    records = header.compactedSegments;
  } else {
    if (header.compactedSegments !== undefined) {
      throw invalid('INVALID_COMPACTION_SEGMENT', 'compaction header must not mix inline compactedSegments with batchCount > 0');
    }
    const batches = new Map();
    for (const entry of entries.slice(1)) {
      if (entry?.gate !== COMPACTION_BATCH_GATE) continue;
      if (entry.data?.compactionDigest !== header.compactedDigest) {
        throw invalid('INVALID_COMPACTION_SEGMENT', `${COMPACTION_BATCH_GATE} compactionDigest mismatch`);
      }
      if (entry.data?.batchCount !== undefined && entry.data.batchCount !== batchCount) {
        throw invalid('INVALID_COMPACTION_SEGMENT', `${COMPACTION_BATCH_GATE} batchCount mismatch`);
      }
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
