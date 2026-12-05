// manifest-ed25519-cutover.mjs — builder and writer for attested Ed25519
// epoch-checkpoint entries (both segmented and monolithic manifests).

import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { canonicalJson, sha256 } from './canonical.mjs';
import { fsyncDirectory, writeFileAtomic } from './durability.mjs';
import { validateKeyParam } from './key-contract.mjs';
import {
  ADMIN_PUB_FILENAME,
  SIG_ALG_ED25519,
  derivePublicKeyPem,
  isEd25519PrivateKey,
  readAdminPublicKey,
  signEntryEd25519,
} from './manifest-crypto.mjs';
import {
  discoverSegments,
  generateSegmentUlid,
  isSegmentedRepo,
  readRawLines,
  segmentDirPath,
  segmentPath,
} from './manifest-layout.mjs';
import { verifyChain } from './manifest-chain.mjs';
import {
  ED25519_EPOCH_CHECKPOINT_BATCH_GATE,
  ED25519_EPOCH_CHECKPOINT_GATE,
  ED25519_EPOCH_CHECKPOINT_VERSION,
  rawPrefixBytesForLineCount,
} from './manifest-ed25519-epoch.mjs';
import { verifyManifestForest } from './manifest-forest.mjs';

const CHECKPOINT_LINE1_LIMIT_BYTES = 48 * 1024;
const CHECKPOINT_BATCH_SIZE = 100;

export function buildEd25519EpochCheckpointData(dir = '.adlc', { reason = 'ed25519 epoch cutover' } = {}) {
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
  const derivedPub = derivePublicKeyPem(signingKey);
  const adminPub = readAdminPublicKey(dir);
  if (adminPub.status === 'error') throw new Error(`${ADMIN_PUB_FILENAME}: ${adminPub.reason}`);
  if (adminPub.status === 'ok' && adminPub.publicKey !== derivedPub) {
    throw new Error(`Ed25519 private key does not match ${ADMIN_PUB_FILENAME}`);
  }

  const checkpointData = buildEd25519EpochCheckpointData(dir, { reason });
  const ts = new Date(now()).toISOString();
  const rootPath = join(dir, 'manifest.jsonl');
  const rootRaw = readRawLines(rootPath);
  const rootLast = rootRaw.at(-1)?.line ?? null;
  const rootLastEntry = rootLast ? JSON.parse(rootLast) : null;

  const signEntry = (e) => {
    const signed = { ...e, sigVersion: 2, sigAlg: SIG_ALG_ED25519 };
    signed.sig = signEntryEd25519(signingKey, signed);
    return signed;
  };

  if (!isSegmentedRepo(dir)) {
    const entry = signEntry({
      seq: rootLastEntry ? rootLastEntry.seq + 1 : 1,
      gate: ED25519_EPOCH_CHECKPOINT_GATE,
      ts,
      data: checkpointData,
      files: {},
      prev: rootLast ? sha256(rootLast) : null,
    });
    mkdirSync(dir, { recursive: true });
    const fd = openSync(rootPath, 'a');
    try {
      writeFileSync(fd, `${JSON.stringify(entry)}\n`);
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

  mkdirSync(segmentDirPath(dir), { recursive: true });
  writeFileAtomic(targetPath, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`, { mode: 0o644 });
  fsyncDirectory(segmentDirPath(dir));

  const verified = verifyManifestForest(dir, { key: null, publicKey: derivedPub, requireSignatures: true });
  if (!verified.valid) throw new Error(`Ed25519 epoch checkpoint self-verification failed: ${verified.message}`);
  return { segment: segName, entry: entries[0], entries, data: checkpointData, verified };
}
