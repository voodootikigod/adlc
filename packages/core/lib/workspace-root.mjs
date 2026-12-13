// GENERATED-WORKSPACE-ROOT SOURCE. Run `node scripts/ticket-readers/generate.mjs` after edits.
//
// workspace-root.mjs — canonical checkout-root, nested linked-worktree, and
// tool working-directory resolution shared across ADLC packages and harnesses.

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  SHELL_WORKDIR_KEYS, extractAllToolWorkdirs, extractToolWorkdir, hasConflictingToolWorkdirs,
  canonicalizePath, isPathInside, lstatSafe, resolveKernelPath,
} from './workspace-path.mjs';

export {
  SHELL_WORKDIR_KEYS, extractAllToolWorkdirs, extractToolWorkdir,
  hasConflictingToolWorkdirs, canonicalizePath, isPathInside,
};

const GITDIR_POINTER_MAX_BYTES = 4096;

function readSmallRegularFile(filePath) {
  const st = lstatSafe(filePath);
  if (!st || !st.isFile() || st.size > GITDIR_POINTER_MAX_BYTES) return null;
  try { return readFileSync(filePath, 'utf8'); } catch { return null; }
}

function isCanonInside(childCanon, parentCanon) {
  const rel = relative(parentCanon, childCanon);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Inspect `dir/.git` without spawning git:
 * - `{ kind: 'repo', gitDir, commonGitDir }` for a `.git` directory with `HEAD`.
 * - `{ kind: 'worktree', gitDir, commonGitDir }` for a `.git` file whose
 *   `gitdir:` points to `<commonGitDir>/worktrees/<entry>` with a verified
 *   bidirectional `<entry>/gitdir` back-pointer to `dir` and `<commonGitDir>/HEAD`.
 * - `{ kind: 'gitfile', gitDir, commonGitDir: null }` for any other syntactic
 *   `gitdir:` pointer (e.g. submodules or unverified pointers).
 * - `null` when `dir` is not a git checkout.
 *
 * @param {string} dir
 * @returns {{ kind: 'repo' | 'worktree' | 'gitfile', gitDir: string, commonGitDir: string | null } | null}
 */
export function inspectGitCheckout(dir) {
  if (typeof dir !== 'string' || !dir.trim()) return null;
  const gitEntry = join(dir, '.git');
  const stats = lstatSafe(gitEntry);
  if (!stats) return null;
  if (stats.isDirectory()) {
    if (!existsSync(join(gitEntry, 'HEAD'))) return null;
    const realGitDir = canonicalizePath(gitEntry);
    return { kind: 'repo', gitDir: realGitDir, commonGitDir: realGitDir };
  }
  if (!stats.isFile() || stats.size > GITDIR_POINTER_MAX_BYTES) return null;
  let content;
  try { content = readFileSync(gitEntry, 'utf8'); } catch { return null; }
  const trimmed = content.trimStart();
  if (!trimmed.startsWith('gitdir:')) return null;
  const firstLine = trimmed.split(/\r?\n/, 1)[0];
  const rawPtr = firstLine.slice('gitdir:'.length).trim();
  if (!rawPtr) return null;
  const resolvedGitDir = resolve(dir, rawPtr);

  try {
    const realGitDir = realpathSync(resolvedGitDir);
    const realDir = realpathSync(dir);
    const backRaw = readSmallRegularFile(join(realGitDir, 'gitdir'));
    const commonRaw = readSmallRegularFile(join(realGitDir, 'commondir'));
    if (backRaw && commonRaw) {
      const backTrimmed = backRaw.trim();
      const commonTrimmed = commonRaw.trim();
      if (backTrimmed && commonTrimmed) {
        const realBackDir = realpathSync(dirname(resolve(realGitDir, backTrimmed)));
        const realCommon = realpathSync(resolve(realGitDir, commonTrimmed));
        const realWorktrees = realpathSync(join(realCommon, 'worktrees'));
        const relWt = relative(realWorktrees, realGitDir);
        const underWorktrees = relWt !== '' && !relWt.startsWith('..') && !isAbsolute(relWt);
        if (realBackDir === realDir && underWorktrees && !isCanonInside(realCommon, realDir) && existsSync(join(realCommon, 'HEAD'))) {
          return { kind: 'worktree', gitDir: realGitDir, commonGitDir: realCommon };
        }
      }
    }
    if (existsSync(join(realGitDir, 'HEAD')) || existsSync(join(realGitDir, 'commondir'))) {
      return { kind: 'gitfile', gitDir: realGitDir, commonGitDir: null };
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * True iff `dir` contains a supported ADLC ticket store (sharded `.store.json`,
 * legacy `tickets.json`, or a relative `storeOverride`). Never matches a bare
 * `.adlc/` directory without a store file.
 *
 * @param {string} dir
 * @param {string | null} [storeOverride]
 * @returns {boolean}
 */
export function hasTicketStoreAt(dir, storeOverride = null) {
  if (typeof dir !== 'string' || !dir.trim()) return false;
  if (typeof storeOverride === 'string' && storeOverride.trim() && !isAbsolute(storeOverride)) {
    return existsSync(join(dir, storeOverride.trim()));
  }
  return (
    existsSync(join(dir, '.adlc', 'tickets', '.store.json')) ||
    existsSync(join(dir, '.adlc', 'tickets.json'))
  );
}

function hasExternalAbsoluteStore(storeOverride) {
  return (
    typeof storeOverride === 'string' &&
    storeOverride.trim().length > 0 &&
    isAbsolute(storeOverride.trim()) &&
    existsSync(storeOverride.trim())
  );
}

/**
 * Resolve the authoritative ADLC / git checkout root enclosing `startPath`.
 *
 * Security & worktree invariants enforced in one place:
 * 1. Verified nested git worktrees (`<repo>/.worktrees/<lane>` and deeper
 *    worktrees sharing the enclosing repo's `commonGitDir` with a verified
 *    `<commonGitDir>/worktrees/<entry>/gitdir` back-pointer) act as independent
 *    checkout roots and are NEVER captured by the outer repo.
 * 2. Forged subdirectory `.git` directories (`mkdir src/.git` + `HEAD`) or
 *    unverified `gitdir:` files inside an enclosing ADLC git repository do NOT
 *    release the enclosing repository's enforcement.
 * 3. Stray `$HOME/.adlc` directories or stores never capture unrelated
 *    checkouts below `$HOME` unless `$HOME` is the starting directory itself or
 *    `$HOME` is a real git checkout (dotfiles repo).
 * 4. Paths inside `pluginDir` return `null` so hooks spawned from an installed
 *    plugin cache never mistake the plugin directory for the user's workspace.
 *
 * @param {string} startPath
 * @param {{
 *   storeOverride?: string | null,
 *   homeDir?: string | null,
 *   pluginDir?: string | null,
 *   rememberedRoots?: { has(dir: string): boolean } | null,
 *   allowFileStart?: boolean,
 *   requireStore?: boolean,
 *   preserveSpelling?: boolean,
 * }} [options]
 * @returns {string | null}
 */
export function findInnermostCheckoutRoot(startPath, options = {}) {
  if (typeof startPath !== 'string' || !startPath.trim()) return null;
  const {
    storeOverride = null,
    homeDir = homedir(),
    pluginDir = null,
    rememberedRoots = null,
    allowFileStart = false,
    requireStore = true,
    preserveSpelling = false,
  } = options;

  let res = resolveKernelPath(startPath);
  if (allowFileStart) {
    let isDir = false;
    if (res.missingDepth === 0 && !res.looped) {
      try {
        isDir = statSync(res.canonical).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) {
      if (res.missingDepth >= 2) {
        res = { ...res, lexical: dirname(res.lexical), canonical: dirname(res.canonical), missingDepth: res.missingDepth - 1 };
      } else if (res.looped && res.deepestRaw !== res.lexical) {
        res = { ...res, lexical: dirname(res.lexical), canonical: dirname(res.canonical) };
      } else {
        const useCanonParent = res.symlinkCrossed || (res.missingDepth === 0 && Boolean(res.deepestStat?.isSymbolicLink()));
        res = resolveKernelPath(dirname(useCanonParent ? res.canonical : res.lexical));
      }
    }
  }

  const startLexical = res.lexical;
  const startCanonical = res.canonical;
  if (typeof pluginDir === 'string' && pluginDir.trim() && isCanonInside(startCanonical, canonicalizePath(pluginDir))) {
    return null;
  }

  const realHome = typeof homeDir === 'string' && homeDir.trim() ? canonicalizePath(homeDir) : null;
  const trimmedOverride = typeof storeOverride === 'string' && storeOverride.trim() ? storeOverride.trim() : null;
  const isExternalOverride = trimmedOverride !== null && isAbsolute(trimmedOverride);
  const perDirOverride = trimmedOverride !== null && !isExternalOverride ? trimmedOverride : null;

  /** @type {Array<{ rawDir: string, dir: string, atHome: boolean, remembered: boolean, store: boolean, info: ReturnType<typeof inspectGitCheckout>, checkout: boolean }>} */
  const chain = [];
  let rawCur = res.deepestRaw;
  for (let depth = 0; depth < 256; depth += 1) {
    const curStat = depth === 0 ? res.deepestStat : lstatSafe(rawCur);
    const canonicalCur = depth === 0 ? res.deepestReal : canonicalizePath(rawCur);
    const atHome = realHome !== null && canonicalCur === realHome;
    const rawInfo = inspectGitCheckout(canonicalCur);
    const examine = !atHome || canonicalCur === startCanonical || rawInfo !== null;
    const info = examine ? rawInfo : null;
    chain.push({
      rawDir: rawCur,
      dir: canonicalCur,
      atHome,
      remembered: rememberedRoots ? rememberedRoots.has(canonicalCur) : false,
      store: examine && !isExternalOverride ? hasTicketStoreAt(canonicalCur, perDirOverride) : false,
      info,
      checkout: info?.kind === 'repo' || info?.kind === 'worktree',
    });
    const nextBase =
      !preserveSpelling && (!res.looped || depth > 0) && curStat?.isSymbolicLink() && canonicalCur !== rawCur
        ? canonicalCur
        : rawCur;
    const parent = dirname(nextBase);
    if (parent === nextBase || (atHome && !rememberedRoots)) break;
    rawCur = parent;
  }

  // Truncate at an innermost verified worktree ONLY when its commonGitDir matches
  // the outermost non-$HOME real checkout and no non-$HOME remembered/enclosing store sits above it.
  const outerCheckoutIdx = chain.findLastIndex((e) => !e.atHome && e.checkout);
  const outerCommon = outerCheckoutIdx > 0 ? chain[outerCheckoutIdx].info?.commonGitDir ?? null : null;
  const blockedByAbove = outerCheckoutIdx > 0 && chain.slice(outerCheckoutIdx + 1).some(
    (a) => !a.atHome && (a.remembered || (a.store && !chain[outerCheckoutIdx].store))
  );
  let effectiveChain = chain;
  if (outerCommon !== null && !blockedByAbove) {
    const idx = chain.findIndex(
      (e, i) => i < outerCheckoutIdx && e.info?.kind === 'worktree' && e.info.commonGitDir === outerCommon
    );
    if (idx >= 0) effectiveChain = chain.slice(0, idx + 1);
  }

  // $HOME (even when a dotfiles git repo) never overrides a distinct git repo
  // cloned beneath $HOME; it only governs non-repo dotfiles paths beneath it.
  // Note: effectiveChain[0] is the innermost directory and effectiveChain[last]
  // is the outermost ancestor (truncated at any verified same-commonGitDir nested
  // worktree above). Walking 0 -> effectiveChain.length - 1 overwrites `outermost`
  // and `checkoutRoot` with the highest qualifying enclosing checkout, defeating
  // forged inner `.git` decoys and unrelated nested checkouts.
  const externalStoreActive = hasExternalAbsoluteStore(storeOverride);
  const adlcRepoAbove = effectiveChain.map(() => false);
  for (let i = effectiveChain.length - 2; i >= 0; i -= 1) {
    const above = effectiveChain[i + 1];
    const aboveHasStore = above.store || above.remembered || externalStoreActive;
    adlcRepoAbove[i] =
      adlcRepoAbove[i + 1] ||
      (!above.atHome && above.checkout && (requireStore ? aboveHasStore : true));
  }

  let outermost = null;
  let outermostLink = null;
  let checkoutRoot = null;
  let checkoutRootLink = null;
  let insideCheckout = true;
  for (let i = 0; i < effectiveChain.length; i += 1) {
    const link = effectiveChain[i];
    const picked = preserveSpelling ? link.rawDir : link.dir;
    if (link.remembered || (insideCheckout && link.store)) {
      outermost = picked;
      outermostLink = link;
    }
    if (insideCheckout && link.checkout) {
      checkoutRoot = picked;
      checkoutRootLink = link;
      if (!adlcRepoAbove[i]) insideCheckout = false;
    }
  }

  const canonOwner = (dir) =>
    findInnermostCheckoutRoot(dir, { ...options, allowFileStart: false, preserveSpelling: false });

  if (outermost !== null) {
    if (preserveSpelling) {
      if (outermostLink.rawDir !== outermostLink.dir) {
        const real = canonOwner(outermostLink.dir);
        if (real !== null && real !== outermostLink.dir) return real;
      }
      if (!res.looped && res.deepestRaw !== res.deepestReal) {
        const real = canonOwner(res.deepestReal);
        const realInfo = real !== null ? inspectGitCheckout(real) : null;
        const isNestedWorktreeOfOuter = outermostLink.checkout && !outermostLink.atHome && realInfo?.kind === 'worktree' &&
          realInfo.commonGitDir !== null && realInfo.commonGitDir === outermostLink.info?.commonGitDir && isCanonInside(real, outermostLink.dir);
        if (real !== null && real !== outermostLink.dir && realInfo !== null && !isNestedWorktreeOfOuter) return real;
      }
    }
    return outermost;
  }

  if (preserveSpelling) {
    if (checkoutRoot !== null && checkoutRootLink.rawDir !== checkoutRootLink.dir) {
      const real = canonOwner(checkoutRootLink.dir);
      if (real !== null && real !== checkoutRootLink.dir) return real;
    }
    if (!res.looped && res.deepestRaw !== res.deepestReal) {
      const real = canonOwner(res.deepestReal);
      if (
        real !== null &&
        (!externalStoreActive || real !== res.deepestReal) &&
        (checkoutRoot === null || real !== checkoutRootLink.dir)
      ) {
        return real;
      }
    }
  }

  if (rememberedRoots && !res.looped && res.missingDepth > 0) {
    const tailOffset = res.deepestReal.endsWith(sep) ? res.deepestReal.length : res.deepestReal.length + sep.length;
    const tailSegs = startCanonical.slice(tailOffset).split(sep).filter(Boolean);
    const limit = Math.min(tailSegs.length, 256);
    let candCanon = res.deepestReal;
    let candRaw = res.deepestRaw;
    for (let i = 0; i < limit; i += 1) {
      candCanon = candCanon.endsWith(sep) ? `${candCanon}${tailSegs[i]}` : `${candCanon}${sep}${tailSegs[i]}`;
      candRaw = candRaw.endsWith(sep) ? `${candRaw}${tailSegs[i]}` : `${candRaw}${sep}${tailSegs[i]}`;
      if (rememberedRoots.has(candCanon)) return preserveSpelling ? candRaw : candCanon;
    }
  }

  if (externalStoreActive) return checkoutRoot ?? (preserveSpelling ? startLexical : startCanonical);
  if (!requireStore) return checkoutRoot;
  return null;
}

/**
 * Given a static/session-level workspace root (`outerRoot`, such as
 * `CLAUDE_PROJECT_DIR`, `location.project.directory`, `workspacePaths[0]`, or
 * `AGY_WORKSPACE`) and dynamic path candidates (`input.cwd`, `absFile`,
 * `location.directory`, or non-plugin `process.cwd()`), return a verified nested
 * linked worktree root inside `outerRoot` when a dynamic candidate lies inside
 * one; otherwise keep `outerRoot`.
 *
 * @param {string | null | undefined} outerRoot
 * @param {readonly (string | null | undefined)[]} [dynamicCandidates]
 * @param {Parameters<typeof findInnermostCheckoutRoot>[1]} [options]
 * @returns {string | null}
 */
export function preferInnermostCheckout(outerRoot, dynamicCandidates = [], options = {}) {
  const hasOuter = typeof outerRoot === 'string' && outerRoot.trim().length > 0;
  if (!hasOuter) {
    for (const cand of dynamicCandidates) {
      if (typeof cand !== 'string' || !cand.trim()) continue;
      const resolved = findInnermostCheckoutRoot(cand, options);
      if (resolved) return resolved;
    }
    return null;
  }

  const trimmedOuter = outerRoot.trim();
  const outerLex = resolve(trimmedOuter);
  const outerCanon = canonicalizePath(trimmedOuter);
  const rawOuterInfo = inspectGitCheckout(outerCanon);
  const rawOuterStore = hasTicketStoreAt(outerCanon, typeof options.storeOverride === 'string' ? options.storeOverride.trim() : null);
  let outerResolved = findInnermostCheckoutRoot(trimmedOuter, { ...options, allowFileStart: false, preserveSpelling: true });
  let outerResolvedCanon = outerResolved ? canonicalizePath(outerResolved) : null;
  if (outerCanon !== outerLex) {
    const canonResolved = findInnermostCheckoutRoot(outerCanon, { ...options, allowFileStart: false, preserveSpelling: false });
    if (canonResolved !== null && (outerResolvedCanon === null || outerResolvedCanon !== canonResolved)) {
      outerResolved = canonResolved;
      outerResolvedCanon = canonicalizePath(canonResolved);
    }
  }
  const outerResolvedInfo = outerResolvedCanon ? inspectGitCheckout(outerResolvedCanon) : null;
  const outerLexCanon = canonicalizePath(outerLex);
  const outerResolvedCheckout = outerResolvedInfo?.kind === 'repo' || outerResolvedInfo?.kind === 'worktree';
  const climbsOuter =
    outerResolved !== null &&
    outerResolvedCanon !== outerCanon &&
    isCanonInside(outerCanon, outerResolvedCanon) &&
    (rawOuterInfo !== null || (rawOuterStore && outerResolvedCheckout) || relative(resolve(outerResolved), outerLex) !== relative(outerResolvedCanon, outerCanon));
  const effectiveOuter = climbsOuter ? outerResolved : (outerLexCanon !== outerCanon ? outerCanon : trimmedOuter);
  const effectiveOuterCanon = climbsOuter ? outerResolvedCanon : outerCanon;
  const outerInfo = climbsOuter ? outerResolvedInfo : rawOuterInfo;
  const rawHome = options.homeDir === undefined ? homedir() : options.homeDir;
  const realHome = typeof rawHome === 'string' && rawHome.trim() ? canonicalizePath(rawHome) : null;
  const outerRealCheckout = effectiveOuterCanon !== realHome && (outerInfo?.kind === 'repo' || outerInfo?.kind === 'worktree');
  for (const cand of dynamicCandidates) {
    if (typeof cand !== 'string' || !cand.trim()) continue;
    if (!isPathInside(cand, effectiveOuter)) continue;
    const inner = findInnermostCheckoutRoot(cand, options);
    if (!inner) continue;
    if (!isPathInside(inner, effectiveOuter)) continue;
    if (canonicalizePath(inner) === effectiveOuterCanon) continue;
    const innerInfo = inspectGitCheckout(inner);
    const innerRealCheckout = innerInfo?.kind === 'repo' || innerInfo?.kind === 'worktree';
    if (innerRealCheckout && (!outerRealCheckout || (innerInfo.kind === 'worktree' && innerInfo.commonGitDir !== null && outerInfo.commonGitDir === innerInfo.commonGitDir))) {
      return inner;
    }
  }

  return options.preserveSpelling ? effectiveOuter : effectiveOuterCanon;
}
