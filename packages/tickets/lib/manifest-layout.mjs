// manifest-layout.mjs — path helpers, filename grammar, bounded FS readers,
// and ULID/slug utilities for ADLC segmented gate manifests.

import {
  existsSync,
  fstatSync,
  lstatSync,
  readdirSync,
  readFileSync,
  openSync,
  readSync,
  closeSync,
  constants as fsConstants,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const SEGMENT_DIRNAME = 'manifest.d';
export const SEGMENT_NAME_RE = /^[a-z0-9-]{1,40}-[0-9A-HJKMNP-TV-Z]{26}\.jsonl$/;
export const RESERVED_NAMES = new Set(['.store.json', '.lineage']);
export const MARKER_NAME = '.store.json';
export const LINEAGE_NAME = '.lineage';
export const MARKER_FORMAT = 'adlc-manifest-segments';
export const MARKER_VERSION = 1;
export const LOCK_SUFFIX = '.lock';
export const MAX_LOCAL_JSON_BYTES = 4096;
export const MAX_LOCK_OWNER_BYTES = 512;
export const MAX_FIRST_LINE_BYTES = 65536;
export const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const OVERSIZED_FIRST_ENTRY = Symbol('oversized-first-entry');
export const MALFORMED_FIRST_ENTRY = Symbol('malformed-first-entry');

export function segmentDirPath(dir = '.adlc') {
  return join(dir, SEGMENT_DIRNAME);
}

export function segmentPath(dir = '.adlc', name) {
  return join(segmentDirPath(dir), name);
}

export function markerPath(dir = '.adlc') {
  return join(segmentDirPath(dir), MARKER_NAME);
}

export function lineagePath(dir = '.adlc') {
  return join(segmentDirPath(dir), LINEAGE_NAME);
}

export function looksLikeGenuineLedgerLock(path, size) {
  if (size === 0) return true;
  if (size >= MAX_LOCK_OWNER_BYTES) return false;
  let parsed = null;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8').trim());
  } catch {
    // leave parsed at null
  }
  return Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed)
    && typeof parsed.token === 'string' && typeof parsed.pid === 'number'
    && typeof parsed.hostname === 'string' && typeof parsed.startedAt === 'string';
}

export function isSymlinkOrOtherNonRegular(path) {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return false;
  }
  return !st.isFile();
}

export function readBoundedJsonNoFollow(path) {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  let fd;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(MAX_LOCAL_JSON_BYTES);
    const bytesRead = readSync(fd, buf, 0, MAX_LOCAL_JSON_BYTES, 0);
    if (bytesRead >= MAX_LOCAL_JSON_BYTES) return null;
    return JSON.parse(buf.subarray(0, bytesRead).toString('utf8'));
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

export function hasActivationMarker(dir = '.adlc') {
  const parsed = readBoundedJsonNoFollow(markerPath(dir));
  return Boolean(parsed) && typeof parsed === 'object'
    && parsed.format === MARKER_FORMAT && parsed.version === MARKER_VERSION;
}

export function rootEndsInCutover(dir = '.adlc') {
  const rootPath = join(dir, 'manifest.jsonl');
  if (!existsSync(rootPath)) return false;
  let content;
  try {
    content = readFileSync(rootPath, 'utf8');
  } catch {
    return false;
  }
  const lines = content.split('\n').filter((line) => line.trim() !== '');
  if (lines.length === 0) return false;
  try {
    const last = JSON.parse(lines.at(-1));
    return Boolean(last) && typeof last === 'object' && last.gate === 'manifest-cutover';
  } catch {
    return false;
  }
}

export function isSegmentedRepo(dir = '.adlc') {
  return hasActivationMarker(dir) || rootEndsInCutover(dir);
}

export function discoverSegments(dir = '.adlc') {
  const segDir = segmentDirPath(dir);
  let dirStat;
  try {
    dirStat = lstatSync(segDir);
  } catch {
    return { valid: [], invalid: [] };
  }
  if (dirStat.isSymbolicLink()) {
    return { valid: [], invalid: [{ name: '.', reason: 'manifest.d/ is a symlink' }] };
  }
  if (!dirStat.isDirectory()) {
    return { valid: [], invalid: [{ name: '.', reason: 'manifest.d/ is not a directory' }] };
  }

  const valid = [];
  const invalid = [];
  const seenLower = new Map();

  let names;
  try {
    names = readdirSync(segDir).sort();
  } catch (err) {
    return { valid: [], invalid: [{ name: '.', reason: `cannot read manifest.d/: ${err.message}` }] };
  }

  for (const name of names) {
    if (RESERVED_NAMES.has(name)) continue;
    const full = join(segDir, name);
    let st;
    try {
      st = lstatSync(full);
    } catch (err) {
      invalid.push({ name, reason: `cannot stat: ${err.message}` });
      continue;
    }
    if (st.isSymbolicLink()) {
      invalid.push({ name, reason: 'symlink' });
      continue;
    }
    if (st.isDirectory()) {
      invalid.push({ name, reason: 'nested directory' });
      continue;
    }
    if (!st.isFile()) {
      invalid.push({ name, reason: 'not a regular file' });
      continue;
    }
    if (name.endsWith(LOCK_SUFFIX)) {
      if (looksLikeGenuineLedgerLock(full, st.size)) continue;
      invalid.push({ name, reason: 'lock-suffixed object is not a genuine advisory lock' });
      continue;
    }
    if (!SEGMENT_NAME_RE.test(name)) {
      invalid.push({ name, reason: 'bad filename grammar' });
      continue;
    }
    const lower = name.toLowerCase();
    if (seenLower.has(lower)) {
      invalid.push({ name, reason: `case-colliding with ${seenLower.get(lower)}` });
      continue;
    }
    seenLower.set(lower, name);
    valid.push(name);
  }
  return { valid, invalid };
}

export function encodeUlidPart(value, width) {
  let remaining = BigInt(value);
  let output = '';
  for (let i = 0; i < width; i += 1) {
    output = ULID_ALPHABET[Number(remaining & 31n)] + output;
    remaining >>= 5n;
  }
  return output;
}

export function generateSegmentUlid(now = Date.now(), entropy = randomBytes(10)) {
  if (!Number.isSafeInteger(now) || now < 0 || now > 0xffffffffffff) throw new RangeError('ULID timestamp out of range');
  if (!Buffer.isBuffer(entropy) || entropy.length !== 10) throw new TypeError('ULID entropy must be 10 bytes');
  const random = BigInt(`0x${entropy.toString('hex')}`);
  return `${encodeUlidPart(BigInt(now), 10)}${encodeUlidPart(random, 16)}`;
}

export function ulidOf(segmentName) {
  return segmentName.slice(segmentName.length - '.jsonl'.length - 26, segmentName.length - '.jsonl'.length);
}

export function deriveSlug(branchName) {
  const lowered = String(branchName ?? '').toLowerCase();
  const substituted = lowered.replace(/[^a-z0-9-]+/g, '-');
  const collapsed = substituted.replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  const truncated = collapsed.slice(0, 40).replace(/-+$/g, '');
  return truncated || 'segment';
}

export function readRawLines(filePath) {
  if (!existsSync(filePath)) return [];
  const content = readFileSync(filePath, 'utf8');
  return content
    .split('\n')
    .map((line, i) => ({ line, lineNo: i + 1 }))
    .filter(({ line }) => line.trim() !== '');
}

export function validateForestMarker(dir = '.adlc') {
  const path = markerPath(dir);
  let st;
  try {
    st = lstatSync(path);
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: true, present: false, auth: null };
    return { ok: false, reason: `cannot stat .store.json: ${err.message}` };
  }
  if (st.isSymbolicLink()) return { ok: false, reason: 'symlink' };
  if (!st.isFile()) return { ok: false, reason: 'not a regular file' };
  const parsed = readBoundedJsonNoFollow(path);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'invalid or oversized .store.json marker' };
  }
  if (parsed.format !== MARKER_FORMAT || parsed.version !== MARKER_VERSION) {
    return { ok: false, reason: 'invalid .store.json format or version' };
  }
  if (parsed.auth !== undefined && parsed.auth !== 'keyed' && parsed.auth !== 'keyless') {
    return { ok: false, reason: 'invalid .store.json auth mode' };
  }
  return { ok: true, present: true, auth: parsed.auth ?? null };
}

export function hasManifestCutoverTail(rootRaw) {
  if (!Array.isArray(rootRaw) || rootRaw.length === 0) return false;
  try {
    const last = JSON.parse(rootRaw.at(-1).line);
    return Boolean(last) && typeof last === 'object' && last.gate === 'manifest-cutover';
  } catch {
    return false;
  }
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
