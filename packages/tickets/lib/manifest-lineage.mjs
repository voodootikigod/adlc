// manifest-lineage.mjs — branch identity, .lineage token management,
// open-segment recovery, and committability guards for ADLC gate manifests.

import {
  existsSync,
  readFileSync,
  writeFileSync,
  openSync,
  readSync,
  closeSync,
  unlinkSync,
  mkdirSync,
  constants as fsConstants,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { sha256 } from './canonical.mjs';
import {
  ADMIN_PUB_FILENAME,
  entrySigValid,
  readAdminPublicKey,
} from './manifest-crypto.mjs';
import {
  MALFORMED_FIRST_ENTRY,
  MAX_FIRST_LINE_BYTES,
  OVERSIZED_FIRST_ENTRY,
  deriveSlug,
  discoverSegments,
  generateSegmentUlid,
  isSymlinkOrOtherNonRegular,
  lineagePath,
  markerPath,
  readBoundedJsonNoFollow,
  segmentDirPath,
  segmentPath,
  ulidOf,
} from './manifest-layout.mjs';
import { verifyChain } from './manifest-chain.mjs';

export function currentBranch(cwd = process.cwd()) {
  try {
    const out = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out === '' || out === 'HEAD' ? null : out;
  } catch {
    return null;
  }
}

export function readLineageToken(dir = '.adlc') {
  const token = readBoundedJsonNoFollow(lineagePath(dir));
  if (!token || typeof token !== 'object') return null;
  if (typeof token.segment !== 'string' || typeof token.ulid !== 'string' || typeof token.branch !== 'string') return null;
  return token;
}

export function writeLineageToken(dir = '.adlc', token) {
  mkdirSync(segmentDirPath(dir), { recursive: true });
  const p = lineagePath(dir);
  if (isSymlinkOrOtherNonRegular(p)) unlinkSync(p);
  const fd = openSync(p, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW);
  try {
    writeFileSync(fd, JSON.stringify(token));
  } finally {
    closeSync(fd);
  }
}

/**
 * Normalize `(dir, opts)` across both calling conventions used in ADLC:
 * 1. Explicit target checkout `{ cwd }` with default/relative `dir` (e.g.
 *    `dir = ".adlc", cwd = "/other/repo"` -> `dir = "/other/repo/.adlc"`).
 * 2. Multi-segment relative `dir` whose `opts.cwd` came from `dirname(dir)`
 *    (e.g. `record.mjs` passing `dir = ".worktrees/lane-a/.adlc",
 *    cwd = ".worktrees/lane-a"` -> `dir = "<pwd>/.worktrees/lane-a/.adlc"`,
 *    never double-joining `.worktrees/lane-a/.worktrees/lane-a/.adlc`).
 * 3. Omitted `opts.cwd` with an explicit `dir` (e.g. `"/other/repo/.adlc"` or
 *    `".worktrees/lane-a/.adlc"` -> `cwd = dirname(resolve(dir))`).
 */
export function normalizeManifestDirAndCwd(dir = '.adlc', opts = {}) {
  const effectiveDir = dir ?? '.adlc';
  if (opts?.cwd === undefined || opts?.cwd === null) {
    const resolvedDir = resolve(effectiveDir);
    const defaultCwd = effectiveDir === '.adlc' ? process.cwd() : dirname(resolvedDir);
    return { dir: resolvedDir, cwd: defaultCwd };
  }
  const resolvedCwd = resolve(opts.cwd);
  const resolvedDir = isAbsolute(effectiveDir)
    ? resolve(effectiveDir)
    : effectiveDir !== '.adlc' && resolve(dirname(effectiveDir)) === resolvedCwd
      ? resolve(effectiveDir)
      : resolve(resolvedCwd, effectiveDir);
  return { dir: resolvedDir, cwd: resolvedCwd };
}

export function peekOpenSegment(dir = '.adlc', opts = {}) {
  ({ dir, cwd: opts } = normalizeManifestDirAndCwd(dir, opts));
  const cwd = opts;
  const branch = currentBranch(cwd);
  const token = readLineageToken(dir);
  if (branch !== null && token && token.branch === branch) {
    const { valid } = discoverSegments(dir);
    if (valid.includes(token.segment) && ulidOf(token.segment) === token.ulid) {
      return { name: token.segment, isNew: false };
    }
  }
  return null;
}

export function firstEntryOf(dir = '.adlc', segmentName) {
  let fd;
  try {
    fd = openSync(segmentPath(dir, segmentName), fsConstants.O_RDONLY);
  } catch {
    return MALFORMED_FIRST_ENTRY;
  }
  try {
    const buf = Buffer.alloc(MAX_FIRST_LINE_BYTES);
    const bytesRead = readSync(fd, buf, 0, MAX_FIRST_LINE_BYTES, 0);
    const chunk = buf.subarray(0, bytesRead).toString('utf8');
    const newlineIndex = chunk.indexOf('\n');
    if (newlineIndex === -1 && bytesRead >= MAX_FIRST_LINE_BYTES) return OVERSIZED_FIRST_ENTRY;
    const firstLine = newlineIndex === -1 ? chunk : chunk.slice(0, newlineIndex);
    if (firstLine.trim() === '') return MALFORMED_FIRST_ENTRY;
    return JSON.parse(firstLine);
  } catch {
    return MALFORMED_FIRST_ENTRY;
  } finally {
    closeSync(fd);
  }
}

/** This branch's open segment, never minting: the .lineage token's segment, else
 *  the single segment whose first entry's `branch` equals the current branch (the
 *  exact ref, not the lossy filename slug). Identity only — verifies no signature.
 *  null: detached HEAD or no match. Throws: several matches, any invalid object
 *  in manifest.d/, or an oversized/unreadable first entry. */
export function recoverOpenSegment(dir = '.adlc', opts = {}) {
  let cwd;
  ({ dir, cwd } = normalizeManifestDirAndCwd(dir, opts));
  const peeked = peekOpenSegment(dir, { cwd });
  if (peeked) return peeked;
  const branch = currentBranch(cwd);
  if (branch === null) return null;
  const discovered = discoverSegments(dir);
  if (discovered.invalid.length > 0) {
    throw new Error(
      `manifest.d/ contains ${discovered.invalid.length} non-conforming filesystem object(s) `
      + `(${discovered.invalid.map((i) => i.name).sort().join(', ')}) — one could be a disguised or `
      + `tampered segment belonging to this branch, so recovery refuses rather than guess`,
    );
  }
  const candidates = [];
  for (const name of discovered.valid) {
    const first = firstEntryOf(dir, name);
    if (first === OVERSIZED_FIRST_ENTRY) {
      throw new Error(
        `segment ${name}'s first entry exceeds the ${MAX_FIRST_LINE_BYTES}-byte bounded-read cap — `
        + `its branch cannot be determined, so it cannot be safely excluded as a candidate either; refusing to guess`,
      );
    }
    if (first === MALFORMED_FIRST_ENTRY) {
      throw new Error(
        `segment ${name}'s first entry could not be read or parsed — `
        + `its branch cannot be determined, so it cannot be safely excluded as a candidate either; refusing to guess`,
      );
    }
    if (first?.branch === branch) candidates.push(name);
  }
  if (candidates.length === 0) return null;
  if (candidates.length > 1) {
    throw new Error(
      `ambiguous: ${candidates.length} committed segments declare branch "${branch}" as their own `
      + `(${candidates.sort().join(', ')}) and no local .lineage token disambiguates them — refusing to guess; `
      + `run \`adlc gate-manifest adopt\` to see the candidates and choose which lineage this checkout continues`,
    );
  }
  return { name: candidates[0], isNew: false };
}

export function assertSegmentPathCommittable(dir = '.adlc', name, opts = {}) {
  let probeCwd;
  ({ dir, cwd: probeCwd } = normalizeManifestDirAndCwd(dir, opts));
  const env = { ...process.env };
  delete env.ADLC_MANIFEST_KEY;
  delete env.ADLC_MANIFEST_PRIVATE_KEY;
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  const run = (args) => {
    try {
      execFileSync('git', args, { cwd: probeCwd, env, stdio: 'ignore' });
      return 0;
    } catch (err) {
      if (err.code === 'ENOENT') return 'no-git';
      return err.status ?? 'error';
    }
  };
  if (run(['rev-parse', '--is-inside-work-tree']) !== 0) return;
  const rel = relative(probeCwd, segmentPath(dir, name)).split(sep).join('/');
  const status = run(['check-ignore', '-q', '--', rel]);
  if (status === 0) {
    throw new Error(
      `refusing to mint segment ${name}: .gitignore would ignore its file, so evidence recorded there would exist `
      + 'only in this checkout — never in CI or any other clone; fix the ignore rules (gate-manifest enable names '
      + 'the required negation lines) and retry',
    );
  }
  if (status !== 1) {
    throw new Error(`git check-ignore failed while probing segment ${name} — cannot verify the segment is committable, refusing to record evidence blindly`);
  }
}

function isChainIntact(lines, key, publicKey = null) {
  return verifyChain(
    lines.map((line, i) => ({ line, lineNo: i + 1 })),
    { key, publicKey, requireSignatures: false, anchorOnFirst: true },
  ).valid;
}

export function resolveOpenSegment(dir = '.adlc', opts = {}) {
  const key = opts?.key ?? null;
  let cwd;
  ({ dir, cwd } = normalizeManifestDirAndCwd(dir, opts));
  let effectivePublicKey = opts?.publicKey;
  if (effectivePublicKey === undefined) {
    const adminPub = readAdminPublicKey(dir);
    if (adminPub.status === 'error') {
      throw new Error(`${ADMIN_PUB_FILENAME}: ${adminPub.reason}`);
    }
    effectivePublicKey = adminPub.publicKey;
  }
  const markerDoc = readBoundedJsonNoFollow(markerPath(dir));
  if (markerDoc && markerDoc.auth === 'keyed' && key === null) {
    throw new Error(
      'this forest was activated in keyed mode, but no signing key was provided for this write — an unsigned '
      + 'entry here would permanently strand every keyed clone of this branch; configure the manifest key',
    );
  }
  const peeked = peekOpenSegment(dir, { cwd });
  if (peeked) return peeked;

  if (key !== null) {
    const recovered = recoverOpenSegment(dir, { cwd });
    if (recovered) {
      let lines = [];
      const segFile = segmentPath(dir, recovered.name);
      if (existsSync(segFile)) {
        lines = readFileSync(segFile, 'utf8').split('\n').filter((l) => l.trim() !== '');
      }
      let first = null;
      try {
        first = JSON.parse(lines[0]);
      } catch {
        // handled below
      }
      const firstAuthenticated = Boolean(first) && first.sigVersion === 2 && entrySigValid(key, first, { publicKey: effectivePublicKey });
      if (!isChainIntact(lines, key, effectivePublicKey) || !firstAuthenticated) {
        throw new Error(
          `segment ${recovered.name} declares this branch but cannot be authenticated with the configured key `
          + '(broken chain, or its branch-bearing first entry lacks a verified v2 signature) — refusing to extend '
          + 'it, and refusing to mint a duplicate past it (that would silently fork this branch\'s lineage)',
        );
      }
      return recovered;
    }
  } else {
    let candidateExists = false;
    try {
      candidateExists = recoverOpenSegment(dir, { cwd }) !== null;
    } catch {
      candidateExists = true;
    }
    if (candidateExists) {
      throw new Error(
        'a committed segment already declares this branch, and with no signing key this writer can neither '
        + 'authenticate and extend it nor safely mint alongside it (a fresh token would shadow the committed '
        + 'evidence from every later read) — configure the manifest key, or restore the local .lineage token',
      );
    }
  }

  const branch = currentBranch(cwd);
  const rootPath = join(dir, 'manifest.jsonl');
  let rootLast = null;
  if (existsSync(rootPath)) {
    const rootLines = readFileSync(rootPath, 'utf8').split('\n').filter((l) => l.trim() !== '');
    rootLast = rootLines.at(-1) ?? null;
  }
  let anchor = null;
  if (rootLast !== null) {
    let lastEntry = null;
    try {
      lastEntry = JSON.parse(rootLast);
    } catch {
      // leave anchor null
    }
    if (lastEntry) anchor = { segment: 'root', seq: lastEntry.seq, lineHash: sha256(rootLast) };
  }
  const ulid = generateSegmentUlid();
  const slug = deriveSlug(branch ?? '');
  const name = `${slug}-${ulid}.jsonl`;
  assertSegmentPathCommittable(dir, name, { cwd });
  if (branch !== null) writeLineageToken(dir, { segment: name, ulid, branch });
  return { name, isNew: true, anchor, ...(branch !== null ? { branch } : {}) };
}
