// manifest-compact.mjs — ADR-0015 verified manifest-segment compaction
// execution for @adlc/tickets (dry-run by default, crash-safe atomic write
// before reverse-dependency prune, Ed25519/HMAC/keyless support).

import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from './canonical.mjs';
import { fsyncDirectory, writeFileAtomic } from './durability.mjs';
import { conflict, invalid, operational, policy } from './errors.mjs';
import { validateKeyParam } from './key-contract.mjs';
import { withManifestLock } from './manifest-lock.mjs';
import {
  ADMIN_PUB_FILENAME,
  derivePublicKeyPem,
  discoverSegments,
  generateSegmentUlid,
  isEd25519PrivateKey,
  isSegmentedRepo,
  lineagePath,
  normalizeManifestDirAndCwd,
  readAdminPublicKey,
  readLineageToken,
  readRawLines,
  segmentDirPath,
  segmentPath,
  validateForestMarker,
  verifyChain,
  verifyManifestForest,
} from './manifest-primitives.mjs';
import {
  collectCheckpointRetirementDeps,
  computePruneOrder,
  selectCompactionPartitions,
} from './manifest-compact-deps.mjs';
import {
  COMPACTION_BATCH_GATE,
  COMPACTION_GATE,
  COMPACTION_RETAINED_BATCH_GATE,
  COMPACTION_SCHEMA_VERSION,
  buildCompactionEntries,
  inspectSegment,
  readCompactedSegments,
  validateCompactionOptions,
} from './manifest-compact-plan.mjs';

export {
  COMPACTION_GATE,
  COMPACTION_BATCH_GATE,
  COMPACTION_RETAINED_BATCH_GATE,
  COMPACTION_SCHEMA_VERSION,
  readCompactedSegments,
};

function assertNotSymlinkPath(filePath, label) {
  let st = null;
  try { st = lstatSync(filePath); }
  catch (err) {
    if (err?.code === 'ENOENT') return;
    throw invalid('UNSAFE_MANIFEST_PATH', `cannot stat ${label}: ${err.message}`);
  }
  if (st.isSymbolicLink()) {
    throw invalid('UNSAFE_MANIFEST_PATH', `refusing to compact through symlinked ${label}`);
  }
}

export function compactManifestSegments(dir = '.adlc', opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const hasExplicitKey = Object.hasOwn(safeOpts, 'key');
  const key = (!hasExplicitKey && safeOpts.dryRun !== false)
    ? null
    : validateKeyParam(safeOpts.key);
  const parsedOpts = validateCompactionOptions(safeOpts);
  const { dir: resolvedDir } = normalizeManifestDirAndCwd(dir, { cwd: safeOpts.cwd });
  assertNotSymlinkPath(resolvedDir, '.adlc directory');
  assertNotSymlinkPath(join(resolvedDir, 'manifest.jsonl'), 'manifest.jsonl');
  assertNotSymlinkPath(segmentDirPath(resolvedDir), 'manifest.d/');
  if (!isSegmentedRepo(resolvedDir)) {
    throw policy('NOT_SEGMENTED', 'manifest compaction requires a segmented manifest forest (.adlc/manifest.d/)');
  }

  const execute = () => {
    let effectivePublicKey = safeOpts.publicKey;
    if (effectivePublicKey === undefined) {
      const adminPub = readAdminPublicKey(resolvedDir);
      if (adminPub.status === 'error') {
        throw conflict('INVALID_MANIFEST', `${ADMIN_PUB_FILENAME}: ${adminPub.reason}`);
      }
      effectivePublicKey = adminPub.publicKey;
    }

    const preVerify = verifyManifestForest(resolvedDir, { key, publicKey: effectivePublicKey, requireSignatures: false });
    if (!preVerify.valid) {
      throw conflict('INVALID_MANIFEST', `refusing to compact invalid manifest forest: ${preVerify.message}`);
    }
    const marker = validateForestMarker(resolvedDir);
    if (!marker.ok) throw conflict('INVALID_MANIFEST', `manifest.d/.store.json: ${marker.reason}`);

    if (!parsedOpts.dryRun && isEd25519PrivateKey(key) && effectivePublicKey !== null && derivePublicKeyPem(key) !== effectivePublicKey) {
      throw conflict('KEY_MISMATCH', `Ed25519 private key does not match ${ADMIN_PUB_FILENAME}`);
    }

    const { valid: allSegments } = discoverSegments(resolvedDir);
    const rootPath = join(resolvedDir, 'manifest.jsonl');
    const rootRawLines = readRawLines(rootPath);
    const rootBytes = existsSync(rootPath) ? readFileSync(rootPath) : Buffer.alloc(0);
    const rootCheck = verifyChain(rootRawLines, { key, publicKey: effectivePublicKey, requireSignatures: false, anchorOnFirst: false });
    const segInfoMap = new Map(allSegments.map((name) => [name, inspectSegment(resolvedDir, name, key, effectivePublicKey)]));

    const forestHasEd25519 = rootCheck.sawEd25519Entry || [...segInfoMap.values()].some((i) => i.sawEd25519Entry);
    if (!parsedOpts.dryRun) {
      const rootHasSigs = rootCheck.sawSignedEntry || rootCheck.sawSigField;
      const anySegmentHasSigs = [...segInfoMap.values()].some((i) => i.sawSignedEntry || i.sawSigField);
      if (key === null && (marker.auth === 'keyed' || effectivePublicKey !== null || preVerify.signed || rootHasSigs || anySegmentHasSigs)) {
        throw policy('MANIFEST_KEY_REQUIRED', 'cannot compact a signed or keyed manifest forest without a signing key');
      }
      if (key !== null && !isEd25519PrivateKey(key) && forestHasEd25519) {
        throw policy('ED25519_REQUIRED', 'manifest forest is in the Ed25519 era — refusing to sign compaction checkpoint with an HMAC key');
      }
    }

    const segmentRawByName = new Map(allSegments.map((name) => [name, segInfoMap.get(name).rawLines]));
    const checkpointDeps = collectCheckpointRetirementDeps({
      rootRaw: rootRawLines,
      segmentRawByName,
      allSegments,
      key,
      publicKey: effectivePublicKey,
      forestSawEd25519: forestHasEd25519,
    });

    const token = readLineageToken(resolvedDir);
    const openLineage = token && segInfoMap.has(token.segment) ? token.segment : null;
    const { eligible, retainedSet, skippedSegments } = selectCompactionPartitions(allSegments, segInfoMap, {
      openLineage,
      keepRecent: parsedOpts.keepRecent,
      explicitSegments: parsedOpts.segments,
      checkpointDeps,
    });

    if (eligible.length === 0 || eligible.length < parsedOpts.minSegments) {
      return {
        dryRun: parsedOpts.dryRun,
        applied: false,
        reason: eligible.length === 0 ? 'nothing-to-compact' : 'below-min-segments',
        targetSegment: null,
        compactedSegments: [],
        retainedSegments: [...allSegments].sort(),
        skippedSegments,
        compactedSegmentCount: 0,
        retainedSegmentCount: allSegments.length,
        compactedEntryCount: 0,
        newSegmentEntryCount: 0,
        compactedBytes: 0,
        newSegmentBytes: 0,
        bytesReclaimed: 0,
        preservedRevocations: 0,
        preservedBypassMarker: false,
        checkpoint: null,
      };
    }

    const compactUlid = parsedOpts.ulid ?? generateSegmentUlid(parsedOpts.now());
    const targetName = `compaction-${compactUlid}.jsonl`;
    if (allSegments.some((s) => s.toLowerCase() === targetName.toLowerCase()) || existsSync(segmentPath(resolvedDir, targetName))) {
      throw conflict('SEGMENT_COLLISION', `compaction target segment ${targetName} already exists`);
    }

    const rootLastLine = rootRawLines.at(-1)?.line ?? null;
    const anchor = rootLastLine ? { segment: 'root', seq: JSON.parse(rootLastLine).seq, lineHash: sha256(rootLastLine) } : null;
    const built = buildCompactionEntries({
      eligibleInfos: eligible.map((name) => segInfoMap.get(name)),
      retainedInfos: [...retainedSet].map((name) => segInfoMap.get(name)),
      rootLines: rootRawLines.length,
      rootSha256: rootRawLines.length > 0 ? sha256(rootBytes) : null,
      anchor,
      reason: parsedOpts.reason,
      ts: new Date(parsedOpts.now()).toISOString(),
      key,
    });

    const rawOutputLines = built.entries.map((entry) => JSON.stringify(entry));
    const newSegmentContent = `${rawOutputLines.join('\n')}\n`;
    const newSegmentBytes = Buffer.byteLength(newSegmentContent, 'utf8');
    const summary = {
      dryRun: parsedOpts.dryRun,
      applied: !parsedOpts.dryRun,
      reason: parsedOpts.dryRun ? 'dry-run' : 'compacted',
      targetSegment: targetName,
      compactedSegments: eligible,
      retainedSegments: [...retainedSet].sort(),
      skippedSegments,
      compactedSegmentCount: eligible.length,
      retainedSegmentCount: retainedSet.size,
      compactedEntryCount: built.compactedEntryCount,
      newSegmentEntryCount: built.entries.length,
      compactedBytes: built.compactedBytes,
      newSegmentBytes,
      bytesReclaimed: built.compactedBytes - newSegmentBytes,
      preservedRevocations: built.preservedRevocations,
      preservedBypassMarker: built.preservedBypassMarker,
      checkpoint: built.entries[0],
    };
    const pruneOrder = computePruneOrder(eligible, segInfoMap, retainedSet, checkpointDeps);
    if (parsedOpts.dryRun) return summary;

    const verifyPub = isEd25519PrivateKey(key) ? derivePublicKeyPem(key) : effectivePublicKey;
    const selfCheck = verifyChain(
      rawOutputLines.map((line, i) => ({ line, lineNo: i + 1 })),
      { key, publicKey: verifyPub, requireSignatures: key !== null, anchorOnFirst: true },
    );
    if (!selfCheck.valid) {
      throw operational('COMPACTION_SELF_VERIFY_FAILED', `new compaction segment failed self-verification: ${selfCheck.message}`);
    }

    const targetPath = segmentPath(resolvedDir, targetName);
    writeFileAtomic(targetPath, newSegmentContent, { mode: 0o644 });
    fsyncDirectory(segmentDirPath(resolvedDir));
    parsedOpts.faultInjector?.('after-checkpoint-write', { targetSegment: targetName, targetPath });

    for (const segName of pruneOrder) {
      unlinkSync(segmentPath(resolvedDir, segName));
      parsedOpts.faultInjector?.('after-prune-one', { segment: segName });
    }
    fsyncDirectory(segmentDirPath(resolvedDir));

    const postVerify = verifyManifestForest(resolvedDir, { key, publicKey: verifyPub, requireSignatures: key !== null });
    if (!postVerify.valid) {
      throw operational('COMPACTION_VERIFY_FAILED', `post-compaction forest verification failed: ${postVerify.message}`);
    }
    return { ...summary, verified: postVerify };
  };

  return parsedOpts.dryRun ? execute() : withManifestLock(lineagePath(resolvedDir), execute);
}

export function planManifestCompaction(dir = '.adlc', opts = {}) {
  return compactManifestSegments(dir, { ...(opts ?? {}), dryRun: true });
}
