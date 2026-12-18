// manifest-ed25519-cutover.mjs — builder and writer for attested Ed25519
// epoch-checkpoint entries (both segmented and monolithic manifests).

import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { canonicalJson, sha256 } from './canonical.mjs';
import { fsyncDirectory, writeFileAtomic } from './durability.mjs';
import { conflict, invalid } from './errors.mjs';
import { validateKeyParam } from './key-contract.mjs';
import { withManifestLock } from './manifest-lock.mjs';
import {
  ADMIN_PUB_FILENAME,
  SIG_ALG_ED25519,
  derivePublicKeyPem,
  isEd25519PrivateKey,
  readAdminPublicKey,
  signEntryEd25519,
} from './manifest-crypto.mjs';
import {
  MAX_FIRST_LINE_BYTES,
  discoverSegments,
  generateSegmentUlid,
  isSegmentedRepo,
  lineagePath,
  readRawLines,
  segmentDirPath,
  segmentPath,
} from './manifest-layout.mjs';
import { verifyChain } from './manifest-chain.mjs';
import {
  ED25519_EPOCH_CHECKPOINT_BATCH_GATE,
  ED25519_EPOCH_CHECKPOINT_GATE,
  ED25519_EPOCH_CHECKPOINT_VERSION,
  extractValidEpochCheckpoints,
  rawPrefixBytesForLineCount,
} from './manifest-ed25519-epoch.mjs';
import { verifyManifestForest } from './manifest-forest.mjs';

const CHECKPOINT_LINE1_LIMIT_BYTES = 48 * 1024;
const CHECKPOINT_BATCH_SIZE = 100;
const MAX_REASON_LENGTH = 4096;
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function assertNotSymlinkPath(filePath, label, { mustBeDir = false } = {}) {
  let st = null;
  try { st = lstatSync(filePath); }
  catch (err) {
    if (err?.code === 'ENOENT') return;
    throw invalid('UNSAFE_MANIFEST_PATH', `cannot stat ${label}: ${err.message}`);
  }
  if (st.isSymbolicLink()) {
    throw invalid('UNSAFE_MANIFEST_PATH', `refusing to write checkpoint through symlinked ${label}`);
  }
  if (mustBeDir && !st.isDirectory()) {
    throw invalid('UNSAFE_MANIFEST_PATH', `${label} must be a directory`);
  }
}

function validateReason(reason) {
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw invalid('INVALID_CHECKPOINT_OPTIONS', 'reason must be a non-empty string');
  }
  if (reason.length > MAX_REASON_LENGTH) {
    throw invalid('INVALID_CHECKPOINT_OPTIONS', `reason must be at most ${MAX_REASON_LENGTH} characters`);
  }
}

export function buildEd25519EpochCheckpointData(dir = '.adlc', { reason = 'ed25519 epoch cutover' } = {}) {
  validateReason(reason);
  assertNotSymlinkPath(dir, '.adlc directory', { mustBeDir: true });
  const discovered = discoverSegments(dir);
  if (discovered.invalid.length > 0) {
    const first = discovered.invalid[0];
    throw new Error(`cannot build Ed25519 epoch checkpoint: manifest.d/${first.name}: ${first.reason}`);
  }
  const rootPath = join(dir, 'manifest.jsonl');
  let rootLines = 0;
  let rootSha256 = null;
  let rootStat = null;
  try { rootStat = lstatSync(rootPath); }
  catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (rootStat) {
    if (rootStat.isSymbolicLink() || !rootStat.isFile()) {
      throw new Error('cannot build Ed25519 epoch checkpoint: manifest.jsonl must be a regular file');
    }
    const rootRaw = readRawLines(rootPath);
    if (rootRaw.length > 0) {
      const rootCheck = verifyChain(rootRaw, { key: null, requireSignatures: false, anchorOnFirst: false });
      if (!rootCheck.valid) {
        throw new Error(`cannot build Ed25519 epoch checkpoint: root manifest invalid (${rootCheck.message})`);
      }
      rootLines = rootCheck.nonEd25519Count;
      if (rootLines > 0) {
        const prefix = rawPrefixBytesForLineCount(rootPath, rootLines);
        if (prefix === null) throw new Error('cannot compute raw prefix bytes for manifest.jsonl');
        rootSha256 = sha256(prefix);
      }
    }
  }

  const segments = {};
  for (const name of [...discovered.valid].sort()) {
    const segFile = segmentPath(dir, name);
    const raw = readRawLines(segFile);
    const check = verifyChain(raw, { key: null, requireSignatures: false, anchorOnFirst: true });
    if (!check.valid) {
      throw new Error(`cannot build Ed25519 epoch checkpoint: segment ${name} invalid (${check.message})`);
    }
    if (check.nonEd25519Count > 0) {
      const prefix = rawPrefixBytesForLineCount(segFile, check.nonEd25519Count);
      if (prefix === null) throw new Error(`cannot compute raw prefix bytes for segment ${name}`);
      segments[name] = { sha256: sha256(prefix), lines: check.nonEd25519Count };
    }
  }

  return { version: ED25519_EPOCH_CHECKPOINT_VERSION, reason, rootSha256, rootLines, segments };
}

export function writeEd25519EpochCheckpoint(
  dir = '.adlc',
  { key, reason = 'ed25519 epoch cutover', branch = undefined, ulid = undefined, now = Date.now } = {},
) {
  const signingKey = validateKeyParam(key);
  if (!isEd25519PrivateKey(signingKey)) {
    throw new TypeError('writeEd25519EpochCheckpoint requires an Ed25519 private key (ed25519-priv:...)');
  }
  validateReason(reason);
  if (ulid !== undefined && (typeof ulid !== 'string' || !ULID_RE.test(ulid))) {
    throw invalid('INVALID_CHECKPOINT_OPTIONS', 'ulid must be a 26-character Crockford Base32 ULID');
  }
  const rootPath = join(dir, 'manifest.jsonl');
  assertNotSymlinkPath(dir, '.adlc directory', { mustBeDir: true });
  assertNotSymlinkPath(rootPath, 'manifest.jsonl');
  assertNotSymlinkPath(segmentDirPath(dir), 'manifest.d/');

  const derivedPub = derivePublicKeyPem(signingKey);
  const checkAdminPub = () => {
    const adminPub = readAdminPublicKey(dir);
    if (adminPub.status === 'error') throw new Error(`${ADMIN_PUB_FILENAME}: ${adminPub.reason}`);
    if (adminPub.status === 'ok' && adminPub.publicKey !== derivedPub) {
      throw new Error(`Ed25519 private key does not match ${ADMIN_PUB_FILENAME}`);
    }
  };
  checkAdminPub();

  const segmented = isSegmentedRepo(dir);
  const lockTarget = segmented ? lineagePath(dir) : rootPath;

  return withManifestLock(lockTarget, () => {
    if (isSegmentedRepo(dir) !== segmented) {
      throw conflict('MANIFEST_FROZEN', 'manifest segmentation state changed while acquiring lock');
    }
    checkAdminPub();

    const preVerify = verifyManifestForest(dir, { key: null, publicKey: derivedPub, requireSignatures: false });
    if (!preVerify.valid) {
      throw new Error(`cannot write Ed25519 epoch checkpoint on invalid manifest forest: ${preVerify.message}`);
    }

    const checkpointData = buildEd25519EpochCheckpointData(dir, { reason });
    const ts = new Date(now()).toISOString();
    const rootRaw = readRawLines(rootPath);
    const rootLast = rootRaw.at(-1)?.line ?? null;
    const rootLastEntry = rootLast ? JSON.parse(rootLast) : null;

    const signEntry = (e) => {
      const signed = { ...e, sigVersion: 2, sigAlg: SIG_ALG_ED25519 };
      signed.sig = signEntryEd25519(signingKey, signed);
      return signed;
    };

    if (!segmented) {
      const existingBytes = existsSync(rootPath) ? readFileSync(rootPath) : Buffer.alloc(0);
      const needsLeadingNewline = existingBytes.length > 0 && existingBytes[existingBytes.length - 1] !== 0x0a;
      if (needsLeadingNewline && checkpointData.rootLines > 0 && checkpointData.rootLines === rootRaw.length) {
        checkpointData.rootSha256 = sha256(Buffer.concat([existingBytes, Buffer.from('\n')]));
      }
      const existingCps = extractValidEpochCheckpoints({
        rootRaw, segmentRawByName: new Map(), key: null, publicKey: derivedPub,
      });
      if (!existingCps.ok) {
        throw new Error(`Ed25519 epoch checkpoint self-verification failed: ${existingCps.message}`);
      }
      for (const prevCp of existingCps.checkpoints) {
        if (prevCp.source !== 'epoch-checkpoint') continue;
        if (
          prevCp.data.rootLines !== checkpointData.rootLines
          || prevCp.data.rootSha256 !== checkpointData.rootSha256
          || Object.keys(prevCp.data.segments).length !== 0
        ) {
          throw new Error('Ed25519 epoch checkpoint self-verification failed: conflicting ed25519 epoch checkpoints');
        }
      }

      const entry = signEntry({
        seq: rootLastEntry ? rootLastEntry.seq + 1 : 1,
        gate: ED25519_EPOCH_CHECKPOINT_GATE,
        ts,
        data: checkpointData,
        files: {},
        prev: rootLast ? sha256(rootLast) : null,
      });
      const entryLine = JSON.stringify(entry);
      if (Buffer.byteLength(entryLine, 'utf8') >= MAX_FIRST_LINE_BYTES) {
        throw invalid('OVERSIZED_CHECKPOINT_ENTRY', `checkpoint entry exceeds ${MAX_FIRST_LINE_BYTES}-byte limit`);
      }
      const selfCheck = verifyChain(
        [...rootRaw, { line: entryLine, lineNo: rootRaw.length + 1 }],
        { key: null, publicKey: derivedPub, requireSignatures: true, anchorOnFirst: false },
      );
      if (!selfCheck.valid) {
        throw new Error(`Ed25519 epoch checkpoint self-verification failed: ${selfCheck.message}`);
      }

      mkdirSync(dir, { recursive: true });
      const fd = openSync(rootPath, 'a');
      try {
        writeFileSync(fd, `${needsLeadingNewline ? '\n' : ''}${entryLine}\n`);
        fsyncSync(fd);
      } finally { closeSync(fd); }
      fsyncDirectory(dirname(rootPath));
      const verified = verifyManifestForest(dir, { key: null, publicKey: derivedPub, requireSignatures: true });
      if (!verified.valid) throw new Error(`Ed25519 epoch checkpoint self-verification failed: ${verified.message}`);
      return { segment: 'root', entry, entries: [entry], data: checkpointData, verified };
    }

    const segUlid = ulid ?? generateSegmentUlid(now());
    const segName = `ed25519-cutover-${segUlid}.jsonl`;
    const targetPath = segmentPath(dir, segName);
    if (existsSync(targetPath)) throw new Error(`checkpoint segment ${segName} already exists`);
    const anchor = rootLastEntry ? { segment: 'root', seq: rootLastEntry.seq, lineHash: sha256(rootLast) } : null;

    const inlineEntry = signEntry({
      seq: 1,
      anchor,
      ...(branch !== undefined ? { branch } : {}),
      gate: ED25519_EPOCH_CHECKPOINT_GATE,
      ts,
      data: checkpointData,
      files: {},
      prev: null,
    });

    const entries = [];
    if (Buffer.byteLength(JSON.stringify(inlineEntry), 'utf8') <= CHECKPOINT_LINE1_LIMIT_BYTES) {
      entries.push(inlineEntry);
    } else {
      const segPairs = Object.entries(checkpointData.segments).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const batchCount = Math.ceil(segPairs.length / CHECKPOINT_BATCH_SIZE);
      const segmentsDigest = sha256(canonicalJson(checkpointData.segments));
      const headerEntry = signEntry({
        seq: 1,
        anchor,
        ...(branch !== undefined ? { branch } : {}),
        gate: ED25519_EPOCH_CHECKPOINT_GATE,
        ts,
        data: {
          version: ED25519_EPOCH_CHECKPOINT_VERSION,
          reason,
          rootSha256: checkpointData.rootSha256,
          rootLines: checkpointData.rootLines,
          segments: {},
          segmentCount: segPairs.length,
          segmentsDigest,
          batchCount,
        },
        files: {},
        prev: null,
      });
      entries.push(headerEntry);
      let prevRaw = JSON.stringify(headerEntry);
      for (let i = 0; i < batchCount; i += 1) {
        const sliceObj = Object.fromEntries(segPairs.slice(i * CHECKPOINT_BATCH_SIZE, (i + 1) * CHECKPOINT_BATCH_SIZE));
        const batchEntry = signEntry({
          seq: i + 2,
          gate: ED25519_EPOCH_CHECKPOINT_BATCH_GATE,
          ts,
          data: { version: ED25519_EPOCH_CHECKPOINT_VERSION, segmentsDigest, batchIndex: i, batchCount, segments: sliceObj },
          files: {},
          prev: sha256(prevRaw),
        });
        entries.push(batchEntry);
        prevRaw = JSON.stringify(batchEntry);
      }
    }

    if (Buffer.byteLength(JSON.stringify(entries[0]), 'utf8') >= MAX_FIRST_LINE_BYTES) {
      throw invalid('OVERSIZED_CHECKPOINT_ENTRY', `checkpoint header entry exceeds ${MAX_FIRST_LINE_BYTES}-byte limit`);
    }

    mkdirSync(segmentDirPath(dir), { recursive: true });
    writeFileAtomic(targetPath, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`, { mode: 0o644 });
    fsyncDirectory(segmentDirPath(dir));

    const verified = verifyManifestForest(dir, { key: null, publicKey: derivedPub, requireSignatures: true });
    if (!verified.valid) {
      try { unlinkSync(targetPath); } catch {}
      throw new Error(`Ed25519 epoch checkpoint self-verification failed: ${verified.message}`);
    }
    return { segment: segName, entry: entries[0], entries, data: checkpointData, verified };
  });
}
