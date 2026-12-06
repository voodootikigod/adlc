// GENERATED-RAILPATH SOURCE. Run `node scripts/ticket-readers/generate.mjs` after edits.
//
// railpath.mjs — symlink-aware rail-path canonicalization and canonical rail matching.
//
// Maps a tool-supplied path to the forward-slash, root-relative path a write
// would really land on. A symlink whose real target is a frozen rail must not
// pass a lexical check. Falls back to the lexical path for anything that
// cannot be resolved.

import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { isAbsolute, join, parse, relative } from 'node:path';
import { globMatch } from './glob.mjs';

// The kernel's own bound on symlink hops per lookup (Linux MAXSYMLINKS).
const MAX_SYMLINK_HOPS = 40;

function realpathOr(p) {
  try { return realpathSync(p); } catch { return p; }
}

export function segmentsOf(p) {
  return p.replace(/^[A-Za-z]:[\\/]?/, '').split(/[\\/]+/).filter(Boolean);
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
 * a `..` applies to the resolved prefix it follows. Always calls `lstat` on every
 * segment so `nonexistent/../symlink` still resolves `symlink` once `..` steps
 * back into an existing directory. Returns null on a symlink loop or vanished link.
 */
function walk(start, segments) {
  const stack = [];
  for (let i = segments.length - 1; i >= 0; i -= 1) stack.push(segments[i]);
  let rootPrefix = parse(start).root;
  const curParts = segmentsOf(start);
  let missingDepth = 0;
  let hops = 0;

  const curPath = () => (curParts.length === 0 ? rootPrefix : join(rootPrefix, curParts.join('/')));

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
      const targetSegs = segmentsOf(target);
      for (let i = targetSegs.length - 1; i >= 0; i -= 1) stack.push(targetSegs[i]);
    }
  }
  return curPath();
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
  const final = walk(start, segmentsOf(filePath))
    ?? (isAbsolute(filePath) ? filePath : join(realRoot, filePath));
  return relative(realRoot, final).split('\\').join('/');
}

function normalizeRailInput(p) {
  const raw = String(p ?? '').trim().replace(/\\/g, '/');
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

/**
 * True if deleting or moving directory `targetPath` could destroy files matching `rail`.
 * Call ONLY for directory-affecting operations (rm, rmdir, mv, unlink, delete/rename/move)
 * — never for single-file edits/writes.
 */
export function isAncestorDirOfRail(targetPath, rail) {
  const normRail = normalizeRailInput(rail);
  const normDir = normalizeRailInput(targetPath);
  if (!normRail) return false;
  if (normDir === '' || normDir === '.') return true;
  if (isOutsideRootPath(normDir)) return false;
  if (normRail === normDir || normRail.startsWith(`${normDir}/`)) return true;
  if (globMatch(normRail, normDir)) return true;

  const railSegs = normRail.split('/');
  const dirSegs = normDir.split('/');
  if (dirSegs.length < railSegs.length) {
    const prefix = railSegs.slice(0, dirSegs.length).join('/');
    if (globMatch(prefix, normDir)) return true;
  }

  const ddIdx = normRail.indexOf('**');
  if (ddIdx !== -1 && globMatch(normRail.slice(0, ddIdx + 2), normDir)) {
    return true;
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
  const normRail = normalizeRailInput(rail);
  const normTarget = normalizeRailInput(targetPath);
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
    return isAncestorDirOfRail(normTarget, normRail);
  }
  return false;
}
