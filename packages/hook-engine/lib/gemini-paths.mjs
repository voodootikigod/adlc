// gemini-paths.mjs — kernel-order symlink/.. path anchoring and cross-worktree
// rail checks for gemini-guard.mjs (keeps gemini-guard.mjs strictly < 400L with
// zero import cycles).

import { existsSync, lstatSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { canonicalizePath, isPathInside } from '@adlc/core';
import {
  checkLinkedWorktreeTarget,
  discoverLinkedWorktrees,
  envForLinkedWorktree,
  resolveKernelDir,
  resolveTargetPathCandidates,
} from './rail-policy.mjs';

export { resolveTargetPathCandidates };

const DELETE_OR_MOVE_RE = /^((?:delete|remove|rename|move)(?:file|dir|directory|folder|path|tree)|unlink|rmdir)$/;

function hasLstat(p) {
  try { lstatSync(p); return true; } catch { return false; }
}

export function deepestExistingAncestor(absPath) {
  if (typeof absPath !== 'string' || !absPath || existsSync(absPath)) return absPath;
  const hasDotDot = /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(absPath);
  const isWinDrive = /^[A-Za-z]:[\\/]/.test(absPath);
  const needResolve = hasDotDot || (!isAbsolute(absPath) && !isWinDrive);
  const src = needResolve ? (isWinDrive && !isAbsolute(absPath) ? win32.resolve(absPath) : resolve(absPath)) : absPath;
  if (needResolve && (existsSync(src) || hasLstat(src))) return src;
  let rawSeps = 0;
  for (let i = 0; i < absPath.length; i += 1) if (absPath[i] === '/' || absPath[i] === '\\') rawSeps += 1;
  const norm = src.replace(/\\/g, '/');
  const seps = [];
  for (let i = 0; i < norm.length; i += 1) if (norm[i] === '/') seps.push(i);
  if (rawSeps < 32 && seps.length < 32) return absPath;
  if (seps.length === 0) return src;
  let lo = 0; let hi = seps.length - 1; let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const idx = seps[mid];
    const pfx = idx === 0 ? src[0] : (idx === 2 && src[1] === ':' ? src.slice(0, 3) : src.slice(0, idx));
    if (existsSync(pfx)) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const bIdx = seps[best];
  return bIdx === 0 ? (src[0] === '\\' ? '\\' : '/') : (bIdx === 2 && src[1] === ':' ? src.slice(0, 3) : src.slice(0, bIdx));
}

export function isGeminiDeleteOrMoveTool(tool) {
  return DELETE_OR_MOVE_RE.test(String(tool ?? '').toLowerCase().replace(/[^a-z]/g, ''));
}

export function resolveGeminiDir(dir, base = process.cwd()) {
  if (typeof dir !== 'string' || !dir.trim()) return null;
  return resolveKernelDir(dir.trim(), base);
}

export function resolveGeminiTarget(rawPath, payload, env = null, deps = {}) {
  const { nonPluginCwd, extractCwdFromArgs, extractArgs, WORKSPACE_KEYS = [] } = deps;
  if (!rawPath) return { abs: null, anchored: false, kernelAbs: null, candidates: [], bases: [] };
  const norm = typeof rawPath === 'string' ? rawPath.replace(/\\/g, '/') : String(rawPath);
  if (isAbsolute(norm)) {
    const res = resolveTargetPathCandidates(norm, dirname(norm));
    const candidates = [...new Set([res.kernelAbs, norm, ...res.candidates].filter(Boolean))];
    return { abs: norm, anchored: true, kernelAbs: res.kernelAbs || norm, candidates, bases: [dirname(norm)] };
  }
  const isObj = Boolean(payload) && typeof payload === 'object' && !Array.isArray(payload);
  const wd = isObj && extractCwdFromArgs && extractArgs ? extractCwdFromArgs(extractArgs(payload)) : null;
  const ws = WORKSPACE_KEYS.flatMap((k) => (Array.isArray(payload?.[k]) ? payload[k] : [])).find((s) => typeof s === 'string' && s.trim())
    ?? [payload?.cwd, payload?.workingDirectory, payload?.working_directory, payload?.workspaceRoot,
      env?.AGY_WORKSPACE, env?.ANTIGRAVITY_WORKSPACE, env?.GEMINI_WORKSPACE, env?.PROJECT_ROOT, env?.WORKSPACE_ROOT]
      .find((s) => typeof s === 'string' && s.trim());
  const payloadCwd = [payload?.cwd, payload?.workingDirectory, payload?.working_directory]
    .find((s) => typeof s === 'string' && s.trim());

  let primaryBase = null;
  let lexicalAbs = null;
  if (ws) {
    const nonPlug = nonPluginCwd?.() ?? process.cwd();
    const absWsLex = isAbsolute(ws) ? ws : resolve(nonPlug, ws);
    const absWs = resolveKernelDir(ws, nonPlug);
    if (typeof wd === 'string' && wd.trim() && norm !== wd.trim().replace(/\\/g, '/')) {
      const w = wd.trim();
      const wdLex = isAbsolute(w) ? w : resolve(absWsLex, w);
      primaryBase = resolveKernelDir(w, absWs);
      lexicalAbs = join(wdLex, norm);
    } else {
      primaryBase = absWs;
      lexicalAbs = join(absWsLex, norm);
    }
  } else if (typeof wd === 'string' && wd.trim() && isAbsolute(wd.trim())) {
    const w = wd.trim();
    if (norm === w.replace(/\\/g, '/')) {
      const res = resolveTargetPathCandidates(w, dirname(w));
      return {
        abs: w,
        anchored: true,
        kernelAbs: res.kernelAbs || w,
        candidates: [...new Set([res.kernelAbs, w, ...res.candidates].filter(Boolean))],
        bases: [dirname(w)],
      };
    }
    primaryBase = resolveKernelDir(w, process.cwd());
    lexicalAbs = join(w, norm);
  } else {
    return { abs: null, anchored: false, kernelAbs: null, candidates: [], bases: [] };
  }

  const bases = [primaryBase];
  if (!wd && payloadCwd) {
    const absPayloadCwd = resolveKernelDir(payloadCwd.trim(), primaryBase);
    if (absPayloadCwd !== primaryBase && (isPathInside(absPayloadCwd, primaryBase) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(payloadCwd))) {
      bases.push(absPayloadCwd);
    }
  }
  const primaryRes = resolveTargetPathCandidates(norm, primaryBase);
  const extraCands = [];
  let subdirKernel = null;
  for (let i = 1; i < bases.length; i += 1) {
    const r = resolveTargetPathCandidates(norm, bases[i]);
    if (i === 1) subdirKernel = r.kernelAbs || null;
    if (r.kernelAbs) extraCands.push(r.kernelAbs);
    extraCands.push(...r.candidates);
  }
  const kernelAbs =
    subdirKernel && (subdirKernel !== join(bases[1], norm) || !isPathInside(subdirKernel, primaryBase))
      ? subdirKernel
      : (primaryRes.kernelAbs || lexicalAbs);
  const candidates = [...new Set([kernelAbs, primaryRes.kernelAbs, ...extraCands, ...primaryRes.candidates, lexicalAbs].filter(Boolean))];
  return { abs: lexicalAbs, anchored: true, kernelAbs, candidates, bases };
}

export function anchorGeminiPath(rawPath, payload, env, deps) {
  const { abs, anchored } = resolveGeminiTarget(rawPath, payload, env, deps);
  // Exact 2-key shape pinned by plugins/adlc-gemini/test/root.test.mjs.
  return { abs, anchored };
}

export function checkGeminiTargetRailsAndXwt(raw, target, {
  tool, args, wsRoot, outerWs, env, enforcing, findAdlcRoot, checkRail, railPreconditions,
}) {
  const anchorWs = wsRoot ?? outerWs;
  const canonWs = anchorWs ? canonicalizePath(resolve(anchorWs)) : null;
  const effSet = [];
  const seenEff = new Set();
  const addEff = (r) => {
    if (!r) return;
    const c = canonicalizePath(resolve(r));
    if (seenEff.has(c)) return;
    seenEff.add(c);
    effSet.push({ root: r, canon: c });
  };
  for (const cand of target.candidates) addEff(findAdlcRoot(cand, env));
  if (target.abs) addEff(findAdlcRoot(target.abs, env));

  // 1. Check rails in EVERY checkout touched by any candidate (kernel-order first),
  // without letting an outer checkout over-block a candidate owned by a nested one.
  for (const { root: eff, canon: effCanon } of effSet) {
    const effEnv = (canonWs && effCanon !== canonWs) ? envForLinkedWorktree(env) : env;
    for (const cand of target.candidates) {
      if (effSet.some((o) => o.canon !== effCanon && isPathInside(o.root, eff) && isPathInside(cand, o.root))) {
        continue;
      }
      const v = checkRail({ filePath: cand, tool, toolArgs: args, root: eff, baseDir: target.bases[0] ?? eff, env: effEnv });
      if (v.decision === 'deny') return { denyReason: `frozen rail — ${v.reason}`, primaryEff: eff };
    }
  }

  // 2. Check linked worktrees (handles sibling & nested worktrees, unbound primary, and delete_file ancestor dirs).
  if (enforcing && typeof railPreconditions === 'function') {
    const checkAncestorDir = isGeminiDeleteOrMoveTool(tool);
    const currentRoot = wsRoot ?? effSet[0]?.root ?? null;
    const selfCanon = currentRoot ? canonicalizePath(resolve(currentRoot)) : null;
    const anchorRoots = [...new Set([wsRoot, outerWs, effSet[0]?.root, target.bases[0]].filter(Boolean))];
    const seenWts = new Set();
    const wtEnv = envForLinkedWorktree(env);
    const linkedActiveRoots = [];
    for (const ar of anchorRoots) {
      for (const wt of discoverLinkedWorktrees(ar)) {
        const key = canonicalizePath(resolve(wt));
        if (seenWts.has(key)) continue;
        if (!checkAncestorDir && selfCanon && key === selfCanon) continue;
        seenWts.add(key);
        const pre = railPreconditions({ root: wt, env: wtEnv });
        if (pre.state === 'active') {
          linkedActiveRoots.push({ root: wt, rails: pre.rails, ticketId: pre.activeId });
        } else if (pre.state === 'deny') {
          linkedActiveRoots.push({ root: wt, rails: [], error: pre.reason });
        }
      }
    }
    if (linkedActiveRoots.length > 0) {
      for (const baseDir of (target.bases.length ? target.bases : [anchorRoots[0]])) {
        const wtHit = checkLinkedWorktreeTarget(raw, {
          baseDir,
          currentRoot,
          checkAncestorDir,
          linkedActiveRoots,
        });
        if (wtHit.hit) {
          const reason = wtHit.error
            ?? (wtHit.worktreeAncestor
              ? `ancestor directory of linked worktree "${wtHit.linkedWorktree}" with active frozen rails`
              : `frozen rail "${wtHit.rail}" in linked worktree "${wtHit.linkedWorktree}"`);
          return { denyReason: `frozen rail — ${reason}`, primaryEff: effSet[0]?.root ?? null };
        }
      }
    }
  }
  const primary = effSet[0] ?? null;
  const primaryEnv = (primary && canonWs && primary.canon !== canonWs) ? envForLinkedWorktree(env) : env;
  return { denyReason: null, primaryEff: primary?.root ?? null, primaryEnv };
}
