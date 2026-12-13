// workspace-path.mjs — kernel-order, O(log K) path canonicalization, deepest
// existing ancestor lookup, and tool working-directory extraction shared by
// workspace-root.mjs (zero internal imports; keeps both modules < 400L).

import { lstatSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { isAbsolute, parse, relative, resolve, sep } from 'node:path';

const MAX_SYMLINK_HOPS = 40;
const DIR_CACHE_THRESHOLD = 8;
const SHORT_RUN_LIMIT = 8;
const EMPTY_SET = new Set();
const IS_WIN32 = process.platform === 'win32';
const IS_LINUX = process.platform === 'linux';

export const SHELL_WORKDIR_KEYS = Object.freeze([
  'Cwd', 'cwd', 'dir_path', 'dirPath', 'working_directory',
  'workingDirectory', 'working_dir', 'workingDir', 'workdir', 'workDir',
]);

const WORKDIR_CONTAINERS = Object.freeze([
  'options', 'params', 'parameters', 'payload', 'input',
  'tool_input', 'toolInput', 'args', 'arguments',
]);

export function lstatSafe(p) { try { return lstatSync(p); } catch { return null; } }
function readlinkSafe(p) { try { return readlinkSync(p); } catch { return null; } }
function realpathOrNull(p) { try { return realpathSync(p); } catch { return null; } }

function splitCleanSegments(rest) {
  const raw = IS_WIN32 ? rest.split(/[\\/]+/) : rest.split('/');
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] !== '' && raw[i] !== '.') out.push(raw[i]);
  }
  return out;
}

function joinWithRoot(rootPrefix, segs, end = segs.length) {
  if (end <= 0) return rootPrefix;
  const base = rootPrefix.endsWith(sep) ? rootPrefix : `${rootPrefix}${sep}`;
  return base + (end === segs.length ? segs.join(sep) : segs.slice(0, end).join(sep));
}

function joinTail(base, segs, start = 0) {
  if (start >= segs.length) return base;
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`;
  return prefix + (start === 0 ? segs.join(sep) : segs.slice(start).join(sep));
}

function pushReversed(stack, segs) {
  for (let i = segs.length - 1; i >= 0; i -= 1) stack.push(segs[i]);
}

/**
 * Given an existing `basePath` and a `..`-free segment run, locate the exact
 * deepest `k` in `[0, run.length]` where `lstatSync` succeeds on
 * `basePath + sep + run[0..k-1]` in O(log(run.length)) syscalls.
 *
 * With zero `..` segments, `lstatSync` existence is strictly monotonic:
 * dangling symlinks, symlink loops (`ELOOP`), non-directories (`ENOTDIR`),
 * `EACCES`, and `ENAMETOOLONG` all fail for every deeper prefix.
 */
function binarySearchRun(basePath, baseStat, run, statFn = lstatSafe) {
  const prefix = basePath.endsWith(sep) ? basePath : `${basePath}${sep}`;
  const full = prefix + run.join(sep);
  const fullStat = statFn(full);
  if (fullStat !== null) return { depth: run.length, path: full, stat: fullStat };
  const offsets = new Array(run.length);
  let pos = prefix.length;
  for (let i = 0; i < run.length; i += 1) {
    pos += run[i].length;
    offsets[i] = pos;
    pos += sep.length;
  }
  let lo = 0, hi = run.length - 2, best = -1, bestStat = baseStat;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const st = statFn(full.slice(0, offsets[mid]));
    if (st !== null) { best = mid; bestStat = st; lo = mid + 1; } else hi = mid - 1;
  }
  if (best < 0) return { depth: 0, path: basePath, stat: bestStat };
  return { depth: best + 1, path: full.slice(0, offsets[best]), stat: bestStat };
}

/**
 * Kernel-order, O(log K) path resolution preserving non-crossed symlink
 * spelling in `deepestRaw` while resolving symlinks before `..` and following
 * dangling symlinks up to `MAX_SYMLINK_HOPS`.
 */
export function resolveKernelPath(targetPath) {
  const raw = String(targetPath ?? '');
  let curRoot;
  const rem = [];
  if (isAbsolute(raw)) {
    curRoot = parse(raw).root;
    pushReversed(rem, splitCleanSegments(raw.slice(curRoot.length)));
  } else {
    const cwd = process.cwd();
    curRoot = parse(cwd).root;
    pushReversed(rem, splitCleanSegments(raw));
    pushReversed(rem, splitCleanSegments(cwd.slice(curRoot.length)));
  }

  const curParts = [];
  let missingDepth = 0, hops = 0, symlinkCrossed = false, looped = false;
  let lastStat = lstatSafe(curRoot);
  let statCache = null, dirMissCount = null, dirEntries = null, seenDangling = null;

  const statOf = (p) => {
    if (!statCache) statCache = new Map();
    if (statCache.has(p)) return statCache.get(p);
    const st = lstatSafe(p);
    statCache.set(p, st);
    return st;
  };

  const cachedLstat = (dirPath, seg, fullPath, dirStat) => {
    if (dirStat && !dirStat.isDirectory() && !dirStat.isSymbolicLink()) return null;
    if (!statCache) statCache = new Map();
    if (statCache.has(fullPath)) return statCache.get(fullPath);
    if (IS_LINUX) {
      if (!dirEntries) dirEntries = new Map();
      let entries = dirEntries.get(dirPath);
      if (entries === undefined && dirMissCount && (dirMissCount.get(dirPath) ?? 0) >= DIR_CACHE_THRESHOLD) {
        try { entries = new Set(readdirSync(dirPath)); }
        catch (err) { entries = err?.code === 'ENOTDIR' || err?.code === 'ENOENT' || err?.code === 'ELOOP' ? EMPTY_SET : null; }
        dirEntries.set(dirPath, entries);
      }
      if (entries && !entries.has(seg)) return null;
    }
    const st = lstatSafe(fullPath);
    statCache.set(fullPath, st);
    if (st === null && IS_LINUX) {
      if (!dirMissCount) dirMissCount = new Map();
      dirMissCount.set(dirPath, (dirMissCount.get(dirPath) ?? 0) + 1);
    }
    return st;
  };

  // Expand a symlink at `curParts`. Returns 'live' | 'dangling' | 'loop'.
  const expandSymlinkAtCur = (curPath, queueDotDotAfterDangling = false) => {
    if (++hops > MAX_SYMLINK_HOPS) { looped = true; return 'loop'; }
    symlinkCrossed = true;
    const realTarget = realpathOrNull(curPath);
    if (realTarget !== null) {
      curRoot = parse(realTarget).root;
      curParts.length = 0;
      for (const s of splitCleanSegments(realTarget.slice(curRoot.length))) curParts.push(s);
      lastStat = lstatSafe(realTarget);
      return 'live';
    }
    if (!seenDangling) seenDangling = new Map();
    if (seenDangling.has(curPath) && rem.length >= seenDangling.get(curPath)) { looped = true; return 'loop'; }
    seenDangling.set(curPath, rem.length);
    const linkTarget = readlinkSafe(curPath);
    if (linkTarget === null) { looped = true; return 'loop'; }
    if (queueDotDotAfterDangling) rem.push('..');
    const parentPath = joinWithRoot(curRoot, curParts, Math.max(0, curParts.length - 1));
    const realParent = realpathOrNull(parentPath) ?? parentPath;
    if (isAbsolute(linkTarget)) {
      curRoot = parse(linkTarget).root;
      curParts.length = 0;
      lastStat = lstatSafe(curRoot);
      pushReversed(rem, splitCleanSegments(linkTarget.slice(curRoot.length)));
    } else {
      curRoot = parse(realParent).root;
      curParts.length = 0;
      for (const s of splitCleanSegments(realParent.slice(curRoot.length))) curParts.push(s);
      lastStat = lstatSafe(realParent);
      pushReversed(rem, splitCleanSegments(linkTarget));
    }
    return 'dangling';
  };

  while (rem.length > 0) {
    const seg = rem.pop();
    if (seg === '..') {
      if (missingDepth > 0) { curParts.pop(); missingDepth -= 1; continue; }
      if (curParts.length === 0) continue;
      const curPath = joinWithRoot(curRoot, curParts);
      const st = lastStat ?? statOf(curPath);
      if (st?.isSymbolicLink()) {
        const kind = expandSymlinkAtCur(curPath, true);
        if (kind === 'loop') break;
        if (kind === 'dangling') continue;
      }
      if (curParts.length > 0) curParts.pop();
      lastStat = null;
      continue;
    }

    if (missingDepth > 0) { curParts.push(seg); missingDepth += 1; continue; }

    const basePath = joinWithRoot(curRoot, curParts);
    const baseStat = lastStat ?? statOf(basePath);
    let runLen = 1;
    while (runLen <= rem.length && rem[rem.length - runLen] !== '..') runLen += 1;

    if (baseStat && !baseStat.isDirectory() && !baseStat.isSymbolicLink()) {
      curParts.push(seg);
      for (let i = 1; i < runLen; i += 1) curParts.push(rem.pop());
      lastStat = baseStat;
      missingDepth = runLen;
      continue;
    }

    if (runLen <= SHORT_RUN_LIMIT) {
      let curDir = basePath, curSt = baseStat, segCur = seg, consumed = 0;
      while (true) {
        const nextPath = curDir.endsWith(sep) ? `${curDir}${segCur}` : `${curDir}${sep}${segCur}`;
        const st = cachedLstat(curDir, segCur, nextPath, curSt);
        if (st === null) {
          curParts.push(segCur);
          for (let j = consumed + 1; j < runLen; j += 1) curParts.push(rem.pop());
          lastStat = curSt;
          missingDepth = runLen - consumed;
          break;
        }
        curParts.push(segCur);
        curDir = nextPath;
        curSt = st;
        lastStat = st;
        consumed += 1;
        if (st.isSymbolicLink() && realpathOrNull(nextPath) === null) { expandSymlinkAtCur(nextPath); break; }
        if (consumed === runLen) break;
        segCur = rem.pop();
      }
      if (looped) break;
      continue;
    }

    const run = new Array(runLen);
    run[0] = seg;
    for (let i = 1; i < runLen; i += 1) run[i] = rem.pop();
    const firstPath = basePath.endsWith(sep) ? `${basePath}${seg}` : `${basePath}${sep}${seg}`;
    const firstSt = cachedLstat(basePath, seg, firstPath, baseStat);
    if (firstSt === null) {
      for (let i = 0; i < runLen; i += 1) curParts.push(run[i]);
      lastStat = baseStat;
      missingDepth = runLen;
      continue;
    }
    const hit = binarySearchRun(basePath, baseStat, run, statOf);
    for (let i = 0; i < hit.depth; i += 1) curParts.push(run[i]);
    lastStat = hit.stat;
    if (hit.depth > 0 && hit.stat?.isSymbolicLink() && realpathOrNull(hit.path) === null) {
      for (let i = runLen - 1; i >= hit.depth; i -= 1) rem.push(run[i]);
      if (expandSymlinkAtCur(hit.path) === 'loop') break;
      continue;
    }
    if (hit.depth < runLen) {
      for (let i = hit.depth; i < runLen; i += 1) curParts.push(run[i]);
      missingDepth = runLen - hit.depth;
    }
  }

  const existingLen = curParts.length - missingDepth;
  const deepestRaw = joinWithRoot(curRoot, curParts, existingLen);
  const deepestStat = missingDepth === 0 && lastStat ? lastStat : lstatSafe(deepestRaw);
  const deepestReal = !looped && deepestStat !== null ? (realpathOrNull(deepestRaw) ?? deepestRaw) : deepestRaw;
  const lexical = looped ? resolve(raw) : joinWithRoot(curRoot, curParts);
  const canonical = looped ? resolve(raw) : joinTail(deepestReal, curParts, existingLen);
  return { canonical, deepestRaw, deepestReal, deepestStat, lexical, missingDepth, symlinkCrossed, looped };
}

/**
 * Return the deepest existing ancestor of `targetPath` in kernel order and
 * O(log K) syscalls, preserving non-crossed symlink spelling.
 *
 * @param {string} targetPath
 * @returns {string}
 */
export function deepestExistingAncestor(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return targetPath;
  return resolveKernelPath(targetPath).deepestRaw;
}

/**
 * Extract all explicit non-empty working directory strings from a tool
 * invocation's arguments object across all supported harness schemas.
 *
 * @param {unknown} args
 * @returns {string[]}
 */
export function extractAllToolWorkdirs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  const record = /** @type {Record<string, unknown>} */ (args);
  /** @type {string[]} */
  const out = [];
  const seenRaw = new Set();
  const pushVal = (val) => {
    if (typeof val !== 'string') return;
    const trimmed = val.trim();
    if (!trimmed || seenRaw.has(trimmed)) return;
    seenRaw.add(trimmed);
    out.push(trimmed);
  };
  for (const key of SHELL_WORKDIR_KEYS) pushVal(record[key]);
  for (const containerKey of WORKDIR_CONTAINERS) {
    const nested = record[containerKey];
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue;
    const nestedRecord = /** @type {Record<string, unknown>} */ (nested);
    for (const key of SHELL_WORKDIR_KEYS) pushVal(nestedRecord[key]);
  }
  return out;
}

/**
 * Extract the first explicit non-empty working directory string from a tool
 * invocation's arguments object across all supported harness schemas.
 *
 * @param {unknown} args
 * @returns {string | null}
 */
export function extractToolWorkdir(args) {
  return extractAllToolWorkdirs(args)[0] ?? null;
}

/**
 * Resolve `targetPath` through symlinks on its deepest existing ancestor while
 * preserving any trailing non-existent path segments in kernel order.
 *
 * @param {string} targetPath
 * @returns {string}
 */
export function canonicalizePath(targetPath) {
  if (typeof targetPath !== 'string') return resolve(targetPath);
  return resolveKernelPath(targetPath).canonical;
}

/**
 * True when a tool's arguments supply two or more working-directory keys that
 * resolve to distinct canonical directories relative to `baseDir` (for example
 * `{ Cwd: ".", workdir: "test" }`). Gates fail closed on conflicting workdir
 * claims so a benign first key can never mask a different runtime key.
 *
 * @param {unknown} args
 * @param {string} [baseDir]
 * @returns {boolean}
 */
export function hasConflictingToolWorkdirs(args, baseDir = process.cwd()) {
  const candidates = extractAllToolWorkdirs(args);
  if (candidates.length <= 1) return false;
  const anchor = typeof baseDir === 'string' && baseDir.trim() ? baseDir : process.cwd();
  const resolved = new Set(
    candidates.map((w) => canonicalizePath(
      isAbsolute(w) ? w : (anchor.endsWith(sep) ? `${anchor}${w}` : `${anchor}${sep}${w}`)
    ))
  );
  return resolved.size > 1;
}

/**
 * Symlink-aware, boundary-safe containment check: true iff `childPath` resolves
 * to `parentPath` itself or a descendant beneath `parentPath`.
 *
 * @param {string} childPath
 * @param {string} parentPath
 * @returns {boolean}
 */
export function isPathInside(childPath, parentPath) {
  if (typeof childPath !== 'string' || !childPath.trim()) return false;
  if (typeof parentPath !== 'string' || !parentPath.trim()) return false;
  const rel = relative(canonicalizePath(parentPath), canonicalizePath(childPath));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
