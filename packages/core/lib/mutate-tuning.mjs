// Identifier classification and tuning-constant masking for mutation operators.
// Distinguishes discrete boundaries (retries, limit, count, size, index, ...)
// from physical magnitude tuning constants (ms, bytes, timeout, ttl, maxBuffer, ...)
// while never masking zero sentinels (0 -> 1 flips a real branch).

import { scanJsLexemes } from './js-lexer.mjs';

/**
 * Split an identifier into lowercase segments. snake_case, SCREAMING_SNAKE,
 * camelCase, PascalCase, and acronym runs reduce to the same segment list.
 */
export function identifierSegments(name) {
  return String(name)
    .replace(/[_$\d]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((s) => s.toLowerCase());
}

const DISCRETE_TAIL = new Set([
  'retries', 'retry', 'tries', 'attempts', 'attempt', 'count', 'counts',
  'limit', 'limits', 'size', 'sizes', 'length', 'len', 'index', 'idx',
  'offset', 'code', 'codes', 'id', 'ids', 'version', 'port', 'level',
  'priority', 'depth', 'concurrency', 'workers', 'slots', 'page', 'pages',
  'num', 'number', 'numbers', 'items', 'rows', 'lines', 'chars', 'columns',
]);

const MAGNITUDE_UNIT_TAIL = new Set([
  'ms', 'msec', 'msecs', 'milli', 'millis', 'millisecond', 'milliseconds',
  'us', 'usec', 'usecs', 'micro', 'micros', 'microsecond', 'microseconds',
  'ns', 'nsec', 'nsecs', 'nano', 'nanos', 'nanosecond', 'nanoseconds',
  'byte', 'bytes', 'kb', 'mb', 'gb', 'tb', 'kib', 'mib', 'gib', 'tib',
  'kbytes', 'mbytes', 'gbytes',
]);

const TUNING_PHRASES = new Set([
  'timeout', 'delay', 'interval', 'backoff', 'ttl',
  'maxage', 'keepalive', 'maxbuffer', 'highwatermark', 'maxbytes',
]);

/** True when `name` names an unobservable tuning knob rather than a countable boundary. */
export function isTuningIdentifier(name) {
  const segs = identifierSegments(name);
  if (segs.length === 0) return false;
  const tail = segs[segs.length - 1];
  if (DISCRETE_TAIL.has(tail)) return false;
  if (MAGNITUDE_UNIT_TAIL.has(tail)) return true;
  for (let i = 0; i < segs.length; i += 1) {
    let joined = '';
    for (let j = i; j < segs.length; j += 1) {
      joined += segs[j];
      if (TUNING_PHRASES.has(joined)) return true;
    }
  }
  return false;
}

const ASSIGNMENT_RE = /(['"`]?)([A-Za-z_$][\w$]*)\1\s*[:=]\s*(-?\d[\d\s*+\-/_.]*)/g;
const ZERO_VALUE_RE = /^-?0+$/;

/**
 * Blank out comments, strings, templates, regexes, and non-zero tuning assignments
 * while preserving exact line length so indices address the original line.
 */
export function maskTuningAssignments(line, ctx) {
  const hasCodeMask = typeof ctx?.codeMask === 'string';
  const hasCommentFreeMask = typeof ctx?.commentFreeMask === 'string';
  const scan = hasCodeMask && hasCommentFreeMask ? null : scanJsLexemes(line);
  const codeMask = hasCodeMask ? ctx.codeMask : scan.codeMask;
  const commentFreeMask = hasCommentFreeMask ? ctx.commentFreeMask : scan.commentFreeMask;
  const chars = codeMask.split('');

  for (const m of commentFreeMask.matchAll(ASSIGNMENT_RE)) {
    const [full, quote, key, value] = m;
    if (!isTuningIdentifier(key)) continue;
    if (ZERO_VALUE_RE.test(value.trim())) continue;

    const afterKey = m.index + quote.length + key.length + quote.length;
    let sepIdx = -1;
    for (let k = afterKey; k < m.index + full.length; k += 1) {
      const ch = commentFreeMask[k];
      if (ch === ':' || ch === '=') {
        sepIdx = k;
        break;
      }
    }
    // Require the separator to be live code (not inside a string literal).
    if (sepIdx === -1 || (codeMask[sepIdx] !== ':' && codeMask[sepIdx] !== '=')) continue;

    for (let k = m.index; k < m.index + full.length; k += 1) {
      chars[k] = ' ';
    }
  }

  return chars.join('');
}
