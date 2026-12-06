// GENERATED-SHELL SOURCE.
// shell.mjs — shell-command classification for in-session rail gating.
//
// Canonical shell classifier consumed by @adlc/hook-engine and bundled into
// standalone plugin hooks via scripts/build-hooks.mjs. Errs toward classifying
// commands as mutating/opaque (fail closed) and only treats a command as
// read-only when every segment positively matches a known-safe prefix with no
// expansion, cwd change, write option, process substitution, or quote error.

import {
  extractRedirectTargets, NON_POSIX_WHITESPACE_RE, scanShellStructure,
  tokenizeCommandWordsDetailed, tokenizeShellWords, trimPosix,
} from './shell-lexer.mjs';
import {
  hasInterpreterArgMutation, INTERPRETER_VERBS, isBenignLocalAssignVar, isCwdEnvVar, isDangerousEnvVar,
  isSafeVersionOrHelpOnly, isTrustedVerbPath, segmentHasOpaqueInterpreterFlag, SHELL_BIN_VERBS, unwrapCommandPrefix,
} from './shell-prefix.mjs';
import { analyzeSedSegment } from './shell-sed.mjs';
import {
  GIT_READONLY_SUBCOMMANDS, gitHasCwdFlag, gitHasDangerousGlobalFlag, gitSubcommand, isOpaqueTestArgs,
  isReadOnlyAdlcHollowTest, isReadOnlyAdlcPreflight, isReadOnlyAdlcRailsGuard, isReadOnlyGitBranch,
  isReadOnlyGitSegment, isReadOnlyNodeCheck, isReadOnlyNodeTest, isReadOnlyNpmTest, printfHasVarAssign,
  SAFE_STDOUT_VERBS,
} from './shell-commands.mjs';
import {
  analyzeAwkSegment, analyzeCurlArgs, analyzeFileArgs, analyzeSortArgs, analyzeUniqArgs, analyzeWgetArgs,
  analyzeXxdArgs,
} from './shell-filters.mjs';
import {
  analyzeNpmArgs, COPY_MOVE_VERBS, extractVerbTargetPaths, FIND_CWD_FLAGS, FIND_MUTATING_FLAGS,
  hasObfuscatedOption, isOpaqueChmodChownArgs, isOpaqueCopyMoveArgs, isOpaqueFindArgs,
  singleLiteralInterpreterWriteTarget,
} from './shell-targets.mjs';
import {
  collectPatchPaths, collectTokenAndQuotedPaths, createBoundedPathSink, keyValuePath, looksBarePathLike, looksPathLike,
} from './shell-paths.mjs';

export { collectPatchPaths, keyValuePath, looksBarePathLike, looksPathLike };

export function shellTokens(text) {
  return tokenizeShellWords(scanShellStructure(text).stripped, { keepEmpty: false });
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
  'rmdir', 'unlink', 'sudoedit',
]);
const GIT_MUTATING_SUBCOMMANDS = new Set([
  'apply', 'am', 'checkout', 'checkout-index', 'restore', 'reset', 'clean',
  'merge', 'rebase', 'cherry-pick', 'stash', 'commit', 'rm', 'mv',
  'switch', 'pull', 'archive', 'bundle', 'config', 'worktree', 'submodule',
]);
const SIMPLE_READ_ONLY_VERBS = new Set(['pwd', 'ls', 'rg', 'grep', 'cat', 'head', 'tail', 'wc', 'nl']);
const AWK_VERBS = new Set(['awk', 'gawk', 'mawk', 'nawk']);
const KNOWN_TRANSPARENT_VERBS = new Set([
  'sed', 'curl', 'wget', 'sort', 'uniq', 'xxd', 'file', 'find', 'cd', 'pushd', 'popd', '',
]);
const WRITE_OPTION_WORD_RE = /^--(?:output|output-file|test-reporter-destination|reporter-destination|out-file|save|write|in-place|pre|pre-glob|hostname-bin)(?:=(.+)|$)/;

function unwrapDetailed(seg, carry = null) {
  const detailed = tokenizeCommandWordsDetailed(seg, { keepEmpty: true });
  const words = detailed.map((d) => d.word);
  const state = {
    checkedTail: false, checkedCaseArm: false,
    inDoubleBracket: carry?.inDoubleBracket ?? false,
    arithDepth: carry?.arithDepth ?? 0,
    caseDepth: carry?.caseDepth ?? 0,
    caseArmDepth: carry?.caseArmDepth ?? 0,
  };
  return { words, detailed, unwrap: unwrapCommandPrefix(words, detailed, state) };
}

function segmentEntries(scan) {
  const segs = scan.segments ?? [scan.stripped];
  const out = [];
  const seen = segs.length > 8 ? new Map() : null;
  let carry = { inDoubleBracket: false, arithDepth: 0, caseDepth: 0, caseArmDepth: 0 };
  for (const rawSeg of segs) {
    const seg = trimPosix(rawSeg);
    if (!seg) continue;
    const key = `${carry.inDoubleBracket ? 1 : 0}:${carry.arithDepth}:${carry.caseDepth}:${carry.caseArmDepth}:${seg}`;
    if (seen?.has(key)) {
      const prev = seen.get(key);
      if (prev) {
        const u = prev.unwrap;
        carry = { inDoubleBracket: u.unclosedBracket, arithDepth: u.arithDepth, caseDepth: u.caseDepth, caseArmDepth: u.caseArmDepth };
        if (out.length === 1) out.push(prev);
      }
      continue;
    }
    const parsed = unwrapDetailed(seg, carry);
    const u = parsed.unwrap;
    carry = { inDoubleBracket: u.unclosedBracket, arithDepth: u.arithDepth, caseDepth: u.caseDepth, caseArmDepth: u.caseArmDepth };
    const entry = parsed.words.length > 0 ? { seg, ...parsed } : null;
    if (seen) seen.set(key, entry);
    if (entry) out.push(entry);
  }
  return out;
}

function hasFlagOrPrefix(args, flag) {
  return args.some((a) => a === flag || a.startsWith(`${flag}=`));
}

function segmentHasMutation(u) {
  if (u.mutating || MUTATING_VERBS.has(u.verb)) return true;
  if (u.verb === 'printf' && printfHasVarAssign(u.args)) return true;
  if (u.verb === 'sed' && analyzeSedSegment(u.args).mutating) return true;
  if (u.verb === 'perl' && (u.args.some((a) => /^-[a-zA-Z]*i/.test(a)) || hasFlagOrPrefix(u.args, '--in-place'))) return true;
  if (AWK_VERBS.has(u.verb) && analyzeAwkSegment(u.args).mutating) return true;
  if (u.verb === 'curl' && analyzeCurlArgs(u.args).mutating) return true;
  if (u.verb === 'wget' && analyzeWgetArgs(u.args).mutating) return true;
  if (u.verb === 'sort' && analyzeSortArgs(u.args).mutating) return true;
  if (u.verb === 'uniq' && analyzeUniqArgs(u.args).mutating) return true;
  if (u.verb === 'xxd' && analyzeXxdArgs(u.args).mutating) return true;
  if (u.verb === 'file' && analyzeFileArgs(u.args).mutating) return true;
  if (u.verb === 'find' && u.args.some((a) => FIND_MUTATING_FLAGS.has(a))) return true;
  if (u.verb === 'git' && GIT_MUTATING_SUBCOMMANDS.has(gitSubcommand(u.args))) return true;
  if (u.verb === 'npm' && analyzeNpmArgs(u.args).mutating) return true;
  return false;
}

function isReadOnlySegment(segment, parsed = null) {
  if (NON_POSIX_WHITESPACE_RE.test(segment) || segment.includes('\0')) return false;
  if (/(?:^|[;&|() \t])(?:GIT_EXTERNAL_DIFF|NODE_OPTIONS|BASH_ENV|ENV)=/.test(segment)) return false;
  const { words, detailed, unwrap: u } = parsed ?? unwrapDetailed(segment);
  if (words.length === 0 || u.opaque || u.verbObfuscated || !isTrustedVerbPath(u.rawVerb)) return false;
  if (u.envAssignments.some((name) => isDangerousEnvVar(name) || isCwdEnvVar(name))) return false;
  if (words[0] === 'git' && (gitHasDangerousGlobalFlag(u.args) || words.some((w) => w === '--ext-diff' || w === '--textconv'))) return false;
  if (words[0] === 'adlc' && hasFlagOrPrefix(words, '--record')) return false;
  if (u.verb === 'rg' && (hasFlagOrPrefix(u.args, '--pre') || hasFlagOrPrefix(u.args, '--pre-glob') || hasFlagOrPrefix(u.args, '--hostname-bin'))) return false;
  if (
    isReadOnlyGitBranch(segment) ||
    isReadOnlyNodeTest(segment) ||
    isReadOnlyNodeCheck(segment) ||
    isReadOnlyNpmTest(segment) ||
    isReadOnlyAdlcHollowTest(segment) ||
    isReadOnlyAdlcPreflight(segment) ||
    isReadOnlyAdlcRailsGuard(segment)
  ) {
    return true;
  }
  if (detailed[0]?.obfuscated) return false;
  if (SIMPLE_READ_ONLY_VERBS.has(words[0])) return true;
  if (words[0] === 'git' && !detailed[1]?.obfuscated && GIT_READONLY_SUBCOMMANDS.has(words[1])) return true;
  if (words[0] === 'sed' && words[1] === '-n' && !detailed[1]?.obfuscated) return true;
  if (words[0] === 'adlc' && !detailed[1]?.obfuscated) {
    if (words[1] === 'flail-detector') return true;
    if (words[1] === 'run' && !detailed[2]?.obfuscated && (words[2] === 'p3' || words[2] === 'p4')) return true;
  }
  return false;
}

function hasMutationFromScan(scan, entries) {
  if (scan.hasFileRedirect) return true;
  for (const { unwrap: u } of entries) {
    if (segmentHasMutation(u) || hasInterpreterArgMutation(u)) return true;
  }
  return false;
}

export function shellHasMutation(text) {
  const scan = scanShellStructure(text);
  return hasMutationFromScan(scan, segmentEntries(scan));
}

function hasOpaqueMutationFromScan(scan, entries) {
  const cmd = scan.stripped;
  if (scan.hasProcessSubstitution || scan.unterminated || scan.hasOpaqueSyntax || scan.hasNonPosixWhitespace) return true;
  const hasSingleLiteralWrite = singleLiteralInterpreterWriteTarget(cmd) !== null;
  if (/(?:^|[;&|()\n][ \t]*)(?:eval|exec|source|\.)[ \t]+\S+/.test(cmd)) return true;

  const isCompoundOrRedirected = scan.hasFileRedirect || entries.length > 1;
  for (const entry of entries) {
    const { seg, words, unwrap: u } = entry;
    if (u.opaque || u.verbObfuscated) return true;
    const allowLocalExpanding = u.verb === '' && !u.usedEnvWrapper && scan.hasExpansion;
    if (u.envAssignments.some((name) => isDangerousEnvVar(name) && !(allowLocalExpanding && isBenignLocalAssignVar(name)))) return true;
    if (segmentHasOpaqueInterpreterFlag(words, hasSingleLiteralWrite)) return true;
    const isMut = segmentHasMutation(u) || hasInterpreterArgMutation(u);
    if (isMut && (scan.hadLineContinuation || hasObfuscatedOption(u))) return true;
    if (u.rawVerb && !isTrustedVerbPath(u.rawVerb) && (isCompoundOrRedirected || isMut)) return true;
    if (u.verb === 'git' && (gitHasDangerousGlobalFlag(u.args) || GIT_MUTATING_SUBCOMMANDS.has(gitSubcommand(u.args)))) return true;
    if (u.verb === 'patch' || u.verb === 'tar' || u.verb === 'unzip' || u.verb === 'xargs' || u.verb === 'mktemp' || u.verb === '[[') return true;
    if ((u.verb === 'test' || u.verb === '[') && isOpaqueTestArgs(u.args)) return true;
    if (u.verb === 'printf' && printfHasVarAssign(u.args)) return true;
    if (u.verb === 'ln' && isCompoundOrRedirected) return true;
    if (COPY_MOVE_VERBS.has(u.verb) && isOpaqueCopyMoveArgs(u.verb, u.args)) return true;
    if ((u.verb === 'chmod' || u.verb === 'chown') && isOpaqueChmodChownArgs(u.args)) return true;
    if (u.verb === 'sed' && analyzeSedSegment(u.args).opaque) return true;
    if (u.verb === 'curl' && analyzeCurlArgs(u.args).opaque) return true;
    if (u.verb === 'wget' && analyzeWgetArgs(u.args).opaque) return true;
    if (u.verb === 'sort' && analyzeSortArgs(u.args).opaque) return true;
    if (u.verb === 'uniq' && analyzeUniqArgs(u.args).opaque) return true;
    if (u.verb === 'xxd' && analyzeXxdArgs(u.args).opaque) return true;
    if (u.verb === 'file' && analyzeFileArgs(u.args).opaque) return true;
    if (u.verb === 'find' && isOpaqueFindArgs(u.args, seg)) return true;
    if (AWK_VERBS.has(u.verb) && analyzeAwkSegment(u.args).opaque) return true;
    if (u.verb === 'rg' && (hasFlagOrPrefix(u.args, '--pre') || hasFlagOrPrefix(u.args, '--pre-glob') || hasFlagOrPrefix(u.args, '--hostname-bin'))) return true;
    if (u.verb === 'adlc' && u.args[0] === 'hollow-test' && !isReadOnlyAdlcHollowTest(seg)) return true;
    if (u.verb === 'adlc' && u.args[0] === 'preflight' && !isReadOnlyAdlcPreflight(seg)) return true;
    if (u.verb === 'adlc' && u.args[0] === 'rails-guard' && !isReadOnlyAdlcRailsGuard(seg)) return true;
    if (u.verb === 'npm') {
      if (analyzeNpmArgs(u.args, isCompoundOrRedirected).opaque) return true;
      if (isMut && !isCompoundOrRedirected) continue;
    }
    const vOpts = { hasInputRedirect: scan.hasInputRedirect, hasPipe: scan.hasPipe, hasEnvAssignments: u.envAssignments.length > 0, hasObfuscatedArgs: u.argObfuscated.some(Boolean) };
    if (SHELL_BIN_VERBS.has(u.verb) && !isSafeVersionOrHelpOnly(u.verb, u.args, vOpts)) return true;
    if ((u.verb === 'eval' || u.verb === 'exec' || u.verb === 'source' || u.verb === '.') && u.args.length > 0) return true;
    if (u.verb === 'node') {
      if (isReadOnlyNodeTest(seg) && !(isCompoundOrRedirected && hasFlagOrPrefix(u.args, '--test-reporter-destination'))) continue;
      if (isReadOnlyNodeCheck(seg) || isSafeVersionOrHelpOnly(u.verb, u.args, vOpts)) continue;
      if (hasSingleLiteralWrite && entries.length === 1) continue;
      return true;
    }
    if (INTERPRETER_VERBS.has(u.verb)) {
      if (isSafeVersionOrHelpOnly(u.verb, u.args, vOpts)) continue;
      if (hasSingleLiteralWrite && entries.length === 1 && (u.verb === 'python' || u.verb === 'python3' || u.verb === 'ruby')) continue;
      return true;
    }
    if (isCompoundOrRedirected || isMut) {
      const knownTransparent =
        (u.verb === 'git' ? isReadOnlyGitSegment(seg, u) : isReadOnlySegment(seg, entry)) ||
        SAFE_STDOUT_VERBS.has(u.verb) || MUTATING_VERBS.has(u.verb) ||
        KNOWN_TRANSPARENT_VERBS.has(u.verb) || AWK_VERBS.has(u.verb);
      if (!knownTransparent) return true;
    }
  }
  return false;
}

export function shellHasOpaqueMutation(text) {
  const scan = scanShellStructure(text);
  return hasOpaqueMutationFromScan(scan, segmentEntries(scan));
}

function hasWriteOptionFromScan(scan) {
  const s = scan.stripped;
  if (!s.includes('-')) return false;
  if (/(?:^|[\s"'])--(?:output|output-file|test-reporter-destination|reporter-destination|out-file|save|write|in-place|pre|pre-glob|hostname-bin)['"]?(?:=|\s+)\S+/.test(s)) {
    return true;
  }
  const words = tokenizeShellWords(s, { keepEmpty: false });
  for (let i = 0; i < words.length; i += 1) {
    const m = WRITE_OPTION_WORD_RE.exec(words[i]);
    if (!m) continue;
    if ((m[1] !== undefined && m[1].length > 0) || (m[1] === undefined && words[i + 1]?.length > 0)) return true;
  }
  return false;
}

export function shellHasWriteOption(text) {
  return hasWriteOptionFromScan(scanShellStructure(text));
}

function changesCwdFromScan(scan, entries) {
  const s = scan.stripped;
  if (/(^|[ \t\n;&|()])(?:cd|pushd|popd)\b/.test(s)) return true;
  for (const { unwrap: u } of entries) {
    if (u.changesCwd || u.verb === 'cd' || u.verb === 'pushd' || u.verb === 'popd') return true;
    if (u.envAssignments.some(isCwdEnvVar)) return true;
    if (u.verb === 'find' && u.args.some((a) => FIND_CWD_FLAGS.has(a))) return true;
    if (u.verb === 'git' && gitHasCwdFlag(u.args)) return true;
  }
  return false;
}

export function shellChangesCwd(text) {
  const scan = scanShellStructure(text);
  return changesCwdFromScan(scan, segmentEntries(scan));
}

function isPositivelyReadOnlyFromScan(normalized, scan, entries, prechecked = null) {
  if (normalized === '') return true;
  if (scan.unterminated || scan.segments === null || scan.hasProcessSubstitution || scan.hasExpansion || scan.hasFileRedirect || scan.hasOpaqueSyntax || scan.hasNonPosixWhitespace) {
    return false;
  }
  const mutating = prechecked ? prechecked.mutating : hasMutationFromScan(scan, entries);
  const opaque = prechecked ? prechecked.opaque : hasOpaqueMutationFromScan(scan, entries);
  const changesCwd = prechecked ? prechecked.changesCwd : changesCwdFromScan(scan, entries);
  if (mutating || opaque || changesCwd) return false;
  return entries.every((entry) => isReadOnlySegment(entry.seg, entry));
}

export function shellIsPositivelyReadOnly(text) {
  const normalized = trimPosix(text);
  if (normalized === '') return true;
  const scan = scanShellStructure(normalized);
  return isPositivelyReadOnlyFromScan(normalized, scan, segmentEntries(scan));
}

export function shellHasExpansion(text) {
  return scanShellStructure(text).hasExpansion;
}

function extractGitCwdTargets(args, out) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (!tok || tok === '--') break;
    if (tok === '-C' || tok === '--work-tree' || tok === '--git-dir') {
      if (args[i + 1]) out.add(args[i + 1]);
      i += 1; continue;
    }
    if (tok === '-c' || tok === '--namespace' || tok === '--super-prefix' || tok === '--config-env') { i += 1; continue; }
    if (tok.startsWith('-C') && tok.length > 2) { out.add(tok.slice(2)); continue; }
    if (tok.startsWith('--work-tree=') && tok.length > 12) { out.add(tok.slice(12)); continue; }
    if (tok.startsWith('--git-dir=') && tok.length > 10) { out.add(tok.slice(10)); continue; }
    if (!tok.startsWith('-')) break;
  }
}

function collectShellPathsFromScan(scan, entries, out, rawLen) {
  const s = scan.stripped;
  const sink = createBoundedPathSink(out, rawLen * 2 + 256);
  const interpTarget = singleLiteralInterpreterWriteTarget(s);
  if (interpTarget) sink.add(interpTarget);
  for (const target of extractRedirectTargets(s, { alreadyStripped: true })) sink.add(target);
  for (const { unwrap: u } of entries) {
    if (u.wrapperWriteTargets?.length) { for (const target of u.wrapperWriteTargets) sink.add(target); }
    if (u.wrapperCwdTargets?.length) { for (const target of u.wrapperCwdTargets) sink.add(target); }
    if (u.verb === 'git') extractGitCwdTargets(u.args, sink);
    if (u.verb === 'cd' || u.verb === 'pushd') {
      let afterDd = false;
      for (const arg of u.args) {
        if (!arg || arg === '(' || arg === ')') continue;
        if (!afterDd && arg === '--') { afterDd = true; continue; }
        if (!afterDd && /^-[LPe@]+$/.test(arg)) continue;
        if (!afterDd && arg.startsWith('-')) { if (arg === '-') break; continue; }
        sink.add(arg);
        break;
      }
    }
    if (u.verb === 'sed') {
      const sedInfo = analyzeSedSegment(u.args);
      for (const target of sedInfo.writeTargets) { if (target) sink.add(target); }
      if (sedInfo.inPlace) { for (const file of sedInfo.files) { if (file) sink.add(file); } }
    }
    if (AWK_VERBS.has(u.verb)) {
      const awkInfo = analyzeAwkSegment(u.args);
      if (awkInfo.inPlace) { for (const file of awkInfo.files) { if (file) sink.add(file); } }
    }
    extractVerbTargetPaths(u, sink, MUTATING_VERBS);
  }
  collectTokenAndQuotedPaths(s, sink, { maxBytes: sink.remaining });
}

export function collectShellPaths(text, out) {
  const command = String(text ?? '');
  const scan = scanShellStructure(command);
  collectShellPathsFromScan(scan, segmentEntries(scan), out, command.length);
}

export function classifyShellCommand(text) {
  const command = String(text ?? '');
  const normalized = trimPosix(command);
  const scan = scanShellStructure(command);
  const entries = segmentEntries(scan);
  const mutating = hasMutationFromScan(scan, entries);
  const opaque = hasOpaqueMutationFromScan(scan, entries);
  const changesCwd = changesCwdFromScan(scan, entries);
  const expands = scan.hasExpansion;
  const writeOption = hasWriteOptionFromScan(scan);
  const readOnly =
    !mutating && !opaque && !expands && !changesCwd && !writeOption &&
    !scan.hasProcessSubstitution && !scan.unterminated && !scan.hasOpaqueSyntax && !scan.hasNonPosixWhitespace &&
    isPositivelyReadOnlyFromScan(normalized, scan, entries, { mutating, opaque, changesCwd });
  const paths = new Set();
  if (!readOnly) collectShellPathsFromScan(scan, entries, paths, command.length);
  return { readOnly, mutating, opaque, changesCwd, expands, writeOption, paths: [...paths] };
}
