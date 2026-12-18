// manifest-ed25519.mjs — cryptographic Ed25519 verification helpers for
// CI manifest checks against `trustedBase:.adlc/admin.pub`.

import { createHash, createPublicKey } from 'node:crypto';
import {
  ED25519_EPOCH_CHECKPOINT_BATCH_GATE,
  ED25519_EPOCH_CHECKPOINT_GATE,
  SEGMENT_NAME_RE,
  SIG_ALG_ED25519,
  validateEd25519EpochCheckpointData,
  verifyEntrySig,
} from '@adlc/tickets/lib/manifest-primitives.mjs';
import { canonicalJson } from '@adlc/tickets/lib/canonical.mjs';
import { deny, fail } from './errors.mjs';

const MAX_ADMIN_PUB_BYTES = 4096;
const HEX64_RE = /^[0-9a-f]{64}$/;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/**
 * Read and validate `.adlc/admin.pub` exclusively from `trustedBase` (never HEAD).
 *
 * @returns {{ status: 'absent', publicKey: null }
 *         | { status: 'ok', publicKey: string }
 *         | { status: 'error', publicKey: null, reason: string }}
 */
export function readBaseAdminPublicKey(git, trustedBase) {
  const adlcDir = git(['ls-tree', trustedBase, '--', '.adlc'], 'git ls-tree base .adlc');
  if (adlcDir.status !== 0) fail('git ls-tree failed for base .adlc (operational error) — failing closed.');
  const adlcRow = adlcDir.stdout.toString().trim();
  if (adlcRow && adlcRow.split(/\s+/)[0] !== '040000') {
    return { status: 'error', publicKey: null, reason: '.adlc at base is not a directory' };
  }

  const ls = git(['ls-tree', trustedBase, '--', '.adlc/admin.pub'], 'git ls-tree base admin.pub');
  if (ls.status !== 0) fail('git ls-tree failed for base .adlc/admin.pub (operational error) — failing closed.');
  const row = ls.stdout.toString().trim();
  if (!row) return { status: 'absent', publicKey: null };

  const [mode, type, hash] = row.split(/\s+/);
  if (type !== 'blob' || mode !== '100644') {
    return { status: 'error', publicKey: null, reason: '.adlc/admin.pub must be a regular 100644 file, not a symlink or submodule' };
  }

  const blob = git(['cat-file', 'blob', hash], 'git cat-file base admin.pub blob', { raw: true });
  if (blob.status !== 0) fail('git cat-file failed for base .adlc/admin.pub (operational error) — failing closed.');
  const raw = Buffer.from(blob.stdout);
  if (raw.length === 0 || raw.length > MAX_ADMIN_PUB_BYTES) {
    return { status: 'error', publicKey: null, reason: `.adlc/admin.pub size (${raw.length} bytes) out of bounds (1..${MAX_ADMIN_PUB_BYTES})` };
  }

  let keyObj;
  try {
    keyObj = createPublicKey({ key: raw, format: 'pem', type: 'spki' });
  } catch (err) {
    return { status: 'error', publicKey: null, reason: `invalid SPKI PEM: ${err.message}` };
  }
  if (keyObj.type !== 'public' || keyObj.asymmetricKeyType !== 'ed25519') {
    return { status: 'error', publicKey: null, reason: `expected Ed25519 public key, got ${keyObj.asymmetricKeyType ?? keyObj.type}` };
  }
  return { status: 'ok', publicKey: keyObj.export({ type: 'spki', format: 'pem' }) };
}

/**
 * Cryptographically verify that every raw JSONL line carries a valid Ed25519 v2
 * signature under `publicKey` (read from `trustedBase:.adlc/admin.pub`).
 */
export function assertEntriesEd25519Signed(rawLines, label, publicKey) {
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    let entry;
    try {
      entry = JSON.parse(raw);
    } catch {
      deny(`${label} entry ${i + 1} is not valid JSON`);
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      deny(`${label} entry ${i + 1} must be a JSON object`);
    }
    if (entry.sigVersion !== 2 || entry.sigAlg !== SIG_ALG_ED25519) {
      deny(`${label} entry seq ${entry.seq ?? i + 1} must be signed with Ed25519 v2 (sigAlg "${SIG_ALG_ED25519}", sigVersion 2)`);
    }
    if (typeof entry.sig !== 'string' || entry.sig.length === 0) {
      deny(`${label} entry seq ${entry.seq ?? i + 1} is missing an Ed25519 signature`);
    }
    if (!verifyEntrySig(null, entry, { publicKey })) {
      deny(`${label} entry seq ${entry.seq ?? i + 1} failed Ed25519 signature verification against base .adlc/admin.pub`);
    }
  }
}

/** Exact raw byte prefix covering the first `lineCount` non-blank lines in `buf`. */
export function rawPrefixBytesFromBuffer(buf, lineCount) {
  if (!Buffer.isBuffer(buf) || !Number.isInteger(lineCount) || lineCount < 0) return null;
  if (lineCount === 0) return Buffer.alloc(0);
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

function countNonEd25519Entries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return 0;
  let count = 0;
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed?.sigAlg !== SIG_ALG_ED25519) count += 1;
    } catch {
      count += 1;
    }
  }
  return count;
}

function assembleBatches(entries, headerEntry, label) {
  const batches = new Map();
  for (const entry of entries) {
    if (entry?.gate !== ED25519_EPOCH_CHECKPOINT_BATCH_GATE) continue;
    if (entry.data?.segmentsDigest !== headerEntry.data.segmentsDigest) continue;
    const idx = entry.data?.batchIndex;
    if (!Number.isInteger(idx) || idx < 0 || idx >= headerEntry.data.batchCount || batches.has(idx)) {
      deny(`${label}: invalid ed25519 epoch checkpoint batch index`);
    }
    if (!entry.data?.segments || typeof entry.data.segments !== 'object' || Array.isArray(entry.data.segments)) {
      deny(`${label}: invalid ed25519 epoch checkpoint batch segments map`);
    }
    batches.set(idx, entry.data.segments);
  }
  if (batches.size !== headerEntry.data.batchCount) {
    deny(`${label}: incomplete ed25519 epoch checkpoint batches`);
  }
  const merged = {};
  for (let i = 0; i < headerEntry.data.batchCount; i += 1) {
    for (const [seg, info] of Object.entries(batches.get(i))) {
      if (
        !SEGMENT_NAME_RE.test(seg)
        || !info || typeof info !== 'object' || Array.isArray(info)
        || !HEX64_RE.test(info.sha256) || !Number.isInteger(info.lines) || info.lines < 1
        || Object.hasOwn(merged, seg)
      ) {
        deny(`${label}: invalid segment '${seg}' in ed25519 epoch checkpoint batch`);
      }
      merged[seg] = info;
    }
  }
  if (sha256(canonicalJson(merged)) !== headerEntry.data.segmentsDigest) {
    deny(`${label}: ed25519 epoch checkpoint segmentsDigest mismatch`);
  }
  return merged;
}

/**
 * Validate any Ed25519 epoch-checkpoint entries contained in a newly added or
 * appended chain against the in-memory HEAD root & segment buffers.
 */
export function validateEpochCheckpointEntriesInMemory({ entries, label, headRootBytes, headSegments }) {
  for (const entry of entries) {
    if (entry?.gate !== ED25519_EPOCH_CHECKPOINT_GATE) continue;
    const valid = validateEd25519EpochCheckpointData(entry.data);
    if (!valid.ok) {
      deny(`${label}: invalid ed25519 epoch checkpoint: ${valid.reason}`);
    }
    const actualRootNonEd25519 = countNonEd25519Entries(headRootBytes);
    if (entry.data.rootLines === 0) {
      if (actualRootNonEd25519 !== 0) {
        deny(`${label}: ed25519 epoch checkpoint rootLines is 0 but HEAD root has ${actualRootNonEd25519} non-Ed25519 entries`);
      }
    } else {
      const rootPrefix = actualRootNonEd25519 === entry.data.rootLines
        ? rawPrefixBytesFromBuffer(headRootBytes, entry.data.rootLines)
        : null;
      if (rootPrefix === null || sha256(rootPrefix) !== entry.data.rootSha256) {
        deny(`${label}: ed25519 epoch checkpoint rootSha256/rootLines does not match HEAD .adlc/manifest.jsonl`);
      }
    }

    const segments = entry.data.batchCount > 0
      ? assembleBatches(entries, entry, label)
      : entry.data.segments;
    for (const [segName, pinned] of Object.entries(segments)) {
      const segBytes = headSegments?.get(segName);
      if (!Buffer.isBuffer(segBytes)) {
        deny(`${label}: ed25519 epoch checkpoint references missing segment .adlc/manifest.d/${segName}`);
      }
      const actualSegNonEd25519 = countNonEd25519Entries(segBytes);
      const segPrefix = actualSegNonEd25519 === pinned.lines
        ? rawPrefixBytesFromBuffer(segBytes, pinned.lines)
        : null;
      if (segPrefix === null || sha256(segPrefix) !== pinned.sha256) {
        deny(`${label}: ed25519 epoch checkpoint digest/line count mismatch for .adlc/manifest.d/${segName}`);
      }
    }
    if (headSegments instanceof Map) {
      for (const [segName, segBytes] of headSegments.entries()) {
        if (!Buffer.isBuffer(segBytes)) continue;
        if (countNonEd25519Entries(segBytes) > 0 && !Object.hasOwn(segments, segName)) {
          deny(
            `${label}: ed25519 epoch checkpoint omits non-Ed25519 segment .adlc/manifest.d/${segName} — every pre-Ed25519 segment must be attested`,
          );
        }
      }
    }
  }
}
