// manifest-compaction-verify.mjs — universal compaction segment integrity
// validation (batches, compacted/retained digests, schema/duplicates, and
// preserved cross-model revocation count + digest) across Ed25519, HMAC, and
// keyless verifier modes.

import { canonicalJson, sha256 } from './canonical.mjs';
import { SIG_ALG_ED25519, entrySigValid, isEd25519PrivateKey } from './manifest-crypto.mjs';
import { SEGMENT_NAME_RE, rawPrefixBytesForLineCount, segmentPath } from './manifest-layout.mjs';

export const MANIFEST_COMPACTION_GATE = 'manifest-compaction';
export const MANIFEST_COMPACTION_BATCH_GATE = 'manifest-compaction-batch';
export const MANIFEST_COMPACTION_RETAINED_BATCH_GATE = 'manifest-compaction-retained-batch';

const HEX64_RE = /^[0-9a-f]{64}$/;
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isHex64 = (v) => typeof v === 'string' && HEX64_RE.test(v);
const fail = (segment, seq, lineNo, reason, message) => ({ ok: false, segment, seq, lineNo, reason, message });

export function isVerifiedEd25519Entry(entry, key, publicKey) {
  return Boolean(entry)
    && entry.sigVersion === 2
    && entry.sigAlg === SIG_ALG_ED25519
    && entrySigValid(key, entry, { publicKey });
}

export function parseRawManifestEntries(raw) {
  const out = [];
  for (const { line, lineNo } of raw) {
    try {
      const entry = JSON.parse(line);
      if (isPlainObject(entry)) out.push({ entry, lineNo });
    } catch {
      // malformed JSON already caught by verifyChain
    }
  }
  return out;
}

export function canonicalPreservedRevocationRecord(rev) {
  return {
    gate: 'cross-model-review',
    ticket: typeof rev.ticket === 'string' && rev.ticket.length > 0 ? rev.ticket : null,
    verdict: 'needs-attention',
    provider: String(rev.provider ?? ''),
    authorProvider: typeof rev.authorProvider === 'string' && rev.authorProvider.length > 0 ? rev.authorProvider : null,
    revision: String(rev.revision ?? ''),
    sourceSegment: String(rev.sourceSegment ?? ''),
  };
}

export function computePreservedRevocationsDigest(revocations) {
  return sha256(canonicalJson(revocations.map(canonicalPreservedRevocationRecord)));
}

export function compactedMatchesPinned(comp, pinned) {
  if (!comp || !pinned) return false;
  return (comp.sha256 === pinned.sha256 && comp.lines === pinned.lines)
    || (comp.preEd25519Sha256 === pinned.sha256 && comp.preEd25519Lines === pinned.lines);
}

export function compactedMatchesRetained(
  prover,
  rec,
  { holderIsEd25519 = false, requireEd25519OrAttested = false, attestedSegments = null } = {},
) {
  if (!prover || !rec) return false;
  if (holderIsEd25519) {
    if (!prover.isEd25519) return false;
  } else if (requireEd25519OrAttested) {
    if (!prover.isEd25519 && !(attestedSegments && attestedSegments.has(prover.holder))) return false;
  }
  if (!Number.isInteger(prover.lines) || prover.lines < rec.entries) return false;
  if (prover.lines === rec.entries && prover.sha256 !== rec.sha256) return false;
  if (holderIsEd25519 && Number.isInteger(rec.preEd25519Lines) && rec.preEd25519Lines >= 1) {
    const matchesPre = (prover.preEd25519Lines === rec.preEd25519Lines && prover.preEd25519Sha256 === rec.preEd25519Sha256)
      || (prover.lines === rec.preEd25519Lines && prover.sha256 === rec.preEd25519Sha256);
    if (!matchesPre) return false;
  }
  return true;
}

function entryMatchesMode(entry, mode, key, publicKey) {
  if (mode === 'ed25519') return isVerifiedEd25519Entry(entry, key, publicKey);
  if (mode === 'hmac') return entrySigValid(key, entry, { publicKey });
  return true;
}

function assembleCompactionBatchesStrict(entries, batchGate, expectedDigest, expectedCount, mode, key, publicKey) {
  const batches = new Map();
  for (const { entry } of entries.slice(1)) {
    if (entry.gate !== batchGate) continue;
    if (!entryMatchesMode(entry, mode, key, publicKey)) {
      return { ok: false, reason: `unverified ${batchGate} entry` };
    }
    if (entry.data?.compactionDigest !== expectedDigest) {
      return { ok: false, reason: `${batchGate} compactionDigest mismatch` };
    }
    if (entry.data?.batchCount !== undefined && entry.data.batchCount !== expectedCount) {
      return { ok: false, reason: `${batchGate} batchCount mismatch` };
    }
    const idx = entry.data?.batchIndex;
    if (!Number.isInteger(idx) || idx < 0 || idx >= expectedCount || batches.has(idx) || !Array.isArray(entry.data?.segments)) {
      return { ok: false, reason: `invalid or duplicate ${batchGate} entry` };
    }
    batches.set(idx, entry.data.segments);
  }
  if (batches.size !== expectedCount) {
    return { ok: false, reason: `missing ${batchGate} entries (found ${batches.size}, expected ${expectedCount})` };
  }
  const records = [];
  for (let i = 0; i < expectedCount; i += 1) records.push(...batches.get(i));
  return { ok: true, records };
}

function validateSegmentRecordList(records, kind, segName, seq, lineNo) {
  const seen = new Set();
  for (const rec of records) {
    if (
      !isPlainObject(rec)
      || typeof rec.segment !== 'string'
      || !SEGMENT_NAME_RE.test(rec.segment)
      || !isHex64(rec.sha256)
      || !Number.isInteger(rec.entries)
      || rec.entries < 1
    ) {
      return fail(segName, seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: malformed ${kind} segment record`);
    }
    if (seen.has(rec.segment)) {
      return fail(segName, seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: duplicate ${kind} segment record for '${rec.segment}'`);
    }
    seen.add(rec.segment);
    if (rec.preEd25519Lines !== undefined || rec.preEd25519Sha256 !== undefined) {
      if (
        !Number.isInteger(rec.preEd25519Lines)
        || rec.preEd25519Lines < 1
        || rec.preEd25519Lines > rec.entries
        || !isHex64(rec.preEd25519Sha256)
      ) {
        return fail(segName, seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: malformed preEd25519 fields for '${rec.segment}'`);
      }
    }
  }
  return { ok: true };
}

export function parseAndValidateCompactionSegment(segName, entries, { key = null, publicKey = null, requireEd25519 = false } = {}) {
  if (entries.length === 0) return { ok: true, isCompaction: false };

  for (let i = 1; i < entries.length; i += 1) {
    if (entries[i].entry.gate === MANIFEST_COMPACTION_GATE) {
      return fail(segName, entries[i].entry.seq, entries[i].lineNo, 'invalid manifest compaction', `manifest.d/${segName}: ${MANIFEST_COMPACTION_GATE} may appear only at seq 1`);
    }
  }

  const { entry: first, lineNo } = entries[0];
  if (first.gate !== MANIFEST_COMPACTION_GATE) return { ok: true, isCompaction: false };

  const hasHmacKey = key !== null && !isEd25519PrivateKey(key);
  const hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key);
  const firstIsEd25519 = isVerifiedEd25519Entry(first, key, publicKey);
  if (requireEd25519 && !firstIsEd25519) return { ok: true, isCompaction: false };

  const sigMode = firstIsEd25519
    ? 'ed25519'
    : (hasHmacKey && entrySigValid(key, first, { publicKey }) ? 'hmac' : (hasEd25519Verifier && first.sigAlg === SIG_ALG_ED25519 ? 'ed25519' : 'none'));

  const d = first.data;
  if (!isPlainObject(d)) {
    return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: compaction header data must be an object`);
  }
  if (d.rootLines !== undefined) {
    if (!Number.isInteger(d.rootLines) || d.rootLines < 0) {
      return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: invalid compaction rootLines`);
    }
    if (d.rootLines === 0 ? d.rootSha256 !== null : !isHex64(d.rootSha256)) {
      return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: invalid compaction rootSha256`);
    }
  }

  // 1. Validate compactedSegments / batchCount / compactedDigest
  const rawBatchCount = d.batchCount === undefined ? 0 : d.batchCount;
  if (!Number.isInteger(rawBatchCount) || rawBatchCount < 0) {
    return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: invalid batchCount`);
  }
  if (!isHex64(d.compactedDigest)) {
    return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: invalid manifest-compaction digest`);
  }
  let compactedRecords;
  if (rawBatchCount > 0) {
    if (d.compactedSegments !== undefined) {
      return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: must not mix inline compactedSegments with batchCount > 0`);
    }
    const assembled = assembleCompactionBatchesStrict(entries, MANIFEST_COMPACTION_BATCH_GATE, d.compactedDigest, rawBatchCount, sigMode, key, publicKey);
    if (!assembled.ok) return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: ${assembled.reason}`);
    compactedRecords = assembled.records;
  } else {
    if (!Array.isArray(d.compactedSegments)) {
      return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: missing compactedSegments array`);
    }
    if (entries.slice(1).some(({ entry }) => entry.gate === MANIFEST_COMPACTION_BATCH_GATE)) {
      return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: unexpected ${MANIFEST_COMPACTION_BATCH_GATE} when batchCount is 0`);
    }
    compactedRecords = d.compactedSegments;
  }
  if (sha256(canonicalJson(compactedRecords)) !== d.compactedDigest) {
    return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: compactedSegments digest mismatch`);
  }
  if (d.compactedSegmentCount !== undefined && d.compactedSegmentCount !== compactedRecords.length) {
    return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: compactedSegmentCount mismatch`);
  }
  const compRecValid = validateSegmentRecordList(compactedRecords, 'compacted', segName, first.seq, lineNo);
  if (!compRecValid.ok) return compRecValid;

  // 2. Validate retainedSegmentDigests / retainedBatchCount / retainedDigest
  const rawRetainedBatchCount = d.retainedBatchCount === undefined ? 0 : d.retainedBatchCount;
  if (!Number.isInteger(rawRetainedBatchCount) || rawRetainedBatchCount < 0) {
    return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: invalid retainedBatchCount`);
  }
  let retainedRecords;
  if (rawRetainedBatchCount > 0) {
    if (d.retainedSegmentDigests !== undefined) {
      return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: must not mix inline retainedSegmentDigests with retainedBatchCount > 0`);
    }
    if (!isHex64(d.retainedDigest)) {
      return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: batched retainedSegmentDigests requires valid retainedDigest`);
    }
    const assembled = assembleCompactionBatchesStrict(entries, MANIFEST_COMPACTION_RETAINED_BATCH_GATE, d.retainedDigest, rawRetainedBatchCount, sigMode, key, publicKey);
    if (!assembled.ok) return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: ${assembled.reason}`);
    retainedRecords = assembled.records;
  } else {
    if (entries.slice(1).some(({ entry }) => entry.gate === MANIFEST_COMPACTION_RETAINED_BATCH_GATE)) {
      return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: unexpected ${MANIFEST_COMPACTION_RETAINED_BATCH_GATE} when retainedBatchCount is 0`);
    }
    const expectsInlineRetained = d.retainedDigest !== undefined || (typeof d.retainedSegmentCount === 'number' && d.retainedSegmentCount > 0);
    if (expectsInlineRetained) {
      if (!Array.isArray(d.retainedSegmentDigests)) {
        return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: missing retainedSegmentDigests array`);
      }
      retainedRecords = d.retainedSegmentDigests;
    } else if (d.retainedSegmentDigests !== undefined) {
      if (!Array.isArray(d.retainedSegmentDigests)) {
        return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: retainedSegmentDigests must be an array`);
      }
      retainedRecords = d.retainedSegmentDigests;
    } else {
      retainedRecords = [];
    }
  }
  if (rawRetainedBatchCount > 0 || d.retainedDigest !== undefined) {
    if (!isHex64(d.retainedDigest) || sha256(canonicalJson(retainedRecords)) !== d.retainedDigest) {
      return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: retainedSegmentDigests digest mismatch`);
    }
  }
  if (d.retainedSegmentCount !== undefined && d.retainedSegmentCount !== retainedRecords.length) {
    return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: retainedSegmentCount mismatch`);
  }
  const retRecValid = validateSegmentRecordList(retainedRecords, 'retained', segName, first.seq, lineNo);
  if (!retRecValid.ok) return retRecValid;
  const compactedNames = new Set(compactedRecords.map((r) => r.segment));
  for (const rec of retainedRecords) {
    if (compactedNames.has(rec.segment)) {
      return fail(
        segName,
        first.seq,
        lineNo,
        'invalid manifest compaction',
        `manifest.d/${segName}: segment '${rec.segment}' appears in both compactedSegments and retainedSegmentDigests`,
      );
    }
  }

  // 3. Validate preserved cross-model revocations count & digest
  const expectedRevCount = d.preservedRevocations === undefined ? 0 : d.preservedRevocations;
  if (!Number.isInteger(expectedRevCount) || expectedRevCount < 0) {
    return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: invalid preservedRevocations count`);
  }
  const preservedRevocations = [];
  for (const { entry, lineNo: entryLineNo } of entries.slice(1)) {
    const isPreserved = entry.data?.preservedByCompaction === true;
    if (!isPreserved) continue;
    if (entry.gate !== 'cross-model-review' || entry.data?.verdict !== 'needs-attention') {
      return fail(segName, entry.seq, entryLineNo, 'invalid manifest compaction', `manifest.d/${segName}: malformed preserved revocation entry`);
    }
    if (typeof entry.data.provider !== 'string' || typeof entry.data.revision !== 'string' || typeof entry.data.sourceSegment !== 'string' || !SEGMENT_NAME_RE.test(entry.data.sourceSegment)) {
      return fail(segName, entry.seq, entryLineNo, 'invalid manifest compaction', `manifest.d/${segName}: preserved revocation missing required fields`);
    }
    if (!entryMatchesMode(entry, sigMode, key, publicKey)) {
      return fail(segName, entry.seq, entryLineNo, 'invalid manifest compaction', `manifest.d/${segName}: unverified preserved revocation entry`);
    }
    preservedRevocations.push(canonicalPreservedRevocationRecord({
      ticket: entry.ticket ?? null,
      provider: entry.data.provider,
      authorProvider: entry.data.authorProvider ?? null,
      revision: entry.data.revision,
      sourceSegment: entry.data.sourceSegment,
    }));
  }
  if (preservedRevocations.length !== expectedRevCount) {
    return fail(
      segName,
      first.seq,
      lineNo,
      'invalid manifest compaction',
      `manifest.d/${segName}: preserved cross-model revocations count mismatch (found ${preservedRevocations.length}, expected ${expectedRevCount})`,
    );
  }
  if (d.preservedRevocationsDigest !== undefined || expectedRevCount > 0) {
    if (!isHex64(d.preservedRevocationsDigest) || sha256(canonicalJson(preservedRevocations)) !== d.preservedRevocationsDigest) {
      return fail(segName, first.seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: preservedRevocationsDigest mismatch`);
    }
  }

  return {
    ok: true,
    isCompaction: true,
    isVerifiedEd25519: firstIsEd25519,
    first,
    lineNo,
    data: d,
    compactedRecords,
    retainedRecords,
    preservedRevocations,
  };
}

function matchesOnDiskPrefix(dir, segmentResults, rec) {
  const segRes = segmentResults.get(rec.segment);
  if (!segRes || segRes.count < rec.entries) return false;
  const prefix = rawPrefixBytesForLineCount(segmentPath(dir, rec.segment), rec.entries);
  return prefix !== null && sha256(prefix) === rec.sha256;
}

export function verifyCompactionSegments({
  dir = null,
  segmentRawByName,
  segmentResults = null,
  key = null,
  publicKey = null,
  hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key),
  forestSawEd25519 = false,
  attestedSegments = null,
}) {
  const proversBySegment = new Map();
  const retainedBindings = [];
  const compactedBindings = [];

  for (const [segName, raw] of segmentRawByName.entries()) {
    const entries = parseRawManifestEntries(raw);
    const res = parseAndValidateCompactionSegment(segName, entries, { key, publicKey, requireEd25519: false });
    if (!res.ok) return res;
    if (!res.isCompaction) continue;

    for (const rec of res.compactedRecords) {
      const prover = {
        holder: segName,
        lines: rec.entries,
        sha256: rec.sha256,
        preEd25519Lines: Number.isInteger(rec.preEd25519Lines) && rec.preEd25519Lines >= 1 ? rec.preEd25519Lines : null,
        preEd25519Sha256: isHex64(rec.preEd25519Sha256) ? rec.preEd25519Sha256 : null,
        isEd25519: res.isVerifiedEd25519,
      };
      const list = proversBySegment.get(rec.segment);
      if (list) list.push(prover);
      else proversBySegment.set(rec.segment, [prover]);
      compactedBindings.push({ holder: segName, rec });
    }
    for (const rec of res.retainedRecords) {
      retainedBindings.push({ holder: segName, holderIsEd25519: res.isVerifiedEd25519, rec });
    }
  }

  if (dir === null || !segmentResults) return { ok: true };

  const requireEd25519OrAttested = hasEd25519Verifier && forestSawEd25519;
  for (const { holder, holderIsEd25519, rec } of retainedBindings) {
    if (segmentResults.has(rec.segment)) {
      if (!matchesOnDiskPrefix(dir, segmentResults, rec)) {
        return fail(rec.segment, null, null, 'compaction retained segment mismatch', `manifest.d/${rec.segment}: digest or line count does not match retained record in ${holder}`);
      }
    } else {
      const provers = proversBySegment.get(rec.segment) ?? [];
      if (!provers.some((p) => compactedMatchesRetained(p, rec, { holderIsEd25519, requireEd25519OrAttested, attestedSegments }))) {
        return fail(rec.segment, null, null, 'compaction missing retained segment', `manifest.d/${rec.segment}: retained segment referenced by ${holder} is missing without a matching compaction record`);
      }
    }
  }

  for (const { holder, rec } of compactedBindings) {
    if (segmentResults.has(rec.segment) && !matchesOnDiskPrefix(dir, segmentResults, rec)) {
      return fail(rec.segment, null, null, 'compaction segment mismatch', `manifest.d/${rec.segment}: digest or line count does not match compaction record in ${holder}`);
    }
  }

  return { ok: true };
}
