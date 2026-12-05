// GENERATED-SHELL SOURCE.
// shell.mjs — shell-command classification for in-session rail gating.
//
// Canonical shell classifier consumed by @adlc/hook-engine and bundled into
// standalone plugin hooks via scripts/build-hooks.mjs. Errs toward classifying
// commands as mutating/opaque (fail closed) and only treats a command as
// read-only when every segment positively matches a known-safe prefix with no
// expansion, cwd change, write option, process substitution, or quote error.

import { extractRedirectTargets, scanShellStructure, tokenizeCommandWords, tokenizeShellWords } from './shell-lexer.mjs';
import { isCwdEnvVar, isDangerousEnvVar, isTrustedVerbPath, unwrapCommandPrefix } from './shell-prefix.mjs';
import { analyzeSedSegment } from './shell-sed.mjs';
import {
  analyzeAwkSegment,
  gitHasCwdFlag,
  gitHasDangerousGlobalFlag,
  gitSubcommand,
  isReadOnlyGitBranch,
  isReadOnlyGitSegment,
  isReadOnlyNodeCheck,
  isReadOnlyNodeTest,
  isReadOnlyNpmTest,
  isVersionOrHelpOnly,
  SAFE_STDOUT_VERBS,
} from './shell-commands.mjs';
import {
  analyzeCurlArgs,
  analyzeSortArgs,
  analyzeUniqArgs,
  analyzeWgetArgs,
  analyzeXxdArgs,
} from './shell-filters.mjs';
import { extractVerbTargetPaths, isOpaqueRsyncArgs, isRecursiveCopyArgs } from './shell-targets.mjs';

export function collectPatchPaths(text, out) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    for (const prefix of ['*** Add File: ', '*** Update File: ', '*** Delete File: ', '*** Move to: ']) {
      if (line.startsWith(prefix)) {
        const path = line.slice(prefix.length).trim();
        if (path) out.add(path);
      }
    }
  }
}

export function shellTokens(text) {
  return tokenizeShellWords(text, { keepEmpty: false });
}

export function looksPathLike(value) {
  return (
    !value.startsWith('-') &&
    !value.includes('=') &&
    /^[A-Za-z0-9_./@+-]+$/.test(value) &&
    (/[/\\]/.test(value) || /\.[A-Za-z0-9]+$/.test(value))
  );
}

export function looksBarePathLike(value) {
  return !value.startsWith('-') && !value.includes('=') && /^[A-Za-z0-9_./@+-]+$/.test(value);
}

export function keyValuePath(value) {
  const match = value.match(/^(?:--?[A-Za-z0-9_-]+|[A-Za-z_][A-Za-z0-9_-]*)=(.+)$/);
  if (!match) return null;
  const path = match[1].replace(/^["']|["']$/g, '');
  return looksPathLike(path) ? path : null;
}

export function hasUnquotedFileRedirect(text) {
  return scanShellStructure(text).hasFileRedirect;
}

export function shellHasProcessSubstitution(text) {
  return scanShellStructure(text).hasProcessSubstitution;
}

const MUTATING_VERBS = new Set([
  'tee', 'touch', 'rm', 'mv', 'cp', 'install', 'dd', 'truncate', 'rsync',
  'chmod', 'chown', 'ln', 'mkdir', 'mktemp', 'shred', 'patch', 'tar', 'unzip',
  'rmdir', 'unlink',
]);
const GIT_MUTATING_SUBCOMMANDS = new Set([
  'apply', 'am', 'checkout', 'checkout-index', 'restore', 'reset', 'clean',
  'merge', 'rebase', 'cherry-pick', 'stash', 'commit', 'rm', 'mv',
  'switch', 'pull', 'archive', 'bundle', 'config', 'worktree', 'submodule',
]);
const FIND_MUTATING_FLAGS = new Set([
  '-delete', '-exec', '-execdir', '-ok', '-okdir',
  '-fls', '-fprint', '-fprint0', '-fprintf',
]);
const FIND_OPAQUE_FLAGS = new Set([
  '-exec', '-execdir', '-ok', '-okdir',
  '-fls', '-fprint', '-fprint0', '-fprintf',
]);
const FIND_CWD_FLAGS = new Set(['-execdir', '-okdir']);
const SHELL_BIN_VERBS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'fish']);
const INTERPRETER_VERBS = new Set(['python', 'python3', 'perl', 'ruby', 'php', 'lua', 'deno', 'bun']);
const AWK_VERBS = new Set(['awk', 'gawk', 'mawk', 'nawk']);
const NPM_INSTALL_OPAQUE_FLAGS = [
  '--script-shell', '--prefix', '-C', '--userconfig', '--globalconfig',
  '--shell', '--before', '--onload-script',
];
const READ_ONLY_PREFIX = /^(?:git\s+(?:status|diff|show|log|rev-parse|ls-files)\b|pwd\b|ls\b|rg\b|grep\b|cat\b|sed\s+-n\b|head\b|tail\b|wc\b|nl\b|adlc\s+(?:hollow-test|rails-guard|flail-detector|preflight|run\s+p[34])\b)/;
const WRITE_OPTION_WORD_RE = /^--(?:output|output-file|test-reporter-destination|reporter-destination|out-file|save|write|in-place|pre|pre-glob)(?:=(.+)|$)/;

function segmentEntries(text, scan) {
  const segs = scan.segments ?? [String(text ?? '')];
  const out = [];
  for (const rawSeg of segs) {
    const seg = rawSeg.trim();
    if (!seg) continue;
    const words = tokenizeCommandWords(seg, { keepEmpty: true });
    if (words.length > 0) out.push({ seg, unwrap: unwrapCommandPrefix(words) });
  }
  return out;
}

function hasFlagOrPrefix(args, flag) {
  return args.some((a) => a === flag || a.startsWith(`${flag}=`));
}

function segmentHasMutation(u) {
  if (MUTATING_VERBS.has(u.verb)) return true;
  if (u.verb === 'sed' && analyzeSedSegment(u.args).mutating) return true;
  if (u.verb === 'perl' && (u.args.some((a) => /^-[a-zA-Z]*i/.test(a)) || hasFlagOrPrefix(u.args, '--in-place'))) return true;
  if (AWK_VERBS.has(u.verb) && analyzeAwkSegment(u.args).mutating) return true;
  if (u.verb === 'curl' && analyzeCurlArgs(u.args).mutating) return true;
  if (u.verb === 'wget' && analyzeWgetArgs(u.args).mutating) return true;
  if (u.verb === 'sort' && analyzeSortArgs(u.args).mutating) return true;
  if (u.verb === 'uniq' && analyzeUniqArgs(u.args).mutating) return true;
  if (u.verb === 'xxd' && analyzeXxdArgs(u.args).mutating) return true;
  if (u.verb === 'find' && u.args.some((a) => FIND_MUTATING_FLAGS.has(a))) return true;
  if (u.verb === 'git' && GIT_MUTATING_SUBCOMMANDS.has(gitSubcommand(u.args))) return true;
  if (u.verb === 'npm' && u.args[0] === 'install') return true;
  return false;
}

function isReadOnlySegment(segment) {
  if (/(?:^|[;&|()\s])(?:GIT_EXTERNAL_DIFF|NODE_OPTIONS|BASH_ENV|ENV)=/.test(segment)) return false;
  const words = tokenizeCommandWords(segment, { keepEmpty: true });
  const u = unwrapCommandPrefix(words);
  if (!isTrustedVerbPath(u.rawVerb)) return false;
  if (u.envAssignments.some((name) => isDangerousEnvVar(name) || isCwdEnvVar(name))) return false;
  if (words[0] === 'git' && (gitHasDangerousGlobalFlag(u.args) || words.some((w) => w === '--ext-diff' || w === '--textconv'))) return false;
  if (words[0] === 'adlc' && hasFlagOrPrefix(words, '--record')) return false;
  if (words[0] === 'rg' && (hasFlagOrPrefix(words, '--pre') || hasFlagOrPrefix(words, '--pre-glob'))) return false;
  return (
    isReadOnlyGitBranch(segment) ||
    isReadOnlyNodeTest(segment) ||
    isReadOnlyNodeCheck(segment) ||
    isReadOnlyNpmTest(segment) ||
    READ_ONLY_PREFIX.test(segment)
  );
}

export function shellHasMutation(text) {
  const s = String(text ?? '');
  const scan = scanShellStructure(s);
  if (scan.hasFileRedirect) return true;
  if (
    /\b(?:node|python3?|ruby)\b[^;&|]*(?:writeFile|appendFile|rmSync|renameSync|copyFile|truncateSync|mkdirSync|write_text|write_bytes)/.test(s) ||
    /\bopen\s*\([^)]*,\s*['"][^'"]*[wax+][^'"]*['"]/.test(s) ||
    /\bFile\.(?:write|open)\b/.test(s)
  ) {
    return true;
  }
  for (const { unwrap: u } of segmentEntries(s, scan)) {
    if (segmentHasMutation(u)) return true;
  }
  return false;
}

const SINGLE_LITERAL_INTERPRETER_WRITES = [
  /^\s*node\s+(?:-[ep]|--eval|--print)\s+"require\('(?:node:)?fs'\)\.(?:writeFileSync|appendFileSync)\('([A-Za-z0-9_./-]+)',\s*'[^'"\\$`\r\n]*'\);?"\s*$/,
  /^\s*node\s+(?:-[ep]|--eval|--print)\s+'require\("(?:node:)?fs"\)\.(?:writeFileSync|appendFileSync)\("([A-Za-z0-9_./-]+)",\s*"[^'"\\$`\r\n]*"\);?'\s*$/,
  /^\s*python3?\s+-c\s+"open\('([A-Za-z0-9_./-]+)',\s*'[wa]'\)\.write\('[^'"\\$`\r\n]*'\)"\s*$/,
  /^\s*python3?\s+-c\s+'open\("([A-Za-z0-9_./-]+)",\s*"[wa]"\)\.write\("[^'"\\$`\r\n]*"\)'\s*$/,
  /^\s*ruby\s+-e\s+"File\.write\('([A-Za-z0-9_./-]+)',\s*'[^'"\\$`\r\n]*'\)"\s*$/,
  /^\s*ruby\s+-e\s+'File\.write\("([A-Za-z0-9_./-]+)",\s*"[^'"\\$`\r\n]*"\)'\s*$/,
];

function singleLiteralInterpreterWriteTarget(text) {
  for (const re of SINGLE_LITERAL_INTERPRETER_WRITES) {
    const m = re.exec(text);
    if (m) return m[1];
  }
  return null;
}

export function shellHasOpaqueMutation(text) {
  const cmd = String(text ?? '');
  const scan = scanShellStructure(cmd);
  if (scan.hasProcessSubstitution) return true;
  const hasSingleLiteralWrite = singleLiteralInterpreterWriteTarget(cmd) !== null;
  if (
    /\b(?:sh|bash|dash|zsh|ksh|fish)\b[^;&|]*\s-[a-zA-Z]*c(?:\s|$)/.test(cmd) ||
    /(?:^|[;&|()\n]\s*)(?:eval|exec|source|\.)\s+\S+/.test(cmd) ||
    /\bnode\b[^;&|]*\s(?:-r|--require|--import|--loader|--experimental-loader|--test-global-setup)(?:=|\s|$)/.test(cmd) ||
    (!hasSingleLiteralWrite && (
      /\bnode\b[^;&|]*\s(?:-[a-zA-Z]*[ep]|--eval|--print)(?:=|\s|$)/.test(cmd) ||
      /\bpython3?\b[^;&|]*\s-[a-zA-Z]*c(?:\s|$)/.test(cmd) ||
      /\bruby\b[^;&|]*\s-[a-zA-Z]*e(?:\s|$)/.test(cmd)
    ))
  ) {
    return true;
  }

  const entries = segmentEntries(cmd, scan);
  const isCompoundOrRedirected = scan.hasFileRedirect || entries.length > 1;
  for (const { seg, unwrap: u } of entries) {
    if (u.opaque) return true;
    if (u.envAssignments.some(isDangerousEnvVar)) return true;
    if (u.rawVerb && !isTrustedVerbPath(u.rawVerb) && (isCompoundOrRedirected || segmentHasMutation(u))) {
      return true;
    }
    if (u.verb === 'git' && (gitHasDangerousGlobalFlag(u.args) || GIT_MUTATING_SUBCOMMANDS.has(gitSubcommand(u.args)))) {
      return true;
    }
    if (u.verb === 'patch' || u.verb === 'tar' || u.verb === 'unzip' || u.verb === 'xargs') return true;
    if (u.verb === 'cp' && isRecursiveCopyArgs(u.args)) return true;
    if (u.verb === 'rsync' && isOpaqueRsyncArgs(u.args)) return true;
    if (u.verb === 'sed' && analyzeSedSegment(u.args).opaque) return true;
    if (u.verb === 'curl' && analyzeCurlArgs(u.args).opaque) return true;
    if (u.verb === 'wget' && analyzeWgetArgs(u.args).opaque) return true;
    if (u.verb === 'sort' && analyzeSortArgs(u.args).opaque) return true;
    if (u.verb === 'uniq' && analyzeUniqArgs(u.args).opaque) return true;
    if (u.verb === 'xxd' && analyzeXxdArgs(u.args).opaque) return true;
    if (u.verb === 'find' && (
      u.args.some((a) => FIND_OPAQUE_FLAGS.has(a)) ||
      (u.args.includes('-delete') && u.args.some((a) => a === '-L' || a === '-H'))
    )) {
      return true;
    }
    if (AWK_VERBS.has(u.verb) && analyzeAwkSegment(u.args).opaque) return true;
    if (u.verb === 'rg' && (hasFlagOrPrefix(u.args, '--pre') || hasFlagOrPrefix(u.args, '--pre-glob'))) return true;
    if (u.verb === 'npm' && u.args[0] === 'install' && NPM_INSTALL_OPAQUE_FLAGS.some((f) => hasFlagOrPrefix(u.args, f))) {
      return true;
    }
    if (SHELL_BIN_VERBS.has(u.verb) && !isVersionOrHelpOnly(u.args)) return true;
    if ((u.verb === 'eval' || u.verb === 'exec' || u.verb === 'source' || u.verb === '.') && u.args.length > 0) return true;
    if (u.verb === 'node') {
      if (isReadOnlyNodeTest(seg) || isReadOnlyNodeCheck(seg) || isVersionOrHelpOnly(u.args)) continue;
      if (hasSingleLiteralWrite && entries.length === 1) continue;
      return true;
    }
    if (INTERPRETER_VERBS.has(u.verb)) {
      if (isVersionOrHelpOnly(u.args)) continue;
      if (hasSingleLiteralWrite && entries.length === 1 && (u.verb === 'python' || u.verb === 'python3' || u.verb === 'ruby')) continue;
      return true;
    }
    if (isCompoundOrRedirected) {
      const knownTransparent =
        (u.verb === 'git' ? isReadOnlyGitSegment(seg, u) : isReadOnlySegment(seg)) ||
        SAFE_STDOUT_VERBS.has(u.verb) ||
        MUTATING_VERBS.has(u.verb) ||
        u.verb === 'sed' ||
        AWK_VERBS.has(u.verb) ||
        u.verb === 'curl' ||
        u.verb === 'wget' ||
        u.verb === 'sort' ||
        u.verb === 'uniq' ||
        u.verb === 'xxd' ||
        u.verb === 'find' ||
        u.verb === 'cd' ||
        u.verb === 'pushd' ||
        u.verb === 'popd' ||
        (u.verb === 'npm' && u.args[0] === 'install') ||
        u.verb === '';
      if (!knownTransparent) return true;
    }
  }
  return false;
}

export function shellIsPositivelyReadOnly(text) {
  const normalized = String(text ?? '').trim();
  if (normalized === '') return true;
  const scan = scanShellStructure(normalized);
  if (scan.unterminated || scan.segments === null || scan.hasProcessSubstitution || scan.hasExpansion || scan.hasFileRedirect) {
    return false;
  }
  if (shellHasMutation(normalized) || shellHasOpaqueMutation(normalized) || shellChangesCwd(normalized)) {
    return false;
  }
  return scan.segments
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .every((segment) => isReadOnlySegment(segment));
}

export function shellHasWriteOption(text) {
  const s = String(text ?? '');
  if (/(?:^|[\s"'])--(?:output|output-file|test-reporter-destination|reporter-destination|out-file|save|write|in-place|pre|pre-glob)['"]?(?:=|\s+)\S+/.test(s)) {
    return true;
  }
  const words = tokenizeShellWords(s, { keepEmpty: false });
  for (let i = 0; i < words.length; i += 1) {
    const m = WRITE_OPTION_WORD_RE.exec(words[i]);
    if (!m) continue;
    if ((m[1] !== undefined && m[1].length > 0) || (m[1] === undefined && words[i + 1]?.length > 0)) {
      return true;
    }
  }
  return false;
}

export function shellChangesCwd(text) {
  const s = String(text ?? '');
  if (/(^|[\s;&|()])(?:cd|pushd|popd)\b/.test(s)) return true;
  for (const { unwrap: u } of segmentEntries(s, scanShellStructure(s))) {
    if (u.changesCwd || u.verb === 'cd' || u.verb === 'pushd' || u.verb === 'popd') return true;
    if (u.envAssignments.some(isCwdEnvVar)) return true;
    if (u.verb === 'find' && u.args.some((a) => FIND_CWD_FLAGS.has(a))) return true;
    if (u.verb === 'git' && gitHasCwdFlag(u.args)) return true;
  }
  return false;
}

export function shellHasExpansion(text) {
  return scanShellStructure(text).hasExpansion;
}

export function collectShellPaths(text, out) {
  const s = String(text ?? '');
  const interpTarget = singleLiteralInterpreterWriteTarget(s);
  if (interpTarget) out.add(interpTarget);
  for (const target of extractRedirectTargets(s)) out.add(target);
  const scan = scanShellStructure(s);
  for (const { unwrap: u } of segmentEntries(s, scan)) {
    if (u.verb === 'sed') {
      const sedInfo = analyzeSedSegment(u.args);
      for (const target of sedInfo.writeTargets) {
        if (target) out.add(target);
      }
      if (sedInfo.inPlace) {
        for (const file of sedInfo.files) {
          if (file) out.add(file);
        }
      }
    }
    if (AWK_VERBS.has(u.verb)) {
      const awkInfo = analyzeAwkSegment(u.args);
      if (awkInfo.inPlace) {
        for (const file of awkInfo.files) {
          if (file) out.add(file);
        }
      }
    }
    extractVerbTargetPaths(u, out, MUTATING_VERBS);
  }
  const quotedPathPattern = /["'`]([^"'`\n]*[/\\][^"'`\n]*)["'`]/g;
  let quoted;
  while ((quoted = quotedPathPattern.exec(s)) !== null) {
    if (looksPathLike(quoted[1])) out.add(quoted[1]);
  }
  for (const token of shellTokens(s)) {
    const path = keyValuePath(token);
    if (path) out.add(path);
    else if (looksPathLike(token) || looksBarePathLike(token)) out.add(token);
  }
}

export function classifyShellCommand(text) {
  const command = String(text ?? '');
  const scan = scanShellStructure(command);
  const mutating = shellHasMutation(command);
  const opaque = shellHasOpaqueMutation(command);
  const changesCwd = shellChangesCwd(command);
  const expands = scan.hasExpansion;
  const writeOption = shellHasWriteOption(command);
  const readOnly =
    shellIsPositivelyReadOnly(command) &&
    !mutating &&
    !opaque &&
    !expands &&
    !changesCwd &&
    !writeOption &&
    !scan.hasProcessSubstitution &&
    !scan.unterminated;
  const paths = new Set();
  if (mutating) collectShellPaths(command, paths);
  return { readOnly, mutating, opaque, changesCwd, expands, writeOption, paths: [...paths] };
}
