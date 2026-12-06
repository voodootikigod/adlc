// rail-policy.mjs — canonical in-session trust-root rails, core rail matching,
// and zero-spawn cross-worktree (XWT) checkout discovery shared across all
// ADLC harness enforcers.

import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import {
  MANIFEST_TRUST_ROOT_RAILS,
  TICKET_TRUST_ROOT_RAILS,
  TRUST_ROOTS,
  canonicalizePath,
  hasTicketStoreAt,
  inspectGitCheckout,
  isAncestorDirOfRail,
  isPathInside,
  isRailMatch,
  resolveRailPath,
} from '@adlc/core';
import { readActiveRailIndex } from '@adlc/tickets';

const MAX_GITDIR_BYTES = 4096;

/**
 * Canonical in-session trust-root rails shared across all harness plugins.
 * Protects every concrete ADLC trust root (ticket store, pointers, manifest
 * root + segments, admin.pub, config.json, .gitattributes, session state,
 * .booster, .env.local*) while intentionally excluding blanket `.adlc` /
 * `.adlc/**` so non-trust scratch files (e.g. `.adlc/notes.json`,
 * `.adlc/tmp/preflight-test`) remain writable in OpenCode/Pi.
 */
export const CANONICAL_IN_SESSION_TRUST_ROOT_RAILS = Object.freeze([
  ...new Set([
    ...TRUST_ROOTS.inSessionTrustRoots.filter((r) => r !== '.adlc' && r !== '.adlc/**'),
    ...TICKET_TRUST_ROOT_RAILS,
    ...MANIFEST_TRUST_ROOT_RAILS,
    '.adlc/active-ticket',
  ]),
]);

export const IN_SESSION_TRUST_ROOT_RAILS = CANONICAL_IN_SESSION_TRUST_ROOT_RAILS;

/**
 * Merge ticket rails with the canonical in-session trust-root rails and any
 * optional extra rails, deduplicated in order.
 *
 * @param {string[]} [rails]
 * @param {string[]} [extra]
 * @returns {string[]}
 */
export function mergeTrustRootRails(rails = [], extra = []) {
  return [...new Set([...(Array.isArray(rails) ? rails : []), ...CANONICAL_IN_SESSION_TRUST_ROOT_RAILS, ...(Array.isArray(extra) ? extra : [])])];
}

/**
 * Match a normalized repo-relative path against a rail pattern using
 * `@adlc/core`'s `isRailMatch` (prevents `**` prefix over-blocks).
 *
 * @param {string} rail
 * @param {string} relPath
 * @param {{ checkAncestorDir?: boolean }} [opts]
 * @returns {boolean}
 */
export function matchRailPath(rail, relPath, { checkAncestorDir = false } = {}) {
  return isRailMatch(rail, relPath, { checkAncestorDir });
}

function readSmallRegularFile(filePath, maxBytes = MAX_GITDIR_BYTES) {
  try {
    const st = lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > maxBytes) return null;
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function scanDotWorktreesDir(baseDir, addCandidate, maxEntries) {
  const wtBase = join(baseDir, '.worktrees');
  try {
    const st = lstatSync(wtBase);
    if (!st.isDirectory() || st.isSymbolicLink()) return;
  } catch {
    return;
  }
  let entries;
  try {
    entries = readdirSync(wtBase, { withFileTypes: true });
  } catch {
    return;
  }
  let seen = 0;
  for (const ent of entries) {
    if (seen >= maxEntries) break;
    seen += 1;
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    const candidate = join(wtBase, ent.name);
    if (existsSync(join(candidate, '.git')) || hasTicketStoreAt(candidate)) {
      addCandidate(candidate);
    }
  }
}

/**
 * Zero-spawn discovery of linked git worktrees (and immediate `.worktrees/*`
 * checkouts) associated with `root`. Returns unique canonical paths excluding
 * `root` itself. Never spawns `git` and never throws.
 *
 * @param {string} root
 * @param {{ maxEntries?: number }} [opts]
 * @returns {string[]}
 */
export function discoverLinkedWorktrees(root, { maxEntries = 256 } = {}) {
  if (!root || typeof root !== 'string') return [];
  let selfCanon;
  try {
    selfCanon = canonicalizePath(resolve(root));
  } catch {
    return [];
  }

  const found = new Set();
  const addCandidate = (dir) => {
    if (!dir || typeof dir !== 'string') return;
    try {
      if (!existsSync(dir)) return;
      const c = canonicalizePath(resolve(dir));
      if (c && c !== selfCanon) found.add(c);
    } catch {}
  };

  let info = null;
  try {
    info = inspectGitCheckout(selfCanon);
  } catch {
    info = null;
  }

  if (info?.commonGitDir) {
    const mainRoot = dirname(info.commonGitDir);
    addCandidate(mainRoot);

    const worktreesMetaDir = join(info.commonGitDir, 'worktrees');
    try {
      const wtSt = lstatSync(worktreesMetaDir);
      if (wtSt.isDirectory() && !wtSt.isSymbolicLink()) {
        const entries = readdirSync(worktreesMetaDir, { withFileTypes: true });
        let seen = 0;
        for (const ent of entries) {
          if (seen >= maxEntries) break;
          seen += 1;
          if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
          const entryDir = join(worktreesMetaDir, ent.name);
          const rawGitdir = readSmallRegularFile(join(entryDir, 'gitdir'));
          if (!rawGitdir) continue;
          const trimmed = rawGitdir.trim();
          if (!trimmed) continue;
          const resolvedGitdir = isAbsolute(trimmed) ? trimmed : resolve(entryDir, trimmed);
          const wtRoot = dirname(resolvedGitdir);
          try {
            if (existsSync(wtRoot) && inspectGitCheckout(wtRoot)) {
              addCandidate(wtRoot);
            }
          } catch {}
        }
      }
    } catch {}

    scanDotWorktreesDir(mainRoot, addCandidate, maxEntries);
  }

  scanDotWorktreesDir(selfCanon, addCandidate, maxEntries);
  return [...found];
}

export const listLinkedWorktrees = discoverLinkedWorktrees;

/**
 * Build a sanitized env copy for inspecting a linked/secondary checkout without
 * leaking the outer checkout's `ADLC_TICKET`, `ADLC_TICKET_STORE`, or
 * `ADLC_TICKETS` overrides.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {Record<string, string | undefined>}
 */
export function envForLinkedWorktree(env = process.env) {
  const next = { ...(env ?? {}) };
  delete next.ADLC_TICKET;
  delete next.ADLC_TICKET_STORE;
  delete next.ADLC_TICKETS;
  return next;
}

/**
 * Inspect linked worktrees of `root` for active tickets, rails, or trust-state
 * errors. Strips outer `ADLC_TICKET` / `ADLC_TICKET_STORE` / `ADLC_TICKETS`
 * so each linked worktree's own state is read faithfully.
 *
 * @param {string} root
 * @param {{ env?: Record<string, string | undefined>, storeOverride?: string | null, maxEntries?: number }} [opts]
 * @returns {Array<{ root: string, loaded: object }>}
 */
export function findCrossWorktreeActiveRoots(root, { env = process.env, maxEntries = 256 } = {}) {
  const linked = discoverLinkedWorktrees(root, { maxEntries });
  if (linked.length === 0) return [];
  const wtEnv = envForLinkedWorktree(env);
  const active = [];
  for (const wtRoot of linked) {
    if (!hasTicketStoreAt(wtRoot)) continue;
    const loaded = readActiveRailIndex(wtRoot, { env: wtEnv, storeOverride: null, writeCache: false });
    if (!loaded.ok || loaded.boundTicket || (Array.isArray(loaded.rails) && loaded.rails.length > 0)) {
      active.push({ root: wtRoot, loaded });
    }
  }
  return active;
}

function kernelResolveSingle(p, base) {
  const origin = isAbsolute(p) ? parse(p).root : base;
  const rel = resolveRailPath(p, origin);
  return isAbsolute(rel) ? rel : resolve(origin, rel);
}

export function resolveKernelDir(dir, fallbackBase = process.cwd()) {
  const raw = typeof dir === 'string' ? dir.trim() : '';
  if (!raw) return fallbackBase;
  const fb = typeof fallbackBase === 'string' && fallbackBase.trim() ? fallbackBase.trim() : process.cwd();
  try {
    const origin = isAbsolute(raw) ? parse(raw).root : kernelResolveSingle(fb, canonicalizePath(process.cwd()));
    return kernelResolveSingle(raw, origin);
  } catch {
    return canonicalizePath(isAbsolute(raw) ? resolve(raw) : resolve(fb, raw));
  }
}

/**
 * Resolve a tool/shell target path into all security-relevant absolute forms:
 *   - `abs`: lexical resolution against `baseDir`
 *   - `canon`: symlink-resolved form via `canonicalizePath(abs)`
 *   - `kernelAbs`: kernel-order segment walk via `resolveRailPath(raw, realBase)`
 * Returns deduplicated `candidates` covering all three forms. Never throws.
 *
 * @param {string} rawPath
 * @param {string} [baseDir]
 * @returns {{ abs: string, canon: string, kernelAbs: string, candidates: string[] }}
 */
export function resolveTargetPathCandidates(rawPath, baseDir = process.cwd()) {
  const raw = String(rawPath ?? '').trim();
  if (!raw) return { abs: '', canon: '', kernelAbs: '', candidates: [] };
  const anchor = typeof baseDir === 'string' && baseDir.trim() ? baseDir : process.cwd();
  const abs = isAbsolute(raw) ? resolve(raw) : resolve(anchor, raw);
  const canon = canonicalizePath(abs);
  let kernelAbs = canon;
  try {
    const realBase = resolveKernelDir(anchor, process.cwd());
    const kernelRel = resolveRailPath(raw, realBase);
    kernelAbs = isAbsolute(kernelRel) ? kernelRel : resolve(realBase, kernelRel);
  } catch {
    kernelAbs = canon;
  }
  const candidates = [...new Set([abs, canon, kernelAbs].filter(Boolean))];
  return { abs, canon, kernelAbs, candidates };
}

/**
 * Unified cross-worktree (XWT) target check shared across @adlc/hook-engine
 * and all ADLC harness plugins. Handles reverse ancestor containment on
 * directory deletion/move (`rm -rf .worktrees`, `mv .worktrees bak`, `rm -rf .`),
 * forward containment across lexical, symlink-canonical, and kernel-order
 * symlink+`..` candidates, and self-containment exemption for nested worktrees.
 *
 * @param {string} rawPath
 * @param {{
 *   baseDir?: string,
 *   currentRoot?: string | null,
 *   checkAncestorDir?: boolean,
 *   linkedActiveRoots?: Array<object>,
 *   railHitFn?: Function | null,
 * }} [opts]
 */
export function checkLinkedWorktreeTarget(rawPath, {
  baseDir = process.cwd(),
  currentRoot = null,
  checkAncestorDir = false,
  linkedActiveRoots = [],
  railHitFn = null,
} = {}) {
  const raw = String(rawPath ?? '');
  const noHit = {
    hit: false, rail: null, resolvedPath: raw, ancestorDir: false,
    worktreeAncestor: false, linkedWorktree: null, ticketId: null, error: null,
  };
  if (!Array.isArray(linkedActiveRoots) || linkedActiveRoots.length === 0) return noHit;
  const { candidates } = resolveTargetPathCandidates(raw, baseDir);
  if (candidates.length === 0) return noHit;
  const selfRoot = currentRoot ? canonicalizePath(resolve(currentRoot)) : null;

  for (const wt of linkedActiveRoots) {
    if (!wt?.root) continue;
    const wtRoot = canonicalizePath(resolve(wt.root));
    const wtError = wt.error ?? (wt.loaded && !wt.loaded.ok ? (wt.loaded.error ?? 'unreadable') : null);
    const wtTicketId = wt.ticketId ?? wt.loaded?.activeTicket?.id ?? null;

    if (checkAncestorDir && candidates.some((c) => isPathInside(wtRoot, c))) {
      return {
        hit: true,
        rail: wtRoot,
        resolvedPath: raw,
        ancestorDir: true,
        worktreeAncestor: true,
        linkedWorktree: wtRoot,
        ticketId: wtTicketId,
        error: wtError ? `linked worktree "${wtRoot}" trust-state error (failing closed): ${wtError}` : null,
      };
    }

    const nestedInsideWt = selfRoot !== null && selfRoot !== wtRoot && isPathInside(selfRoot, wtRoot);
    const insideCandidates = candidates.filter((c) => {
      if (!isPathInside(c, wtRoot)) return false;
      if (nestedInsideWt && isPathInside(c, selfRoot)) return false;
      return true;
    });
    if (insideCandidates.length === 0) continue;

    if (wtError) {
      return {
        hit: true,
        rail: null,
        resolvedPath: raw,
        ancestorDir: false,
        worktreeAncestor: false,
        linkedWorktree: wtRoot,
        ticketId: wtTicketId,
        error: `linked worktree "${wtRoot}" trust-state error (failing closed): ${wtError}`,
      };
    }

    const wtRails = Array.isArray(wt.rails) ? wt.rails : mergeTrustRootRails(wt.loaded?.rails ?? []);
    for (const cand of insideCandidates) {
      if (typeof railHitFn === 'function') {
        const res = railHitFn(cand, wtRoot, wtRails, { checkAncestorDir, baseDir: wtRoot });
        if (res?.hit) {
          return {
            hit: true,
            rail: res.rail,
            resolvedPath: res.resolvedPath ?? cand,
            ancestorDir: Boolean(res.ancestorDir),
            worktreeAncestor: false,
            linkedWorktree: wtRoot,
            ticketId: wtTicketId,
            error: null,
          };
        }
        continue;
      }
      const rel = resolveRailPath(cand, wtRoot);
      if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) continue;
      for (const rail of wtRails) {
        if (typeof rail !== 'string' || !rail.trim()) continue;
        if (matchRailPath(rail, rel, { checkAncestorDir: false })) {
          return {
            hit: true,
            rail,
            resolvedPath: rel,
            ancestorDir: false,
            worktreeAncestor: false,
            linkedWorktree: wtRoot,
            ticketId: wtTicketId,
            error: null,
          };
        }
        if (checkAncestorDir && isAncestorDirOfRail(rel, rail)) {
          return {
            hit: true,
            rail,
            resolvedPath: rel,
            ancestorDir: true,
            worktreeAncestor: false,
            linkedWorktree: wtRoot,
            ticketId: wtTicketId,
            error: null,
          };
        }
      }
    }
  }

  return noHit;
}
