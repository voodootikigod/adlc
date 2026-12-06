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
    .replace(/([A-Z])(?=[A-Z][a-z])/g, '$1 ')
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

let MIN_TUNING_PHRASE_LEN = Infinity;
let MAX_TUNING_PHRASE_LEN = 0;
const TUNING_FIRST_CHARS = new Set();
for (const phrase of TUNING_PHRASES) {
  if (phrase.length < MIN_TUNING_PHRASE_LEN) MIN_TUNING_PHRASE_LEN = phrase.length;
  if (phrase.length > MAX_TUNING_PHRASE_LEN) MAX_TUNING_PHRASE_LEN = phrase.length;
  TUNING_FIRST_CHARS.add(phrase[0]);
}

/** True when `name` names an unobservable tuning knob rather than a countable boundary. */
export function isTuningIdentifier(name) {
  const segs = identifierSegments(name);
  if (segs.length === 0) return false;
  const tail = segs[segs.length - 1];
  if (DISCRETE_TAIL.has(tail)) return false;
  if (MAGNITUDE_UNIT_TAIL.has(tail)) return true;
  for (let i = 0; i < segs.length; i += 1) {
    if (!TUNING_FIRST_CHARS.has(segs[i][0])) continue;
    let joined = '';
    for (let j = i; j < segs.length; j += 1) {
      joined += segs[j];
      if (joined.length > MAX_TUNING_PHRASE_LEN) break;
      if (joined.length >= MIN_TUNING_PHRASE_LEN && TUNING_PHRASES.has(joined)) return true;
    }
  }
  return false;
}

const ZERO_VALUE_RE = /^-?0+$/;

function isIdentStartCode(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentCharCode(c) {
  return isIdentStartCode(c) || (c >= 48 && c <= 57);
}

function isWsChar(ch) {
  return ch === ' ' || ch === '\t' || /\s/.test(ch);
}

function isNumericTailChar(ch) {
  const c = ch.charCodeAt(0);
  if ((c >= 48 && c <= 57) || c === 32 || c === 9 || c === 42 || c === 43 || c === 45 || c === 47 || c === 95 || c === 46) {
    return true;
  }
  return /\s/.test(ch);
}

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
  const len = codeMask.length;
  let minLeftBound = 0;

  for (let i = 0; i < len; i += 1) {
    const sep = codeMask[i];
    if (sep !== ':' && sep !== '=') continue;

    let r = i + 1;
    while (r < len && isWsChar(commentFreeMask[r])) r += 1;
    const valStart = r;
    if (r < len && commentFreeMask[r] === '-') r += 1;
    if (r >= len || commentFreeMask.charCodeAt(r) < 48 || commentFreeMask.charCodeAt(r) > 57) {
      minLeftBound = i + 1;
      if (valStart > i + 1) i = valStart - 1;
      continue;
    }
    r += 1;
    while (r < len && isNumericTailChar(commentFreeMask[r])) r += 1;
    const valEnd = r;

    let l = i - 1;
    while (l >= minLeftBound && isWsChar(commentFreeMask[l])) l -= 1;
    let matchStart = -1;
    let key = '';
    if (l >= minLeftBound) {
      const ch = commentFreeMask[l];
      if (ch === "'" || ch === '"' || ch === '`') {
        const idEnd = l;
        let idStart = idEnd;
        while (idStart > minLeftBound && isIdentCharCode(commentFreeMask.charCodeAt(idStart - 1))) idStart -= 1;
        if (
          idStart < idEnd &&
          isIdentStartCode(commentFreeMask.charCodeAt(idStart)) &&
          idStart - 1 >= minLeftBound &&
          commentFreeMask[idStart - 1] === ch
        ) {
          key = commentFreeMask.slice(idStart, idEnd);
          matchStart = idStart - 1;
        }
      } else if (isIdentCharCode(ch.charCodeAt(0))) {
        const idEnd = l + 1;
        let idStart = idEnd;
        while (idStart > minLeftBound && isIdentCharCode(commentFreeMask.charCodeAt(idStart - 1))) idStart -= 1;
        if (idStart < idEnd && isIdentStartCode(commentFreeMask.charCodeAt(idStart))) {
          key = commentFreeMask.slice(idStart, idEnd);
          matchStart = idStart;
        }
      }
    }

    if (matchStart !== -1 && isTuningIdentifier(key)) {
      const value = commentFreeMask.slice(valStart, valEnd).trim();
      if (!ZERO_VALUE_RE.test(value)) {
        for (let k = matchStart; k < valEnd; k += 1) chars[k] = ' ';
      }
    }

    minLeftBound = valEnd;
    i = valEnd - 1;
  }

  return chars.join('');
}
