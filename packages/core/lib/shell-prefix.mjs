// Command-wrapper prefix unwrapping (`env`, `sudo`, `command`, `builtin`, `nohup`, `nice`, `time`).
// Internal helper module: imported by shell-sed.mjs / shell.mjs and bundled automatically.

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SYSTEM_BIN_PATH_RE = /^\/(?:usr\/(?:local\/)?)?s?bin\/[A-Za-z0-9._+-]+$/;

const DANGEROUS_ENV_VARS = new Set([
  'PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP',
  'RIPGREP_CONFIG_PATH', 'GREP_OPTIONS',
  'SIMPLE_BACKUP_SUFFIX', 'VERSION_CONTROL',
  'NODE_OPTIONS', 'NODE_PATH', 'NODE_V8_COVERAGE', 'NODE_COMPILE_CACHE',
  'NODE_EXTRA_CA_CERTS', 'NODE_REDIRECT_WARNINGS', 'NODE_ICU_DATA', 'SSLKEYLOGFILE',
  'BASH_ENV', 'ENV', 'IFS', 'SHELL', 'EDITOR', 'VISUAL', 'PAGER',
  'LESSOPEN', 'LESSCLOSE', 'LESSHISTFILE', 'ZDOTDIR', 'FPATH',
  'GCONV_PATH', 'LOCPATH', 'HOSTALIASES', 'LOCALDOMAIN', 'RES_OPTIONS', 'GLIBC_TUNABLES',
  'KRB5_TRACE', 'KRB5_CONFIG', 'TAR_OPTIONS', 'GZIP', 'BZIP', 'BZIP2', 'XZ_OPT',
  'GEM_HOME', 'GEM_PATH',
  'ADLC_DIR', 'ADLC_CONFIG', 'ADLC_ROOT', 'ADLC_TICKET_STORE',
]);
const CWD_ENV_VARS = new Set(['CDPATH', 'GIT_DIR', 'GIT_WORK_TREE']);

export function isDangerousEnvVar(name) {
  return (
    DANGEROUS_ENV_VARS.has(name) ||
    name.startsWith('LD_') ||
    name.startsWith('DYLD_') ||
    /^PERL/i.test(name) ||
    /^PYTHON/i.test(name) ||
    /^RUBY/i.test(name) ||
    /^AWK/i.test(name) ||
    /^OPENSSL_/i.test(name) ||
    /^npm_config_/i.test(name) ||
    /^GIT_/i.test(name) ||
    /^CURL_/i.test(name) ||
    /^WGET/i.test(name) ||
    /^XDG_/i.test(name)
  );
}

export function isCwdEnvVar(name) {
  return CWD_ENV_VARS.has(name);
}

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
 * Strip leading grouping tokens, env assignments, and command wrappers
 * (`env`, `command`, `builtin`, `nohup`, `nice`, `time`, `sudo`).
 */
export function unwrapCommandPrefix(words, wordMeta = null) {
  const envAssignments = [];
  let changesCwd = false;
  let opaque = false;
  let idx = 0;

  while (idx < words.length && (words[idx] === '(' || words[idx] === '{' || words[idx] === '!')) {
    idx += 1;
  }
  if (words[idx] === '((') {
    opaque = true;
  }

  while (idx < words.length) {
    const tok = words[idx];
    if (ENV_ASSIGNMENT_RE.test(tok)) {
      envAssignments.push(tok.slice(0, tok.indexOf('=')));
      idx += 1;
      continue;
    }
    const v = baseVerb(tok);
    if (v === 'env') {
      if (!isTrustedVerbPath(tok) || wordMeta?.[idx]?.obfuscated) opaque = true;
      idx += 1;
      while (idx < words.length) {
        const arg = words[idx];
        if (arg === '--') { idx += 1; break; }
        if (arg === '-') { idx += 1; continue; }
        if (ENV_ASSIGNMENT_RE.test(arg)) {
          envAssignments.push(arg.slice(0, arg.indexOf('=')));
          idx += 1;
          continue;
        }
        if (!arg.startsWith('-')) break;
        if (wordMeta?.[idx]?.obfuscated) opaque = true;
        if (arg.startsWith('--')) {
          const eqIdx = arg.indexOf('=');
          const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
          const hasEq = eqIdx !== -1;
          if (opt.length >= 3 && '--chdir'.startsWith(opt)) {
            changesCwd = true;
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && '--split-string'.startsWith(opt)) {
            opaque = true;
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && '--unset'.startsWith(opt)) {
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && !hasEq && ('--ignore-environment'.startsWith(opt) || '--null'.startsWith(opt))) {
            idx += 1;
            continue;
          }
          opaque = true;
          idx += 1;
          continue;
        }
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          const ch = arg[j];
          if (ch === 'i' || ch === '0') continue;
          if (ch === 'C') {
            changesCwd = true;
            consumedNext = j === arg.length - 1;
            break;
          }
          if (ch === 'S') {
            opaque = true;
            consumedNext = j === arg.length - 1;
            break;
          }
          if (ch === 'u') {
            consumedNext = j === arg.length - 1;
            break;
          }
          opaque = true;
          break;
        }
        idx += consumedNext ? 2 : 1;
      }
      continue;
    }
    if (v === 'command' || v === 'builtin' || v === 'time' || v === 'nohup') {
      if (!isTrustedVerbPath(tok) || wordMeta?.[idx]?.obfuscated) opaque = true;
      idx += 1;
      while (idx < words.length && (words[idx] === '-p' || words[idx] === '--')) {
        if (wordMeta?.[idx]?.obfuscated) opaque = true;
        const stop = words[idx] === '--';
        idx += 1;
        if (stop) break;
      }
      continue;
    }
    if (v === 'nice') {
      if (!isTrustedVerbPath(tok) || wordMeta?.[idx]?.obfuscated) opaque = true;
      idx += 1;
      while (idx < words.length && words[idx].startsWith('-')) {
        if (wordMeta?.[idx]?.obfuscated) opaque = true;
        idx += words[idx] === '-n' ? 2 : 1;
      }
      continue;
    }
    if (v === 'sudo') {
      if (!isTrustedVerbPath(tok) || wordMeta?.[idx]?.obfuscated) opaque = true;
      idx += 1;
      while (idx < words.length && words[idx].startsWith('-')) {
        const arg = words[idx];
        if (arg === '--') { idx += 1; break; }
        if (wordMeta?.[idx]?.obfuscated) opaque = true;
        if (arg.startsWith('--')) {
          const eqIdx = arg.indexOf('=');
          const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
          const hasEq = eqIdx !== -1;
          if ((opt.length >= 4 && '--chdir'.startsWith(opt)) || (opt.length >= 5 && '--chroot'.startsWith(opt))) {
            changesCwd = true;
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 4 && '--login'.startsWith(opt)) {
            changesCwd = true;
            opaque = true;
            idx += 1;
            continue;
          }
          if (opt.length >= 4 && '--shell'.startsWith(opt)) {
            opaque = true;
            idx += 1;
            continue;
          }
          if (opt === '--user' || opt === '--group' || opt === '--host' || opt === '--prompt' || opt === '--close-from' || opt === '--command-timeout') {
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (!hasEq && (opt === '--non-interactive' || opt === '--preserve-env' || opt === '--stdin' || opt === '--background')) {
            idx += 1;
            continue;
          }
          opaque = true;
          idx += 1;
          continue;
        }
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          const ch = arg[j];
          if (ch === 'D' || ch === 'R') {
            changesCwd = true;
            consumedNext = j === arg.length - 1;
            break;
          }
          if (ch === 'i') {
            changesCwd = true;
            opaque = true;
            break;
          }
          if (ch === 's') {
            opaque = true;
            break;
          }
          if (ch === 'u' || ch === 'g' || ch === 'h' || ch === 'p' || ch === 'C' || ch === 'T') {
            consumedNext = j === arg.length - 1;
            break;
          }
          if ('nESbHPkKA'.includes(ch)) continue;
          opaque = true;
          break;
        }
        idx += consumedNext ? 2 : 1;
      }
      continue;
    }
    break;
  }

  const rawVerb = words[idx] ?? '';
  return {
    rawVerb,
    verb: baseVerb(rawVerb),
    args: words.slice(idx + 1),
    envAssignments,
    changesCwd,
    opaque,
    verbObfuscated: Boolean(wordMeta?.[idx]?.obfuscated),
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

export function hasPythonOpenWriteCall(s) {
  if (!s.includes('open') || !s.includes(',')) return false;
  const modeRe = /,[ \t\n]*['"][^'"\nwax+]*[wax+][^'"\n]*['"]/g;
  let m;
  let lastChecked = 0;
  let sawOpenSinceClose = false;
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

export function segmentHasOpaqueInterpreterFlag(words, hasSingleLiteralWrite) {
  let sawShell = false;
  let sawNode = false;
  let sawPython = false;
  let sawRuby = false;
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

/** Single-pass O(N) detector for Bash `{var}<` / `{var[...]}<` varfd redirects with nested/quoted brackets. */
export function hasAnyVarFdRedirect(line, startIdx = 0) {
  const stack = [];
  let quote = null;
  for (let j = startIdx; j < line.length; j += 1) {
    const ch = line[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === '\\') { j += 1; continue; }
      if (ch === (quote === "$'" ? "'" : quote)) quote = null;
      continue;
    }
    if (ch === '\\') { j += 1; continue; }
    if (ch === '$' && line[j + 1] === "'") { quote = "$'"; j += 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '{') {
      let k = j + 1;
      const c0 = line.charCodeAt(k);
      if ((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122) || c0 === 95) {
        k += 1;
        while (k < line.length) {
          const code = line.charCodeAt(k);
          if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95) k += 1;
          else break;
        }
        if (line[k] === '}' && (line[k + 1] === '<' || line[k + 1] === '>')) return true;
        if (line[k] === '[') { stack.push(true); j = k; continue; }
        j = k - 1;
      }
      continue;
    }
    if (ch === '[') { stack.push(false); continue; }
    if (ch === ']' && stack.length > 0 && stack.pop()) {
      if (line[j + 1] === '}' && (line[j + 2] === '<' || line[j + 2] === '>')) return true;
    }
  }
  return false;
}
