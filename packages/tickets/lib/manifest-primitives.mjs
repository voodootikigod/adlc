// manifest-primitives.mjs — thin barrel re-exporting shared primitives for
// segmented gate-manifest and ticket-evidence lineage. Single-sourced in
// @adlc/tickets so @adlc/gate-manifest and @adlc/tickets share identical
// definitions (with strict === function identity) without import cycles.

export {
  ADMIN_PUB_FILENAME,
  ED25519_PRIV_PREFIX,
  SIG_ALG_ED25519,
  canonicalEntryBytes,
  generateEd25519KeyPair,
  isEd25519PrivateKey,
  derivePublicKeyPem,
  signEntryEd25519,
  verifyEntryEd25519,
  readAdminPublicKey,
  entrySigValid,
  verifyEntrySig,
} from './manifest-crypto.mjs';

export {
  SEGMENT_DIRNAME,
  SEGMENT_NAME_RE,
  RESERVED_NAMES,
  MARKER_NAME,
  LINEAGE_NAME,
  MARKER_FORMAT,
  MARKER_VERSION,
  LOCK_SUFFIX,
  MAX_LOCAL_JSON_BYTES,
  MAX_LOCK_OWNER_BYTES,
  MAX_FIRST_LINE_BYTES,
  ULID_ALPHABET,
  OVERSIZED_FIRST_ENTRY,
  MALFORMED_FIRST_ENTRY,
  segmentDirPath,
  segmentPath,
  markerPath,
  lineagePath,
  looksLikeGenuineLedgerLock,
  isSymlinkOrOtherNonRegular,
  readBoundedJsonNoFollow,
  hasActivationMarker,
  rootEndsInCutover,
  isSegmentedRepo,
  discoverSegments,
  encodeUlidPart,
  generateSegmentUlid,
  ulidOf,
  deriveSlug,
  readRawLines,
  validateForestMarker,
  hasManifestCutoverTail,
} from './manifest-layout.mjs';

export {
  resolveAnchor,
  detectAnchorCycle,
  orderSegmentNames,
  checkForestSignedEra,
  checkForestEd25519Era,
  isUnsignedKeyedRoot,
  verifyChain,
} from './manifest-chain.mjs';

export {
  ED25519_EPOCH_CHECKPOINT_GATE,
  ED25519_EPOCH_CHECKPOINT_BATCH_GATE,
  ED25519_EPOCH_CHECKPOINT_VERSION,
  MANIFEST_COMPACTION_GATE,
  MANIFEST_COMPACTION_BATCH_GATE,
  MANIFEST_COMPACTION_RETAINED_BATCH_GATE,
  validateEd25519EpochCheckpointData,
  rawPrefixBytesForLineCount,
  extractValidEpochCheckpoints,
  extractCompactedSegments,
  verifyEd25519EpochBindings,
} from './manifest-ed25519-epoch.mjs';

export {
  verifyManifestForest,
} from './manifest-forest.mjs';

export {
  buildEd25519EpochCheckpointData,
  writeEd25519EpochCheckpoint,
} from './manifest-ed25519-cutover.mjs';

export {
  currentBranch,
  readLineageToken,
  writeLineageToken,
  normalizeManifestDirAndCwd,
  peekOpenSegment,
  firstEntryOf,
  recoverOpenSegment,
  assertSegmentPathCommittable,
  resolveOpenSegment,
} from './manifest-lineage.mjs';
