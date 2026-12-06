// pretool.mjs — shared PreToolUse rail enforcement core.
// Consolidates enclosingAdlcRoot, symlink-resolved railHit (with ancestor-dir
// deletion protection), @adlc/core isRailMatch & shell policy, canonical
// in-session trust roots, and cross-worktree active ticket rail resolution
// across all 7 ADLC harnesses.

import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectPatchPaths,
  extractToolWorkdir,
  findInnermostCheckoutRoot,
  hasConflictingToolWorkdirs,
  isAncestorDirOfRail,
  preferInnermostCheckout,
  resolveRailPath,
} from '@adlc/core';
import {
  readActiveRailIndex,
  resolveActiveTicketId as resolveCanonicalActiveTicketId,
} from '@adlc/tickets';
import {
  checkLinkedWorktreeTarget,
  findCrossWorktreeActiveRoots,
  matchRailPath,
  mergeTrustRootRails,
  resolveTargetPathCandidates,
} from './rail-policy.mjs';
import {
  evaluateShellCommandPolicy,
  isDirectoryDeletionCommand,
} from './shell-policy.mjs';

export { isAncestorDirOfRail, isDirectoryDeletionCommand };

const READ_ONLY_TOOL_NAMES = new Set([
  'read', 'read_file', 'view_file', 'view_file_outline', 'view_code_item',
  'glob', 'grep', 'grep_search', 'find_by_name', 'list_dir', 'ls',
  'search_web', 'read_url_content', 'web_search', 'web_fetch',
  'todo_read', 'ask_question', 'list_resources', 'read_resource',
]);

const NON_FS_UI_TOOL_NAMES = new Set([
  'update_steps',
  'todo_write',
  'task_boundary',
  'enter_plan_mode',
  'exit_plan_mode',
]);

const SHELL_TOOL_NAMES = new Set([
  'bash', 'shell', 'run_command', 'execute_command', 'terminal',
  'powershell', 'exec', 'command',
]);

const PATCH_TOOL_NAMES = new Set(['apply_patch', 'patch']);

const FILE_MUTATION_TOOL_NAMES = new Set([
  'write', 'edit', 'multiedit', 'notebookedit', 'write_file', 'edit_file',
  'modify_file', 'write_to_file', 'replace_file_content',
  'multi_replace_file_content', 'create_file', 'delete_file', 'remove_file',
  'rename_file', 'move_file', 'unlink',
]);

const DELETE_OR_MOVE_TOOL_NAMES = new Set([
  'delete_file', 'remove_file', 'rename_file', 'move_file', 'unlink',
]);

export const EXTENDED_FILE_PATH_KEYS = Object.freeze([
  'file_path', 'filePath', 'FilePath', 'path', 'Path',
  'notebook_path', 'notebookPath', 'TargetFile', 'target_file',
  'targetFile', 'target', 'target_path', 'targetPath',
  'AbsolutePath', 'TargetContentPath', 'TargetDir',
  'old_path', 'new_path', 'oldPath', 'newPath',
  'source', 'destination', 'dest', 'dest_file', 'destFile', 'destPath',
]);

function isOutsideRoot(rel) {
  return rel === '..' || rel.startsWith('../') || isAbsolute(rel);
}

function allowVerdict(root) {
  return { decision: 'allow', reason: null, matchedRail: null, resolvedPath: null, root };
}

function denyVerdict(reason, root, matchedRail = null, resolvedPath = null) {
  return { decision: 'deny', reason, matchedRail, resolvedPath, root };
}

export function decodeFileUriOrPath(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!/^file:\/\//i.test(trimmed)) return trimmed;
  const normalized = `file://${trimmed.slice(7)}`;
  try {
    return fileURLToPath(normalized);
  } catch {
    const stripped = normalized.replace(/^file:\/\/(?:localhost)?/i, '');
    try {
      return decodeURIComponent(stripped);
    } catch {
      return stripped;
    }
  }
}

export function enclosingAdlcRoot(startPath, opts = {}) {
  const {
    outerRoot = null,
    storeOverride = null,
    pluginDir = null,
    requireStore = true,
  } = opts;
  const searchOpts = { storeOverride, pluginDir, requireStore };
  if (outerRoot) {
    return preferInnermostCheckout(outerRoot, [startPath], searchOpts);
  }
  return findInnermostCheckoutRoot(startPath, searchOpts);
}

export function railHit(filePath, root, rails = [], opts = {}) {
  const { checkAncestorDir = false, baseDir = root } = opts;
  const raw = String(filePath ?? '').trim();
  if (!raw || !root || !Array.isArray(rails) || rails.length === 0) {
    return { hit: false, rail: null, resolvedPath: raw, ancestorDir: false };
  }
  const decoded = decodeFileUriOrPath(raw);
  const { candidates } = resolveTargetPathCandidates(decoded, baseDir);
  let lastRel = decoded;
  for (const cand of candidates) {
    const rel = resolveRailPath(cand, root);
    lastRel = rel;
    if (isOutsideRoot(rel)) continue;
    for (const rail of rails) {
      if (typeof rail !== 'string' || !rail.trim()) continue;
      if (matchRailPath(rail, rel, { checkAncestorDir: false })) {
        return { hit: true, rail, resolvedPath: rel, ancestorDir: false };
      }
      if (checkAncestorDir && isAncestorDirOfRail(rel, rail)) {
        return { hit: true, rail, resolvedPath: rel, ancestorDir: true };
      }
    }
  }
  return { hit: false, rail: null, resolvedPath: lastRel, ancestorDir: false };
}

/**
 * Identity-level active ticket resolver matching the CONFLICT_ADAPTERS contract
 * in packages/tickets/test/pointer.test.mjs (fail-closed on pointer corruption
 * or ADLC_TICKET conflict, returning `{ id, conflict, code, message, ticketHash }`).
 */
export function resolveActiveTicketId(root, env = process.env) {
  const resolved = resolveCanonicalActiveTicketId({ root: root ?? '.', env });
  if (!resolved.ok) {
    return { id: null, conflict: true, code: resolved.code, message: resolved.message };
  }
  return {
    id: resolved.value?.id ?? null,
    conflict: false,
    code: null,
    message: null,
    ticketHash: resolved.value?.ticketHash ?? null,
  };
}

export function readActiveTicketRails(root, { storeOverride = null, env = process.env } = {}) {
  const cleanEnv = env.ADLC_TICKET ? { ...env } : env;
  const { ok, tickets, activeTicket, rails, boundTicket, error } = readActiveRailIndex(root, {
    storeOverride,
    env: cleanEnv,
    writeCache: false,
  });
  return { ok, tickets, activeTicket, rails, boundTicket, error };
}

export function extractFilePathsFromInput(toolInput) {
  if (!toolInput || typeof toolInput !== 'object') return [];
  const out = [];
  for (const k of EXTENDED_FILE_PATH_KEYS) {
    if (typeof toolInput[k] === 'string' && toolInput[k].trim()) {
      out.push(decodeFileUriOrPath(toolInput[k]));
    }
  }
  for (const uriKey of ['uri', 'URI']) {
    const raw = toolInput[uriKey];
    if (typeof raw === 'string' && raw.trim()) {
      const trimmed = raw.trim();
      if (/^file:\/\//i.test(trimmed) || !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
        out.push(decodeFileUriOrPath(trimmed));
      }
    }
  }
  if (Array.isArray(toolInput.files)) {
    for (const f of toolInput.files) {
      if (typeof f === 'string' && f.trim()) out.push(decodeFileUriOrPath(f));
      else if (f && typeof f === 'object' && typeof f.path === 'string' && f.path.trim()) {
        out.push(decodeFileUriOrPath(f.path));
      }
    }
  }
  return out;
}

const UI_DISQUALIFYING_KEY_RE = /^(command|commandline|command_line|cmd|exec|shell|terminal|script|code|eval|program|patch|diff|edits|changes|operations)$/i;

function hasDisqualifyingUiField(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return false;
  if (Array.isArray(obj)) return obj.some((el) => hasDisqualifyingUiField(el, depth + 1));
  for (const [k, v] of Object.entries(obj)) {
    if (UI_DISQUALIFYING_KEY_RE.test(k) && ((typeof v === 'string' && v.trim().length > 0) || (Array.isArray(v) && v.length > 0))) {
      return true;
    }
    if (v && typeof v === 'object' && hasDisqualifyingUiField(v, depth + 1)) return true;
  }
  return false;
}

function checkTargetPathAcrossWorktrees(p, { checkRoot, effectiveRails, linkedActiveRoots, checkAncestorDir, baseDir }) {
  const decoded = decodeFileUriOrPath(p);
  const wtHit = checkLinkedWorktreeTarget(decoded, {
    baseDir,
    currentRoot: checkRoot,
    checkAncestorDir,
    linkedActiveRoots,
    railHitFn: railHit,
  });
  if (wtHit.hit) {
    return { ...wtHit, linkedWorktree: true };
  }

  if (effectiveRails.length > 0 && checkRoot) {
    return railHit(decoded, checkRoot, effectiveRails, { checkAncestorDir, baseDir });
  }
  return { hit: false, rail: null, resolvedPath: decoded, ancestorDir: false };
}

export function evaluatePreTool({
  toolName = '',
  toolInput = {},
  cwd = process.cwd(),
  outerRoot = null,
  rails = null,
  boundTicket = undefined,
  storeOverride = null,
  env = process.env,
} = {}) {
  const effectiveBase = typeof cwd === 'string' && cwd.trim() ? cwd : process.cwd();
  const root = enclosingAdlcRoot(effectiveBase, { outerRoot, storeOverride });
  const normalizedTool = String(toolName ?? '').trim().toLowerCase();

  if (hasConflictingToolWorkdirs(toolInput, effectiveBase)) {
    return denyVerdict('conflicting working directory arguments in tool input', root);
  }

  const linkedActiveRoots = Array.isArray(rails)
    ? []
    : findCrossWorktreeActiveRoots(root ?? effectiveBase, { env, storeOverride });

  let effectiveRails;
  let isBoundTicket;
  if (Array.isArray(rails)) {
    effectiveRails = rails.length > 0 ? mergeTrustRootRails(rails) : [];
    isBoundTicket = boundTicket ?? true;
  } else if (root) {
    const loaded = readActiveTicketRails(root, { storeOverride, env });
    if (!loaded.ok) {
      if (READ_ONLY_TOOL_NAMES.has(normalizedTool)) return allowVerdict(root);
      return denyVerdict(`ADLC trust-state error (failing closed): ${loaded.error}`, root);
    }
    effectiveRails = (loaded.rails.length > 0 || loaded.boundTicket)
      ? mergeTrustRootRails(loaded.rails)
      : [];
    isBoundTicket = boundTicket !== undefined ? boundTicket : loaded.boundTicket;
  } else {
    effectiveRails = [];
    isBoundTicket = boundTicket ?? false;
  }

  if ((effectiveRails.length === 0 && linkedActiveRoots.length === 0) || READ_ONLY_TOOL_NAMES.has(normalizedTool)) {
    return allowVerdict(root);
  }
  if (
    NON_FS_UI_TOOL_NAMES.has(normalizedTool) &&
    isBoundTicket === false &&
    extractFilePathsFromInput(toolInput).length === 0 &&
    !extractToolWorkdir(toolInput) &&
    !hasDisqualifyingUiField(toolInput)
  ) {
    return allowVerdict(root);
  }
  if (toolInput?.__unparseable === true) {
    return denyVerdict('unparseable tool payload while frozen rails are active — failing closed', root);
  }

  const checkRoot = root ?? effectiveBase;
  const toolWorkdir = extractToolWorkdir(toolInput);
  const pathBase = toolWorkdir
    ? (isAbsolute(toolWorkdir) ? toolWorkdir : resolve(effectiveBase, toolWorkdir))
    : effectiveBase;

  if (SHELL_TOOL_NAMES.has(normalizedTool)) {
    const cmd = String(toolInput?.command ?? toolInput?.CommandLine ?? toolInput?.cmd ?? '');
    const res = evaluateShellCommandPolicy(cmd, {
      checkRoot,
      rails: effectiveRails,
      baseDir: pathBase,
      linkedActiveRoots,
      railHitFn: railHit,
    });
    if (res.decision === 'deny') {
      return denyVerdict(res.reason, root, res.matchedRail, res.resolvedPath);
    }
    return allowVerdict(root);
  }

  if (PATCH_TOOL_NAMES.has(normalizedTool)) {
    const patchText = String(toolInput?.patch ?? toolInput?.input ?? toolInput?.diff ?? '');
    const patchPaths = new Set();
    collectPatchPaths(patchText, patchPaths);
    if (patchPaths.size === 0) {
      return denyVerdict('patch payload exposes no verifiable target paths while frozen rails are active', root);
    }
    for (const p of patchPaths) {
      const hit = checkTargetPathAcrossWorktrees(p, {
        checkRoot, effectiveRails, linkedActiveRoots, checkAncestorDir: false, baseDir: pathBase,
      });
      if (hit.hit) {
        if (hit.error) return denyVerdict(hit.error, root, null, hit.resolvedPath);
        const suffix = hit.linkedWorktree ? ' in linked worktree' : '';
        return denyVerdict(`patch targets frozen rail "${hit.rail}"${suffix} via "${hit.resolvedPath}"`, root, hit.rail, hit.resolvedPath);
      }
    }
    return allowVerdict(root);
  }

  if (FILE_MUTATION_TOOL_NAMES.has(normalizedTool)) {
    const paths = extractFilePathsFromInput(toolInput);
    if (paths.length === 0) {
      return denyVerdict(`${toolName} exposes no verifiable target path while frozen rails are active`, root);
    }
    const checkAncestorDir = DELETE_OR_MOVE_TOOL_NAMES.has(normalizedTool);
    for (const p of paths) {
      const hit = checkTargetPathAcrossWorktrees(p, {
        checkRoot, effectiveRails, linkedActiveRoots, checkAncestorDir, baseDir: pathBase,
      });
      if (hit.hit) {
        if (hit.error) return denyVerdict(hit.error, root, null, hit.resolvedPath);
        const kind = hit.worktreeAncestor
          ? 'ancestor directory of linked worktree with active frozen rails'
          : hit.ancestorDir
            ? 'ancestor directory of frozen rail'
            : 'frozen rail';
        const suffix = hit.linkedWorktree ? ' in linked worktree' : '';
        return denyVerdict(`${toolName} targets ${kind} "${hit.rail}"${suffix} via "${hit.resolvedPath}"`, root, hit.rail, hit.resolvedPath);
      }
    }
    return allowVerdict(root);
  }

  return denyVerdict(`unrecognized tool "${toolName || '<empty>'}" cannot be verified as read-only while frozen rails are active`, root);
}

export const evaluatePreToolUse = evaluatePreTool;
