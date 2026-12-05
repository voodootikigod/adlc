// manifest-compaction-match.mjs — shared record validation, batch assembly,
// and signing-tier monotonic matching primitives for compaction verification.

import { canonicalJson, sha256 } from './canonical.mjs';
import { SIG_ALG_ED25519, entrySigValid } from './manifest-crypto.mjs';
import { SEGMENT_NAME_RE } from './manifest-layout.mjs';

export const MANIFEST_COMPACTION_GATE = 'manifest-compaction';
export const MANIFEST_COMPACTION_BATCH_GATE = 'manifest-compaction-batch';
export const MANIFEST_COMPACTION_RETAINED_BATCH_GATE = 'manifest-compaction-retained-batch';

const HEX64_RE = /^[0-9a-f]{64}$/;
export const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
export const isHex64 = (v) => typeof v === 'string' && HEX64_RE.test(v);
export const failCompaction = (segment, seq, lineNo, reason, message) => ({
  ok: false, segment, seq, lineNo, reason, message,
});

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
      // Malformed JSON is reported by verifyChain.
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
  {
    holderIsEd25519 = false,
    holderIsHmac = false,
    holderHasSig = false,
    hasHmacKey = false,
    requireEd25519OrAttested = false,
    attestedSegments = null,
  } = {},
) {
  if (!prover || !rec) return false;
  if (holderIsEd25519) {
    if (!prover.isEd25519) return false;
  } else {
    if (holderIsHmac || holderHasSig) {
      const proverSigned = (hasHmacKey || holderIsHmac)
        ? (prover.isEd25519 || prover.isHmac)
        : (prover.isEd25519 || prover.isHmac || prover.hasSigField);
      if (!proverSigned) return false;
    }
    if (requireEd25519OrAttested) {
      if (!prover.isEd25519 && !(attestedSegments && attestedSegments.has(prover.holder))) return false;
    }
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

export function entryMatchesMode(entry, mode, key, publicKey) {
  if (mode === 'ed25519') return isVerifiedEd25519Entry(entry, key, publicKey);
  if (mode === 'hmac') return entrySigValid(key, entry, { publicKey });
  return true;
}

export function assembleCompactionBatchesStrict(entries, batchGate, expectedDigest, expectedCount, mode, key, publicKey) {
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

export function validateSegmentRecordList(records, kind, segName, seq, lineNo) {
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
      return failCompaction(segName, seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: malformed ${kind} segment record`);
    }
    if (seen.has(rec.segment)) {
      return failCompaction(segName, seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: duplicate ${kind} segment record for '${rec.segment}'`);
    }
    seen.add(rec.segment);
    if (rec.preEd25519Lines !== undefined || rec.preEd25519Sha256 !== undefined) {
      if (
        !Number.isInteger(rec.preEd25519Lines)
        || rec.preEd25519Lines < 1
        || rec.preEd25519Lines > rec.entries
        || !isHex64(rec.preEd25519Sha256)
      ) {
        return failCompaction(segName, seq, lineNo, 'invalid manifest compaction', `manifest.d/${segName}: malformed preEd25519 fields for '${rec.segment}'`);
      }
    }
  }
  return { ok: true };
}
