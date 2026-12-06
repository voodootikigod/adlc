// js-suppression-syntax.mjs — O(N)-preserving option-object, method/getter
// shorthand, shadowed-undefined, and computed-bracket suppression matchers.

import {
  enclosingBraceOpen,
  isIdentCharCode,
  nextNonWsIdx,
  nextWordAt,
  prevNonWsIdx,
  prevWordAt,
} from './js-context-index.mjs';
import { isUnicodeEscapeIdentEnd, scanDecodedIdents } from './js-ident-decode.mjs';
import { decodeSuppressionLiteral } from './js-string-decode.mjs';
import { isGroupingParenOpen, isMemberBefore } from './js-decl-headers.mjs';
import { isTsReturnTypeBeforeBrace, skipTypeArgsForward } from './js-ts-types.mjs';
import { isForHeaderParen, isSimpleAssignAt, isSpreadAt } from './js-brace-classify.mjs';
import {
  isBraceDestructuring,
  isBraceObjectLiteral,
  isBracketDestructuring,
  isInsideNodeTestCall,
  isObjectLiteralContext,
  isParamParen,
} from './js-context-classify.mjs';
import {
  OPTION_KEYS,
  isComputedMethodDefinition,
  isDotMemberAccess,
  isTestFile,
  resolveCallTarget,
} from './js-call-syntax.mjs';

export {
  ALL_TARGET_IDENTS,
  G_FDESCRIBE,
  G_FIT,
  G_FTEST,
  G_XDESCRIBE,
  G_XIT,
  G_XTEST,
  GLOBAL_NAMES,
  K_ONLY,
  K_SKIP,
  K_TODO,
  OPTION_KEYS,
  isGlobalSuppressionCall,
  isTestFile,
} from './js-call-syntax.mjs';

// Real node:test skips on `0` and `""` (checks `!== undefined && !== false`),
// so only `false`, `null`, and unshadowed `undefined` are inert option values.
export const INERT_OPTION_VALUES = new Set(['false', 'null', 'undefined']);
const LABEL_KEYWORDS = new Set(['for', 'while', 'do', 'switch']);
const UNDEFINED_SET = new Set(['undefined']);
const UNDEFINED_BIND_WORDS = new Set(['const', 'let', 'var', 'function', 'class', 'import']);

function isUndefinedBindingAt(ctx, uStart, uEnd) {
  const { mask, len } = ctx;
  const before = prevNonWsIdx(ctx, uStart - 1);
  if (before >= 0 && (mask[before] === '.' || mask[before] === '#')) return false;
  const after = nextNonWsIdx(ctx, uEnd);

  // Rule S1: assignment (`undefined = ...`, `(undefined = true) =>`) or single-param arrow (`undefined =>`).
  if (after < len && mask[after] === '=' && (after + 1 >= len || mask[after + 1] !== '=')) return true;
  // Exclude default-value expressions (`const { k = undefined } = {}`, `function f(a = undefined) {}`).
  if (before >= 0 && isSimpleAssignAt(mask, before)) return false;

  const enc = ctx.enclosingDelim[uStart];
  // Rule S2: declaration keyword or `import { x as undefined }` / `import * as undefined`.
  if (before >= 0) {
    const bw = prevWordAt(mask, before, 16);
    if (UNDEFINED_BIND_WORDS.has(bw) && !isMemberBefore(ctx, before - bw.length + 1)) return true;
    if (mask[before] === '*') {
      const fnEnd = prevNonWsIdx(ctx, before - 1);
      if (prevWordAt(mask, fnEnd, 16) === 'function' && !isMemberBefore(ctx, fnEnd - 7)) return true;
    }
    if (bw === 'as' && !isMemberBefore(ctx, before - 1)) {
      const beforeAs = prevNonWsIdx(ctx, before - 2);
      if (beforeAs >= 0 && mask[beforeAs] === '*') return true;
      if (enc >= 0 && mask[enc] === '{') {
        const beforeEnc = prevNonWsIdx(ctx, enc - 1);
        const ew = prevWordAt(mask, beforeEnc, 16);
        if (ew === 'import' && !isMemberBefore(ctx, beforeEnc - 5)) return true;
        if (ew === 'type') {
          const bType = prevNonWsIdx(ctx, beforeEnc - 4);
          if (prevWordAt(mask, bType, 16) === 'import' && !isMemberBefore(ctx, bType - 5)) return true;
        }
      }
    }
  }

  // Rule S3: parameter position (`(undefined) =>`, `catch (undefined)`, `(...undefined)`) or `for (undefined of/in ...)`.
  if (enc >= 0 && mask[enc] === '(') {
    if (before === enc && isForHeaderParen(ctx, enc)) {
      const aw = nextWordAt(mask, after, 4);
      if (aw === 'of' || aw === 'in') return true;
    }
    if (before >= 0 && (mask[before] === '(' || mask[before] === ',' || isSpreadAt(mask, before))
      && isParamParen(ctx, enc)) {
      return true;
    }
  }

  // Rule S4: destructuring target inside `{ ... }` or `[ ... ]` (excluding `{ undefined: x } = o`).
  if (enc >= 0 && mask[enc] === '{' && before >= 0 && isBraceDestructuring(ctx, enc)) {
    if (mask[before] === ':') return true;
    if ((before === enc || mask[before] === ',' || isSpreadAt(mask, before))
      && !(after < len && mask[after] === ':')) {
      return true;
    }
  }
  if (enc >= 0 && mask[enc] === '[' && before >= 0
    && (before === enc || mask[before] === ',' || isSpreadAt(mask, before))
    && isBracketDestructuring(ctx, enc)) {
    return true;
  }
  return false;
}

/** Lazy O(N) check: true iff `undefined` is locally shadowed/rebound in this file. */
export function hasShadowedUndefined(ctx) {
  if (ctx.shadowsUndefined !== null) return ctx.shadowsUndefined;
  const { mask, len } = ctx;
  let shadowed = false;
  let pos = mask.indexOf('undefined');
  while (pos !== -1) {
    const end = pos + 9;
    const okLeft = pos === 0 || !isIdentCharCode(mask, pos - 1);
    const okRight = end >= len || !isIdentCharCode(mask, end);
    if (okLeft && okRight && isUndefinedBindingAt(ctx, pos, end)) {
      shadowed = true;
      break;
    }
    pos = mask.indexOf('undefined', end);
  }
  if (!shadowed && mask.includes('\\u')) {
    for (const hit of scanDecodedIdents(mask, UNDEFINED_SET, 16)) {
      if (isUndefinedBindingAt(ctx, hit.start, hit.end)) {
        shadowed = true;
        break;
      }
    }
  }
  ctx.shadowsUndefined = shadowed;
  return shadowed;
}

function isInertOptionValue(ctx, colonIdx) {
  const valStart = nextNonWsIdx(ctx, colonIdx + 1);
  if (valStart >= ctx.len) return false;
  const word = nextWordAt(ctx.mask, valStart, 16);
  if (!INERT_OPTION_VALUES.has(word)) return false;
  if (word === 'undefined' && hasShadowedUndefined(ctx)) return false;
  const afterVal = nextNonWsIdx(ctx, valStart + word.length);
  return afterVal < ctx.len && (ctx.mask[afterVal] === ',' || ctx.mask[afterVal] === '}');
}

function isLabelKeywordAfterColon(ctx, colonIdx) {
  const valStart = nextNonWsIdx(ctx, colonIdx + 1);
  if (valStart >= ctx.len) return false;
  return LABEL_KEYWORDS.has(nextWordAt(ctx.mask, valStart, 16));
}

export function isOperativeShorthandOption(file, ctx, keyOffset) {
  if (!isObjectLiteralContext(ctx, keyOffset)) return false;
  return isInsideNodeTestCall(ctx, keyOffset) || isTestFile(file);
}

export function isOperativeOptionKey(file, ctx, keyStart, colonIdx) {
  if (isLabelKeywordAfterColon(ctx, colonIdx)) return false;
  if (isInertOptionValue(ctx, colonIdx)) return false;
  const prevIdx = prevNonWsIdx(ctx, keyStart - 1);
  const prevChar = prevIdx >= 0 ? ctx.mask[prevIdx] : '';
  if (prevChar === '{' || prevChar === ',') {
    const braceIdx = enclosingBraceOpen(ctx, keyStart);
    if (braceIdx >= 0 && !isBraceObjectLiteral(ctx, braceIdx)) return false;
    return isTestFile(file) || isInsideNodeTestCall(ctx, keyStart);
  }
  return prevIdx < 0 && isTestFile(file);
}

/** True for truthy object-literal method/getter options (`skip()`, `skip<T>()`, `async`, `*`, `get`). */
export function isOperativeMethodOrGetterOption(file, ctx, keyStart, keyEnd) {
  let openParen = nextNonWsIdx(ctx, keyEnd);
  if (ctx.isTs && openParen < ctx.len && ctx.mask[openParen] === '<') {
    const closeAngle = skipTypeArgsForward(ctx, openParen);
    if (closeAngle < 0) return false;
    openParen = nextNonWsIdx(ctx, closeAngle + 1);
  }
  if (openParen >= ctx.len || ctx.mask[openParen] !== '(') return false;
  const closeParen = ctx.matchBracket[openParen];
  if (closeParen >= 0) {
    const afterParen = nextNonWsIdx(ctx, closeParen + 1);
    if (afterParen < ctx.len) {
      const afterCh = ctx.mask[afterParen];
      const hasBody = afterCh === '{'
        || (ctx.isTs && afterCh === ':' && isTsReturnTypeBeforeBrace(ctx, afterParen));
      if (!hasBody) return false;
    }
  }
  let p = prevNonWsIdx(ctx, keyStart - 1);
  if (p >= 0 && ctx.mask[p] === '*') {
    p = prevNonWsIdx(ctx, p - 1);
    if (p >= 0 && prevWordAt(ctx.mask, p, 16) === 'async') {
      p = prevNonWsIdx(ctx, p - 5);
    }
  } else if (p >= 0) {
    const mod = prevWordAt(ctx.mask, p, 16);
    if (mod === 'get' || mod === 'async') {
      p = prevNonWsIdx(ctx, p - mod.length);
    }
  }
  if (p < 0 || (ctx.mask[p] !== '{' && ctx.mask[p] !== ',')) return false;
  return isOperativeShorthandOption(file, ctx, keyStart);
}

export function evaluateOptionIdent(file, ctx, key, absStart, absEnd) {
  const prevIdx = prevNonWsIdx(ctx, absStart - 1);
  const nextIdx = nextNonWsIdx(ctx, absEnd);

  if (isDotMemberAccess(ctx.mask, prevIdx) && resolveCallTarget(ctx, absEnd) !== null) {
    return `.${key}(`;
  }
  if (nextIdx < ctx.len && ctx.mask[nextIdx] === ':') {
    if (isOperativeOptionKey(file, ctx, absStart, nextIdx)) return `{ ${key}:`;
  }
  if (prevIdx >= 0 && (ctx.mask[prevIdx] === '{' || ctx.mask[prevIdx] === ',')
    && nextIdx < ctx.len && (ctx.mask[nextIdx] === ',' || ctx.mask[nextIdx] === '}')) {
    if (isOperativeShorthandOption(file, ctx, absStart)) return `{ ${key}:`;
  }
  if (nextIdx < ctx.len && (ctx.mask[nextIdx] === '(' || (ctx.isTs && ctx.mask[nextIdx] === '<'))) {
    if (isOperativeMethodOrGetterOption(file, ctx, absStart, absEnd)) return `{ ${key}:`;
  }
  return null;
}

function isValuePosBefore(mask, idx) {
  if (idx < 0) return false;
  const ch = mask[idx];
  if (ch === '[' || ch === '(' || ch === ',' || ch === '?' || ch === ':') return true;
  if (idx > 0) {
    const prev = mask[idx - 1];
    if ((ch === '&' && prev === '&') || (ch === '|' && prev === '|')) return true;
  }
  return false;
}

function isValuePosAfter(mask, idx, len) {
  if (idx >= len) return false;
  const ch = mask[idx];
  if (ch === ']' || ch === ')' || ch === ':') return true;
  if (idx + 1 < len) {
    const next = mask[idx + 1];
    if ((ch === '|' && next === '|') || (ch === '?' && next === '?')) return true;
  }
  return false;
}

/**
 * Memoized O(N)-total helper: returns the enclosing `[` index iff the literal
 * at `[start, end)` sits in value/operand position of a computed bracket
 * expression (`[0, 'skip']`, `[(0, 'skip')]`, `[true && 'skip']`, `[c ? 'skip' : 'x']`).
 */
export function findEnclosingBracketForExpr(ctx, start, end) {
  const { mask, len, matchBracket, enclosingDelim } = ctx;
  const before = prevNonWsIdx(ctx, start - 1);
  const after = nextNonWsIdx(ctx, end);
  if (!isValuePosBefore(mask, before) || !isValuePosAfter(mask, after, len)) return -1;

  let d = enclosingDelim[start];
  if (d < 0) return -1;
  if (mask[d] === '[') return d;
  if (mask[d] !== '(') return -1;

  const cache = ctx.enclosingBracketCache
    ?? (ctx.enclosingBracketCache = new Int32Array(len).fill(-2));
  const chain = [];
  let res = -1;
  while (d >= 0) {
    const ch = mask[d];
    if (ch === '[') { res = d; break; }
    if (ch !== '(') break;
    const cached = cache[d];
    if (cached !== -2) { res = cached; break; }
    const closeP = matchBracket[d];
    if (closeP < 0 || !isGroupingParenOpen(ctx, d)) break;
    const pb = prevNonWsIdx(ctx, d - 1);
    const pa = nextNonWsIdx(ctx, closeP + 1);
    if (!isValuePosBefore(mask, pb) || !isValuePosAfter(mask, pa, len)) break;
    chain.push(d);
    d = enclosingDelim[d];
  }
  for (let i = 0; i < chain.length; i += 1) cache[chain[i]] = res;
  return res;
}

export function evaluateLiteralSuppression(file, ctx, span, decoded) {
  const { mask, len } = ctx;
  if (span.kind === 'string') {
    const colonIdx = nextNonWsIdx(ctx, span.end);
    if (colonIdx < len && mask[colonIdx] === ':') {
      if (isOperativeOptionKey(file, ctx, span.start, colonIdx)) return `{ ${decoded}:`;
    }
    if (isOperativeMethodOrGetterOption(file, ctx, span.start, span.end)) {
      return `{ ${decoded}:`;
    }
  }

  const openBracket = findEnclosingBracketForExpr(ctx, span.start, span.end);
  const closeBracket = openBracket >= 0 ? ctx.matchBracket[openBracket] : -1;
  if (openBracket >= 0 && closeBracket > openBracket) {
    const afterBracket = nextNonWsIdx(ctx, closeBracket + 1);
    if (afterBracket < len && mask[afterBracket] === ':') {
      if (isOperativeOptionKey(file, ctx, openBracket, afterBracket)) return `{ ${decoded}:`;
    }
    if (isOperativeMethodOrGetterOption(file, ctx, openBracket, closeBracket + 1)) {
      return `{ ${decoded}:`;
    }
    const target = resolveCallTarget(ctx, closeBracket + 1);
    if (target) {
      const beforeBracket = prevNonWsIdx(ctx, openBracket - 1);
      if (beforeBracket >= 0) {
        const ch = mask[beforeBracket];
        const isReceiver = isIdentCharCode(mask, beforeBracket)
          || ch === '.' || ch === ')' || ch === ']'
          || isUnicodeEscapeIdentEnd(mask, beforeBracket);
        if (isReceiver && !(target.unwrappedParens === 0 && !target.isIndirect && !target.isOptionalCall
          && !target.isTaggedTemplate && !target.hasTsAssertion
          && isComputedMethodDefinition(ctx, openBracket, target.parenIdx))) {
          return `.${decoded}(`;
        }
      }
    }
  }
  return null;
}

export function matchLiteralEntry(file, ctx, item) {
  if (item && 'decoded' in item && item.span) {
    if (item.cachedMatch === undefined) {
      item.cachedMatch = evaluateLiteralSuppression(file, ctx, item.span, item.decoded);
    }
    return item.cachedMatch;
  }
  const decoded = decodeSuppressionLiteral(item, OPTION_KEYS);
  return decoded ? evaluateLiteralSuppression(file, ctx, item, decoded) : null;
}
