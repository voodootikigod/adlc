// GENERATED-SHELL SOURCE.
// shell.mjs — shell-command classification for in-session rail gating.
//
// Canonical shell classifier consumed by @adlc/hook-engine and bundled into
// standalone plugin hooks via scripts/build-hooks.mjs. Errs toward classifying
// commands as mutating/opaque (fail closed) and only treats a command as
// read-only when every segment positively matches a known-safe prefix with no
// expansion, cwd change, write option, process substitution, or quote error.

import { extractRedirectTargets, scanShellStructure, tokenizeShellWords } from './shell-lexer.mjs';
import { analyzeSedSegment, unwrapCommandPrefix } from './shell-sed.mjs';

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
  'apply', 'am', 'checkout', 'restore', 'reset', 'clean', 'merge', 'rebase',
  'cherry-pick', 'stash', 'commit',
]);
const GIT_VALUE_GLOBAL_FLAGS = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix',
  '--config-env', '--exec-path',
]);
const FIND_MUTATING_FLAGS = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir']);
const SHELL_BIN_VERBS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh']);
const DANGEROUS_ENV_VARS = new Set([
  'GIT_EXTERNAL_DIFF', 'NODE_OPTIONS', 'BASH_ENV', 'ENV',
  'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES',
]);
const MUTATING_BRANCH_FLAGS = new Set([
  '-d', '-D', '--delete', '-m', '-M', '--move', '-c', '-C', '--copy',
  '-f', '--force', '-u', '--set-upstream-to', '--unset-upstream', '--edit-description',
]);
const READONLY_BRANCH_FLAGS = new Set([
  '-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose',
  '--show-current', '--color', '--no-color',
]);
const LISTING_BRANCH_FLAGS = new Set([
  '-l', '--list', '--contains', '--no-contains', '--merged', '--no-merged',
]);
const NODE_TEST_SAFE_BOOL_FLAGS = new Set([
  '--test', '--test-only', '--test-force-exit', '--experimental-test-coverage',
  '--no-warnings', '--enable-source-maps',
]);
const NODE_TEST_SAFE_VALUE_FLAGS = new Set([
  '--test-name-pattern', '--test-skip-pattern', '--test-concurrency',
  '--test-timeout', '--test-shard',
]);
const SAFE_TEST_REPORTERS = new Set(['spec', 'tap', 'dot', 'junit', 'lcov']);
const SAFE_TEST_TARGET_RE = /(?:^|\/)(?:tests?|specs?|__tests__)(?:\/|$)|\.(?:test|spec)\.[^/]+$/i;
const READ_ONLY_PREFIX = /^(?:git\s+(?:status|diff|show|log|rev-parse|ls-files)\b|pwd\b|ls\b|rg\b|grep\b|cat\b|sed\s+-n\b|head\b|tail\b|wc\b|nl\b|node\s+--check\b|npm\s+(?:test|run\s+test)\b|adlc\s+(?:hollow-test|rails-guard|flail-detector|preflight|run\s+p[34])\b)/;
const WRITE_OPTION_WORD_RE = /^--(?:output|output-file|test-reporter-destination|reporter-destination|out-file|save|write|in-place|pre|pre-glob)(?:=(.+)|$)/;

function gitSubcommand(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === '--') return '';
    if (GIT_VALUE_GLOBAL_FLAGS.has(tok)) { i += 1; continue; }
    if (tok.startsWith('-')) continue;
    return tok;
  }
  return '';
}

function segmentUnwraps(text, scan) {
  const segs = scan.segments ?? [String(text ?? '')];
  const out = [];
  for (const seg of segs) {
    const words = tokenizeShellWords(seg, { keepEmpty: true });
    if (words.length > 0) out.push(unwrapCommandPrefix(words));
  }
  return out;
}

function hasFlagOrPrefix(args, flag) {
  return args.some((a) => a === flag || a.startsWith(`${flag}=`));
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
  for (const u of segmentUnwraps(s, scan)) {
    if (MUTATING_VERBS.has(u.verb)) return true;
    if (u.verb === 'sed' && analyzeSedSegment(u.args).mutating) return true;
    if (u.verb === 'perl' && (u.args.some((a) => /^-[a-zA-Z]*i/.test(a)) || hasFlagOrPrefix(u.args, '--in-place'))) return true;
    if ((u.verb === 'awk' || u.verb === 'gawk' || u.verb === 'mawk') && (u.args.some((a) => a.startsWith('-i')) || hasFlagOrPrefix(u.args, '--in-place'))) return true;
    if (u.verb === 'curl' && (u.args.some((a) => /^-[a-zA-Z]*[oO]/.test(a)) || hasFlagOrPrefix(u.args, '--output') || hasFlagOrPrefix(u.args, '--remote-name'))) return true;
    if (u.verb === 'wget' && (u.args.some((a) => a.startsWith('-O')) || hasFlagOrPrefix(u.args, '--output-document'))) return true;
    if (u.verb === 'find' && u.args.some((a) => FIND_MUTATING_FLAGS.has(a))) return true;
    if (u.verb === 'git' && GIT_MUTATING_SUBCOMMANDS.has(gitSubcommand(u.args))) return true;
    if (u.verb === 'npm' && u.args[0] === 'install') return true;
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
    /\b(?:sh|bash|dash|zsh|ksh)\b[^;&|]*\s-[a-zA-Z]*c(?:\s|$)/.test(cmd) ||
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
  for (const u of segmentUnwraps(cmd, scan)) {
    if (u.opaque) return true;
    if (u.verb === 'git' && GIT_MUTATING_SUBCOMMANDS.has(gitSubcommand(u.args))) return true;
    if (u.verb === 'patch' || u.verb === 'tar' || u.verb === 'unzip') return true;
    if (u.verb === 'sed' && analyzeSedSegment(u.args).opaque) return true;
    if (u.verb === 'rg' && (hasFlagOrPrefix(u.args, '--pre') || hasFlagOrPrefix(u.args, '--pre-glob'))) return true;
    if (SHELL_BIN_VERBS.has(u.verb) && u.args.some((a) => /^-[a-zA-Z]*c/.test(a))) return true;
    if ((u.verb === 'eval' || u.verb === 'exec' || u.verb === 'source' || u.verb === '.') && u.args.length > 0) return true;
    if (u.verb === 'node') {
      if (u.args.some((a) => /^-[a-zA-Z]*r/.test(a) || /^--(?:require|import|loader|experimental-loader|test-global-setup)(?:=|$)/.test(a))) return true;
      if (!hasSingleLiteralWrite && u.args.some((a) => /^-[a-zA-Z]*[ep]/.test(a) || /^--(?:eval|print)(?:=|$)/.test(a))) return true;
    }
    if (u.verb === 'perl' && (u.args.some((a) => /^-[a-zA-Z]*[ei]/.test(a)) || hasFlagOrPrefix(u.args, '--in-place'))) return true;
    if (u.verb === 'lua' && u.args.some((a) => /^-[a-zA-Z]*e/.test(a))) return true;
    if (u.verb === 'php' && u.args.some((a) => /^-[a-zA-Z]*r/.test(a))) return true;
    if (u.verb === 'deno' && u.args[0] === 'eval') return true;
    if (u.verb === 'bun' && u.args.some((a) => /^-[a-zA-Z]*e/.test(a))) return true;
    if (!hasSingleLiteralWrite && (u.verb === 'python' || u.verb === 'python3') && u.args.some((a) => /^-[a-zA-Z]*c/.test(a))) return true;
    if (!hasSingleLiteralWrite && u.verb === 'ruby' && u.args.some((a) => /^-[a-zA-Z]*e/.test(a))) return true;
  }
  return false;
}

function isReadOnlyGitBranch(segment) {
  if (!/^git\s+branch(?:\s|$)/.test(segment)) return false;
  const tokens = tokenizeShellWords(segment, { keepEmpty: true });
  if (tokens[0] !== 'git' || tokens[1] !== 'branch') return false;
  const args = tokens.slice(2);
  if (args.some((t) => MUTATING_BRANCH_FLAGS.has(t) || t.startsWith('--set-upstream-to='))) return false;
  const everyReadOnly = args.every((t) => READONLY_BRANCH_FLAGS.has(t) || READONLY_BRANCH_FLAGS.has(t.split('=')[0]));
  const hasListing = args.some((t) => LISTING_BRANCH_FLAGS.has(t) || LISTING_BRANCH_FLAGS.has(t.split('=')[0]));
  return everyReadOnly || hasListing;
}

function isReadOnlyNodeTest(segment) {
  if (!/^node\s+--test(?:\s|$)/.test(segment)) return false;
  const tokens = tokenizeShellWords(segment, { keepEmpty: true });
  if (tokens[0] !== 'node' || tokens[1] !== '--test') return false;
  const rest = tokens.slice(2);
  for (let i = 0; i < rest.length; i += 1) {
    const tok = rest[i];
    if (tok.startsWith('-')) {
      const eqIdx = tok.indexOf('=');
      const flag = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);
      if (NODE_TEST_SAFE_BOOL_FLAGS.has(flag)) {
        if (inlineVal !== null) return false;
        continue;
      }
      if (flag === '--test-reporter') {
        const val = inlineVal !== null ? inlineVal : rest[++i];
        if (!val || !SAFE_TEST_REPORTERS.has(val)) return false;
        continue;
      }
      // `--test-reporter-destination` is always flagged by `shellHasWriteOption`, so
      // `classifyShellCommand` returns `readOnly: false, writeOption: true` while callers
      // checking `shellIsPositivelyReadOnly && shellHasWriteOption` emit the output-option error.
      if (flag === '--test-reporter-destination') {
        const val = inlineVal !== null ? inlineVal : rest[++i];
        if (!val) return false;
        continue;
      }
      if (NODE_TEST_SAFE_VALUE_FLAGS.has(flag)) {
        const val = inlineVal !== null ? inlineVal : rest[++i];
        if (val === undefined || val === '') return false;
        continue;
      }
      return false;
    }
    const norm = tok.replace(/\\/g, '/');
    if (norm.split('/').includes('..') || !SAFE_TEST_TARGET_RE.test(norm)) return false;
  }
  return true;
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
    .every((segment) => {
      if (/(?:^|[;&|()\s])(?:GIT_EXTERNAL_DIFF|NODE_OPTIONS|BASH_ENV|ENV)=/.test(segment)) return false;
      const words = tokenizeShellWords(segment, { keepEmpty: true });
      const u = unwrapCommandPrefix(words);
      if (u.envAssignments.some((name) => DANGEROUS_ENV_VARS.has(name))) return false;
      if (words[0] === 'git' && words.some((w) => w === '--ext-diff' || w === '--textconv')) return false;
      if (words[0] === 'adlc' && hasFlagOrPrefix(words, '--record')) return false;
      if (words[0] === 'rg' && (hasFlagOrPrefix(words, '--pre') || hasFlagOrPrefix(words, '--pre-glob'))) return false;
      return isReadOnlyGitBranch(segment) || isReadOnlyNodeTest(segment) || READ_ONLY_PREFIX.test(segment);
    });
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
  for (const u of segmentUnwraps(s, scanShellStructure(s))) {
    if (u.changesCwd || u.verb === 'cd' || u.verb === 'pushd' || u.verb === 'popd') return true;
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
  for (const u of segmentUnwraps(s, scanShellStructure(s))) {
    if (u.verb === 'sed') {
      for (const target of analyzeSedSegment(u.args).writeTargets) {
        if (looksPathLike(target) || looksBarePathLike(target)) out.add(target);
      }
    }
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
