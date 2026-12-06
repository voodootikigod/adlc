// js-call-syntax.mjs — O(N)-preserving call-target resolution (direct, optional,
// grouping parens, `.call`/`.apply`/`.bind`), spread vs dot checks, global
// suppression calls, and computed method-definition guards.

import {
  enclosingBraceOpen,
  hasLineTerminatorBetween,
  isWordCharCode,
  nextNonWsIdx,
  prevNonWsIdx,
  prevWordAt,
} from './js-context-index.mjs';
import { nextDecodedIdentAt, prevDecodedIdentAt } from './js-ident-decode.mjs';
import { decodeJsLiteral } from './js-string-decode.mjs';
import { getDeclBodyKind } from './js-decl-headers.mjs';
import { isTsTypeLiteralBrace, scanTsReturnTypeEnd } from './js-ts-types.mjs';
import { isMethodContainerBrace, isMethodNamePosition } from './js-context-classify.mjs';

export const K_SKIP = 'sk' + 'ip';
export const K_ONLY = 'on' + 'ly';
export const K_TODO = 'to' + 'do';
export const OPTION_KEYS = new Set([K_SKIP, K_ONLY, K_TODO]);

export const G_XIT = 'x' + 'it';
export const G_XTEST = 'x' + 'test';
export const G_XDESCRIBE = 'x' + 'describe';
export const G_FIT = 'f' + 'it';
export const G_FTEST = 'f' + 'test';
export const G_FDESCRIBE = 'f' + 'describe';
export const GLOBAL_NAMES = new Set([G_XIT, G_XTEST, G_XDESCRIBE, G_FIT, G_FTEST, G_FDESCRIBE]);
export const ALL_TARGET_IDENTS = new Set([...OPTION_KEYS, ...GLOBAL_NAMES]);

const INDIRECT_CALL_METHODS = new Set(['call', 'apply', 'bind']);
const GROUPING_PAREN_WORDS = new Set([
  'return', 'throw', 'yield', 'await', 'typeof', 'void', 'delete',
  'new', 'in', 'instanceof', 'of', 'case', 'else', 'do', 'export', 'default',
]);
const CTRL_PAREN_WORDS = new Set(['if', 'while', 'for', 'with']);

export function isTestFile(file) {
  if (typeof file !== 'string') return false;
  return /(?:^|\/)(?:test|tests|__tests__|spec|specs)\//i.test(file)
    || /(?:^|\/)(?:test|spec)\.[^/]+$/i.test(file)
    || /\.(?:test|spec)\.[^./]+$/i.test(file);
}

/** True for member-access `.` (including `?.` and `1..fit()`), false for spread/rest `...`. */
export function isDotMemberAccess(mask, dotIdx) {
  if (dotIdx < 0 || mask[dotIdx] !== '.') return false;
  return !(dotIdx >= 2 && mask[dotIdx - 1] === '.' && mask[dotIdx - 2] === '.');
}

/** Unwrap balanced grouping `(...)` directly surrounding `[start, end)`. */
export function unwrapSurroundingParens(ctx, start, end) {
  let lo = start;
  let hi = end;
  while (true) {
    const prev = prevNonWsIdx(ctx, lo - 1);
    const next = nextNonWsIdx(ctx, hi);
    if (prev >= 0 && ctx.mask[prev] === '('
      && next < ctx.len && ctx.mask[next] === ')'
      && ctx.matchBracket[prev] === next) {
      lo = prev;
      hi = next + 1;
      continue;
    }
    break;
  }
  return { start: lo, end: hi };
}

export function isGroupingParenOpen(ctx, openParenIdx) {
  const before = prevNonWsIdx(ctx, openParenIdx - 1);
  if (before < 0) return true;
  const ch = ctx.mask[before];
  if (ch === ']' || ch === '`') return false;
  if (ch === ')') {
    const prevOpen = ctx.matchBracket[before];
    if (prevOpen < 0) return false;
    const beforePrev = prevNonWsIdx(ctx, prevOpen - 1);
    return beforePrev >= 0 && CTRL_PAREN_WORDS.has(prevWordAt(ctx.mask, beforePrev, 16));
  }
  if (isWordCharCode(ctx.mask.charCodeAt(before))) {
    return GROUPING_PAREN_WORDS.has(prevWordAt(ctx.mask, before, 16));
  }
  return true;
}

export function isBracketIndirectMethod(ctx, openBracket, closeBracket) {
  if (closeBracket <= openBracket || closeBracket - openBracket > 64) return false;
  let lo = nextNonWsIdx(ctx, openBracket + 1);
  let hi = prevNonWsIdx(ctx, closeBracket - 1);
  while (lo < hi && ctx.mask[lo] === '(' && ctx.mask[hi] === ')' && ctx.matchBracket[lo] === hi) {
    lo = nextNonWsIdx(ctx, lo + 1);
    hi = prevNonWsIdx(ctx, hi - 1);
  }
  if (lo >= hi) return false;
  const decoded = decodeJsLiteral(ctx.raw.slice(lo, hi + 1));
  return decoded !== null && INDIRECT_CALL_METHODS.has(decoded);
}

/** Resolve direct, optional (`?.(`), parenthesized, or `.call`/`.apply`/`.bind` invocation. */
export function resolveCallTarget(ctx, fromIdx) {
  const { mask, len, matchBracket } = ctx;
  let pos = fromIdx;
  let unwrappedParens = 0;
  let isIndirect = false;

  while (pos < len) {
    const idx = nextNonWsIdx(ctx, pos);
    if (idx >= len) return null;
    const ch = mask[idx];
    if (ch === '(') return { parenIdx: idx, unwrappedParens, isIndirect, isOptionalCall: false };
    if (ch === '?' && mask[idx + 1] === '.') {
      const afterOpt = nextNonWsIdx(ctx, idx + 2);
      if (afterOpt >= len) return null;
      if (mask[afterOpt] === '(') {
        return { parenIdx: afterOpt, unwrappedParens, isIndirect, isOptionalCall: true };
      }
      if (!isIndirect) {
        if (mask[afterOpt] === '[') {
          const closeBr = matchBracket[afterOpt];
          if (isBracketIndirectMethod(ctx, afterOpt, closeBr)) {
            isIndirect = true;
            pos = closeBr + 1;
            continue;
          }
        } else {
          const ident = nextDecodedIdentAt(mask, afterOpt, 16);
          if (ident && INDIRECT_CALL_METHODS.has(ident.word)) {
            isIndirect = true;
            pos = ident.end;
            continue;
          }
        }
      }
      return null;
    }
    if (ch === ')') {
      const open = matchBracket[idx];
      if (open < 0 || !isGroupingParenOpen(ctx, open)) return null;
      unwrappedParens += 1;
      pos = idx + 1;
      continue;
    }
    if (!isIndirect && ch === '.' && mask[idx + 1] !== '.') {
      const ident = nextDecodedIdentAt(mask, nextNonWsIdx(ctx, idx + 1), 16);
      if (ident && INDIRECT_CALL_METHODS.has(ident.word)) {
        isIndirect = true;
        pos = ident.end;
        continue;
      }
      return null;
    }
    if (!isIndirect && ch === '[') {
      const closeBr = matchBracket[idx];
      if (isBracketIndirectMethod(ctx, idx, closeBr)) {
        isIndirect = true;
        pos = closeBr + 1;
        continue;
      }
      return null;
    }
    return null;
  }
  return null;
}

/** True for operative global `xit`/`fit`/`xtest`/`ftest`/`xdescribe`/`fdescribe` invocations. */
export function isGlobalSuppressionCall(ctx, absStart, absEnd) {
  const prevIdx = prevNonWsIdx(ctx, absStart - 1);
  if (prevIdx >= 0) {
    const prevChar = ctx.mask[prevIdx];
    if (isDotMemberAccess(ctx.mask, prevIdx) || prevChar === '#') return false;
    const kwEnd = prevChar === '*' ? prevNonWsIdx(ctx, prevIdx - 1) : prevIdx;
    if (prevWordAt(ctx.mask, kwEnd, 16) === 'function') return false;
  }

  const target = resolveCallTarget(ctx, absEnd);
  if (!target) return false;
  if (target.unwrappedParens > 0 || target.isIndirect || target.isOptionalCall) return true;

  const closeParenIdx = ctx.matchBracket[target.parenIdx];
  if (closeParenIdx >= 0) {
    const afterParenIdx = nextNonWsIdx(ctx, closeParenIdx + 1);
    if (afterParenIdx < ctx.len) {
      const afterCh = ctx.mask[afterParenIdx];
      const braceIdx = enclosingBraceOpen(ctx, absStart);
      if (afterCh === '{') {
        const sameLine = !hasLineTerminatorBetween(ctx, closeParenIdx, afterParenIdx);
        if (isMethodNamePosition(ctx, absStart, braceIdx)
          && (braceIdx >= 0 ? isMethodContainerBrace(ctx, braceIdx) : sameLine)) {
          return false;
        }
      } else if (afterCh === ':' && ctx.isTs && !ctx.isTernaryColon[afterParenIdx]) {
        if (isMethodNamePosition(ctx, absStart, braceIdx)) {
          const retEnd = scanTsReturnTypeEnd(ctx, afterParenIdx);
          if (retEnd?.kind === 'brace'
            && (braceIdx >= 0 ? isMethodContainerBrace(ctx, braceIdx)
              : !hasLineTerminatorBetween(ctx, closeParenIdx, retEnd.idx))) {
            return false;
          }
        }
      }
    }
  }
  return true;
}

/** True when `[...](...)` is a class/object/interface computed method definition rather than a call. */
export function isComputedMethodDefinition(ctx, openBracket, parenIdx) {
  const closeParen = ctx.matchBracket[parenIdx];
  if (closeParen < 0) return false;
  const afterParen = nextNonWsIdx(ctx, closeParen + 1);
  if (afterParen >= ctx.len) return false;
  const braceIdx = enclosingBraceOpen(ctx, openBracket);
  if (!isMethodNamePosition(ctx, openBracket, braceIdx)) return false;

  const afterCh = ctx.mask[afterParen];
  if (afterCh === '{') {
    return braceIdx >= 0 ? isMethodContainerBrace(ctx, braceIdx)
      : !hasLineTerminatorBetween(ctx, closeParen, afterParen);
  }
  if (afterCh === ':' && ctx.isTs && !ctx.isTernaryColon[afterParen]) {
    const retEnd = scanTsReturnTypeEnd(ctx, afterParen);
    if (!retEnd) return false;
    if (retEnd.kind === 'brace') {
      return braceIdx >= 0 ? isMethodContainerBrace(ctx, braceIdx)
        : !hasLineTerminatorBetween(ctx, closeParen, retEnd.idx);
    }
    if (braceIdx >= 0) {
      const declKind = getDeclBodyKind(ctx, braceIdx);
      const isTypeLit = declKind < 0 && isTsTypeLiteralBrace(ctx, braceIdx);
      return declKind === 2 || isTypeLit || (declKind === 1 && retEnd.kind !== 'comma');
    }
  }
  return false;
}

export function stepBackOverIndirectMethod(ctx, idx) {
  const { mask, matchBracket } = ctx;
  if (idx < 0) return idx;
  if (mask[idx] === ']') {
    const open = matchBracket[idx];
    if (open >= 0 && isBracketIndirectMethod(ctx, open, idx)) {
      let before = prevNonWsIdx(ctx, open - 1);
      if (before >= 1 && mask[before] === '.' && mask[before - 1] === '?') {
        before = prevNonWsIdx(ctx, before - 2);
      }
      return before;
    }
    return idx;
  }
  const ident = prevDecodedIdentAt(mask, idx, 16);
  if (ident && INDIRECT_CALL_METHODS.has(ident.word)) {
    const dot = prevNonWsIdx(ctx, ident.start - 1);
    if (isDotMemberAccess(mask, dot)) {
      let before = prevNonWsIdx(ctx, dot - 1);
      if (before >= 0 && mask[before] === '?') before = prevNonWsIdx(ctx, before - 1);
      return before;
    }
  }
  return idx;
}
