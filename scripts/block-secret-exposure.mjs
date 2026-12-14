#!/usr/bin/env node
/**
 * PreToolUse/Bash guard: refuse shell commands that would print a secret.
 *
 * Written after ADLC_MANIFEST_KEY — the manifest trust root — was echoed into a
 * session transcript. The command had ALREADY redacted the file's contents; the
 * leak came from a second path nobody was thinking about:
 *
 *     set -x
 *     cat .env.local | sed 's/=.*<REDACTED>/'          # display path: redacted
 *     env $(grep -v '^#' .env.local | xargs) node ...  # trace path: NOT redacted
 *
 * This blocks:
 *   1. shell tracing (`set -x` / `sh -x`) alongside a secrets file or secret env var,
 *   2. expanding a secrets file or secret env var inside `$(...)` or backticks,
 *   3. piping a secrets file into `xargs`, and
 *   4. direct printing of secret env vars or the full environment (`echo $ADLC_*`,
 *      `printf ... $SECRET_KEY`, `printenv`, bare `env`, `export -p`, `declare -p`).
 *
 * FAILS OPEN on malformed hook JSON input, deliberately (pinned by
 * scripts/test/block-secret-exposure.test.mjs). Scans command text linearly in
 * O(N) time without attempting Bash interpreter emulation.
 */

import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SECRET_FILE = /(?:^|[\s'"`/=(<;:|&])\.(?:env(?:[._-][\w.-]+)?|envrc|npmrc|netrc)(?=$|[\s'"`/);:|&<>])|\bid_(?:[rd]sa|ecdsa|ed25519)\b|\.(?:pem|key|p12|pfx)\b|\bcredentials(?:\.\w+)?\b|\bsecrets?\.(?:json|ya?ml|txt|env)\b/;

const SECRET_ENV_VAR = /\b(?:ADLC_(?:MANIFEST|ADMIN|SIGNING)[A-Z0-9_]*|[A-Z0-9_]*(?:API_KEY|SECRET_KEY|PRIVATE_KEY|ACCESS_KEY|AUTH_TOKEN|ACCESS_TOKEN|MANIFEST_KEY|ADMIN_KEY|SIGNING_KEY|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN))\b/;

const SECRET_VAR_REF = /\$\{?([A-Za-z_][A-Za-z0-9_]*)/g;

// `set -x`, `set -ex`, `set -o xtrace`, `bash -x`, `dash -x`, `sh -exc`. Deliberately NOT
// `set +x` (that DISABLES tracing) and not `set -a` (part of SAFE_FORM).
const TRACING = /\bset\s+-[a-wyz]*x|\bset\s+-o\s+xtrace\b|\b(?:ba|da|z|k)?sh\s+-[a-wyz]*x|\b(?:ba|da|z|k)?sh\s+-o\s+xtrace\b/;
const XARGS_PIPE = /\|\s*xargs\b/;

/** The executable safe alternative this guard recommends (pinned allowed in tests). */
export const SAFE_FORM = 'set -a; . ./.env.local; set +a; node tool.mjs';

/**
 * Single-pass O(N) extraction of outermost `$(...)` and backtick substitutions,
 * plus a command view with each outermost substitution replaced by a single
 * inert placeholder token (`__SUB__`) so outer segment analysis stays O(N) and
 * never mis-splits on pipes inside `$(...)`. Fails closed on unclosed `$(`,
 * unclosed backticks, or unmatched `)` after any earlier `$(` (e.g. `case x in x)`).
 */
export function extractSubstitutions(command) {
  const s = String(command ?? '');
  const chunks = [];
  let outer = '';
  let firstDollarStart = -1;
  let lastUnmatchedParen = -1;
  let i = 0;

  while (i < s.length) {
    if (s[i] === '\\' && i + 1 < s.length) {
      outer += s[i] + s[i + 1];
      i += 2;
      continue;
    }
    if (s[i] === '$' && s[i + 1] === '(') {
      if (firstDollarStart === -1) firstDollarStart = i;
      const start = i;
      let depth = 1;
      i += 2;
      while (i < s.length && depth > 0) {
        if (s[i] === '\\' && i + 1 < s.length) { i += 2; continue; }
        if (s[i] === '(') depth += 1;
        else if (s[i] === ')') depth -= 1;
        i += 1;
      }
      if (depth > 0) {
        // Unclosed $( — fail closed through EOF.
        chunks.push(s.slice(start));
        outer += '__SUB__';
        break;
      }
      chunks.push(s.slice(start, i));
      outer += '__SUB__';
      continue;
    }
    if (s[i] === '`') {
      const start = i;
      i += 1;
      while (i < s.length && s[i] !== '`') {
        if (s[i] === '\\' && i + 1 < s.length) { i += 2; continue; }
        i += 1;
      }
      if (i < s.length) i += 1;
      chunks.push(s.slice(start, i));
      outer += '__SUB__';
      continue;
    }
    if (s[i] === ')' && firstDollarStart !== -1) {
      lastUnmatchedParen = i;
    }
    outer += s[i];
    i += 1;
  }
  if (lastUnmatchedParen !== -1) {
    chunks.push(s.slice(firstDollarStart, lastUnmatchedParen + 1));
  }
  return { chunks, outer };
}

const WRAPPER_CMDS = new Set(['command', 'builtin', 'exec', 'time', 'nohup', '!', 'then', 'do', 'else']);
const WRAPPER_WITH_FLAGS = new Set(['command', 'builtin', 'exec', 'time', 'nohup']);
const SHELL_CMDS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh']);
const XTRACE_SHORT_FLAG = /^-[a-wyzA-Z]*x/;
const ENV_VALUE_FLAGS = new Set(['-u', '-C', '--unset', '--chdir']);
const MAX_ENV_SPLITS = 8;
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const BARE_REDIR_OP = /^(?:&>>?|\d*>[>|]?|\d*<&|\d*>&|\d*<<<|\d*<<-?|\d*<>?)$/;
const REDIR_TOKEN = /^(?:&>|\d*[<>])/;

function isSegDelim(s, i) {
  const ch = s[i];
  if (ch === '\n' || ch === '\r' || ch === ';') return true;
  if (ch !== '&' && ch !== '|') return false;
  return !(s[i - 1] === '>' || (ch === '&' && (s[i - 1] === '<' || s[i + 1] === '>')));
}

function splitSegmentsLinear(text) {
  const s = String(text ?? ''); const segs = []; let start = 0;
  for (let i = 0; i < s.length; i += 1) {
    if (isSegDelim(s, i)) { segs.push(s.slice(start, i)); start = i + 1; }
  }
  segs.push(s.slice(start)); return segs;
}

function splitSegmentsQuoteAware(text) {
  const s = String(text ?? ''); const segs = []; let start = 0; let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) { if (ch === '\\' && quote !== "'") i += 1; else if (quote.endsWith(ch)) quote = null; continue; }
    if (ch === '\\') { i += 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch === "'" && s[i - 1] === '$' ? "$'" : ch; continue; }
    if (isSegDelim(s, i)) { segs.push(s.slice(start, i)); start = i + 1; }
  }
  segs.push(s.slice(start)); return segs;
}

function tokenizeSimple(segment, envSplit = false) {
  let start = 0; let end = segment.length;
  while (start < end && /[\s({]/.test(segment[start])) start += 1;
  while (end > start && /[\s)}]/.test(segment[end - 1])) end -= 1;
  const cleaned = segment.slice(start, end);
  if (!cleaned) return [];
  const tokens = []; let cur = ''; let quote = null; let hadQuote = false;
  const flush = () => { if (cur || hadQuote) { tokens.push(cur); cur = ''; hadQuote = false; } };
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        const next = cleaned[i + 1];
        if (next !== undefined) { cur += '"\\$`'.includes(next) ? next : ch + next; i += 1; continue; }
      }
      if (ch === quote) quote = null; else cur += ch;
      continue;
    }
    if (envSplit && ch === '#' && !cur) break;
    if (ch === '\\' && i + 1 < cleaned.length) {
      const next = cleaned[i + 1];
      if (envSplit && next === '_') { flush(); i += 1; continue; }
      if (envSplit && next === 'c') break;
      cur += next; i += 1; continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; hadQuote = true; continue; }
    if (/\s/.test(ch)) { flush(); continue; }
    cur += ch;
  }
  flush(); return tokens;
}

function isRedirToken(tok) {
  return REDIR_TOKEN.test(tok);
}

function stripRedirArgs(rawArgs) {
  const out = [];
  for (let i = 0; i < rawArgs.length; i += 1) {
    if (BARE_REDIR_OP.test(rawArgs[i])) { i += 1; continue; }
    if (isRedirToken(rawArgs[i])) continue;
    out.push(rawArgs[i]);
  }
  return out;
}

function skipPrefixAndWrappers(tokens, idx) {
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (ENV_ASSIGN_RE.test(tok)) { idx += 1; continue; }
    const bare = tok.replace(/^\\/, '');
    if (WRAPPER_CMDS.has(bare)) {
      idx += 1;
      if (WRAPPER_WITH_FLAGS.has(bare)) {
        while (idx < tokens.length) {
          const flag = tokens[idx];
          if (flag === '--') { idx += 1; break; }
          if (bare === 'exec' && flag === '-a') { idx += 2; continue; }
          if (/^-[pPvVcl]+$/.test(flag)) { idx += 1; continue; }
          break;
        }
      }
      continue;
    }
    break;
  }
  return idx;
}

function hasSecretVarReference(segment) {
  for (const m of segment.matchAll(SECRET_VAR_REF)) if (SECRET_ENV_VAR.test(m[1])) return true;
  return false;
}

function envFlagAction(a, tokens, i) {
  if (a === '-S' || a === '--split-string') return i + 1 < tokens.length ? { split: tokens[i + 1], next: i + 2 } : null;
  if (a.startsWith('--split-string=')) return { split: a.slice(15), next: i + 1 };
  if (a.length <= 2 || a[0] !== '-' || a[1] === '-') return null;
  for (let j = 1; j < a.length; j += 1) {
    if (a[j] === 'S') {
      if (j + 1 < a.length) return { split: a.slice(j + 1), next: i + 1 };
      return i + 1 < tokens.length ? { split: tokens[i + 1], next: i + 2 } : null;
    }
    if (a[j] === 'u' || a[j] === 'C') return j + 1 === a.length ? { skip: 2 } : null;
  }
  return null;
}

function unwrapEnvTokens(rawTokens, startPos = 0) {
  let tokens = rawTokens; let pos = startPos; let splits = 0;
  while (pos < tokens.length) {
    pos = skipPrefixAndWrappers(tokens, pos);
    if (pos >= tokens.length || tokens[pos].replace(/^.*\//, '') !== 'env') break;
    let i = pos + 1;
    while (i < tokens.length) {
      const a = tokens[i];
      if (a === '--') { i += 1; break; }
      if (ENV_VALUE_FLAGS.has(a)) { i += 2; continue; }
      const act = envFlagAction(a, tokens, i);
      if (act) {
        if (act.skip) { i += act.skip; continue; }
        if (splits >= MAX_ENV_SPLITS) return { tokens, pos: tokens.length, bareEnv: true, capped: true };
        splits += 1;
        tokens = tokenizeSimple(act.split, true).concat(tokens.slice(act.next));
        i = 0; continue;
      }
      if (a.startsWith('-') || ENV_ASSIGN_RE.test(a) || a === '__SUB__') { i += 1; continue; }
      break;
    }
    if (i >= tokens.length) return { tokens, pos: tokens.length, bareEnv: true, capped: false };
    pos = i;
  }
  return { tokens, pos, bareEnv: false, capped: false };
}

function segmentHasTracing(segment) {
  const { tokens, pos, capped } = unwrapEnvTokens(stripRedirArgs(tokenizeSimple(segment)));
  if (capped) return true;
  if (pos >= tokens.length) return false;
  const cmd = tokens[pos].replace(/^.*\//, '');
  if (cmd !== 'set' && !SHELL_CMDS.has(cmd)) return false;
  const args = tokens.slice(pos + 1);
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--' || (cmd !== 'set' && a === '-c')) break;
    if (a === '-o' || a === '+o') {
      if (a === '-o' && args[i + 1] === 'xtrace') return true;
      i += 1; continue;
    }
    if (a === '-oxtrace' || XTRACE_SHORT_FLAG.test(a)) return true;
    if (!a.startsWith('-') && !a.startsWith('+')) break;
  }
  return false;
}

function segmentPrintsSecret(segment) {
  const { tokens, pos, bareEnv } = unwrapEnvTokens(stripRedirArgs(tokenizeSimple(segment)));
  if (bareEnv) return true;
  if (pos >= tokens.length) return false;
  const cmd = tokens[pos].replace(/^.*\//, '');
  const args = tokens.slice(pos + 1);
  if (cmd === 'set') return args.length === 0;
  if (cmd === 'echo' || cmd === 'printf') return hasSecretVarReference(segment);
  if (cmd === 'printenv') {
    const nonFlags = args.filter((a) => !a.startsWith('-'));
    return nonFlags.length === 0 || nonFlags.some((a) => SECRET_ENV_VAR.test(a));
  }
  if (cmd === 'export') return args.length === 0 || args.some((a) => /^-[a-zA-Z]*p/.test(a));
  if (cmd === 'declare' || cmd === 'typeset') {
    if (!args.some((a) => /^-[a-zA-Z]*p/.test(a))) return false;
    const targets = args.filter((a) => !a.startsWith('-'));
    return targets.length === 0 || targets.some((a) => SECRET_ENV_VAR.test(a));
  }
  return false;
}

function anySegmentIn(text, predicate) {
  return splitSegmentsLinear(text).some(predicate) || splitSegmentsQuoteAware(text).some(predicate);
}

function anySegment(outer, chunks, predicate) {
  if (anySegmentIn(outer, predicate)) return true;
  // Scan substitution interiors linearly, treating nested `$(`, `)`, and `` ` ``
  // as flat segment boundaries so arbitrarily nested `echo $(echo $(printenv))`
  // is checked in O(N) without O(N^2) substring recursion.
  for (const chunk of chunks) {
    const interior = chunk.replace(/^\$\(/, '').replace(/\)$/, '').replace(/^`|`$/g, '').replace(/\$\(|[)`]/g, '\n');
    if (anySegmentIn(interior, predicate)) return true;
  }
  return false;
}

function violations(command) {
  const cmd = String(command ?? '');
  const found = [];
  const { chunks, outer } = extractSubstitutions(cmd);

  if ((TRACING.test(cmd) || anySegment(outer, chunks, segmentHasTracing)) && (SECRET_FILE.test(cmd) || SECRET_ENV_VAR.test(cmd))) {
    found.push(
      'shell tracing (set -x / sh -x) is enabled in a command that references a secrets file or secret variable. '
      + 'xtrace prints every command in its FULLY EXPANDED form, so redacting the display path does not stop '
      + 'the value being printed somewhere else.',
    );
  }

  if (chunks.some((chunk) => SECRET_FILE.test(chunk) || SECRET_ENV_VAR.test(chunk))) {
    found.push(
      'a secrets file or secret variable is expanded through $(...) or backticks into an argument list. '
      + 'argv is visible to xtrace, to `ps`, and to any harness that logs commands.',
    );
  }

  if (XARGS_PIPE.test(cmd) && SECRET_FILE.test(cmd)) {
    found.push(
      'a secrets file is piped into xargs, which turns its contents into arguments. '
      + 'Same exposure as command substitution.',
    );
  }

  if (anySegment(outer, chunks, segmentPrintsSecret)) {
    found.push(
      'the command directly prints a secret environment variable or dumps the full environment '
      + '(echo/printf/printenv/bare env/export -p/declare -p).',
    );
  }

  return found;
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { raw += chunk; });
  process.stdin.on('end', () => {
    let command = '';
    try {
      command = JSON.parse(raw)?.tool_input?.command ?? '';
    } catch {
      process.exit(0); // unparseable input is not a finding — fail open
    }

    const found = violations(command);
    if (found.length === 0) process.exit(0);

    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          `Blocked — this command would expose a secret:\n`
          + found.map((reason) => `  - ${reason}`).join('\n')
          + `\n\nUse instead:\n  ${SAFE_FORM}\n`
          + `  (the value stays in the environment; it never becomes an argument)\n\n`
          + `Drop the tracing flag; env VAR=value cmd prints nothing on its own. `
          + `See AGENTS.md, "ADLC_MANIFEST_KEY: never let it become an argument".`,
      },
    }));
    process.exit(0);
  });
}

function isDirectEntry(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try { return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1); }
  catch { return metaUrl === pathToFileURL(argv1).href; }
}

export { violations };
if (isDirectEntry()) main();
