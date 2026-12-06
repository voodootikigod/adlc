// js-ts-types.mjs — pure leaf O(1)-amortized TypeScript type-argument walker,
// type-alias literal classifier, and memoized TS return-type terminator scanner.

import {
  hasLineTerminatorBetween,
  isIdentCharCode,
  nextNonWsIdx,
  prevNonWsIdx,
  prevWordAt,
  scanWordEnd,
  scanWordStart,
} from './js-context-index.mjs';
import { isMemberBefore } from './js-decl-headers.mjs';

const NON_TS_RETURN_TYPE_WORDS = new Set([
  'function', 'class', 'return', 'throw', 'break', 'continue',
  'if', 'else', 'for', 'while', 'do', 'switch', 'try', 'catch', 'finally',
  'const', 'let', 'var', 'delete', 'await', 'yield', 'export',
]);

const TYPE_CONTINUATION_WORDS = new Set([
  'extends', 'is', 'asserts', 'readonly', 'keyof', 'typeof', 'new', 'abstract', 'infer', 'unique',
]);

/** Walk backward from closing `>` of TS type arguments `<...>` to matching `<`. */
export function skipTypeArgsBack(ctx, closeAngleIdx) {
  if (!ctx.isTs || closeAngleIdx < 0 || ctx.mask[closeAngleIdx] !== '>') return -1;
  const { mask, matchBracket } = ctx;
  let depth = 1;
  let p = prevNonWsIdx(ctx, closeAngleIdx - 1);
  let steps = 0;

  while (p >= 0 && steps < 64) {
    steps += 1;
    const ch = mask[p];
    if (ch === ';') return -1;
    if (ch === '>') {
      if (p > 0 && mask[p - 1] === '=') {
        p = prevNonWsIdx(ctx, p - 2);
      } else {
        depth += 1;
        p = prevNonWsIdx(ctx, p - 1);
      }
      continue;
    }
    if (ch === '<') {
      depth -= 1;
      if (depth === 0) return p;
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const open = matchBracket[p];
      if (open < 0) return -1;
      p = prevNonWsIdx(ctx, open - 1);
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const openQ = prevNonWsIdx(ctx, p - 1);
      if (openQ < 0 || openQ >= p || mask[openQ] !== ch) return -1;
      p = prevNonWsIdx(ctx, openQ - 1);
      continue;
    }
    if (isIdentCharCode(mask, p)) {
      p = prevNonWsIdx(ctx, scanWordStart(ctx, p) - 1);
      continue;
    }
    if (ch === ',' || ch === '.' || ch === '|' || ch === '&' || ch === '?' || ch === ':'
      || ch === '=' || ch === '!' || ch === '-' || ch === '+' || ch === '*') {
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    return -1;
  }
  return -1;
}

/** True iff `openBraceIdx` opens a TS `type Name[<T>] = { ... }` alias body. */
export function isTsTypeLiteralBrace(ctx, openBraceIdx) {
  if (!ctx.isTs || openBraceIdx < 0 || ctx.mask[openBraceIdx] !== '{') return false;
  const { mask } = ctx;
  const eqIdx = prevNonWsIdx(ctx, openBraceIdx - 1);
  if (eqIdx < 0 || mask[eqIdx] !== '=') return false;
  if (eqIdx > 0) {
    const prevEq = mask[eqIdx - 1];
    if (prevEq === '=' || prevEq === '!' || prevEq === '<' || prevEq === '>') return false;
  }
  let p = prevNonWsIdx(ctx, eqIdx - 1);
  if (p >= 0 && mask[p] === '>') {
    const openAngle = skipTypeArgsBack(ctx, p);
    if (openAngle < 0) return false;
    p = prevNonWsIdx(ctx, openAngle - 1);
  }
  if (p < 0 || !isIdentCharCode(mask, p)) return false;
  const nameStart = scanWordStart(ctx, p);
  const kwEnd = prevNonWsIdx(ctx, nameStart - 1);
  if (kwEnd < 0 || hasLineTerminatorBetween(ctx, kwEnd, nameStart)) return false;
  if (prevWordAt(mask, kwEnd, 16) !== 'type') return false;
  return !isMemberBefore(ctx, kwEnd - 3);
}

function scanTsReturnTypeEndUncached(ctx, colonIdx) {
  const { mask, len, matchBracket } = ctx;
  let p = nextNonWsIdx(ctx, colonIdx + 1);
  let sawTypeToken = false;
  let expectingType = true;
  let angleDepth = 0;
  let justJumpedParen = false;
  let lastWord = '';
  let steps = 0;

  while (p < len && steps < 256) {
    steps += 1;
    const ch = mask[p];
    if (ch === '=' && mask[p + 1] === '>') {
      if (angleDepth === 0 && sawTypeToken && !expectingType && !justJumpedParen) {
        return { kind: 'arrow', idx: p };
      }
      expectingType = true;
      justJumpedParen = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, p + 2);
      continue;
    }
    if (ch === '{') {
      if (angleDepth === 0 && sawTypeToken && !expectingType) {
        return { kind: 'brace', idx: p };
      }
      const close = matchBracket[p];
      if (close < 0) return null;
      sawTypeToken = true;
      expectingType = false;
      justJumpedParen = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, close + 1);
      continue;
    }
    if (ch === ';') {
      return angleDepth === 0 && sawTypeToken && !expectingType ? { kind: 'semi', idx: p } : null;
    }
    if (ch === '}') {
      return angleDepth === 0 && sawTypeToken && !expectingType ? { kind: 'close-brace', idx: p } : null;
    }
    if (ch === ',' && angleDepth === 0) {
      return sawTypeToken && !expectingType ? { kind: 'comma', idx: p } : null;
    }
    if (ch === ')' || ch === '=') return null;
    if (ch === '(') {
      if (lastWord === 'async' || (!expectingType && lastWord !== 'import' && angleDepth === 0)) return null;
      const close = matchBracket[p];
      if (close < 0) return null;
      justJumpedParen = expectingType;
      sawTypeToken = true;
      expectingType = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, close + 1);
      continue;
    }
    if (ch === '[') {
      const close = matchBracket[p];
      if (close < 0) return null;
      sawTypeToken = true;
      expectingType = false;
      justJumpedParen = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, close + 1);
      continue;
    }
    if (ch === '<') {
      angleDepth += 1;
      expectingType = true;
      justJumpedParen = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (ch === '>') {
      if (angleDepth === 0) return null;
      angleDepth -= 1;
      expectingType = false;
      justJumpedParen = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (ch === '|' || ch === '&' || ch === '?' || ch === ':' || ch === ',') {
      expectingType = true;
      justJumpedParen = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (ch === '.') {
      justJumpedParen = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (ch === '-' && expectingType && p + 1 < len) {
      const nextCode = mask.charCodeAt(p + 1);
      if (nextCode >= 48 && nextCode <= 57) {
        p = nextNonWsIdx(ctx, p + 1);
        continue;
      }
      return null;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      if (!expectingType && angleDepth === 0) return null;
      const closeQ = nextNonWsIdx(ctx, p + 1);
      if (closeQ >= len || mask[closeQ] !== ch) return null;
      sawTypeToken = true;
      expectingType = false;
      justJumpedParen = false;
      lastWord = '';
      p = nextNonWsIdx(ctx, closeQ + 1);
      continue;
    }
    if (isIdentCharCode(mask, p)) {
      const end = scanWordEnd(ctx, p);
      const word = end - p + 1 <= 16 ? mask.slice(p, end + 1) : '';
      if (angleDepth === 0 && NON_TS_RETURN_TYPE_WORDS.has(word)) return null;
      if (angleDepth === 0 && word === 'async' && mask[nextNonWsIdx(ctx, end + 1)] === '(') return null;
      sawTypeToken = true;
      expectingType = TYPE_CONTINUATION_WORDS.has(word);
      justJumpedParen = false;
      lastWord = word;
      p = nextNonWsIdx(ctx, end + 1);
      continue;
    }
    return null;
  }
  return null;
}

/** Memoized O(N)-total TS return-type terminator scanner starting at `colonIdx`. */
export function scanTsReturnTypeEnd(ctx, colonIdx) {
  if (ctx.tsReturnTypeCache.has(colonIdx)) return ctx.tsReturnTypeCache.get(colonIdx);
  const res = scanTsReturnTypeEndUncached(ctx, colonIdx);
  ctx.tsReturnTypeCache.set(colonIdx, res);
  return res;
}

export function isTsReturnTypeBeforeBrace(ctx, colonIdx) {
  const end = scanTsReturnTypeEnd(ctx, colonIdx);
  return end !== null && end.kind === 'brace';
}
