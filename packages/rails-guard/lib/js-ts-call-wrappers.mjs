// js-ts-call-wrappers.mjs — Layer-3 O(N)-preserving TypeScript type-assertion
// (`as <Type>`, `satisfies <Type>`) forward and backward scanners for
// parenthesized call-target resolution.

import {
  hasLineTerminatorBetween,
  isIdentCharCode,
  nextNonWsIdx,
  nextWordAt,
  prevNonWsIdx,
  prevWordAt,
  scanWordEnd,
  scanWordStart,
} from './js-context-index.mjs';
import { isGroupingParenOpen, isMemberBefore } from './js-decl-headers.mjs';
import {
  skipTemplateTypeForward,
  skipTypeArgsBack,
  skipTypeArgsForward,
} from './js-ts-types.mjs';

const NON_TYPE_EXPR_WORDS = new Set([
  'function', 'class', 'return', 'throw', 'break', 'continue',
  'if', 'else', 'for', 'while', 'do', 'switch', 'try', 'catch', 'finally',
  'const', 'let', 'var', 'delete', 'await', 'yield', 'export',
]);

const TYPE_EXPR_CONT_WORDS = new Set([
  'extends', 'is', 'asserts', 'readonly', 'keyof', 'typeof', 'new', 'abstract', 'infer', 'unique',
]);

function scanTsTypeExprForward(ctx, startIdx) {
  const { mask, len, matchBracket } = ctx;
  let p = startIdx;
  let sawType = false;
  let expectingType = true;
  let condDepth = 0;
  let lastWord = '';
  let steps = 0;

  while (p < len && steps < 128) {
    steps += 1;
    const ch = mask[p];
    if (ch === ')' || ch === ']' || ch === ',' || ch === ';' || ch === '}') {
      return sawType && !expectingType ? p : -1;
    }
    if (ch === '!' && (p + 1 >= len || mask[p + 1] !== '=')) {
      return sawType && !expectingType ? p : -1;
    }
    if (ch === '=' && p + 1 < len && mask[p + 1] === '>') {
      if (!sawType || expectingType) return -1;
      expectingType = true;
      lastWord = '';
      p = nextNonWsIdx(ctx, p + 2);
      continue;
    }
    if (ch === '<') {
      const closeAngle = skipTypeArgsForward(ctx, p);
      if (closeAngle < 0) return -1;
      if (!expectingType) sawType = true;
      lastWord = '';
      p = nextNonWsIdx(ctx, closeAngle + 1);
      continue;
    }
    if (ch === '(') {
      if (!expectingType && lastWord !== 'import') return -1;
      const close = matchBracket[p];
      if (close < 0) return -1;
      sawType = true;
      expectingType = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, close + 1);
      continue;
    }
    if (ch === '[' || ch === '{') {
      const close = matchBracket[p];
      if (close < 0) return -1;
      sawType = true;
      expectingType = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, close + 1);
      continue;
    }
    if (ch === '|' || ch === '&') {
      if (p + 1 < len && mask[p + 1] === ch) return sawType && !expectingType ? p : -1;
      expectingType = true;
      lastWord = '';
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (ch === '?') {
      if (p + 1 < len && mask[p + 1] === '?') return sawType && !expectingType ? p : -1;
      if (!sawType || expectingType) return -1;
      condDepth += 1;
      expectingType = true;
      lastWord = '';
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (ch === ':') {
      if (!sawType || expectingType) return -1;
      if (condDepth === 0) return p;
      condDepth -= 1;
      expectingType = true;
      lastWord = '';
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (ch === '.') {
      if (!sawType || expectingType) return -1;
      expectingType = true;
      lastWord = '';
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (ch === '-' && expectingType && p + 1 < len
      && mask.charCodeAt(p + 1) >= 48 && mask.charCodeAt(p + 1) <= 57) {
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (ch === '\'' || ch === '"') {
      if (!expectingType) return -1;
      const closeQ = nextNonWsIdx(ctx, p + 1);
      if (closeQ >= len || mask[closeQ] !== ch) return -1;
      sawType = true;
      expectingType = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, closeQ + 1);
      continue;
    }
    if (ch === '`') {
      if (!expectingType) return -1;
      const closeT = skipTemplateTypeForward(ctx, p);
      if (closeT < 0) return -1;
      sawType = true;
      expectingType = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, closeT + 1);
      continue;
    }
    if (isIdentCharCode(mask, p)) {
      const end = scanWordEnd(ctx, p);
      const word = end - p + 1 <= 16 ? mask.slice(p, end + 1) : '';
      if (sawType && !expectingType) {
        if (word === 'as' || word === 'satisfies') return p;
        return -1;
      }
      if (word === 'const' && !sawType) {
        sawType = true;
        expectingType = false;
        lastWord = word;
        p = nextNonWsIdx(ctx, end + 1);
        continue;
      }
      if (word !== '' && NON_TYPE_EXPR_WORDS.has(word)) return -1;
      sawType = true;
      expectingType = TYPE_EXPR_CONT_WORDS.has(word);
      lastWord = word;
      p = nextNonWsIdx(ctx, end + 1);
      continue;
    }
    return -1;
  }
  return -1;
}

/** Memoized forward scanner for the TS type expression after `as` or `satisfies`. */
export function skipTsTypeExprForward(ctx, startIdx) {
  if (!ctx.isTs || startIdx < 0 || startIdx >= ctx.len) return -1;
  const p0 = nextNonWsIdx(ctx, startIdx);
  if (p0 >= ctx.len) return -1;
  const cache = ctx.tsTypeExprEndCache;
  if (cache.has(p0)) return cache.get(p0);
  const res = scanTsTypeExprForward(ctx, p0);
  cache.set(p0, res);
  return res;
}

function skipTemplateTypeBack(ctx, closeTick, floor) {
  const { mask, matchBracket } = ctx;
  let p = prevNonWsIdx(ctx, closeTick - 1);
  let steps = 0;
  while (p > floor && steps < 32) {
    steps += 1;
    const ch = mask[p];
    if (ch === '`') return p;
    if (ch === '}') {
      const openB = matchBracket[p];
      if (openB <= floor || openB === 0 || mask[openB - 1] !== '$') return -1;
      p = prevNonWsIdx(ctx, openB - 2);
      continue;
    }
    return -1;
  }
  return -1;
}

/** Path-compressed O(N)-total forward stepper past TS postfix `!`, `as`, and `satisfies`. */
export function skipTsPostfixAssertionsForward(ctx, startIdx) {
  if (!ctx.isTs || startIdx < 0 || startIdx >= ctx.len) return startIdx;
  const cache = ctx.tsPostfixEndCache;
  if (cache.has(startIdx)) return cache.get(startIdx);
  const { mask, len } = ctx;
  const visited = [];
  let p = startIdx;
  while (p < len) {
    if (cache.has(p)) { p = cache.get(p); break; }
    visited.push(p);
    const ch = mask[p];
    if (ch === '!' && (p + 1 >= len || mask[p + 1] !== '=')
      && !hasLineTerminatorBetween(ctx, prevNonWsIdx(ctx, p - 1), p)) {
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    const kw = nextWordAt(mask, p, 16);
    if ((kw === 'as' || kw === 'satisfies')
      && !hasLineTerminatorBetween(ctx, prevNonWsIdx(ctx, p - 1), p)) {
      const typeEnd = skipTsTypeExprForward(ctx, nextNonWsIdx(ctx, p + kw.length));
      if (typeEnd > p) {
        p = typeEnd;
        continue;
      }
    }
    break;
  }
  for (let i = 0; i < visited.length; i += 1) cache.set(visited[i], p);
  return p;
}

/**
 * Step backward over a `(`/`[`-enclosed TS `as <Type>` or `satisfies <Type>`
 * suffix (e.g., `(test.skip as any)`, `["call" as any]`), returning the token
 * index before `as`/`satisfies`, or `cur` unchanged if not inside a TS assertion.
 */
export function stepBackOverTsAssertion(ctx, cur, floor = -2) {
  if (!ctx.isTs || cur < 0) return cur;
  const { mask, matchBracket } = ctx;
  const enc = ctx.enclosingDelim[cur];
  if (enc < 0 || (mask[enc] !== '(' && mask[enc] !== '[')) return cur;
  const limit = floor >= 0 ? Math.max(enc, floor) : enc;

  let p = cur;
  let steps = 0;
  while (p > limit && steps < 64) {
    steps += 1;
    const ch = mask[p];
    if (ch === ';' || ch === ',' || ch === '(' || ch === '[' || ch === '{') return cur;
    if (ch === ')' || ch === ']' || ch === '}') {
      const open = matchBracket[p];
      if (open <= limit) return cur;
      p = prevNonWsIdx(ctx, open - 1);
      continue;
    }
    if (ch === '>') {
      if (p > limit && mask[p - 1] === '=') {
        p = prevNonWsIdx(ctx, p - 2);
        continue;
      }
      const openAngle = skipTypeArgsBack(ctx, p);
      if (openAngle <= limit) return cur;
      p = prevNonWsIdx(ctx, openAngle - 1);
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const openQ = prevNonWsIdx(ctx, p - 1);
      if (openQ <= limit || mask[openQ] !== ch) return cur;
      p = prevNonWsIdx(ctx, openQ - 1);
      continue;
    }
    if (ch === '`') {
      const openT = skipTemplateTypeBack(ctx, p, limit);
      if (openT <= limit) return cur;
      p = prevNonWsIdx(ctx, openT - 1);
      continue;
    }
    if (isIdentCharCode(mask, p)) {
      const ws = scanWordStart(ctx, p);
      const word = p - ws + 1 <= 16 ? mask.slice(ws, p + 1) : '';
      if ((word === 'as' || word === 'satisfies') && !isMemberBefore(ctx, ws)) {
        return prevNonWsIdx(ctx, ws - 1);
      }
      if (word !== '' && NON_TYPE_EXPR_WORDS.has(word)) {
        if (word === 'const') {
          const prevW = prevWordAt(mask, prevNonWsIdx(ctx, ws - 1), 16);
          if (prevW === 'as') {
            p = prevNonWsIdx(ctx, ws - 1);
            continue;
          }
        }
        return cur;
      }
      p = prevNonWsIdx(ctx, ws - 1);
      continue;
    }
    if (ch === '|' || ch === '&' || ch === '?') {
      if (p > limit && mask[p - 1] === ch) return cur;
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    if (ch === '.' || ch === ':' || ch === '-') {
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    return cur;
  }
  return cur;
}

/** Path-compressed O(N)-total backward stepper past TS postfix `!`, `as`, and `satisfies`. */
export function stepBackOverTsPostfixes(ctx, cur, floor = 0) {
  if (!ctx.isTs || cur <= floor) return cur;
  const { mask } = ctx;
  const enc = ctx.enclosingDelim[cur];
  const canCache = enc >= 0 && (mask[enc] === '(' || mask[enc] === '[')
    && floor <= nextNonWsIdx(ctx, enc + 1);
  const cache = canCache ? ctx.tsPostfixBackCache : null;
  if (cache && cache.has(cur)) return cache.get(cur);
  const visited = [];
  const lim = canCache ? enc : floor;
  let p = cur;
  let steps = 0;
  while (p > lim && (canCache || steps < 16)) {
    steps += 1;
    if (cache && cache.has(p)) { p = cache.get(p); break; }
    if (cache) visited.push(p);
    if (mask[p] === '!') {
      const next = prevNonWsIdx(ctx, p - 1);
      if (next < p && next >= floor) { p = next; continue; }
      break;
    }
    const next = stepBackOverTsAssertion(ctx, p, floor);
    if (next < p && next >= floor) { p = next; continue; }
    break;
  }
  if (cache) {
    for (let i = 0; i < visited.length; i += 1) cache.set(visited[i], p);
  }
  return p;
}

/** Unwrap trailing TS postfixes (`!`, `as`, `satisfies`) and grouping parens inside `[lo..hi]`. */
export function unwrapBracketExprEnd(ctx, hi, lo) {
  const { mask, matchBracket } = ctx;
  let effHi = hi;
  let effLo = lo;
  for (let unwrap = 0; effHi > effLo && unwrap < 32; unwrap += 1) {
    if (ctx.isTs) {
      const afterTs = stepBackOverTsPostfixes(ctx, effHi, effLo);
      if (afterTs < effHi) { effHi = afterTs; continue; }
    }
    if (mask[effHi] === ')') {
      const openP = matchBracket[effHi];
      if (openP >= effLo && isGroupingParenOpen(ctx, openP)) {
        effLo = nextNonWsIdx(ctx, openP + 1);
        effHi = prevNonWsIdx(ctx, effHi - 1);
        continue;
      }
    }
    break;
  }
  return { hi: effHi, lo: effLo };
}
