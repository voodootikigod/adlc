// GENERATED-RAILPATH SOURCE. Run `node scripts/ticket-readers/generate.mjs` after edits.
//
// railpath.mjs — symlink-aware rail-path canonicalization and canonical rail matching.
//
// Maps a tool-supplied path to the forward-slash, root-relative path a write
// would really land on. A symlink whose real target is a frozen rail must not
// pass a lexical check. Falls back to the lexical path for anything that
// cannot be resolved.

import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { isAbsolute, join, parse, relative, sep } from 'node:path';
import { globMatch } from './glob.mjs';

// The kernel's own bound on symlink hops per lookup (Linux MAXSYMLINKS).
const MAX_SYMLINK_HOPS = 40;
const IS_WIN32 = process.platform === 'win32';

function realpathOr(p) {
  try { return realpathSync(p); } catch { return p; }
}

export function segmentsOf(p) {
  return p.replace(/^[A-Za-z]:[\\/]?/, '').split(/[\\/]+/).filter(Boolean);
}

function nativeSegmentsOf(p) {
  return IS_WIN32 ? segmentsOf(p) : p.split('/').filter(Boolean);
}

function lstatOrNull(p) {
  try { return lstatSync(p); } catch { return null; }
}

function readlinkOrNull(p) {
  try { return readlinkSync(p); } catch { return null; }
}

/**
 * Walk `segments` from the real directory `start` in kernel order: left to right,
 * expanding each symlink (including a dangling one) before the next segment, so
 * a `..` applies to the resolved prefix it follows. Tracks `missingDepth` to skip
 * redundant `lstat` calls beneath nonexistent directories while preserving exact
 * `..` backtracking into existing directories and symlinks. Returns null on a
 * symlink loop or vanished link.
 */
function walk(start, segments) {
  const stack = [];
  for (let i = segments.length - 1; i >= 0; i -= 1) stack.push(segments[i]);
  let rootPrefix = parse(start).root;
  const curParts = nativeSegmentsOf(start);
  let missingDepth = 0;
  let hops = 0;

  const curPathAt = (len) => (len === 0 ? rootPrefix : join(rootPrefix, curParts.slice(0, len).join(sep)));
  const curPath = () => (curParts.length === 0 ? rootPrefix : join(rootPrefix, curParts.join(sep)));

  while (stack.length > 0) {
    const seg = stack.pop();
    if (seg === '.') continue;
    if (seg === '..') {
      if (curParts.length > 0) curParts.pop();
      if (missingDepth > 0) missingDepth -= 1;
      continue;
    }
    curParts.push(seg);
    if (missingDepth > 0) {
      missingDepth += 1;
      continue;
    }
    const next = curPath();
    const st = lstatOrNull(next);
    if (st === null) {
      missingDepth = 1;
      continue;
    }
    if (st.isSymbolicLink()) {
      const target = ++hops > MAX_SYMLINK_HOPS ? null : readlinkOrNull(next);
      if (target === null) return null;
      curParts.pop();
      if (isAbsolute(target)) {
        rootPrefix = parse(target).root;
        curParts.length = 0;
      }
      const targetSegs = nativeSegmentsOf(target);
      for (let i = targetSegs.length - 1; i >= 0; i -= 1) stack.push(targetSegs[i]);
    }
  }
  const existingPath = missingDepth === 0 ? curPath() : curPathAt(curParts.length - missingDepth);
  return { path: curPath(), existingPath };
}

/**
 * Resolve `filePath` against `root` in kernel order — each existing segment's
 * symlink expanded before the next segment (`..` included) is applied, and a
 * dangling symlink followed to the file a write through it would create — and
 * return it as a forward-slash path relative to the realpath-resolved root.
 * The file may not exist yet. A symlink loop or vanished link falls back to the lexical path.
 */
export function resolveRailPath(filePath, root) {
  const realRoot = realpathOr(root);
  const start = isAbsolute(filePath) ? parse(filePath).root : realRoot;
  const walked = walk(start, nativeSegmentsOf(filePath));
  const final = walked?.path ?? (isAbsolute(filePath) ? filePath : join(realRoot, filePath));
  const rel = relative(realRoot, final);
  if (IS_WIN32) return rel.split('\\').join('/');
  if (!rel.includes('\\')) return rel;
  const backedByDisk = walked !== null
    ? relative(realRoot, walked.existingPath).includes('\\')
    : lstatOrNull(final) !== null;
  if (!backedByDisk && !rel.includes('/')) {
    const winSegs = rel.split('\\');
    if (
      !winSegs.some((s) => s === '' || s === '.' || s === '..') &&
      lstatOrNull(join(realRoot, ...winSegs)) !== null
    ) {
      return winSegs.join('/');
    }
  }
  return rel;
}

function normalizeRailInput(p, { convertBackslashes = IS_WIN32 } = {}) {
  let raw = String(p ?? '').trim();
  if (convertBackslashes) raw = raw.replace(/\\/g, '/');
  if (!raw) return '';
  const absolute = raw.startsWith('/');
  const stack = [];
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!absolute) {
        stack.push('..');
      }
      continue;
    }
    stack.push(seg);
  }
  const joined = stack.join('/');
  return absolute ? `/${joined}` : joined;
}

function isOutsideRootPath(rel) {
  return rel === '..' || rel.startsWith('../') || isAbsolute(rel);
}

const SLASH = '/'.charCodeAt(0);
const PURE_STARS_RE = /^\*+$/;

function advanceGlobTokens(reach, pattern, path) {
  const tokens = pattern.split(/(\*\*\/|\*\*|\*)/).filter((part) => part !== '');
  const end = reach.length - 1;
  let cur = reach;
  for (const token of tokens) {
    const next = new Uint8Array(cur.length);
    if (token === '**') {
      let open = false;
      for (let i = 0; i <= end; i += 1) {
        if (cur[i]) open = true;
        if (open) next[i] = 1;
      }
    } else if (token === '**/') {
      let open = false;
      for (let i = 0; i <= end; i += 1) {
        if (cur[i]) { next[i] = 1; open = true; }
        if (open && i < end && path.charCodeAt(i) === SLASH) next[i + 1] = 1;
      }
    } else if (token === '*') {
      let open = false;
      for (let i = 0; i <= end; i += 1) {
        if (cur[i]) open = true;
        if (open) next[i] = 1;
        if (i < end && path.charCodeAt(i) === SLASH) open = false;
      }
    } else {
      for (let i = 0; i + token.length <= end; i += 1) {
        if (cur[i] && path.startsWith(token, i)) next[i + token.length] = 1;
      }
    }
    cur = next;
  }
  return cur;
}

function matchNamedLeadingGlobstarAncestor(normDir, railSegs) {
  let reach = new Uint8Array(normDir.length + 1);
  reach[0] = 1;
  const end = normDir.length;
  let seenNamed = false;
  for (let i = 0; i < railSegs.length - 1; i += 1) {
    const seg = railSegs[i];
    if (seg === '**') {
      if (seenNamed && reach.includes(1)) return true;
      reach = advanceGlobTokens(reach, '**/', normDir);
      continue;
    }
    if (!PURE_STARS_RE.test(seg)) seenNamed = true;
    reach = advanceGlobTokens(reach, seg, normDir);
    if (i > 0 && seenNamed && reach[end] === 1) {
      return true;
    }
    if (i + 1 < railSegs.length - 1) {
      reach = advanceGlobTokens(reach, '/', normDir);
    }
  }
  return false;
}

function matchAncestorDirNormalized(normDir, normRail) {
  if (!normRail) return false;
  if (normDir === '' || normDir === '.') return true;
  if (isOutsideRootPath(normDir)) return false;
  if (normRail === normDir || normRail.startsWith(`${normDir}/`)) return true;
  if (globMatch(normRail, normDir)) return true;

  const railSegs = normRail.split('/');
  const dirSegs = normDir.split('/');
  if (railSegs[0] === '**') {
    return matchNamedLeadingGlobstarAncestor(normDir, railSegs);
  }
  if (dirSegs.length < railSegs.length) {
    const prefixSegs = railSegs.slice(0, dirSegs.length);
    const pureWildcardGlobstar =
      prefixSegs[prefixSegs.length - 1] === '**' && prefixSegs.every((s) => PURE_STARS_RE.test(s));
    if (!pureWildcardGlobstar && globMatch(prefixSegs.join('/'), normDir)) return true;
  }

  const ddIdx = normRail.indexOf('**');
  if (ddIdx > 0 && !PURE_STARS_RE.test(railSegs[0]) && globMatch(normRail.slice(0, ddIdx + 2), normDir)) {
    return true;
  }

  return false;
}

/**
 * True if deleting or moving directory `targetPath` could destroy files matching `rail`.
 * Call ONLY for directory-affecting operations (rm, rmdir, mv, unlink, delete/rename/move)
 * — never for single-file edits/writes.
 */
export function isAncestorDirOfRail(targetPath, rail) {
  const rawTarget = String(targetPath ?? '');
  const rawRail = String(rail ?? '');
  if (matchAncestorDirNormalized(normalizeRailInput(rawTarget), normalizeRailInput(rawRail))) {
    return true;
  }
  if (!IS_WIN32 && (rawTarget.includes('\\') || rawRail.includes('\\'))) {
    return matchAncestorDirNormalized(
      normalizeRailInput(rawTarget, { convertBackslashes: true }),
      normalizeRailInput(rawRail, { convertBackslashes: true }),
    );
  }
  return false;
}

function matchRailNormalized(normRail, normTarget, checkAncestorDir) {
  if (!normRail) return false;
  if (isOutsideRootPath(normTarget)) return false;
  if (
    normTarget !== '' &&
    normTarget !== '.' &&
    (normTarget === normRail || globMatch(normRail, normTarget))
  ) {
    return true;
  }
  if (checkAncestorDir) {
    return matchAncestorDirNormalized(normTarget, normRail);
  }
  return false;
}

/**
 * Canonical rail matcher.
 * - `checkAncestorDir: false` (default, for file edits/writes/patches): direct
 *   glob match only, so `**` rails never over-block ordinary sibling files.
 * - `checkAncestorDir: true` (for directory delete/move/rename): direct match
 *   or `isAncestorDirOfRail(targetPath, rail)`.
 */
export function isRailMatch(rail, targetPath, { checkAncestorDir = false } = {}) {
  const rawRail = String(rail ?? '');
  const rawTarget = String(targetPath ?? '');
  if (matchRailNormalized(normalizeRailInput(rawRail), normalizeRailInput(rawTarget), checkAncestorDir)) {
    return true;
  }
  if (!IS_WIN32 && (rawRail.includes('\\') || rawTarget.includes('\\'))) {
    return matchRailNormalized(
      normalizeRailInput(rawRail, { convertBackslashes: true }),
      normalizeRailInput(rawTarget, { convertBackslashes: true }),
      checkAncestorDir,
    );
  }
  return false;
}
