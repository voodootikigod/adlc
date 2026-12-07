// command-flags.mjs — strict safe-binary and git read-only flag auditing for
// command-verify.mjs (keeping command-verify.mjs < 350L and gemini-guard < 400L).

import { shellTokens } from '@adlc/core';
import { decodeBashAnsiCQuotes, tokenizeCommand } from './bash-shell-decode.mjs';

export { decodeBashAnsiCQuotes } from './bash-shell-decode.mjs';
export {
  GITATTRIBUTES_PATH_RE,
  GITATTRIBUTES_SHELL_RE,
  hasGitattributesShellAccess,
  hasTrustRootGlobAccess,
} from './gitattributes-glob.mjs';

const FILE_READER_BINS = new Set(['cat', 'head', 'tail', 'ls', 'grep', 'rg']);
const READONLY_GIT_BRANCH_FLAG_RE = /^(?:-[arvli]+|--(?:all|remotes|verbose|list|show-current|merged|no-merged|contains|no-contains|points-at|ignore-case|omit-empty|color|no-color|abbrev|no-abbrev|column|no-column)|--(?:merged|no-merged|contains|no-contains|points-at|sort|format|color|abbrev|column)=.*)$/;
const READONLY_DATE_LONG_FLAG_RE = /^--(?:utc|universal|iso-8601|rfc-email|rfc-822|rfc-2822|rfc-3339|resolution|debug|date|help|version)(?:=|$)/;
const READONLY_DATE_VALUE_LONG_FLAGS = new Set(['--date', '--rfc-3339']);

/**
 * Returns true when `token` is `--<prefix>` (with or without `=value`) where
 * `<prefix>` is a prefix of `flagName` (without leading `--`) of length >= `minLen`.
 * Catches GNU `getopt_long` unambiguous prefix abbreviations without colliding
 * with longer safe flags (e.g. `isLongFlagPrefix('--pretty', 'pre', 2)` is false).
 */
function isLongFlagPrefix(token, flagName, minLen = 1) {
  if (typeof token !== 'string' || !token.startsWith('--')) return false;
  const eq = token.indexOf('=');
  const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
  return name.length >= minLen && name.length <= flagName.length && flagName.startsWith(name);
}

/**
 * Strict read-only allowlist audit for GNU/POSIX `date`:
 * - Long flags must match an explicit read-only allowlist (blocks `--s`, `--se`,
 *   `--set`, `--f`, `--fi`, `--fil`, `--file`, `--r`, `--re`, `--ref*`, etc.).
 * - Short flags only allow `-u`, `-R`, `-I[fmt]`, `-d [arg]` (blocks `-s`/`-f`/`-r`).
 * - Positional args must start with `+` (blocks POSIX `date 010100002020` and
 *   `date -- 010100002020` clock-setting).
 */
function hasUnsafeDateArgs(tokens) {
  let endOfOpts = false;
  let expectsValue = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (expectsValue) {
      expectsValue = false;
      continue;
    }
    if (!endOfOpts && t === '--') {
      endOfOpts = true;
      continue;
    }
    if (!endOfOpts && t.startsWith('--')) {
      if (!READONLY_DATE_LONG_FLAG_RE.test(t)) return true;
      if (READONLY_DATE_VALUE_LONG_FLAGS.has(t)) expectsValue = true;
      continue;
    }
    if (!endOfOpts && t.startsWith('-') && t.length > 1) {
      if (/^-[uR]*I(?:date|hours|minutes|seconds|ns)?$/.test(t)) continue;
      if (/^-[^-=]*[sfr]/.test(t)) return true;
      if (/^-[uR]+$/.test(t)) continue;
      if (/^-[uR]*d$/.test(t)) {
        expectsValue = true;
        continue;
      }
      if (/^-[uR]*d.+$/.test(t)) continue;
      return true;
    }
    if (!t.startsWith('+')) return true;
  }
  return false;
}

/**
 * Extract an attached path payload from a single-dash short-flag token
 * (e.g. `-0f/etc/passwd` -> `/etc/passwd`, `-C../secret` -> `../secret`).
 */
export function extractAttachedShortFlagPath(token) {
  if (typeof token !== 'string' || !token.startsWith('-') || token.startsWith('--')) return null;
  const idx = token.search(/(?:[/\\~]|\.\.)/);
  return idx > 1 ? (token.slice(idx).trim() || null) : null;
}

/**
 * Audit flags passed to a SAFE_BINS executable (`rg`, `grep`, `printf`, `date`,
 * `cat`, `head`, `tail`, `ls`, etc.) in read-only shell classification.
 */
export function hasUnsafeSafeBinFlags(bin, tokens) {
  if (bin === 'date') return hasUnsafeDateArgs(tokens);
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === '--') break;
    if (!t.startsWith('-')) continue;
    const tl = t.toLowerCase();

    if (/^-o$/i.test(t) || isLongFlagPrefix(tl, 'output', 3) || isLongFlagPrefix(tl, 'output-directory', 7)) {
      return true;
    }

    if (bin === 'rg') {
      if (
        isLongFlagPrefix(t, 'pre', 2) ||
        isLongFlagPrefix(t, 'pre-glob', 4) ||
        isLongFlagPrefix(t, 'hostname-bin', 2) ||
        isLongFlagPrefix(t, 'file', 2) ||
        isLongFlagPrefix(t, 'files-from', 7) ||
        isLongFlagPrefix(t, 'ignore-file', 8) ||
        isLongFlagPrefix(t, 'ignore-file-case-insensitive', 8) ||
        isLongFlagPrefix(t, 'search-zip', 7) ||
        isLongFlagPrefix(t, 'follow', 2) ||
        /^-[^-=]*[fzL]/.test(t)
      ) {
        return true;
      }
    } else if (bin === 'grep') {
      if (
        isLongFlagPrefix(t, 'file', 1) ||
        (isLongFlagPrefix(t, 'exclude-from', 2) && !/^--(exclude|exclude-dir|extended-regexp)(=|$)/.test(t)) ||
        isLongFlagPrefix(t, 'devices', 2) ||
        isLongFlagPrefix(t, 'dereference-recursive', 3) ||
        /^-[^-=]*[fDR]/.test(t)
      ) {
        return true;
      }
    } else if (bin === 'printf') {
      if (/^-[^-=]*v/.test(t)) return true;
    } else if (bin === 'cat' || bin === 'head' || bin === 'tail' || bin === 'ls') {
      if (isLongFlagPrefix(t, 'files0-from', 6) || /^-o.+/.test(t)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Audit `git` command tokens for unsafe global or subcommand flags (incl. GNU/git
 * parse-options prefix abbreviations).
 */
export function hasUnsafeGitFlags(tokens) {
  let noPager = false;
  let sub = null;
  const args = [];
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    const tl = t.toLowerCase();
    if (!sub) {
      if (t === '--no-pager') {
        noPager = true;
        continue;
      }
      if (
        /^-[cCp]/.test(t) ||
        isLongFlagPrefix(tl, 'paginate', 3) ||
        isLongFlagPrefix(tl, 'exec-path', 3) ||
        isLongFlagPrefix(tl, 'work-tree', 3) ||
        isLongFlagPrefix(tl, 'git-dir', 3) ||
        isLongFlagPrefix(tl, 'config-env', 3) ||
        isLongFlagPrefix(tl, 'attr-source', 4) ||
        isLongFlagPrefix(tl, 'namespace', 4) ||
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
        isLongFlagPrefix(tl, 'output', 3) ||
        isLongFlagPrefix(tl, 'output-directory', 7) ||
        isLongFlagPrefix(tl, 'ext-diff', 4) ||
        isLongFlagPrefix(tl, 'textconv', 5) ||
        /(diff\.external|diff\.textconv|core\.pager|pager\.|alias\.|!)/i.test(t)
      ) {
        return { unsafe: true, noPager, sub, args };
      }
      args.push(t);
    }
  }
  return { unsafe: false, noPager, sub, args };
}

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

const unquote = (s) => (((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) && s.length >= 2) ? s.slice(1, -1) : s;

export function collectShellCandidateTokens(cmd) {
  const dec = decodeBashAnsiCQuotes(cmd);
  const srcs = dec !== cmd ? [cmd, dec] : [cmd];
  const items = [];
  for (const src of srcs) {
    let expectingCmd = true;
    for (const raw of tokenizeCommand(src)) {
      if (!raw || raw.length > 4096) continue;
      if (/^(;|&&|\|\||\|)$/.test(raw)) { expectingCmd = true; continue; }
      const outRedir = /^[0-9]*>+/.test(raw);
      if (!outRedir && expectingCmd && /^[A-Za-z_][A-Za-z0-9_]*=/.test(raw)) {
        const rhs = raw.slice(raw.indexOf('=') + 1).trim();
        if (rhs) items.push({ rawToken: rhs, isOutRedirect: false, isCommandToken: false });
        continue;
      }
      const hadFlag = /^--?[a-zA-Z0-9_-]+=/.test(raw);
      const cleaned = unquote(raw.replace(/^[0-9]*[><]+/, '').replace(/^--?[a-zA-Z0-9_-]+=/, '').trim());
      if (!cleaned) continue;
      if (cleaned.startsWith('-')) {
        const att = extractAttachedShortFlagPath(cleaned);
        if (att) items.push({ rawToken: att, isOutRedirect: false, isCommandToken: false });
        continue;
      }
      const isCommandToken = expectingCmd && !outRedir && !hadFlag;
      if (isCommandToken) expectingCmd = false;
      items.push({ rawToken: cleaned, isOutRedirect: outRedir, isCommandToken });
    }
    for (const rm of src.match(/(?<![><])[><]+(?![><])\s*(?!\s)([^<>&|;\s]+)/g) ?? []) {
      const target = unquote(rm.replace(/^[0-9]*[><]+\s*/, '').trim());
      if (target) items.push({ rawToken: target, isOutRedirect: rm.includes('>'), isCommandToken: false });
    }
  }
  const seen = new Set(items.map((it) => it.rawToken));
  for (const src of srcs) {
    for (const st of shellTokens(src)) {
      if (st && st.length <= 4096 && !st.startsWith('-') && !seen.has(st)) {
        seen.add(st);
        items.push({ rawToken: st, isOutRedirect: false, isCommandToken: false });
      }
    }
  }
  const uniq = new Set(); return items.filter((it) => { const k = `${it.isOutRedirect ? 1 : 0}${it.isCommandToken ? 1 : 0}\0${it.rawToken}`; if (uniq.has(k)) return false; uniq.add(k); return true; });
}
