// pretool.mjs — shared PreToolUse rail enforcement core.
// Consolidates enclosingAdlcRoot, symlink-resolved railHit (with ancestor-dir
// deletion protection), @adlc/core isRailMatch & shell policy, canonical
// in-session trust roots, and cross-worktree active ticket rail resolution
// across all 7 ADLC harnesses.

import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectPatchPaths,
  extractAllToolWorkdirs,
  extractToolWorkdir,
  findInnermostCheckoutRoot,
  hasConflictingToolWorkdirs,
  isAncestorDirOfRail,
  isPathInside,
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
  resolveKernelDir,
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
  'file_path', 'filePath', 'FilePath', 'path', 'Path', 'file', 'filename',
  'notebook_path', 'notebookPath', 'TargetFile', 'target_file',
  'targetFile', 'target', 'target_path', 'targetPath',
  'AbsolutePath', 'TargetContentPath', 'TargetDir', 'target_dir',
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
    if (isOutsideRoot(rel)) {
      if (checkAncestorDir && isPathInside(root, cand)) {
        const firstRail = rails.find((r) => typeof r === 'string' && r.trim());
        if (firstRail) return { hit: true, rail: firstRail, resolvedPath: rel, ancestorDir: true };
      }
      continue;
    }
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

const EXTENDED_FILE_PATH_KEY_SET = new Set(EXTENDED_FILE_PATH_KEYS.map((k) => k.toLowerCase()));
const FILE_LIST_KEY_SET = new Set(['files', 'paths', 'file_paths', 'filepaths']);
const URI_KEY_RE = /^(?:uri|file_?uri)$/i;
const UI_DISQUALIFYING_KEY_RE = /^(?:command|commandline|command_line|cmd|exec|shell|terminal|script|code|eval|program|patch|diff|edits|changes|operations|cwd|dir_?path|working_?dir(?:ectory)?|work_?dir|root|directory)$/i;

const isFilePathUri = (raw) => {
  const t = raw.trim();
  return t.length > 0 && (/^file:\/\//i.test(t) || !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(t));
};

export function extractFilePathsFromInput(toolInput, { maxDepth = 5 } = {}) {
  if (!toolInput || typeof toolInput !== 'object') return [];
  const out = new Set();
  const seen = new Set();
  const addStr = (s, uri = false) => {
    if (typeof s === 'string' && (uri ? isFilePathUri(s) : s.trim().length > 0)) {
      out.add(decodeFileUriOrPath(s.trim()));
    }
  };
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > maxDepth || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { for (const el of node) walk(el, depth + 1); return; }
    for (const [k, v] of Object.entries(node)) {
      const kl = k.toLowerCase();
      const isPath = EXTENDED_FILE_PATH_KEY_SET.has(kl);
      const isUri = !isPath && URI_KEY_RE.test(k);
      if (isPath || isUri) {
        if (typeof v === 'string') addStr(v, isUri);
        else if (Array.isArray(v)) {
          for (const el of v) { if (typeof el === 'string') addStr(el, isUri); else walk(el, depth + 1); }
        } else walk(v, depth + 1);
      } else if (FILE_LIST_KEY_SET.has(kl) && Array.isArray(v)) {
        for (const el of v) { if (typeof el === 'string') addStr(el); else walk(el, depth + 1); }
      } else if (typeof v === 'string' && v.includes('*** ')) {
        const patched = new Set();
        collectPatchPaths(v, patched);
        for (const p of patched) out.add(decodeFileUriOrPath(p));
      } else if (v && typeof v === 'object') walk(v, depth + 1);
    }
  };
  walk(toolInput, 0);
  return [...out];
}

function hasDisqualifyingUiField(obj, depth = 0, active = new Set()) {
  if (!obj || typeof obj !== 'object') return false;
  if (depth > 5 || active.has(obj)) return true;
  active.add(obj);
  try {
    if (Array.isArray(obj)) return obj.some((el) => hasDisqualifyingUiField(el, depth + 1, active));
    for (const [k, v] of Object.entries(obj)) {
      const nonEmpty = (typeof v === 'string' && v.trim().length > 0) ||
        (Array.isArray(v) && v.length > 0) ||
        (v && typeof v === 'object' && Object.keys(v).length > 0);
      if (nonEmpty && UI_DISQUALIFYING_KEY_RE.test(k)) return true;
      if (v && typeof v === 'object' && hasDisqualifyingUiField(v, depth + 1, active)) return true;
    }
    return false;
  } finally {
    active.delete(obj);
  }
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
  const effectiveBase = typeof cwd === 'string' && cwd.trim() ? resolveKernelDir(cwd) : process.cwd();
  const root = enclosingAdlcRoot(effectiveBase, { outerRoot, storeOverride });
  const normalizedTool = String(toolName ?? '').trim().toLowerCase();

  const allWorkdirs = extractAllToolWorkdirs(toolInput);
  if (hasConflictingToolWorkdirs(toolInput, effectiveBase) || new Set(allWorkdirs.map((w) => resolveKernelDir(w, effectiveBase))).size > 1) {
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
  const pathBase = toolWorkdir ? resolveKernelDir(toolWorkdir, effectiveBase) : effectiveBase;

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
