// Command-wrapper prefix unwrapping (`env`, `sudo`, `command`, `builtin`, `nohup`, `nice`, `time`).
// Internal helper module: imported by shell-sed.mjs / shell.mjs and bundled automatically.

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SYSTEM_BIN_PATH_RE = /^\/(?:usr\/(?:local\/)?)?s?bin\/[A-Za-z0-9._+-]+$/;

const DANGEROUS_ENV_VARS = new Set([
  'PATH', 'HOME', 'AWKPATH', 'AWKLIBPATH',
  'XDG_CONFIG_HOME', 'XDG_CONFIG_DIRS', 'CURL_HOME', 'WGETRC', 'RIPGREP_CONFIG_PATH',
  'SIMPLE_BACKUP_SUFFIX', 'VERSION_CONTROL',
  'GIT_EXTERNAL_DIFF', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_EXEC_PATH',
  'GIT_CONFIG', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PAGER',
  'GIT_COMMON_DIR', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_SEQUENCE_EDITOR',
  'GIT_EDITOR', 'GIT_ASKPASS', 'GIT_TEMPLATE_DIR',
  'NODE_OPTIONS', 'NODE_PATH',
  'PYTHONPATH', 'PYTHONSTARTUP', 'RUBYOPT', 'RUBYLIB', 'PERL5OPT', 'PERL5LIB',
  'BASH_ENV', 'ENV', 'IFS', 'SHELL', 'EDITOR', 'VISUAL', 'PAGER',
  'LESSOPEN', 'LESSCLOSE', 'ZDOTDIR', 'GCONV_PATH', 'LOCPATH', 'HOSTALIASES',
]);
const CWD_ENV_VARS = new Set(['CDPATH', 'GIT_DIR', 'GIT_WORK_TREE']);

export function isDangerousEnvVar(name) {
  return (
    DANGEROUS_ENV_VARS.has(name) ||
    name.startsWith('LD_') ||
    name.startsWith('DYLD_') ||
    /^npm_config_/i.test(name) ||
    /^GIT_CONFIG_/i.test(name) ||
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
