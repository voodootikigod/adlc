// manifest-ed25519-epoch.mjs — Ed25519 epoch-checkpoint schema validation,
// raw-byte prefix hashing, compaction interop, and attestation verification.

import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { canonicalJson, sha256 } from './canonical.mjs';
import { SEGMENT_NAME_RE, segmentPath } from './manifest-layout.mjs';
import {
  MANIFEST_COMPACTION_BATCH_GATE,
  MANIFEST_COMPACTION_GATE,
  MANIFEST_COMPACTION_RETAINED_BATCH_GATE,
  compactedMatchesPinned,
  isVerifiedEd25519Entry,
  parseAndValidateCompactionSegment,
  parseRawManifestEntries,
} from './manifest-compaction-verify.mjs';

export const ED25519_EPOCH_CHECKPOINT_GATE = 'ed25519-epoch-checkpoint';
export const ED25519_EPOCH_CHECKPOINT_BATCH_GATE = 'ed25519-epoch-checkpoint-batch';
export const ED25519_EPOCH_CHECKPOINT_VERSION = 1;
export {
  MANIFEST_COMPACTION_GATE,
  MANIFEST_COMPACTION_BATCH_GATE,
  MANIFEST_COMPACTION_RETAINED_BATCH_GATE,
};

const HEX64_RE = /^[0-9a-f]{64}$/;
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isHex64 = (v) => typeof v === 'string' && HEX64_RE.test(v);
const fail = (segment, seq, lineNo, reason, message) => ({ ok: false, segment, seq, lineNo, reason, message });

function isValidSegmentDigestEntry(info) {
  return isPlainObject(info) && isHex64(info.sha256) && Number.isInteger(info.lines) && info.lines >= 1;
}

export function validateEd25519EpochCheckpointData(data) {
  if (!isPlainObject(data)) return { ok: false, reason: 'checkpoint data must be an object' };
  if (data.version !== ED25519_EPOCH_CHECKPOINT_VERSION) {
    return { ok: false, reason: `checkpoint version must be ${ED25519_EPOCH_CHECKPOINT_VERSION}` };
  }
  if (!Number.isInteger(data.rootLines) || data.rootLines < 0) {
    return { ok: false, reason: 'checkpoint rootLines must be a non-negative integer' };
  }
  if (data.rootLines === 0) {
    if (data.rootSha256 !== null) return { ok: false, reason: 'checkpoint rootSha256 must be null when rootLines is 0' };
  } else if (!isHex64(data.rootSha256)) {
    return { ok: false, reason: 'checkpoint rootSha256 must be a 64-char hex sha256 when rootLines > 0' };
  }
  if (!isPlainObject(data.segments)) return { ok: false, reason: 'checkpoint segments must be a plain object' };
  for (const [name, info] of Object.entries(data.segments)) {
    if (!SEGMENT_NAME_RE.test(name)) return { ok: false, reason: `invalid segment name '${name}' in checkpoint` };
    if (!isValidSegmentDigestEntry(info)) return { ok: false, reason: `invalid digest entry for segment '${name}'` };
  }
  if (data.batchCount !== undefined) {
    if (!Number.isInteger(data.batchCount) || data.batchCount < 0) {
      return { ok: false, reason: 'checkpoint batchCount must be a non-negative integer' };
    }
    if (data.batchCount > 0) {
      if (!isHex64(data.segmentsDigest)) return { ok: false, reason: 'batched checkpoint requires 64-char hex segmentsDigest' };
      if (Object.keys(data.segments).length > 0) {
        return { ok: false, reason: 'batched checkpoint must not mix inline segments with batchCount > 0' };
      }
    }
  }
  return { ok: true };
}

export function rawPrefixBytesForLineCount(filePath, lineCount) {
  if (!Number.isInteger(lineCount) || lineCount < 0) return null;
  if (lineCount === 0) return Buffer.alloc(0);
  let st;
  try { st = lstatSync(filePath); } catch { return null; }
  if (st.isSymbolicLink() || !st.isFile()) return null;

  let fd;
  try { fd = openSync(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)); } catch { return null; }
  let buf;
  try {
    if (!fstatSync(fd).isFile()) return null;
    buf = readFileSync(fd);
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }

  let totalNonEmpty = 0;
  let nextNonEmptyStart = -1;
  let start = 0;
  while (start < buf.length) {
    const nl = buf.indexOf(0x0a, start);
    const lineEnd = nl === -1 ? buf.length : nl;
    const nextStart = nl === -1 ? buf.length : nl + 1;
    if (buf.subarray(start, lineEnd).toString('utf8').trim() !== '') {
      totalNonEmpty += 1;
      if (totalNonEmpty === lineCount + 1) nextNonEmptyStart = start;
    }
    start = nextStart;
  }
  if (lineCount > totalNonEmpty) return null;
  if (lineCount === totalNonEmpty) return buf;
  return nextNonEmptyStart >= 0 ? buf.subarray(0, nextNonEmptyStart) : null;
}

export function extractCompactedSegments({ segmentRawByName, key, publicKey }) {
  const compacted = new Map();
  for (const [segName, raw] of segmentRawByName.entries()) {
    const entries = parseRawManifestEntries(raw);
    const parsed = parseAndValidateCompactionSegment(segName, entries, { key, publicKey, requireEd25519: true });
    if (!parsed.ok) return parsed;
    if (!parsed.isCompaction) continue;

    for (const rec of parsed.compactedRecords) {
      const next = {
        sha256: rec.sha256,
        lines: rec.entries,
        preEd25519Sha256: isHex64(rec.preEd25519Sha256) ? rec.preEd25519Sha256 : null,
        preEd25519Lines: Number.isInteger(rec.preEd25519Lines) && rec.preEd25519Lines >= 1 ? rec.preEd25519Lines : null,
      };
      const prev = compacted.get(rec.segment);
      if (
        prev && (
          prev.sha256 !== next.sha256
          || prev.lines !== next.lines
          || prev.preEd25519Sha256 !== next.preEd25519Sha256
          || prev.preEd25519Lines !== next.preEd25519Lines
        )
      ) {
        return fail(segName, parsed.first.seq, parsed.lineNo, 'invalid manifest compaction', `manifest.d/${segName}: conflicting compacted record for '${rec.segment}'`);
      }
      compacted.set(rec.segment, next);
    }
  }
  return { ok: true, compacted };
}

function assembleEpochBatches(entries, headerEntry, name, lineNo, key, publicKey) {
  const batches = new Map();
  for (const { entry: be } of entries) {
    if (be.gate !== ED25519_EPOCH_CHECKPOINT_BATCH_GATE || !isVerifiedEd25519Entry(be, key, publicKey)) continue;
    if (be.data?.segmentsDigest !== headerEntry.data.segmentsDigest) continue;
    const idx = be.data?.batchIndex;
    if (!Number.isInteger(idx) || idx < 0 || idx >= headerEntry.data.batchCount || batches.has(idx) || !isPlainObject(be.data?.segments)) {
      return fail(name, be.seq, lineNo, 'invalid ed25519 epoch checkpoint', `invalid epoch checkpoint batch in ${name}`);
    }
    batches.set(idx, be.data.segments);
  }
  if (batches.size !== headerEntry.data.batchCount) {
    return fail(name, headerEntry.seq, lineNo, 'invalid ed25519 epoch checkpoint', `incomplete epoch checkpoint batches in ${name}`);
  }
  const merged = {};
  for (let i = 0; i < headerEntry.data.batchCount; i += 1) {
    for (const [seg, info] of Object.entries(batches.get(i))) {
      if (!SEGMENT_NAME_RE.test(seg) || !isValidSegmentDigestEntry(info) || Object.hasOwn(merged, seg)) {
        return fail(name, headerEntry.seq, lineNo, 'invalid ed25519 epoch checkpoint', `invalid segment '${seg}' in epoch checkpoint batch`);
      }
      merged[seg] = info;
    }
  }
  if (sha256(canonicalJson(merged)) !== headerEntry.data.segmentsDigest) {
    return fail(name, headerEntry.seq, lineNo, 'invalid ed25519 epoch checkpoint', `epoch checkpoint segmentsDigest mismatch in ${name}`);
  }
  return { ok: true, segments: merged };
}

export function extractValidEpochCheckpoints({ rootRaw, segmentRawByName, key, publicKey }) {
  const checkpoints = [];
  const chains = [{ name: 'root', raw: rootRaw }, ...[...segmentRawByName.entries()].map(([name, raw]) => ({ name, raw }))];

  for (const { name, raw } of chains) {
    const entries = parseRawManifestEntries(raw);
    for (const { entry, lineNo } of entries) {
      if (entry.gate === ED25519_EPOCH_CHECKPOINT_GATE) {
        if (!isVerifiedEd25519Entry(entry, key, publicKey)) continue;
        const valid = validateEd25519EpochCheckpointData(entry.data);
        if (!valid.ok) {
          return fail(name, entry.seq, lineNo, 'invalid ed25519 epoch checkpoint', `${name === 'root' ? '' : `manifest.d/${name}: `}${valid.reason}`);
        }
        let segments = entry.data.segments;
        if (entry.data.batchCount > 0) {
          const assembled = assembleEpochBatches(entries, entry, name, lineNo, key, publicKey);
          if (!assembled.ok) return assembled;
          segments = assembled.segments;
        }
        checkpoints.push({ segment: name, seq: entry.seq, lineNo, source: 'epoch-checkpoint', data: { ...entry.data, segments } });
      } else if (entry.gate === MANIFEST_COMPACTION_GATE && entry.seq === 1) {
        if (!isVerifiedEd25519Entry(entry, key, publicKey)) continue;
        const parsed = parseAndValidateCompactionSegment(name, entries, { key, publicKey, requireEd25519: true });
        if (!parsed.ok) return parsed;
        const d = parsed.data;
        if (!Number.isInteger(d.rootLines) || d.rootLines < 0 || (d.rootLines === 0 ? d.rootSha256 !== null : !isHex64(d.rootSha256))) {
          return fail(name, entry.seq, lineNo, 'invalid manifest compaction', `manifest.d/${name}: compaction header missing valid rootLines/rootSha256`);
        }
        const segments = {};
        for (const rec of parsed.retainedRecords) {
          const lines = Number.isInteger(rec.preEd25519Lines) ? rec.preEd25519Lines : 0;
          const digest = rec.preEd25519Sha256 ?? (lines === rec.entries ? rec.sha256 : null);
          if (lines >= 1 && isHex64(digest)) segments[rec.segment] = { sha256: digest, lines };
        }
        checkpoints.push({ segment: name, seq: entry.seq, lineNo, source: 'compaction', data: { version: 1, rootLines: d.rootLines, rootSha256: d.rootSha256, segments } });
      }
    }
  }
  return { ok: true, checkpoints };
}

export function verifyEd25519EpochBindings({
  dir, rootRaw, rootResult, segmentRawByName, segmentResults, key, publicKey, forestSawEd25519, anchorBySegment,
}) {
  const cpExtract = extractValidEpochCheckpoints({ rootRaw, segmentRawByName, key, publicKey });
  if (!cpExtract.ok) return cpExtract;
  const compExtract = extractCompactedSegments({ segmentRawByName, key, publicKey });
  if (!compExtract.ok) return compExtract;

  const explicitCheckpoints = cpExtract.checkpoints.filter((c) => c.source === 'epoch-checkpoint');
  const compactionCheckpoints = cpExtract.checkpoints.filter((c) => c.source === 'compaction');
  const attestedSegments = new Set();
  const rootPath = join(dir, 'manifest.jsonl');

  if (explicitCheckpoints.length > 1) {
    const first = explicitCheckpoints[0];
    const firstMap = new Map(Object.entries(first.data.segments));
    for (let i = 1; i < explicitCheckpoints.length; i += 1) {
      const cp = explicitCheckpoints[i];
      if (cp.data.rootLines !== first.data.rootLines || cp.data.rootSha256 !== first.data.rootSha256) {
        return fail(cp.segment, cp.seq, cp.lineNo, 'conflicting ed25519 epoch checkpoints', `conflicting ed25519 epoch checkpoints for root in ${cp.segment}`);
      }
      const cpEntries = Object.entries(cp.data.segments);
      if (cpEntries.length !== firstMap.size) {
        return fail(cp.segment, cp.seq, cp.lineNo, 'conflicting ed25519 epoch checkpoints', `conflicting ed25519 epoch checkpoints: segment set mismatch in ${cp.segment}`);
      }
      for (const [seg, info] of cpEntries) {
        const prev = firstMap.get(seg);
        if (!prev || prev.sha256 !== info.sha256 || prev.lines !== info.lines) {
          return fail(cp.segment, cp.seq, cp.lineNo, 'conflicting ed25519 epoch checkpoints', `conflicting ed25519 epoch checkpoints for segment ${seg}`);
        }
      }
    }
  }

  for (const cp of [...explicitCheckpoints, ...compactionCheckpoints]) {
    const expectedRootLines = cp.data.rootLines;
    const actualRootCount = cp.source === 'epoch-checkpoint' ? rootResult.nonEd25519Count : rootResult.count;
    if (expectedRootLines === 0) {
      if (actualRootCount !== 0) {
        return fail('root', null, null, 'ed25519 epoch checkpoint root mismatch', 'root manifest does not match attested Ed25519 epoch checkpoint (expected 0 lines)');
      }
    } else {
      const rootPrefix = actualRootCount === expectedRootLines ? rawPrefixBytesForLineCount(rootPath, expectedRootLines) : null;
      if (rootPrefix === null || sha256(rootPrefix) !== cp.data.rootSha256) {
        return fail('root', null, null, 'ed25519 epoch checkpoint root mismatch', 'root manifest digest or line count does not match attested Ed25519 epoch checkpoint');
      }
    }
    for (const [segName, pinned] of Object.entries(cp.data.segments)) {
      const segRes = segmentResults.get(segName);
      if (segRes) {
        const prefix = segRes.nonEd25519Count === pinned.lines ? rawPrefixBytesForLineCount(segmentPath(dir, segName), pinned.lines) : null;
        if (prefix === null || sha256(prefix) !== pinned.sha256) {
          return fail(segName, null, null, 'ed25519 epoch checkpoint segment mismatch', `manifest.d/${segName}: digest or line count does not match attested Ed25519 epoch checkpoint`);
        }
        attestedSegments.add(segName);
      } else if (!compactedMatchesPinned(compExtract.compacted.get(segName), pinned)) {
        return fail(segName, null, null, 'ed25519 epoch checkpoint missing attested segment', `manifest.d/${segName}: attested pre-Ed25519 segment is missing without a matching Ed25519 compaction record`);
      }
    }
  }

  for (const [segName, comp] of compExtract.compacted.entries()) {
    const segRes = segmentResults.get(segName);
    if (!segRes || segRes.nonEd25519Count === 0) continue;
    const expectedLines = comp.preEd25519Lines ?? comp.lines;
    const expectedSha256 = comp.preEd25519Sha256 ?? comp.sha256;
    const prefix = segRes.count >= comp.lines && segRes.nonEd25519Count === expectedLines
      ? rawPrefixBytesForLineCount(segmentPath(dir, segName), expectedLines)
      : null;
    if (prefix === null || sha256(prefix) !== expectedSha256) {
      return fail(
        segName,
        null,
        null,
        'ed25519 epoch checkpoint segment mismatch',
        `manifest.d/${segName}: digest or line count does not match attested Ed25519 compaction record`,
      );
    }
    attestedSegments.add(segName);
  }

  if (forestSawEd25519 && explicitCheckpoints.length === 0 && compactionCheckpoints.length === 0 && segmentResults.size > 0) {
    if (rootResult.count > 0 && !rootResult.sawEd25519Entry) {
      let rootTipPinned = false;
      for (const [name, res] of segmentResults.entries()) {
        const anchor = anchorBySegment.get(name);
        if (res.sawEd25519Entry && res.firstNonEd25519 === null && anchor?.segment === 'root' && anchor?.seq === rootResult.count) {
          rootTipPinned = true;
          break;
        }
      }
      if (!rootTipPinned) {
        const lastLineNo = rootRaw.at(-1)?.lineNo ?? rootResult.count;
        return fail('root', rootResult.count, lastLineNo, 'downgrade after ed25519 entry', `chain broken at seq ${rootResult.count} (line ${lastLineNo}): root manifest has unattested non-ed25519 entries beyond the ed25519 anchor`);
      }
    }
  }

  const lastExplicit = explicitCheckpoints.at(-1) ?? null;
  const ed25519Cutover = lastExplicit
    ? {
        segment: lastExplicit.segment,
        seq: lastExplicit.seq,
        rootSha256: lastExplicit.data.rootSha256,
        rootLines: lastExplicit.data.rootLines,
        attestedSegments: attestedSegments.size,
      }
    : null;
  return { ok: true, attestedSegments, ed25519Cutover };
}
