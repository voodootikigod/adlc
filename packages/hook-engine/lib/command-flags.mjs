// command-flags.mjs — strict safe-binary and git read-only flag auditing for
// command-verify.mjs (keeping command-verify.mjs < 350L and gemini-guard < 400L).

import { shellTokens } from '@adlc/core';

export const GITATTRIBUTES_PATH_RE = /(^|[/\\])(\.(adlc|booster)([/\\]|$)|\.gitattributes$)/i;
export const GITATTRIBUTES_SHELL_RE = /(^|[\s=;,"'/\\$.()[\]])\.gitattributes(?=$|[\s=;,"'/\\$.()[\]])/i;

const FILE_READER_BINS = new Set(['cat', 'head', 'tail', 'ls', 'grep', 'rg']);
const READONLY_GIT_BRANCH_FLAG_RE = /^(?:-[arvli]+|--(?:all|remotes|verbose|list|show-current|merged|no-merged|contains|no-contains|points-at|ignore-case|omit-empty|color|no-color|abbrev|no-abbrev|column|no-column)|--(?:merged|no-merged|contains|no-contains|points-at|sort|format|color|abbrev|column)=.*)$/;

/**
 * Quote-, backslash-, and glob-deobfuscated `.gitattributes` detection for
 * shell commands (catches `.git""attributes`, `.git''attributes`, `.git\attributes`).
 *
 * @param {string} cmd
 * @returns {boolean}
 */
export function hasGitattributesShellAccess(cmd) {
  if (typeof cmd !== 'string' || !cmd) return false;
  if (GITATTRIBUTES_SHELL_RE.test(cmd)) return true;
  const norm = cmd.replace(/\\/g, '/');
  if (GITATTRIBUTES_SHELL_RE.test(norm)) return true;
  const unescaped = cmd.replace(/\\(.)/g, '$1').replace(/["'`]/g, '');
  if (GITATTRIBUTES_SHELL_RE.test(unescaped)) return true;
  const deobf = norm.replace(/[[\]{}()\\*?`"'$]/g, '');
  if (GITATTRIBUTES_SHELL_RE.test(deobf)) return true;
  for (const tok of shellTokens(cmd)) {
    if (typeof tok === 'string' && /(^|[/\\])\.gitattributes$/i.test(tok)) return true;
  }
  return false;
}

/**
 * Extract an attached path payload from a single-dash short-flag token
 * (e.g. `-0f/etc/passwd` -> `/etc/passwd`, `-C../secret` -> `../secret`).
 *
 * @param {string} token
 * @returns {string | null}
 */
export function extractAttachedShortFlagPath(token) {
  if (typeof token !== 'string' || !token.startsWith('-') || token.startsWith('--')) return null;
  const idx = token.search(/(?:[/\\~]|\.\.)/);
  return idx > 1 ? (token.slice(idx).trim() || null) : null;
}

/**
 * Audit flags passed to a SAFE_BINS executable (`rg`, `grep`, `printf`, `date`,
 * `cat`, `head`, `tail`, `ls`, etc.) in read-only shell classification.
 * Returns `true` when any flag can execute code, mutate state, assign shell
 * variables, or read arbitrary files via flag arguments.
 *
 * @param {string} bin
 * @param {string[]} tokens
 * @returns {boolean}
 */
export function hasUnsafeSafeBinFlags(bin, tokens) {
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === '--') break;
    if (!t.startsWith('-')) continue;

    if (/^(-o|--output|--output-directory)$/i.test(t) || /^--(output|output-directory)=/i.test(t)) {
      return true;
    }

    if (bin === 'rg') {
      if (
        /^--(pre|pre-glob|hostname-bin|file|files-from|ignore-file|ignore-file-case-insensitive)(=|$)/.test(t) ||
        /^-[^-=]*f/.test(t)
      ) {
        return true;
      }
    } else if (bin === 'grep') {
      if (/^--(file|exclude-from)(=|$)/.test(t) || /^-[^-=]*f/.test(t)) {
        return true;
      }
    } else if (bin === 'printf') {
      if (/^-[^-=]*v/.test(t)) return true;
    } else if (bin === 'date') {
      if (/^--(set|file|reference)(=|$)/.test(t) || /^-[^-=]*[sfr]/.test(t)) {
        return true;
      }
    } else if (bin === 'cat' || bin === 'head' || bin === 'tail' || bin === 'ls') {
      if (/^--files0-from(=|$)/.test(t) || /^-o.+/.test(t)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Audit `git` command tokens for unsafe global or subcommand flags
 * (attached `-c*`/`-C*`/`-p`, `--paginate`, `--exec-path*`, `--work-tree*`,
 * `--git-dir*`, `--config-env*`, `--output*`, `--ext-diff*`, `--textconv*`).
 *
 * @param {string[]} tokens
 * @returns {{ unsafe: boolean, noPager: boolean, sub: string | null, args: string[] }}
 */
export function hasUnsafeGitFlags(tokens) {
  let noPager = false;
  let sub = null;
  const args = [];
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (!sub) {
      if (t === '--no-pager') {
        noPager = true;
        continue;
      }
      if (
        /^-[cCp]/.test(t) ||
        /^--(paginate|exec-path|work-tree|git-dir|config-env)(=|$)/i.test(t) ||
        /(diff\.external|diff\.textconv|core\.pager|pager\.|alias\.|!)/i.test(t)
      ) {
        return { unsafe: true, noPager, sub, args };
      }
      if (!t.startsWith('-')) {
        sub = t;
      } else {
        args.push(t);
      }
    } else {
      if (
        /^-(o|output)/i.test(t) ||
        /^--(output|output-directory|ext-diff|textconv)(=|$)/i.test(t) ||
        /(diff\.external|diff\.textconv|core\.pager|pager\.|alias\.|!)/i.test(t)
      ) {
        return { unsafe: true, noPager, sub, args };
      }
      args.push(t);
    }
  }
  return { unsafe: false, noPager, sub, args };
}

/**
 * Check whether a tokenized `git` command is a safe read-only invocation.
 *
 * @param {string[]} tokens
 * @returns {boolean}
 */
export function isReadonlyGit(tokens) {
  if (tokens.length < 2) return false;
  const { unsafe, noPager, sub, args } = hasUnsafeGitFlags(tokens);
  if (unsafe || !sub || !['status', 'diff', 'log', 'rev-parse', 'show', 'branch'].includes(sub)) return false;
  if ((sub === 'diff' || sub === 'log' || sub === 'show') && (!args.includes('--no-ext-diff') || !noPager)) return false;
  if (sub === 'branch') return args.every((t) => READONLY_GIT_BRANCH_FLAG_RE.test(t));
  return true;
}

/**
 * Extract path-bearing `--flag=value` RHS values and attached short-flag paths
 * for `FILE_READER_BINS` so workspace escape and secret path guards inspect them.
 *
 * @param {string} bin
 * @param {string[]} tokens
 * @returns {string[]}
 */
export function extractFlagPathArgs(bin, tokens) {
  if (!FILE_READER_BINS.has(bin)) return [];
  const out = [];
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === '--') break;
    if (!t.startsWith('-')) continue;
    const eq = t.indexOf('=');
    if (eq > 0 && eq < t.length - 1) {
      const rhs = t.slice(eq + 1).trim();
      if (rhs) out.push(rhs);
      continue;
    }
    const attached = extractAttachedShortFlagPath(t);
    if (attached) out.push(attached);
  }
  return out;
}
