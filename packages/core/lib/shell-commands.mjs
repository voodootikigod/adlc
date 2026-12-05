// Command-specific analyzers and safe-flag allowlists for shell.mjs.
// Internal helper module: imported by shell.mjs and bundled automatically.

import { tokenizeCommandWords } from './shell-lexer.mjs';

const GIT_VALUE_GLOBAL_FLAGS = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix',
  '--config-env', '--exec-path',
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

const NODE_CHECK_SAFE_BOOL_FLAGS = new Set([
  '--check', '-c', '--no-warnings', '--experimental-strip-types',
]);
const NODE_CHECK_SAFE_INPUT_TYPES = new Set(['module', 'commonjs']);

const NPM_TEST_SAFE_BOOL_FLAGS = new Set([
  '--silent', '-s', '--if-present', '--workspaces', '-ws', '--no-audit', '--no-fund',
]);
const NPM_TEST_PASSTHROUGH_BOOL_FLAGS = new Set([
  '--test', '--test-only', '--test-force-exit', '--experimental-test-coverage',
  '--no-warnings', '--enable-source-maps', '--bail', '--silent', '--verbose',
  '--color', '--no-color', '--no-watch',
]);
const NPM_TEST_PASSTHROUGH_VALUE_FLAGS = new Set([
  '--test-name-pattern', '--test-skip-pattern', '--test-concurrency',
  '--test-timeout', '--test-shard', '--grep', '-g', '-t', '--testNamePattern',
]);
const GIT_READONLY_SUBCOMMANDS = new Set([
  'status', 'diff', 'show', 'log', 'rev-parse', 'ls-files',
]);

const AWK_DANGEROUS_PROGRAM_RE =
  /[>|@]|::|inplace|\b(?:system|getline|ARGV|ARGC|ENVIRON|SYMTAB|FUNCTAB|PROCINFO|close|fflush|BEGIN|END|BEGINFILE|ENDFILE)\b/i;

export const SAFE_STDOUT_VERBS = new Set([
  'echo', 'printf', 'cat', 'head', 'tail', 'wc', 'nl', 'ls', 'pwd',
  'rg', 'grep', 'egrep', 'fgrep', 'base64', 'tr', 'cut',
  'jq', 'rev', 'true', 'false', 'test', '[', 'date', 'uname', 'whoami', 'id',
  'basename', 'dirname', 'realpath', 'readlink', 'stat', 'file', 'diff',
  'cmp', 'comm', 'paste', 'fold', 'fmt', 'od', 'hexdump',
  'sha256sum', 'md5sum', 'shasum', 'cksum', 'seq', 'yes', 'sleep', 'which',
]);

export function gitSubcommand(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === '--') return '';
    if (GIT_VALUE_GLOBAL_FLAGS.has(tok)) { i += 1; continue; }
    if (tok.startsWith('-')) continue;
    return tok;
  }
  return '';
}

export function gitHasCwdFlag(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === '--') return false;
    if (tok === '-C' || tok.startsWith('-C') || tok === '--work-tree' || tok.startsWith('--work-tree=')) {
      return true;
    }
    if (GIT_VALUE_GLOBAL_FLAGS.has(tok)) { i += 1; continue; }
    if (!tok.startsWith('-')) return false;
  }
  return false;
}

export function gitHasDangerousGlobalFlag(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === '--') return false;
    if (!tok.startsWith('-')) return false;
    if (
      tok === '-c' || tok.startsWith('-c') ||
      tok === '-C' || tok.startsWith('-C') ||
      tok === '-p' || tok === '--paginate' ||
      tok === '--config-env' || tok.startsWith('--config-env=') ||
      tok === '--exec-path' || tok.startsWith('--exec-path=') ||
      tok === '--git-dir' || tok.startsWith('--git-dir=') ||
      tok === '--work-tree' || tok.startsWith('--work-tree=') ||
      tok === '--namespace' || tok.startsWith('--namespace=') ||
      tok === '--super-prefix' || tok.startsWith('--super-prefix=')
    ) {
      return true;
    }
    if (GIT_VALUE_GLOBAL_FLAGS.has(tok)) { i += 1; continue; }
  }
  return false;
}

export function isVersionOrHelpOnly(args) {
  const clean = args.filter((a) => a !== '(' && a !== ')');
  if (clean.length === 0) return false;
  return clean.every((a) => a === '-v' || a === '-V' || a === '--version' || a === '-h' || a === '--help');
}

export function isReadOnlyGitBranch(segment) {
  if (!/^git\s+branch(?:\s|$)/.test(segment)) return false;
  const tokens = tokenizeCommandWords(segment, { keepEmpty: true });
  if (tokens[0] !== 'git' || tokens[1] !== 'branch') return false;
  const args = tokens.slice(2);
  let hasListing = false;
  let hasPositional = false;
  let afterDoubleDash = false;

  for (const t of args) {
    if (!afterDoubleDash && t === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && t.startsWith('-')) {
      if (MUTATING_BRANCH_FLAGS.has(t) || t.startsWith('--set-upstream-to=')) return false;
      if (/^-[a-zA-Z]*[dDmMcCfu]/.test(t)) return false;
      const base = t.split('=')[0];
      if (LISTING_BRANCH_FLAGS.has(base)) { hasListing = true; continue; }
      if (READONLY_BRANCH_FLAGS.has(base)) continue;
      if (/^-[arvl]+$/.test(t)) {
        if (t.includes('l')) hasListing = true;
        continue;
      }
      return false;
    }
    hasPositional = true;
  }
  return hasPositional ? hasListing : true;
}

export function isReadOnlyGitSegment(segment, unwrap) {
  if (unwrap.verb !== 'git') return false;
  if (gitHasDangerousGlobalFlag(unwrap.args) || gitHasCwdFlag(unwrap.args)) return false;
  if (unwrap.args.some((w) => (
    w === '--ext-diff' ||
    w === '--textconv' ||
    w === '--output' ||
    w.startsWith('--output=')
  ))) {
    return false;
  }
  const sub = gitSubcommand(unwrap.args);
  if (sub === 'branch') return isReadOnlyGitBranch(segment);
  return GIT_READONLY_SUBCOMMANDS.has(sub);
}

export function isReadOnlyNodeTest(segment) {
  if (!/^node\s+--test(?:\s|$)/.test(segment)) return false;
  const tokens = tokenizeCommandWords(segment, { keepEmpty: true });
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

export function isReadOnlyNodeCheck(segment) {
  if (!/^node\s+/.test(segment)) return false;
  const tokens = tokenizeCommandWords(segment, { keepEmpty: true });
  if (tokens[0] !== 'node') return false;
  const rest = tokens.slice(1);
  let sawCheck = false;
  let afterDoubleDash = false;
  for (let i = 0; i < rest.length; i += 1) {
    const tok = rest[i];
    if (!afterDoubleDash && tok === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && tok.startsWith('-')) {
      if (NODE_CHECK_SAFE_BOOL_FLAGS.has(tok)) {
        if (tok === '--check' || tok === '-c') sawCheck = true;
        continue;
      }
      if (tok === '--input-type') {
        const val = rest[++i];
        if (!NODE_CHECK_SAFE_INPUT_TYPES.has(val)) return false;
        continue;
      }
      if (tok.startsWith('--input-type=')) {
        if (!NODE_CHECK_SAFE_INPUT_TYPES.has(tok.slice('--input-type='.length))) return false;
        continue;
      }
      return false;
    }
    const norm = tok.replace(/\\/g, '/');
    if (!norm || norm.split('/').includes('..')) return false;
  }
  return sawCheck;
}

export function isReadOnlyNpmTest(segment) {
  if (!/^npm\s+(?:test|run\s+test)(?:\s|$)/.test(segment)) return false;
  const tokens = tokenizeCommandWords(segment, { keepEmpty: true });
  if (tokens[0] !== 'npm') return false;
  let startIdx = -1;
  if (tokens[1] === 'test') startIdx = 2;
  else if (tokens[1] === 'run' && tokens[2] === 'test') startIdx = 3;
  if (startIdx === -1) return false;

  let afterDoubleDash = false;
  for (let i = startIdx; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!afterDoubleDash && tok === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash) {
      if (NPM_TEST_SAFE_BOOL_FLAGS.has(tok)) continue;
      if (tok === '--workspace' || tok === '-w') {
        const val = tokens[++i];
        if (!val || val.startsWith('-') || val.replace(/\\/g, '/').split('/').includes('..')) return false;
        continue;
      }
      if (tok.startsWith('--workspace=')) {
        const val = tok.slice('--workspace='.length);
        if (!val || val.startsWith('-') || val.replace(/\\/g, '/').split('/').includes('..')) return false;
        continue;
      }
      return false;
    }
    if (tok === '--watch=false') continue;
    if (tok.startsWith('-')) {
      const eqIdx = tok.indexOf('=');
      const flag = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);
      if (NPM_TEST_PASSTHROUGH_BOOL_FLAGS.has(flag)) {
        if (inlineVal !== null) return false;
        continue;
      }
      if (flag === '--test-reporter') {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!val || !SAFE_TEST_REPORTERS.has(val)) return false;
        continue;
      }
      if (NPM_TEST_PASSTHROUGH_VALUE_FLAGS.has(flag)) {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (val === undefined || val === '') return false;
        continue;
      }
      return false;
    }
    const norm = tok.replace(/\\/g, '/');
    if (!norm || norm.split('/').includes('..') || !SAFE_TEST_TARGET_RE.test(norm)) return false;
  }
  return true;
}

/**
 * Analyze an awk/gawk/mawk/nawk segment.
 * Marks in-place edits and side-effecting scripts as mutating/opaque while keeping
 * pure `-i inplace` transforms without redirection/exec/ARGV/extension tricks
 * path-transparent so literal target paths can be matched directly against rails.
 */
export function analyzeAwkSegment(args) {
  let inPlace = false;
  let mutating = false;
  let opaque = false;
  const positionals = [];

  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === '(' || tok === ')') continue;
    if (tok === '--') { positionals.push(...args.slice(i + 1)); break; }
    if (tok.startsWith('-') && tok.length > 1 && positionals.length > 0) opaque = true;
    if (tok === '-i') {
      const val = args[++i];
      if (val === 'inplace') { inPlace = true; mutating = true; }
      else { mutating = true; opaque = true; }
      continue;
    }
    if (tok === '-iinplace') { inPlace = true; mutating = true; continue; }
    if (tok.startsWith('-i') || tok === '--in-place' || tok.startsWith('--in-place=')) {
      mutating = true; opaque = true;
      continue;
    }
    if (tok === '-F' || tok === '--field-separator') { i += 1; continue; }
    if (tok.startsWith('-F') || tok.startsWith('--field-separator=')) continue;
    if (tok.startsWith('-')) {
      opaque = true;
      if (tok === '-f' || tok === '--file' || tok === '-E' || tok === '--exec' || tok === '-l' || tok === '--load' || tok === '-v' || tok === '--assign' || tok === '-e' || tok === '--source') {
        i += 1;
      }
      continue;
    }
    positionals.push(tok);
  }

  const program = positionals[0] ?? '';
  const files = positionals.slice(1);
  if (AWK_DANGEROUS_PROGRAM_RE.test(program) || args.some((a) => /inplace_suffix|inplace::/i.test(a))) {
    mutating = true;
    opaque = true;
  }
  if (files.some((f) => f.includes('='))) {
    opaque = true;
  }
  if (!inPlace) {
    opaque = true;
  }
  return { mutating, opaque, inPlace, files };
}

export function printfHasVarAssign(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') return false;
    if (!arg || arg === '(' || arg === ')') continue;
    if (!arg.startsWith('-') || arg === '-') return false;
    if (arg === '-v' || (!arg.startsWith('--') && arg.includes('v'))) return true;
  }
  return false;
}
