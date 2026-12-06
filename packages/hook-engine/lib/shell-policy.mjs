// shell-policy.mjs — unified fail-closed shell enforcement ladder shared across
// @adlc/hook-engine and all ADLC harness plugins. Evaluates unsafe shell flags
// (`opaque || expands || changesCwd || writeOption || unterminated`) strictly
// BEFORE `readOnly` and BEFORE `!mutating`, both in-session and cross-worktree.

import { isAbsolute, resolve } from 'node:path';
import { canonicalizePath, classifyShellCommand, isPathInside } from '@adlc/core';
import { mergeTrustRootRails } from './rail-policy.mjs';

export const DIR_DELETE_CMD_RE = /(?:^|[\s;&|()])(?:(?:command|env|sudo|busybox)\s+)*(?:[A-Za-z0-9_./-]+\/)?(?:(?:rm|rmdir|mv|unlink)\b|git\s+(?:rm|clean)\b|find\b[^\n;|&]*\s-delete\b)/;

/**
 * True when a shell command contains directory-deleting or moving operations
 * that require ancestor-directory rail checking (`checkAncestorDir: true`).
 *
 * @param {string} command
 * @returns {boolean}
 */
export function isDirectoryDeletionCommand(command) {
  return DIR_DELETE_CMD_RE.test(String(command ?? ''));
}

/**
 * True when a `classifyShellCommand` result carries any fail-closed flag
 * that makes static path verification impossible (`opaque`, `expands`,
 * `changesCwd`, `writeOption`, or `unterminated`).
 *
 * @param {object | null | undefined} cls
 * @returns {boolean}
 */
export function isUnsafeShellClassification(cls) {
  return Boolean(cls && (cls.opaque || cls.expands || cls.changesCwd || cls.writeOption || cls.unterminated));
}

/**
 * Produce a clear, deterministic denial reason for an unsafe shell
 * classification, preserving canonical reason keywords (`opaque`, `cwd`,
 * `expansion`, `output option`).
 *
 * @param {object} cls
 * @returns {string}
 */
export function describeUnsafeShellClassification(cls) {
  if (!cls) return 'shell command is unreadable — failing closed';
  if (cls.opaque || cls.unterminated) {
    return 'shell command uses an opaque or unterminated form that cannot be verified against frozen rails';
  }
  if (cls.changesCwd) {
    return 'shell command changes cwd and cannot be verified against frozen rails';
  }
  if (cls.expands) {
    return 'shell command uses shell expansion that cannot be verified against frozen rails';
  }
  if (cls.writeOption) {
    return 'shell command uses a file-writing output option while frozen rails are active';
  }
  return 'shell command cannot be verified against frozen rails';
}

/**
 * Evaluate shell command safety via the canonical strict ladder:
 *   1. Empty / non-string -> `'deny-empty'`
 *   2. `opaque || expands || changesCwd || writeOption || unterminated` -> `'deny-unsafe'` (STRICTLY BEFORE `readOnly`!)
 *   3. `readOnly && !mutating` -> `'allow-readonly'`
 *   4. `!mutating` -> `'deny-unclassified'`
 *   5. `paths.length === 0` -> `'deny-targetless'`
 *   6. Otherwise -> `'check-paths'` with extracted `paths` and `checkAncestorDir`
 *
 * @param {string} commandText
 * @param {{ isDirDelete?: (cmd: string) => boolean }} [opts]
 */
export function evaluateShellCommandSafety(commandText, { isDirDelete = isDirectoryDeletionCommand } = {}) {
  if (typeof commandText !== 'string' || !commandText.trim()) {
    return {
      verdict: 'deny-empty',
      reason: 'shell command is empty or unreadable — failing closed',
      paths: [],
      checkAncestorDir: false,
      cls: null,
    };
  }
  const cls = classifyShellCommand(commandText);
  if (isUnsafeShellClassification(cls)) {
    return {
      verdict: 'deny-unsafe',
      reason: describeUnsafeShellClassification(cls),
      paths: Array.isArray(cls.paths) ? cls.paths : [],
      checkAncestorDir: isDirDelete(commandText),
      cls,
    };
  }
  if (cls.readOnly && !cls.mutating) {
    return {
      verdict: 'allow-readonly',
      reason: null,
      paths: [],
      checkAncestorDir: false,
      cls,
    };
  }
  if (!cls.mutating) {
    return {
      verdict: 'deny-unclassified',
      reason: 'shell command is neither positively read-only nor a transparent file mutation while frozen rails are active',
      paths: [],
      checkAncestorDir: false,
      cls,
    };
  }
  if (!Array.isArray(cls.paths) || cls.paths.length === 0) {
    return {
      verdict: 'deny-targetless',
      reason: 'shell mutation carries no verifiable target paths while frozen rails are active',
      paths: [],
      checkAncestorDir: false,
      cls,
    };
  }
  return {
    verdict: 'check-paths',
    reason: null,
    paths: cls.paths,
    checkAncestorDir: isDirDelete(commandText),
    cls,
  };
}

/**
 * Full shell policy evaluation combining `evaluateShellCommandSafety` with
 * primary-root and linked-worktree rail path checking.
 *
 * @param {string} command
 * @param {object} opts
 */
export function evaluateShellCommandPolicy(command, {
  checkRoot,
  rails = [],
  baseDir = checkRoot,
  linkedActiveRoots = [],
  isDirDelete = isDirectoryDeletionCommand,
  railHitFn,
} = {}) {
  const safety = evaluateShellCommandSafety(command, { isDirDelete });
  if (safety.verdict === 'allow-readonly') {
    return { decision: 'allow', reason: null, matchedRail: null, resolvedPath: null, cls: safety.cls };
  }
  if (safety.verdict !== 'check-paths') {
    return { decision: 'deny', reason: safety.reason, matchedRail: null, resolvedPath: null, cls: safety.cls };
  }

  for (const p of safety.paths) {
    const abs = isAbsolute(p) ? p : resolve(baseDir, p);
    const canon = canonicalizePath(abs);

    for (const wt of linkedActiveRoots) {
      if (!wt?.root) continue;
      if (isPathInside(abs, wt.root) || isPathInside(canon, wt.root)) {
        if (!wt.loaded?.ok) {
          return {
            decision: 'deny',
            reason: `linked worktree "${wt.root}" trust-state error (failing closed): ${wt.loaded?.error ?? 'unreadable'}`,
            matchedRail: null,
            resolvedPath: p,
            cls: safety.cls,
          };
        }
        const wtRails = mergeTrustRootRails(wt.loaded.rails ?? []);
        const wtHit = railHitFn(p, wt.root, wtRails, { checkAncestorDir: safety.checkAncestorDir, baseDir });
        if (wtHit.hit) {
          const kind = wtHit.ancestorDir ? 'ancestor directory of frozen rail' : 'frozen rail';
          return {
            decision: 'deny',
            reason: `shell command targets ${kind} "${wtHit.rail}" in linked worktree via "${wtHit.resolvedPath}"`,
            matchedRail: wtHit.rail,
            resolvedPath: wtHit.resolvedPath,
            cls: safety.cls,
          };
        }
      }
    }

    if (rails.length > 0 && checkRoot) {
      const hit = railHitFn(p, checkRoot, rails, { checkAncestorDir: safety.checkAncestorDir, baseDir });
      if (hit.hit) {
        const kind = hit.ancestorDir ? 'ancestor directory of frozen rail' : 'frozen rail';
        return {
          decision: 'deny',
          reason: `shell command targets ${kind} "${hit.rail}" via "${hit.resolvedPath}"`,
          matchedRail: hit.rail,
          resolvedPath: hit.resolvedPath,
          cls: safety.cls,
        };
      }
    }
  }

  return { decision: 'allow', reason: null, matchedRail: null, resolvedPath: null, cls: safety.cls };
}
