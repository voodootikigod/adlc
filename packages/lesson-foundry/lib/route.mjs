// Routing logic for lesson-foundry — pure functions.
// Given a cluster of findings, decide the cheapest permanent defense.

import { sha256 } from '@adlc/core';

// Categories that route to SKILL
const SKILL_CATEGORIES = new Set(['convention', 'pattern', 'architecture', 'style']);

// Recognizable marker patterns: TODO, FIXME, #noqa, eslint-disable, etc.
const MARKER_RE = /\b(todo|fixme|hack|noqa|eslint-disable|@ts-ignore|suppress|eslint-enable)\b/i;

const WORD_CHAR_RE = /[A-Za-z0-9_]/;
const MAX_QUOTED_LEN = 80;

/**
 * Extract the first valid quoted literal from a single string in linear O(N) time.
 *
 * Rules:
 * - Matching quote delimiters only (`"..."`, `'...'`, `` `...` ``).
 * - Single line only (never spans `\r` or `\n`).
 * - Handles backslash escapes (`\"`, `\'`, `\\`) and nested different quotes (`"it's ok"`, `` `eval("x")` ``).
 * - Single quotes require non-word boundaries outside both delimiters so English
 *   contractions and possessives (`don't`, `user's`, `users'`) never trigger lint routing.
 * - Multi-backtick runs (`` `` ``, ```` ``` ````) are skipped so fenced code markers
 *   are never mistaken for inline code literals.
 * - Inner literal length must be in `1..80`.
 *
 * @param {string} text
 * @returns {string|null}
 */
export function extractQuotedLiteral(text) {
  if (typeof text !== 'string' || text.length < 3) return null;
  const len = text.length;
  let doubleQuoteSkipUntil = -1;
  let singleQuoteSkipUntil = -1;
  let backtickSkipUntil = -1;

  for (let i = 0; i < len; i++) {
    const ch = text[i];

    if (ch === '"') {
      if (i < doubleQuoteSkipUntil) continue;
      let buf = '';
      let tooLong = false;
      let closed = false;
      let j = i + 1;
      for (; j < len; j++) {
        const c = text[j];
        if (c === '\r' || c === '\n') break;
        if (c === '\\' && j + 1 < len && text[j + 1] !== '\r' && text[j + 1] !== '\n') {
          const next = text[j + 1];
          if (!tooLong) {
            buf += next === '"' || next === '\\' ? next : `\\${next}`;
            if (buf.length > MAX_QUOTED_LEN) tooLong = true;
          }
          j += 1;
          continue;
        }
        if (c === '"') {
          if (!tooLong && buf.length >= 1) return buf;
          i = j;
          closed = true;
          break;
        }
        if (!tooLong) {
          buf += c;
          if (buf.length > MAX_QUOTED_LEN) tooLong = true;
        }
      }
      if (!closed) doubleQuoteSkipUntil = j;
      continue;
    }

    if (ch === "'") {
      if (i < singleQuoteSkipUntil) continue;
      if (i > 0 && WORD_CHAR_RE.test(text[i - 1])) continue;
      let buf = '';
      let tooLong = false;
      let closed = false;
      let hitContraction = false;
      let j = i + 1;
      for (; j < len; j++) {
        const c = text[j];
        if (c === '\r' || c === '\n') break;
        if (c === '\\' && j + 1 < len && text[j + 1] !== '\r' && text[j + 1] !== '\n') {
          const next = text[j + 1];
          if (!tooLong) {
            buf += next === "'" || next === '\\' ? next : `\\${next}`;
            if (buf.length > MAX_QUOTED_LEN) tooLong = true;
          }
          j += 1;
          continue;
        }
        if (c === "'") {
          if (j + 1 < len && WORD_CHAR_RE.test(text[j + 1])) {
            hitContraction = true;
            break;
          }
          if (!tooLong && buf.length >= 1) return buf;
          i = j;
          closed = true;
          break;
        }
        if (!tooLong) {
          buf += c;
          if (buf.length > MAX_QUOTED_LEN) tooLong = true;
        }
      }
      if (!closed && !hitContraction) singleQuoteSkipUntil = j;
      continue;
    }

    if (ch === '`') {
      if (i + 1 < len && text[i + 1] === '`') {
        while (i + 1 < len && text[i + 1] === '`') i += 1;
        continue;
      }
      if (i < backtickSkipUntil) continue;
      let buf = '';
      let tooLong = false;
      let closed = false;
      let hitMultiTick = false;
      let j = i + 1;
      for (; j < len; j++) {
        const c = text[j];
        if (c === '\r' || c === '\n') break;
        if (c === '`') {
          if (j + 1 < len && text[j + 1] === '`') {
            hitMultiTick = true;
            break;
          }
          if (!tooLong && buf.length >= 1) return buf;
          i = j;
          closed = true;
          break;
        }
        if (!tooLong) {
          buf += c;
          if (buf.length > MAX_QUOTED_LEN) tooLong = true;
        }
      }
      if (!closed && !hitMultiTick) backtickSkipUntil = j;
    }
  }

  return null;
}

/**
 * Determine whether a cluster should route to LINT.
 * A cluster routes to LINT if any member's desc or evidence field contains:
 * - A quoted literal string
 * - A recognizable marker pattern
 *
 * findings: array of finding objects belonging to this cluster.
 */
export function shouldRouteLint(findings) {
  for (const f of findings ?? []) {
    for (const field of [f?.desc, f?.evidence]) {
      if (typeof field !== 'string' || !field) continue;
      if (extractQuotedLiteral(field) !== null || MARKER_RE.test(field)) return true;
    }
  }
  return false;
}

/**
 * Determine route for a cluster.
 * Priority: LINT > SKILL > SPEC-GAP
 * Returns 'lint' | 'skill' | 'spec-gap'
 */
export function routeCluster(findings) {
  if (shouldRouteLint(findings)) return 'lint';

  // Check if any finding's category maps to SKILL
  for (const f of findings) {
    const cat = (f.category ?? '').toLowerCase().trim();
    if (SKILL_CATEGORIES.has(cat)) return 'skill';
  }

  return 'spec-gap';
}

/**
 * Canonical JSON of an object with keys sorted at every level, so a finding's
 * hash never depends on the order its fields happened to be recorded in.
 */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

/**
 * Content-stable hash of a single finding, derived only from its own recorded
 * fields — nothing a human does to a scaffolded lesson can move it.
 */
export function findingHash(finding) {
  return sha256(canonicalJson(finding ?? null));
}

/**
 * The cluster's MEMBER KEYS — the durable banking identity.
 */
export function clusterMembers(findings) {
  return (findings ?? []).filter(Boolean).map((f) => findingHash(f).slice(0, 12)).sort();
}

/**
 * Informational, human-facing cluster key. Retained so lessons banked before the
 * overlap scheme keep being credited, and for `--json` output — but it is NOT the
 * banking identity (see clusterMembers for why a derived key cannot be stable).
 */
export function clusterId(findings) {
  const list = (findings ?? []).filter(Boolean);
  if (list.length === 0) return sha256('adlc-cluster-v2\n').slice(0, 16);
  const founding = list
    .map((f) => ({ ts: String(f?.ts ?? ''), hash: findingHash(f) }))
    .sort((x, y) => (x.ts < y.ts ? -1 : x.ts > y.ts ? 1 : (x.hash < y.hash ? -1 : x.hash > y.hash ? 1 : 0)))[0];
  return sha256(`adlc-cluster-v2\n${founding.hash}`).slice(0, 16);
}

/**
 * Generate a slug/name for a cluster from its sample finding.
 * Used as file basename.
 */
export function clusterName(findings) {
  const desc = findings[0]?.desc ?? 'unnamed';
  return desc
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'cluster';
}

/**
 * Extract the most prominent quoted literal or marker keyword from findings
 * (for lint pattern generation).
 * Priority: quoted literal > marker keyword > null
 */
export function extractLiteralPattern(findings) {
  // First try quoted literals, scanning desc and evidence separately.
  for (const f of findings ?? []) {
    for (const field of [f?.desc, f?.evidence]) {
      if (typeof field !== 'string' || !field) continue;
      const lit = extractQuotedLiteral(field);
      if (lit !== null) return lit;
    }
  }
  // Fallback: extract recognizable marker keyword.
  for (const f of findings ?? []) {
    for (const field of [f?.desc, f?.evidence]) {
      if (typeof field !== 'string' || !field) continue;
      const match = field.match(MARKER_RE);
      if (match) return match[1].toUpperCase();
    }
  }
  return null;
}

/**
 * Escape a string for use in a regex (grep pattern).
 */
export function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
