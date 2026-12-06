// gemini-paths.mjs — kernel-order symlink/.. path anchoring and cross-worktree
// rail checks for gemini-guard.mjs (keeps gemini-guard.mjs strictly < 400L with
// zero import cycles).

import { dirname, isAbsolute, join, resolve } from 'node:path';
import { canonicalizePath, isPathInside } from '@adlc/core';
import {
  checkLinkedWorktreeTarget,
  envForLinkedWorktree,
  findCrossWorktreeActiveRoots,
  resolveTargetPathCandidates,
} from './rail-policy.mjs';

export { resolveTargetPathCandidates };

const DELETE_OR_MOVE_RE = /^(deletefile|removefile|renamefile|movefile|unlink|rmdir|deletedir|removedir)$/;

export function isGeminiDeleteOrMoveTool(tool) {
  return DELETE_OR_MOVE_RE.test(String(tool ?? '').toLowerCase().replace(/[^a-z]/g, ''));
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
    const absWs = isAbsolute(ws) ? ws : resolve((nonPluginCwd?.() ?? process.cwd()), ws);
    if (typeof wd === 'string' && wd.trim() && norm !== wd.trim().replace(/\\/g, '/')) {
      const w = wd.trim();
      const wdLex = isAbsolute(w) ? w : resolve(absWs, w);
      primaryBase = isAbsolute(w) ? w : (resolveTargetPathCandidates(w, absWs).kernelAbs || wdLex);
      lexicalAbs = join(wdLex, norm);
    } else {
      primaryBase = absWs;
      lexicalAbs = join(absWs, norm);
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
    primaryBase = w;
    lexicalAbs = join(w, norm);
  } else {
    return { abs: null, anchored: false, kernelAbs: null, candidates: [], bases: [] };
  }

  const bases = [primaryBase];
  if (!wd && payloadCwd) {
    const absPayloadCwd = isAbsolute(payloadCwd.trim()) ? payloadCwd.trim() : resolve(primaryBase, payloadCwd.trim());
    if (absPayloadCwd !== primaryBase && isPathInside(absPayloadCwd, primaryBase)) {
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
    subdirKernel && subdirKernel !== join(bases[1], norm)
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
  tool, args, wsRoot, outerWs, env, enforcing, findAdlcRoot, checkRail,
}) {
  const canonWs = wsRoot ? canonicalizePath(resolve(wsRoot)) : null;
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

  // 2. Check linked worktrees (handles sibling worktrees, unbound primary, and delete_file ancestor dirs).
  if (enforcing) {
    const anchorRoot = wsRoot ?? outerWs ?? effSet[0]?.root ?? target.bases[0];
    const linkedActiveRoots = anchorRoot ? findCrossWorktreeActiveRoots(anchorRoot, { env }) : [];
    if (linkedActiveRoots.length > 0) {
      const checkAncestorDir = isGeminiDeleteOrMoveTool(tool);
      for (const baseDir of (target.bases.length ? target.bases : [anchorRoot])) {
        const wtHit = checkLinkedWorktreeTarget(raw, {
          baseDir,
          currentRoot: wsRoot ?? effSet[0]?.root ?? null,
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
  return { denyReason: null, primaryEff: effSet[0]?.root ?? null };
}
