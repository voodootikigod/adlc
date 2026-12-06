// Command-specific analyzers and safe-flag allowlists for shell.mjs.
// Internal helper module: imported by shell.mjs and bundled automatically.

import { scanShellStructure, tokenizeCommandWords, tokenizeCommandWordsDetailed, trimPosix } from './shell-lexer.mjs';
import { isSafeRepoRelativePath, isTrustedVerbPath, unwrapCommandPrefix } from './shell-prefix.mjs';

const GIT_VALUE_GLOBAL_FLAGS = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix',
  '--config-env', '--exec-path', '--attr-source',
]);
const GIT_SAFE_GLOBAL_FLAGS = new Set([
  '--no-pager', '--no-replace-objects', '--literal-pathspecs',
  '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs',
  '--no-optional-locks', '--no-advice',
]);
const HOLLOW_TEST_SAFE_BOOL_FLAGS = new Set(['--json', '--dry-run', '--help', '-h', '--version']);
const HOLLOW_TEST_SAFE_VALUE_FLAGS = new Set(['--base', '--max', '--files', '--timeout-ms']);
const PREFLIGHT_SAFE_BOOL_FLAGS = new Set([
  '--json', '--gh', '--llm', '--help', '-h', '--version', '--no-mutation', '--skip-mutation',
]);
const PREFLIGHT_SAFE_VALUE_FLAGS = new Set(['--base']);
const RAILS_GUARD_SAFE_BOOL_FLAGS = new Set([
  '--json', '--help', '-h', '--version', '--quiet', '-q', '--strict',
]);
const RAILS_GUARD_SAFE_VALUE_FLAGS = new Set(['--base', '--ticket', '--tickets', '--rails']);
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
export const GIT_READONLY_SUBCOMMANDS = new Set([
  'status', 'diff', 'show', 'log', 'rev-parse', 'ls-files',
]);

export const SAFE_STDOUT_VERBS = new Set([
  'echo', 'printf', 'cat', 'head', 'tail', 'wc', 'nl', 'ls', 'pwd',
  'rg', 'grep', 'egrep', 'fgrep', 'base64', 'tr', 'cut',
  'jq', 'rev', 'true', 'false', 'date', 'uname', 'whoami', 'id',
  'basename', 'dirname', 'realpath', 'readlink', 'stat', 'diff',
  'cmp', 'comm', 'paste', 'fold', 'fmt', 'od', 'hexdump',
  'sha256sum', 'md5sum', 'shasum', 'cksum', 'seq', 'yes', 'sleep', 'which',
]);

export function isOpaqueTestArgs(args) {
  return args.some((a) => a === '-v' || a === '-R');
}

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
    if (GIT_SAFE_GLOBAL_FLAGS.has(tok)) continue;
    return true;
  }
  return false;
}

export function isReadOnlyGitBranch(segment) {
  if (!/^git[ \t]+branch(?=$|[ \t])/.test(segment)) return false;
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
  if (!/^node[ \t]+--test(?=$|[ \t])/.test(segment)) return false;
  const detailed = tokenizeCommandWordsDetailed(segment, { keepEmpty: true });
  const tokens = detailed.map((d) => d.word);
  if (tokens[0] !== 'node' || tokens[1] !== '--test' || detailed[0]?.obfuscated || detailed[1]?.obfuscated) return false;
  let sawPositional = false;
  let afterDoubleDash = false;
  for (let i = 2; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!sawPositional && !afterDoubleDash && tok === '--') {
      if (detailed[i]?.obfuscated) return false;
      afterDoubleDash = true;
      continue;
    }
    if (!sawPositional && !afterDoubleDash && tok.startsWith('-')) {
      const eqIdx = tok.indexOf('=');
      const flag = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);
      if (inlineVal === null && detailed[i]?.obfuscated) return false;
      if (NODE_TEST_SAFE_BOOL_FLAGS.has(flag)) { if (inlineVal !== null) return false; continue; }
      if (flag === '--test-reporter') {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!val || !SAFE_TEST_REPORTERS.has(val)) return false;
        continue;
      }
      // `--test-reporter-destination` is flagged by `shellHasWriteOption` so
      // `classifyShellCommand` returns `readOnly: false, writeOption: true`.
      if (flag === '--test-reporter-destination') {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!val) return false;
        continue;
      }
      if (NODE_TEST_SAFE_VALUE_FLAGS.has(flag)) {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (val === undefined || val === '') return false;
        continue;
      }
      return false;
    }
    if (!afterDoubleDash && tok.startsWith('-')) return false;
    if (!isSafeRepoRelativePath(tok) || !SAFE_TEST_TARGET_RE.test(tok.replace(/\\/g, '/'))) return false;
    sawPositional = true;
  }
  return true;
}

export function isReadOnlyNodeCheck(segment) {
  if (!/^node[ \t]+/.test(segment)) return false;
  const detailed = tokenizeCommandWordsDetailed(segment, { keepEmpty: true });
  const tokens = detailed.map((d) => d.word);
  if (tokens[0] !== 'node' || detailed[0]?.obfuscated) return false;
  let sawCheck = false;
  let sawPositional = false;
  let afterDoubleDash = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!sawPositional && !afterDoubleDash && tok === '--') {
      if (detailed[i]?.obfuscated || !sawCheck) return false;
      afterDoubleDash = true;
      continue;
    }
    if (!sawPositional && !afterDoubleDash && tok.startsWith('-')) {
      if (NODE_CHECK_SAFE_BOOL_FLAGS.has(tok)) {
        if (detailed[i]?.obfuscated) return false;
        if (tok === '--check' || tok === '-c') sawCheck = true;
        continue;
      }
      if (tok === '--input-type') {
        if (detailed[i]?.obfuscated) return false;
        if (!NODE_CHECK_SAFE_INPUT_TYPES.has(tokens[++i])) return false;
        continue;
      }
      if (tok.startsWith('--input-type=')) {
        if (!NODE_CHECK_SAFE_INPUT_TYPES.has(tok.slice('--input-type='.length))) return false;
        continue;
      }
      return false;
    }
    if (!sawCheck) return false;
    if (!afterDoubleDash && tok.startsWith('-')) return false;
    if (!isSafeRepoRelativePath(tok)) return false;
    sawPositional = true;
  }
  return sawCheck;
}

export function isReadOnlyNpmTest(segment) {
  if (!/^npm[ \t]+(?:test|run[ \t]+test)(?=$|[ \t])/.test(segment)) return false;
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
        if (!val || val.startsWith('-') || !isSafeRepoRelativePath(val)) return false;
        continue;
      }
      if (tok.startsWith('--workspace=')) {
        const val = tok.slice('--workspace='.length);
        if (!val || val.startsWith('-') || !isSafeRepoRelativePath(val)) return false;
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
    if (!isSafeRepoRelativePath(tok) || !SAFE_TEST_TARGET_RE.test(tok.replace(/\\/g, '/'))) return false;
  }
  return true;
}

function isSafeNestedTestCmd(rawCmd) {
  const cmd = trimPosix(rawCmd);
  if (!cmd) return false;
  const scan = scanShellStructure(cmd);
  if (scan.unterminated || scan.segments === null || scan.hasProcessSubstitution || scan.hasExpansion || scan.hasFileRedirect || scan.hasOpaqueSyntax || scan.hasNonPosixWhitespace) {
    return false;
  }
  const segs = scan.segments.map((s) => trimPosix(s)).filter((s) => s !== '');
  if (segs.length === 0) return false;
  for (const seg of segs) {
    const detailed = tokenizeCommandWordsDetailed(seg, { keepEmpty: true });
    const words = detailed.map((d) => d.word);
    const u = unwrapCommandPrefix(words, detailed);
    if (u.opaque || u.verbObfuscated || u.changesCwd || !isTrustedVerbPath(u.rawVerb) || u.envAssignments.length > 0) return false;
    if (words.some((w) => w === '--test-reporter-destination' || w.startsWith('--test-reporter-destination='))) return false;
    if (!isReadOnlyNodeTest(seg) && !isReadOnlyNpmTest(seg)) return false;
  }
  return true;
}

function isSafeAdlcFlagValue(val, pathMode = null) {
  if (!val || /[\0\r\n]/.test(val)) return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.startsWith('-')) return false;
  if (pathMode === 'single') return isSafeRepoRelativePath(val);
  if (pathMode === 'csv') return val.split(',').every((part) => isSafeRepoRelativePath(part));
  return true;
}

function validateAdlcSubcommand(segment, sub, { boolFlags, valueFlags, allowTestCmd = false, allowPositional = false }) {
  const detailed = tokenizeCommandWordsDetailed(segment, { keepEmpty: true });
  const tokens = detailed.map((d) => d.word);
  if (tokens[0] !== 'adlc' || tokens[1] !== sub || detailed[0]?.obfuscated || detailed[1]?.obfuscated) return false;
  let afterDoubleDash = false;
  for (let i = 2; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!afterDoubleDash && tok === '--') {
      if (!allowPositional) return false;
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && tok.startsWith('-')) {
      const eqIdx = tok.indexOf('=');
      const flag = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);
      if (inlineVal === null && detailed[i]?.obfuscated) return false;
      if (boolFlags.has(flag)) { if (inlineVal !== null) return false; continue; }
      if (valueFlags.has(flag)) {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        const pathMode = flag === '--tickets' ? 'single' : (flag === '--files' ? 'csv' : null);
        if (!isSafeAdlcFlagValue(val, pathMode)) return false;
        continue;
      }
      if (allowTestCmd && flag === '--test-cmd') {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!isSafeNestedTestCmd(val)) return false;
        continue;
      }
      return false;
    }
    if (!allowPositional) return false;
    if (!isSafeRepoRelativePath(tok)) return false;
  }
  return true;
}

export function isReadOnlyAdlcHollowTest(segment) {
  if (!/^adlc[ \t]+hollow-test(?=$|[ \t])/.test(segment)) return false;
  return validateAdlcSubcommand(segment, 'hollow-test', {
    boolFlags: HOLLOW_TEST_SAFE_BOOL_FLAGS, valueFlags: HOLLOW_TEST_SAFE_VALUE_FLAGS, allowTestCmd: true, allowPositional: true,
  });
}

export function isReadOnlyAdlcPreflight(segment) {
  if (!/^adlc[ \t]+preflight(?=$|[ \t])/.test(segment)) return false;
  return validateAdlcSubcommand(segment, 'preflight', {
    boolFlags: PREFLIGHT_SAFE_BOOL_FLAGS, valueFlags: PREFLIGHT_SAFE_VALUE_FLAGS, allowTestCmd: true, allowPositional: false,
  });
}

export function isReadOnlyAdlcRailsGuard(segment) {
  if (!/^adlc[ \t]+rails-guard(?=$|[ \t])/.test(segment)) return false;
  return validateAdlcSubcommand(segment, 'rails-guard', {
    boolFlags: RAILS_GUARD_SAFE_BOOL_FLAGS, valueFlags: RAILS_GUARD_SAFE_VALUE_FLAGS, allowTestCmd: false, allowPositional: false,
  });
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
