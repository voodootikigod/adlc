// rail-policy.mjs — canonical in-session trust-root rails, core rail matching,
// and zero-spawn cross-worktree (XWT) checkout discovery shared across all
// ADLC harness enforcers.

import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  MANIFEST_TRUST_ROOT_RAILS,
  TICKET_TRUST_ROOT_RAILS,
  TRUST_ROOTS,
  canonicalizePath,
  hasTicketStoreAt,
  inspectGitCheckout,
  isRailMatch,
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
