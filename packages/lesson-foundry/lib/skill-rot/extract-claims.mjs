/**
 * extract-claims.mjs — extract verifiable claims from SKILL.md content.
 *
 * Claim types:
 *  - command: backtick-enclosed or shell-fence tokens whose first word is a command
 *  - path: tokens that look like repo-relative file paths (contain / and an extension)
 *  - script: npm/pnpm/yarn run <name> (and code-context pnpm/yarn <name>) references
 */

import { matchFenceOpen, isFenceClose } from '@adlc/core';
import { parseFrontmatter } from './frontmatter.mjs';

/** Regex to detect obvious placeholder tokens — skip these. */
const PLACEHOLDER_RE = /^<[^>]*>$|^[A-Z][A-Z0-9_]{2,}$/;

/** Regex to detect path-like tokens: contains / and has a file extension. */
const PATH_RE = /^(?:\.\/|\.\.\/|[a-zA-Z0-9_.-]+\/)[^\s'"`,]+\.[a-zA-Z0-9]{1,10}$/;

/** Explicit script invocation (`npm|pnpm|yarn run <name>`) safe in prose and code. */
const EXPLICIT_SCRIPT_REF_RE = /\b(?:npm|pnpm|yarn)\s+run\s+([a-zA-Z0-9_:.-]+)/g;

/** Shorthand script invocation (`pnpm|yarn <name>`) restricted to code contexts only. */
const SHORTHAND_SCRIPT_REF_RE = /\b(?:pnpm|yarn)\s+([a-zA-Z0-9_:.-]+)/g;

/** Built-in pnpm/yarn CLI subcommands that are not package.json scripts when invoked without `run`. */
const PM_SUBCOMMANDS = new Set(
  'add approve-builds audit autoclean bin cache cat-file cat-index check config create dedupe deploy dlx doctor env exec explain fetch find-hash generate-lock-entry global help i ignored-builds import info init install la licenses link list ll ln login logout ls node outdated owner pack patch patch-commit patch-remove policies prune publish rb rebuild remove rm root search server set setup stage store tag team uninstall unlink unplug up update upgrade upgrade-interactive version versions why workspace workspaces run'.split(' '),
);

/** Fenced code-block language tags whose contents represent shell commands. */
const SHELL_FENCE_LANGS = new Set([
  'sh', 'bash', 'zsh', 'shell', 'console', 'fish', 'dash', 'ksh',
  'shellsession', 'terminal', 'cmd', 'powershell', 'pwsh',
]);

/** Shell control-flow reserved keywords that are never standalone binaries. */
const SHELL_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done',
  'case', 'esac', 'in', 'select', 'function', 'time', 'coproc', '{', '}',
]);

const ENV_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]*)(?:\s+|$)/;
const HEREDOC_RE = /(?<!<)<<(?!<)-?\s*(?:\\|['"])?([A-Za-z_][A-Za-z0-9_-]*)['"]?/;
const SHELL_PROMPT_RE = /^\s*(?:\$|>\s)/;
const UNTRUSTED_OPEN_RE = /^<<UNTRUSTED:([A-Z0-9_-]+)(?: \(truncated, showing [^:)]+\))?:([0-9a-f-]+)>>$/;

function endsWithUnescapedBackslash(line) {
  let count = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i -= 1) {
    count += 1;
  }
  return count % 2 === 1;
}

/**
 * Partition Markdown body into prose lines and CommonMark fenced code blocks.
 */
function partitionMarkdown(body) {
  const proseLines = [];
  const fencedBlocks = [];
  let fence = null;
  let untrustedEnd = null;

  for (const rawLine of body.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (untrustedEnd !== null) {
      if (line === untrustedEnd) untrustedEnd = null;
      continue;
    }
    if (fence === null) {
      const untrustedOpen = line.match(UNTRUSTED_OPEN_RE);
      if (untrustedOpen) {
        untrustedEnd = `<<END:${untrustedOpen[1]}:${untrustedOpen[2]}>>`;
        continue;
      }
      const open = matchFenceOpen(line);
      if (open) {
        const strippedLead = line.replace(/^[ ]{0,3}/, '');
        const info = strippedLead.slice(open.len).trim();
        fence = { char: open.char, len: open.len, info, lines: [] };
      } else {
        proseLines.push(line);
      }
    } else if (isFenceClose(line, fence.char, fence.len)) {
      fencedBlocks.push({ info: fence.info, lines: fence.lines });
      fence = null;
    } else {
      fence.lines.push(line);
    }
  }

  if (fence !== null) {
    fencedBlocks.push({ info: fence.info, lines: fence.lines });
  }

  return { proseLines, fencedBlocks };
}

/**
 * CommonMark inline code-span parser for a single prose line.
 * Matches exact-length backtick runs; unclosed runs remain plain prose.
 * Returns `{ spans: string[], outside: string }`.
 */
function parseProseLine(line) {
  const spans = [];
  const outsideParts = [];
  const len = line.length;
  const runsByLen = new Map();
  for (let p = 0; p < len; ) {
    if (line[p] !== '`') {
      const next = line.indexOf('`', p);
      if (next === -1) break;
      p = next;
    }
    let end = p;
    while (end < len && line[end] === '`') end += 1;
    const tickLen = end - p;
    let bucket = runsByLen.get(tickLen);
    if (!bucket) {
      runsByLen.set(tickLen, { positions: [p], cursor: 1 });
    } else {
      bucket.positions.push(p);
    }
    p = end;
  }

  let i = 0;
  while (i < len) {
    if (line[i] !== '`') {
      const nextTick = line.indexOf('`', i);
      if (nextTick === -1) {
        outsideParts.push(line.slice(i));
        break;
      }
      outsideParts.push(line.slice(i, nextTick));
      i = nextTick;
      continue;
    }

    // Count opening backtick run length
    let runEnd = i;
    while (runEnd < len && line[runEnd] === '`') runEnd += 1;
    const tickLen = runEnd - i;

    const bucket = runsByLen.get(tickLen);
    while (bucket.cursor < bucket.positions.length && bucket.positions[bucket.cursor] <= i) {
      bucket.cursor += 1;
    }
    const found = bucket.cursor < bucket.positions.length ? bucket.positions[bucket.cursor] : -1;

    if (found === -1) {
      // Unclosed backtick run is literal prose
      outsideParts.push(line.slice(i, runEnd));
      i = runEnd;
      continue;
    }

    let inner = line.slice(runEnd, found);
    if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ') && inner.trim().length > 0) {
      inner = inner.slice(1, -1);
    }
    const trimmed = inner.trim();
    if (trimmed) spans.push(trimmed);
    outsideParts.push(' ');
    i = found + tickLen;
  }

  return { spans, outside: outsideParts.join('') };
}

function extractScriptRefs(text, add, { allowShorthand }) {
  EXPLICIT_SCRIPT_REF_RE.lastIndex = 0;
  let m;
  while ((m = EXPLICIT_SCRIPT_REF_RE.exec(text)) !== null) {
    const scriptName = m[1];
    if (scriptName && !scriptName.startsWith('-') && !PLACEHOLDER_RE.test(scriptName)) {
      add({ type: 'script', value: scriptName, raw: m[0].trim() });
    }
  }

  if (!allowShorthand) return;

  SHORTHAND_SCRIPT_REF_RE.lastIndex = 0;
  while ((m = SHORTHAND_SCRIPT_REF_RE.exec(text)) !== null) {
    const scriptName = m[1];
    if (
      scriptName &&
      !scriptName.startsWith('-') &&
      !PM_SUBCOMMANDS.has(scriptName) &&
      !PLACEHOLDER_RE.test(scriptName)
    ) {
      add({ type: 'script', value: scriptName, raw: m[0].trim() });
    }
  }
}

/**
 * Extract all claims from a SKILL.md content string.
 * @param {string} content
 * @returns {{ type: 'command'|'path'|'script', value: string, raw: string }[]}
 */
export function extractClaims(content) {
  const claims = [];
  const seen = new Set();

  function add(claim) {
    const key = `${claim.type}:${claim.value}`;
    if (!seen.has(key)) {
      seen.add(key);
      claims.push(claim);
    }
  }

  const { body } = parseFrontmatter(String(content ?? ''));
  const { proseLines, fencedBlocks } = partitionMarkdown(body);

  // --- Prose lines: CommonMark inline spans + explicit prose script refs ---
  for (const line of proseLines) {
    const { spans, outside } = parseProseLine(line);
    for (const span of spans) {
      processInlineCode(span, add);
      extractScriptRefs(span, add, { allowShorthand: true });
    }
    if (outside) {
      extractScriptRefs(outside, add, { allowShorthand: false });
    }
  }

  // --- Fenced code blocks: shell & untagged blocks only ---
  for (const block of fencedBlocks) {
    const lang = (block.info.split(/\s+/)[0] || '').toLowerCase();
    if (lang !== '' && !SHELL_FENCE_LANGS.has(lang)) continue;

    let inContinuation = false;
    let heredocDelim = null;

    for (const rawLine of block.lines) {
      if (heredocDelim !== null) {
        if (rawLine.trim() === heredocDelim) heredocDelim = null;
        continue;
      }
      if (inContinuation) {
        inContinuation = endsWithUnescapedBackslash(rawLine);
        continue;
      }

      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      const hdMatch = rawLine.match(HEREDOC_RE);
      if (hdMatch) heredocDelim = hdMatch[1];

      const hasContinuation = endsWithUnescapedBackslash(rawLine);
      inContinuation = hasContinuation;

      const activeLine = hasContinuation ? trimmed.slice(0, -1).trim() : trimmed;
      if (!activeLine) continue;

      const hasPrompt = SHELL_PROMPT_RE.test(rawLine);
      const afterEnv = stripEnvPrefixes(activeLine);
      if (lang === '' && !hasPrompt && (!afterEnv || !/^[a-z./]/.test(afterEnv))) {
        extractScriptRefs(activeLine, add, { allowShorthand: false });
        continue;
      }

      processCodeLine(activeLine, add);
    }
  }

  return claims;
}

function stripEnvPrefixes(line) {
  let rest = line;
  while (ENV_PREFIX_RE.test(rest)) {
    rest = rest.replace(ENV_PREFIX_RE, '').trimStart();
  }
  return rest;
}

/**
 * Process a single inline code span (from backticks).
 */
function processInlineCode(inner, add) {
  if (PATH_RE.test(inner)) {
    add({ type: 'path', value: inner, raw: inner });
    return;
  }

  const rest = stripEnvPrefixes(inner);
  if (!rest) return;

  const tokens = rest.split(/\s+/);
  const first = tokens[0];
  if (!first || PLACEHOLDER_RE.test(first)) return;
  if (/^['"0-9\-{[]/.test(first) || first.startsWith('-')) return;
  if (SHELL_KEYWORDS.has(first)) return;

  if (PATH_RE.test(first)) {
    add({ type: 'path', value: first, raw: inner });
    return;
  }

  if (/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(first)) {
    add({ type: 'command', value: first, raw: inner });
  }
}

/**
 * Process a line from a shell or untagged fenced code block.
 */
function processCodeLine(line, add) {
  const stripped = line.replace(/^\$\s*/, '').replace(/^>\s*/, '').trim();
  if (!stripped) return;

  const rest = stripEnvPrefixes(stripped);
  if (!rest) return;

  extractScriptRefs(rest, add, { allowShorthand: true });

  if (PATH_RE.test(rest)) {
    add({ type: 'path', value: rest, raw: line });
    return;
  }

  const tokens = rest.split(/\s+/);
  const first = tokens[0];
  if (!first || PLACEHOLDER_RE.test(first)) return;
  if (first.startsWith('-') || /^['"0-9{[]/.test(first)) return;
  if (SHELL_KEYWORDS.has(first)) return;

  if (PATH_RE.test(first)) {
    add({ type: 'path', value: first, raw: line });
    return;
  }

  if (/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(first)) {
    add({ type: 'command', value: first, raw: rest });
  }
}
