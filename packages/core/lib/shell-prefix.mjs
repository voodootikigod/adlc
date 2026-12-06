// Command-wrapper prefix unwrapping (`env`, `sudo`, `command`, `builtin`, `nohup`, `nice`, `time`).
// Internal helper module: imported by shell-sed.mjs / shell.mjs and bundled automatically.

import { hasAnyVarFdRedirect, tryUnwrapShellKeyword } from './shell-keywords.mjs';
export { hasAnyVarFdRedirect };

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SYSTEM_BIN_PATH_RE = /^\/(?:usr\/(?:local\/)?)?s?bin\/[A-Za-z0-9._+-]+$/;

const SAFE_ENV_VARS = new Set([
  'NODE_ENV', 'CI', 'TERM', 'COLORTERM',
  'NO_COLOR', 'FORCE_COLOR', 'CLICOLOR', 'CLICOLOR_FORCE',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'LC_COLLATE', 'LC_MESSAGES', 'LC_NUMERIC', 'LC_TIME',
  'TZ', 'COLUMNS', 'LINES', 'DEBUG', 'VERBOSE',
  'ADLC_TICKET', 'ADLC_LIVE_AGY',
]);
const CWD_ENV_VARS = new Set(['CDPATH', 'GIT_DIR', 'GIT_WORK_TREE']);
const SUDO_VAL_OPTS = [
  ['--user', 3], ['--group', 3], ['--host', 4], ['--prompt', 5], ['--close-from', 4],
  ['--command-timeout', 4], ['--role', 4, true], ['--type', 3, true], ['--other-user', 3, true],
];

export const isDangerousEnvVar = (name) => !SAFE_ENV_VARS.has(name);
export const isBenignLocalAssignVar = (name) =>
  typeof name === 'string' && name.length > 0 && !/[A-Z]/.test(name) && !name.startsWith('npm_config_');
export const isCwdEnvVar = (name) => CWD_ENV_VARS.has(name);

export function isTrustedVerbPath(rawVerb) {
  if (!rawVerb || !rawVerb.includes('/')) return true;
  if (rawVerb.endsWith('/.') || rawVerb.endsWith('/..')) return false;
  return SYSTEM_BIN_PATH_RE.test(rawVerb);
}

function baseVerb(word) {
  if (!word) return '';
  const idx = word.lastIndexOf('/');
  return idx === -1 ? word : word.slice(idx + 1);
}

/**
 * Strip leading grouping tokens, shell keywords, env assignments, and command
 * wrappers (`env`, `command`, `builtin`, `nohup`, `nice`, `time`, `exec`, `sudo`).
 */
export function unwrapCommandPrefix(words, wordMeta = null, state = null) {
  const envAssignments = [];
  const wrapperWriteTargets = [];
  const wrapperCwdTargets = [];
  let changesCwd = false, opaque = false, usedEnvWrapper = false, mutating = false, allowShellPrefix = true, idx = 0;
  const kwState = state ?? { checkedTail: false, checkedCaseArm: false, inDoubleBracket: false, arithDepth: 0, caseDepth: 0, caseArmDepth: 0 };
  const isObf = (i) => Boolean(wordMeta?.[i]?.obfuscated);
  const recordEnvAssign = (token) => {
    const eq = token.indexOf('=');
    const name = token.slice(0, eq);
    envAssignments.push(name);
    const val = token.slice(eq + 1);
    if (!val) return;
    if (name === 'GIT_DIR' || name === 'GIT_WORK_TREE') wrapperCwdTargets.push(val);
    else if (name === 'CDPATH') { for (const p of val.split(':')) if (p) wrapperCwdTargets.push(p); }
  };

  while (idx < words.length) {
    const tok = words[idx];
    const unquoted = !isObf(idx);
    if (allowShellPrefix) {
      const kw = tryUnwrapShellKeyword(words, idx, isObf, kwState);
      if (kw) {
        if (kw.opaque) opaque = true;
        if (kw.action === 'continue') { idx = kw.nextIdx; continue; }
        break;
      }
    }
    if (ENV_ASSIGNMENT_RE.test(tok)) {
      allowShellPrefix = false;
      recordEnvAssign(tok);
      idx += 1; continue;
    }
    const v = baseVerb(tok);
    if (v === 'env') {
      allowShellPrefix = false; usedEnvWrapper = true;
      if (!isTrustedVerbPath(tok) || !unquoted) opaque = true;
      idx += 1;
      let afterOpts = false;
      while (idx < words.length) {
        const arg = words[idx];
        if (!afterOpts && (arg === '--' || arg === '-')) {
          if (isObf(idx)) opaque = true;
          afterOpts = true; idx += 1;
          if (arg === '--' && words[idx] === '-') { if (isObf(idx)) opaque = true; idx += 1; }
          continue;
        }
        if (afterOpts) {
          if (arg.includes('=')) { recordEnvAssign(arg); idx += 1; continue; }
          break;
        }
        if (!arg.startsWith('-')) {
          if (arg.includes('=')) { afterOpts = true; recordEnvAssign(arg); idx += 1; continue; }
          break;
        }
        if (isObf(idx)) opaque = true;
        if (arg.startsWith('--')) {
          const eq = arg.indexOf('='), opt = eq === -1 ? arg : arg.slice(0, eq), hasEq = eq !== -1;
          if (opt.length >= 3 && '--chdir'.startsWith(opt)) {
            changesCwd = true;
            const dir = hasEq ? arg.slice(eq + 1) : words[idx + 1];
            if (dir) wrapperCwdTargets.push(dir);
            idx += hasEq ? 1 : 2; continue;
          }
          if (opt.length >= 3 && '--split-string'.startsWith(opt)) { opaque = true; idx += hasEq ? 1 : 2; continue; }
          if (opt.length >= 3 && '--unset'.startsWith(opt)) { idx += hasEq ? 1 : 2; continue; }
          if (opt.length >= 3 && !hasEq && ('--ignore-environment'.startsWith(opt) || '--null'.startsWith(opt))) { idx += 1; continue; }
          opaque = true; idx += 1; continue;
        }
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          const ch = arg[j];
          if (ch === 'i' || ch === '0') continue;
          if (ch === 'v') { opaque = true; continue; }
          if (ch === 'C') {
            changesCwd = true; consumedNext = j === arg.length - 1;
            const dir = consumedNext ? words[idx + 1] : arg.slice(j + 1);
            if (dir) wrapperCwdTargets.push(dir);
            break;
          }
          if (ch === 'S') { opaque = true; consumedNext = j === arg.length - 1; break; }
          if (ch === 'u') { consumedNext = j === arg.length - 1; break; }
          opaque = true; break;
        }
        idx += consumedNext ? 2 : 1;
      }
      continue;
    }
    if (v === 'command' || v === 'builtin' || v === 'time' || v === 'nohup') {
      const isTimeKeyword = tok === 'time' && unquoted && allowShellPrefix;
      if (!isTimeKeyword) allowShellPrefix = false;
      if (!isTrustedVerbPath(tok) || !unquoted || (v === 'time' && !isTimeKeyword)) opaque = true;
      idx += 1;
      if (isTimeKeyword) {
        if (words[idx] === '-p' && !isObf(idx)) idx += 1;
        if (words[idx] === '--' && !isObf(idx)) idx += 1;
      } else if (v === 'time') {
        while (idx < words.length && words[idx].startsWith('-')) {
          const arg = words[idx];
          if (arg === '--') { idx += 1; break; }
          if (arg.startsWith('--')) {
            const eq = arg.indexOf('='), opt = eq === -1 ? arg : arg.slice(0, eq);
            const isOut = opt.length >= 3 && '--output'.startsWith(opt);
            const isFmt = opt.length >= 3 && '--format'.startsWith(opt);
            if (isOut) {
              mutating = true;
              const target = eq !== -1 ? arg.slice(eq + 1) : words[idx + 1];
              if (target) wrapperWriteTargets.push(target);
            }
            idx += (isOut || isFmt) && eq === -1 ? 2 : 1; continue;
          }
          let consumedNext = false;
          for (let j = 1; j < arg.length; j += 1) {
            if (arg[j] === 'o') {
              mutating = true;
              const target = j === arg.length - 1 ? words[idx + 1] : arg.slice(j + 1);
              if (target) wrapperWriteTargets.push(target);
              consumedNext = j === arg.length - 1; break;
            }
            if (arg[j] === 'f') { consumedNext = j === arg.length - 1; break; }
            if (!'pvqa'.includes(arg[j])) break;
          }
          idx += consumedNext ? 2 : 1;
        }
      } else {
        while (idx < words.length && (words[idx] === '--' || (v === 'command' && /^-p+$/.test(words[idx])))) {
          if (isObf(idx)) opaque = true;
          const stop = words[idx] === '--';
          idx += 1;
          if (stop) break;
        }
      }
      continue;
    }
    if (tok === 'exec') {
      allowShellPrefix = false; opaque = true; idx += 1;
      while (idx < words.length && words[idx].startsWith('-')) {
        const arg = words[idx];
        if (arg === '--') { idx += 1; break; }
        if (arg === '-') break;
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          if (arg[j] === 'c' || arg[j] === 'l') continue;
          if (arg[j] === 'a') { consumedNext = j === arg.length - 1; break; }
          break;
        }
        idx += consumedNext ? 2 : 1;
      }
      continue;
    }
    if (v === 'nice') {
      allowShellPrefix = false;
      if (!isTrustedVerbPath(tok) || !unquoted) opaque = true;
      idx += 1;
      while (idx < words.length && words[idx].startsWith('-')) {
        const arg = words[idx];
        if (arg === '--') { if (isObf(idx)) opaque = true; idx += 1; break; }
        if (isObf(idx)) opaque = true;
        if (arg === '-n') { idx += 2; continue; }
        if (/^-n?[+-]?\d+$/.test(arg)) { idx += 1; continue; }
        if (arg.startsWith('--')) {
          const eq = arg.indexOf('='), opt = eq === -1 ? arg : arg.slice(0, eq);
          if (opt.length >= 3 && '--adjustment'.startsWith(opt)) { idx += eq === -1 ? 2 : 1; continue; }
        }
        opaque = true; idx += 1;
      }
      continue;
    }
    if (v === 'sudo' || v === 'sudoedit') {
      allowShellPrefix = false;
      let sudoEdit = v === 'sudoedit';
      if (sudoEdit || !isTrustedVerbPath(tok) || !unquoted) opaque = true;
      idx += 1;
      while (idx < words.length) {
        const arg = words[idx];
        if (arg === '--') { if (isObf(idx)) opaque = true; idx += 1; break; }
        if (!arg.startsWith('-')) {
          if (!sudoEdit && arg.indexOf('=') > 0) { recordEnvAssign(arg); idx += 1; continue; }
          break;
        }
        if (isObf(idx)) opaque = true;
        if (arg.startsWith('--')) {
          const eq = arg.indexOf('='), opt = eq === -1 ? arg : arg.slice(0, eq), hasEq = eq !== -1;
          if ((opt.length >= 4 && '--chdir'.startsWith(opt)) || (opt.length >= 5 && '--chroot'.startsWith(opt))) {
            changesCwd = true;
            const dir = hasEq ? arg.slice(eq + 1) : words[idx + 1];
            if (dir) wrapperCwdTargets.push(dir);
            idx += hasEq ? 1 : 2; continue;
          }
          if (opt.length >= 4 && '--login'.startsWith(opt)) { changesCwd = true; opaque = true; idx += 1; continue; }
          if (opt.length >= 4 && '--shell'.startsWith(opt)) { opaque = true; idx += 1; continue; }
          if (!hasEq && opt.length >= 3 && '--edit'.startsWith(opt)) { sudoEdit = true; opaque = true; idx += 1; continue; }
          const valMatch = SUDO_VAL_OPTS.find(([f, n]) => opt.length >= n && f.startsWith(opt));
          if (valMatch) { if (valMatch[2]) opaque = true; idx += hasEq ? 1 : 2; continue; }
          if (!hasEq && (opt === '--non-interactive' || opt === '--preserve-env' || opt === '--stdin' || opt === '--background')) {
            idx += 1; continue;
          }
          opaque = true; idx += 1; continue;
        }
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          const ch = arg[j];
          if (ch === 'D' || ch === 'R') {
            changesCwd = true; consumedNext = j === arg.length - 1;
            const dir = consumedNext ? words[idx + 1] : arg.slice(j + 1);
            if (dir) wrapperCwdTargets.push(dir);
            break;
          }
          if (ch === 'i') { changesCwd = true; opaque = true; continue; }
          if (ch === 's') { opaque = true; continue; }
          if (ch === 'e') { sudoEdit = true; opaque = true; continue; }
          if ('ughpCTrtU'.includes(ch)) { if ('rtU'.includes(ch)) opaque = true; consumedNext = j === arg.length - 1; break; }
          if ('nNESbBHPkKA'.includes(ch)) continue;
          opaque = true; break;
        }
        idx += consumedNext ? 2 : 1;
      }
      if (sudoEdit) {
        mutating = true; opaque = true;
        for (let k = idx; k < words.length; k += 1) {
          if (words[k] && ((words[k] !== '(' && words[k] !== ')') || isObf(k))) wrapperWriteTargets.push(words[k]);
        }
        break;
      }
      continue;
    }
    break;
  }

  const rawVerb = words[idx] ?? '';
  return {
    rawVerb, verb: baseVerb(rawVerb), args: words.slice(idx + 1),
    envAssignments, changesCwd, opaque, usedEnvWrapper, mutating, wrapperWriteTargets, wrapperCwdTargets,
    unclosedBracket: kwState.inDoubleBracket, arithDepth: kwState.arithDepth, caseDepth: kwState.caseDepth, caseArmDepth: kwState.caseArmDepth,
    verbObfuscated: isObf(idx),
    argObfuscated: wordMeta ? wordMeta.slice(idx + 1).map((m) => Boolean(m.obfuscated)) : [],
  };
}

export const SHELL_BIN_VERBS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'fish']);
export const INTERPRETER_VERBS = new Set(['python', 'python3', 'perl', 'ruby', 'php', 'lua', 'deno', 'bun']);
export const INTERPRETER_MUTATION_API_RE =
  /(?:writeFile|appendFile|rmSync|renameSync|copyFile|truncateSync|mkdirSync|write_text|write_bytes)/;
export const FILE_RUBY_WRITE_RE = /\bFile\.(?:write|open)\b/;

const NODE_OPAQUE_LOADER_RE =
  /^(?:-r(?:=|$|\S)|--(?:require|import|loader|experimental-loader|test-global-setup)(?:=|$))/;
const NODE_EVAL_FLAG_RE = /^(?:-[a-zA-Z]*[ep]|--eval|--print)(?:=|$)/;
const SHORT_C_FLAG_RE = /^-[a-zA-Z]*c$/;
const SHORT_E_FLAG_RE = /^-[a-zA-Z]*e$/;

const VERSION_HELP_LONG_ONLY = new Set(['--version', '--help']);
const VERSION_HELP_PY_NET = new Set(['-V', '--version', '-h', '--help']);
const VERSION_HELP_NODE_NPM = new Set(['-v', '--version', '-h', '--help']);
const VERSION_HELP_FILE = new Set(['-v', '--version', '--help']);
const SAFE_VERSION_HELP_FLAGS = new Map([
  ['sh', VERSION_HELP_LONG_ONLY], ['bash', VERSION_HELP_LONG_ONLY], ['dash', VERSION_HELP_LONG_ONLY],
  ['zsh', VERSION_HELP_LONG_ONLY], ['ksh', VERSION_HELP_LONG_ONLY], ['fish', VERSION_HELP_LONG_ONLY],
  ['python', VERSION_HELP_PY_NET], ['python3', VERSION_HELP_PY_NET],
  ['node', VERSION_HELP_NODE_NPM], ['npm', VERSION_HELP_NODE_NPM],
  ['ruby', VERSION_HELP_LONG_ONLY], ['perl', VERSION_HELP_LONG_ONLY], ['php', VERSION_HELP_LONG_ONLY],
  ['lua', VERSION_HELP_LONG_ONLY], ['deno', VERSION_HELP_LONG_ONLY], ['bun', VERSION_HELP_LONG_ONLY],
  ['curl', VERSION_HELP_PY_NET], ['wget', VERSION_HELP_PY_NET],
  ['sort', VERSION_HELP_LONG_ONLY], ['file', VERSION_HELP_FILE],
]);

export function isSafeVersionOrHelpOnly(verb, args, {
  hasInputRedirect = false, hasPipe = false, hasEnvAssignments = false, hasObfuscatedArgs = false,
} = {}) {
  if (hasInputRedirect || hasPipe || hasEnvAssignments || hasObfuscatedArgs) return false;
  const allowed = SAFE_VERSION_HELP_FLAGS.get(verb);
  if (!allowed) return false;
  const clean = args.filter((a) => a !== '(' && a !== ')');
  return clean.length === 1 && allowed.has(clean[0]);
}

export function hasPythonOpenWriteCall(s) {
  if (!s.includes('open') || !s.includes(',')) return false;
  const modeRe = /,[ \t\n]*['"][^'"\nwax+]*[wax+][^'"\n]*['"]/g;
  let m, lastChecked = 0, sawOpenSinceClose = false;
  while ((m = modeRe.exec(s)) !== null) {
    const slice = s.slice(lastChecked, m.index);
    const lastClose = slice.lastIndexOf(')');
    const searchFrom = lastClose === -1 ? slice : slice.slice(lastClose + 1);
    if (lastClose !== -1) sawOpenSinceClose = false;
    if (/\bopen[ \t]*\(/.test(searchFrom)) sawOpenSinceClose = true;
    if (sawOpenSinceClose) return true;
    lastChecked = m.index;
  }
  return false;
}

export function hasInterpreterArgMutation(u) {
  if (u.verb === 'python' || u.verb === 'python3') {
    return u.args.some((arg) => hasPythonOpenWriteCall(arg) || INTERPRETER_MUTATION_API_RE.test(arg));
  }
  if (u.verb === 'ruby') return u.args.some((arg) => FILE_RUBY_WRITE_RE.test(arg) || INTERPRETER_MUTATION_API_RE.test(arg));
  if (u.verb === 'node') return u.args.some((arg) => INTERPRETER_MUTATION_API_RE.test(arg));
  return false;
}

export function segmentHasOpaqueInterpreterFlag(words, hasSingleLiteralWrite) {
  let sawShell = false, sawNode = false, sawPython = false, sawRuby = false;
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (sawShell && SHORT_C_FLAG_RE.test(w)) return true;
    if (sawNode && NODE_OPAQUE_LOADER_RE.test(w)) return true;
    if (!hasSingleLiteralWrite) {
      if (sawNode && NODE_EVAL_FLAG_RE.test(w)) return true;
      if (sawPython && SHORT_C_FLAG_RE.test(w)) return true;
      if (sawRuby && SHORT_E_FLAG_RE.test(w)) return true;
    }
    const base = baseVerb(w);
    if (SHELL_BIN_VERBS.has(base)) sawShell = true;
    else if (base === 'node') sawNode = true;
    else if (base === 'python' || base === 'python3') sawPython = true;
    else if (base === 'ruby') sawRuby = true;
  }
  return false;
}

/** Validate that a path argument stays strictly repo-relative with no control chars, traversal, or URI scheme. */
export function isSafeRepoRelativePath(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(raw)) return false;
  const norm = trimmed.replace(/\\/g, '/');
  if (norm.startsWith('/') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(norm)) return false;
  return !norm.split('/').includes('..');
}

const SAFE_TEST_DIR_RE = /(?:^|\/)(?:tests?|specs?|__tests__)(?:\/|$)/i;

export function isSafeTestTargetPath(tok) {
  const norm = tok.replace(/\\/g, '/');
  if (SAFE_TEST_DIR_RE.test(norm)) return true;
  const base = norm.slice(norm.lastIndexOf('/') + 1).toLowerCase();
  const testIdx = base.indexOf('.test.');
  if (testIdx !== -1 && testIdx + 6 < base.length) return true;
  const specIdx = base.indexOf('.spec.');
  return specIdx !== -1 && specIdx + 6 < base.length;
}
