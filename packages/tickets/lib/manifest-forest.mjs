// manifest-forest.mjs — verifyManifestForest for ADLC segmented gate manifests.

import { join } from 'node:path';
import {
  ADMIN_PUB_FILENAME,
  isEd25519PrivateKey,
  readAdminPublicKey,
} from './manifest-crypto.mjs';
import {
  discoverSegments,
  hasManifestCutoverTail,
  readRawLines,
  segmentPath,
  validateForestMarker,
} from './manifest-layout.mjs';
import {
  checkForestEd25519Era,
  checkForestSignedEra,
  detectAnchorCycle,
  isUnsignedKeyedRoot,
  resolveAnchor,
  verifyChain,
} from './manifest-chain.mjs';
import { verifyCompactionSegments } from './manifest-compaction-verify.mjs';
import { verifyEd25519EpochBindings } from './manifest-ed25519-epoch.mjs';

function seqMap(nonEmpty) {
  const m = new Map();
  for (const { line } of nonEmpty) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry && Number.isInteger(entry.seq)) m.set(entry.seq, line);
  }
  return m;
}

function forestFail(message, count, segments, breakInfo) {
  return { valid: false, message, count, segments, signed: false, break: breakInfo };
}

export function verifyManifestForest(
  dir = '.adlc',
  { requireSignatures = true, requireEntries = false, key = null, publicKey = undefined } = {},
) {
  let effectivePublicKey = publicKey;
  if (effectivePublicKey === undefined) {
    const adminPub = readAdminPublicKey(dir);
    if (adminPub.status === 'error') {
      return forestFail(`${ADMIN_PUB_FILENAME}: ${adminPub.reason}`, 0, 0, {
        seq: null, lineNo: null, reason: adminPub.reason, segment: ADMIN_PUB_FILENAME,
      });
    }
    effectivePublicKey = adminPub.publicKey;
  }

  const hasHmacKey = key !== null && !isEd25519PrivateKey(key);
  const hasEd25519Verifier = effectivePublicKey !== null || isEd25519PrivateKey(key);

  const rootRaw = readRawLines(join(dir, 'manifest.jsonl'));
  const { valid: segmentNames, invalid: invalidSegments } = discoverSegments(dir);

  if (invalidSegments.length > 0) {
    const first = invalidSegments[0];
    return forestFail(`manifest.d/${first.name}: ${first.reason}`, 0, segmentNames.length, {
      seq: null, lineNo: null, reason: first.reason, segment: first.name,
    });
  }

  const markerCheck = validateForestMarker(dir);
  if (!markerCheck.ok) {
    return forestFail(`manifest.d/.store.json: ${markerCheck.reason}`, 0, segmentNames.length, {
      seq: null, lineNo: null, reason: markerCheck.reason, segment: '.store.json',
    });
  }

  if (segmentNames.length === 0) {
    if (requireEntries && rootRaw.length === 0) {
      const reason = 'empty manifest (--require-entries requires at least one entry)';
      return forestFail(reason, 0, 0, { seq: null, lineNo: null, reason, segment: 'root' });
    }
    const result = verifyChain(rootRaw, {
      key,
      publicKey: effectivePublicKey,
      requireSignatures,
      anchorOnFirst: false,
      allowPreEd25519Only: markerCheck.auth === 'keyed',
    });
    if (isUnsignedKeyedRoot(markerCheck.auth, key, requireSignatures, result)) {
      const u = result.firstUnsigned;
      return forestFail(`chain broken at seq ${u.seq} (line ${u.lineNo}): unsigned entry`, result.count, 0, {
        seq: u.seq, lineNo: u.lineNo, reason: 'unsigned entry', segment: 'root',
      });
    }
    if (result.valid && requireSignatures && !hasHmacKey && hasEd25519Verifier && result.count > 0 && !result.sawEd25519Entry) {
      const target = result.firstNonEd25519 ?? { seq: null, lineNo: null };
      return forestFail('chain broken: no valid ed25519 signatures found', result.count, 0, {
        seq: target.seq, lineNo: target.lineNo, reason: 'no valid ed25519 signatures', segment: 'root',
      });
    }
    let ed25519Cutover = null;
    if (result.valid && hasEd25519Verifier && result.sawEd25519Entry) {
      const binding = verifyEd25519EpochBindings({
        dir, rootRaw, rootResult: result,
        segmentRawByName: new Map(), segmentResults: new Map(),
        key, publicKey: effectivePublicKey,
        forestSawEd25519: result.sawEd25519Entry,
        anchorBySegment: new Map(),
      });
      if (!binding.ok) {
        return forestFail(binding.message, result.count, 0, {
          seq: binding.seq, lineNo: binding.lineNo, reason: binding.reason, segment: binding.segment,
        });
      }
      ed25519Cutover = binding.ed25519Cutover;
    }
    return {
      valid: result.valid,
      message: result.message,
      count: result.count,
      segments: 0,
      signed: result.signed,
      break: result.break ? { ...result.break, segment: 'root' } : null,
      ...(ed25519Cutover ? { ed25519Cutover } : {}),
    };
  }

  const rootResult = verifyChain(rootRaw, {
    key, publicKey: effectivePublicKey, requireSignatures, anchorOnFirst: false, allowPreEd25519Only: true,
  });
  if (!rootResult.valid) {
    return forestFail(rootResult.message, rootResult.count, segmentNames.length, { ...rootResult.break, segment: 'root' });
  }

  const chainsBySeq = new Map([['root', seqMap(rootRaw)]]);
  const anchorBySegment = new Map();
  const segmentResults = new Map();
  const segmentRawByName = new Map();
  let totalCount = rootResult.count;
  let allSigned = rootResult.count === 0 ? true : rootResult.signed;
  let forestSawEd25519 = rootResult.sawEd25519Entry;

  for (const name of segmentNames) {
    const raw = readRawLines(segmentPath(dir, name));
    const result = verifyChain(raw, {
      key, publicKey: effectivePublicKey, requireSignatures, anchorOnFirst: true, allowPreEd25519Only: true,
    });
    if (!result.valid) {
      return forestFail(`manifest.d/${name}: ${result.message}`, totalCount + result.count, segmentNames.length, { ...result.break, segment: name });
    }
    chainsBySeq.set(name, seqMap(raw));
    anchorBySegment.set(name, result.firstAnchor === undefined ? null : result.firstAnchor);
    segmentResults.set(name, result);
    segmentRawByName.set(name, raw);
    totalCount += result.count;
    allSigned = allSigned && (result.count === 0 ? true : result.signed);
    if (result.sawEd25519Entry) forestSawEd25519 = true;
  }

  for (const name of segmentNames) {
    const resolved = resolveAnchor(anchorBySegment.get(name), chainsBySeq, rootResult.count > 0);
    if (!resolved.ok) {
      return forestFail(`manifest.d/${name}: ${resolved.reason}`, totalCount, segmentNames.length, {
        seq: null, lineNo: null, reason: resolved.reason, segment: name,
      });
    }
  }

  const cycleCheck = detectAnchorCycle(anchorBySegment);
  if (!cycleCheck.ok) {
    return forestFail(`manifest.d/${cycleCheck.segment}: anchor cycle detected`, totalCount, segmentNames.length, {
      seq: null, lineNo: null, reason: 'anchor cycle', segment: cycleCheck.segment,
    });
  }

  if (markerCheck.auth === 'keyed' || (hasHmacKey && !requireSignatures) || hasEd25519Verifier) {
    const effectiveSegmentResults = hasHmacKey
      ? segmentResults
      : new Map([...segmentResults.entries()].map(([name, res]) => [name, { ...res, sawSignedEntry: res.sawSignedEntry || res.sawSigField }]));
    const eraCheck = checkForestSignedEra({
      declaredAuth: markerCheck.auth,
      rootEmpty: rootRaw.length === 0,
      rootCutover: hasManifestCutoverTail(rootRaw),
      segmentNames,
      anchorBySegment,
      rootSawSigned: hasHmacKey ? rootResult.sawSignedEntry : (rootResult.sawSignedEntry || rootResult.sawSigField),
      rootFirstUnsigned: rootResult.firstUnsigned,
      segmentResults: effectiveSegmentResults,
    });
    if (!eraCheck.ok) {
      const u = eraCheck.firstUnsigned;
      const prefix = eraCheck.segment === 'root' ? '' : `manifest.d/${eraCheck.segment}: `;
      return forestFail(`${prefix}chain broken at seq ${u.seq} (line ${u.lineNo}): unsigned entry`, totalCount, segmentNames.length, {
        seq: u.seq, lineNo: u.lineNo, reason: 'unsigned entry', segment: eraCheck.segment,
      });
    }
  }

  let ed25519Cutover = null;
  let attestedSegments = null;
  if (hasEd25519Verifier) {
    const binding = verifyEd25519EpochBindings({
      dir, rootRaw, rootResult, segmentRawByName, segmentResults,
      key, publicKey: effectivePublicKey, forestSawEd25519, anchorBySegment,
    });
    if (!binding.ok) {
      return forestFail(binding.message, totalCount, segmentNames.length, {
        seq: binding.seq, lineNo: binding.lineNo, reason: binding.reason, segment: binding.segment,
      });
    }
    ed25519Cutover = binding.ed25519Cutover;
    attestedSegments = binding.attestedSegments;

    const edEra = checkForestEd25519Era({
      segmentNames, anchorBySegment,
      rootSawEd25519: rootResult.sawEd25519Entry,
      rootNonEd25519Count: rootResult.nonEd25519Count,
      segmentResults, forestSawEd25519, attestedSegments: binding.attestedSegments,
    });
    if (!edEra.ok) {
      const u = edEra.firstNonEd25519;
      const detail = edEra.unattested ? 'unattested non-ed25519 segment after ed25519 era' : 'non-ed25519 entry after ed25519 era';
      return forestFail(`manifest.d/${edEra.segment}: chain broken at seq ${u.seq} (line ${u.lineNo}): ${detail}`, totalCount, segmentNames.length, {
        seq: u.seq, lineNo: u.lineNo, reason: 'downgrade after ed25519 entry', segment: edEra.segment,
      });
    }
    if (requireSignatures && !hasHmacKey && totalCount > 0 && !forestSawEd25519) {
      return forestFail('manifest forest has no valid ed25519 signatures', totalCount, segmentNames.length, {
        seq: null, lineNo: null, reason: 'no valid ed25519 signatures', segment: 'root',
      });
    }
  }

  const compactionCheck = verifyCompactionSegments({
    dir,
    segmentRawByName,
    segmentResults,
    key,
    publicKey: effectivePublicKey,
    hasHmacKey,
    hasEd25519Verifier,
    forestSawEd25519,
    attestedSegments,
  });
  if (!compactionCheck.ok) {
    return forestFail(compactionCheck.message, totalCount, segmentNames.length, {
      seq: compactionCheck.seq, lineNo: compactionCheck.lineNo, reason: compactionCheck.reason, segment: compactionCheck.segment,
    });
  }

  const signed = hasHmacKey ? allSigned : (hasEd25519Verifier && requireSignatures && forestSawEd25519);
  return {
    valid: true,
    message: signed
      ? `manifest ok, signed (${totalCount} entries, ${segmentNames.length} segments)`
      : `manifest ok (${totalCount} entries, ${segmentNames.length} segments)`,
    count: totalCount,
    segments: segmentNames.length,
    signed,
    break: null,
    ...(ed25519Cutover ? { ed25519Cutover } : {}),
  };
}
