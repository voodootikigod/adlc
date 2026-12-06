// js-suppression-syntax.mjs — O(N)-preserving option-object, method/getter
// shorthand, static literal, and split-line diff suppression matchers.

import {
  isIdentCharCode,
  nextNonWsIdx,
  nextWordAt,
  prevNonWsIdx,
  prevWordAt,
} from './js-context-index.mjs';
import { isUnicodeEscapeIdentEnd, prevDecodedIdentAt } from './js-ident-decode.mjs';
import { decodeSuppressionLiteral } from './js-string-decode.mjs';
import { isTsReturnTypeBeforeBrace } from './js-ts-types.mjs';
import { isInsideNodeTestCall, isObjectLiteralContext } from './js-context-classify.mjs';
import {
  GLOBAL_NAMES,
  OPTION_KEYS,
  isComputedMethodDefinition,
  isDotMemberAccess,
  isGlobalSuppressionCall,
  isGroupingParenOpen,
  isTestFile,
  resolveCallTarget,
  stepBackOverIndirectMethod,
  unwrapSurroundingParens,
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
// so only `false`, `null`, and `undefined` are inert option values.
const INERT_OPTION_VALUES = new Set(['false', 'null', 'undefined']);
const LABEL_KEYWORDS = new Set(['for', 'while', 'do', 'switch']);

function isInertOptionValue(ctx, colonIdx) {
  const valStart = nextNonWsIdx(ctx, colonIdx + 1);
  if (valStart >= ctx.len) return false;
  const word = nextWordAt(ctx.mask, valStart, 16);
  if (!INERT_OPTION_VALUES.has(word)) return false;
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
    return isTestFile(file) || isInsideNodeTestCall(ctx, keyStart);
  }
  return prevIdx < 0 && isTestFile(file);
}

/** True for truthy object-literal method/getter options (`skip()`, `async`, `*`, `async *`, `get`). */
export function isOperativeMethodOrGetterOption(file, ctx, keyStart, keyEnd) {
  const openParen = nextNonWsIdx(ctx, keyEnd);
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
  if (nextIdx < ctx.len && ctx.mask[nextIdx] === '(') {
    if (isOperativeMethodOrGetterOption(file, ctx, absStart, absEnd)) return `{ ${key}:`;
  }
  return null;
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

  const { start: innerStart, end: innerEnd } = unwrapSurroundingParens(ctx, span.start, span.end);
  const openBracket = prevNonWsIdx(ctx, innerStart - 1);
  const closeBracket = nextNonWsIdx(ctx, innerEnd);
  if (openBracket >= 0 && mask[openBracket] === '['
    && closeBracket < len && mask[closeBracket] === ']'
    && ctx.matchBracket[openBracket] === closeBracket) {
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

function lookupBracketSpanEntry(ctx, closeBracketIdx, spansByEnd) {
  if (!spansByEnd) return null;
  const openBracket = ctx.matchBracket[closeBracketIdx];
  if (openBracket < 0) return null;
  let lo = nextNonWsIdx(ctx, openBracket + 1);
  let hi = prevNonWsIdx(ctx, closeBracketIdx - 1);
  while (lo < hi && ctx.mask[lo] === '(' && ctx.mask[hi] === ')' && ctx.matchBracket[lo] === hi) {
    lo = nextNonWsIdx(ctx, lo + 1);
    hi = prevNonWsIdx(ctx, hi - 1);
  }
  const entry = spansByEnd.get(hi);
  return entry && entry.span.start === lo ? entry : null;
}

function resolveOptionKeyBeforeColon(file, ctx, colonAbs, spansByEnd) {
  const keyEnd = prevNonWsIdx(ctx, colonAbs - 1);
  if (keyEnd < 0) return null;
  const endCh = ctx.mask[keyEnd];
  if (endCh === '\'' || endCh === '"') {
    const entry = spansByEnd?.get(keyEnd);
    return entry?.span.kind === 'string' ? matchLiteralEntry(file, ctx, entry) : null;
  }
  if (endCh === ']') {
    const entry = lookupBracketSpanEntry(ctx, keyEnd, spansByEnd);
    return entry ? matchLiteralEntry(file, ctx, entry) : null;
  }
  const ident = prevDecodedIdentAt(ctx.mask, keyEnd, 16);
  if (ident && OPTION_KEYS.has(ident.word)) {
    return isOperativeOptionKey(file, ctx, ident.start, colonAbs) ? `{ ${ident.word}:` : null;
  }
  return null;
}

/** Detect split-line diffs: colon below key, value flip below `key:`, or call/method continuation. */
export function resolveSplitLineSuppression(file, ctx, codeLine, lineStartOffset, spansByEnd) {
  const { mask, matchBracket } = ctx;

  // Pattern A: `:` on added line with option key on an earlier unchanged line.
  for (let i = 0; i < codeLine.length; i += 1) {
    if (codeLine.charCodeAt(i) !== 58) continue;
    const colonAbs = lineStartOffset + i;
    const prevIdx = prevNonWsIdx(ctx, colonAbs - 1);
    if (prevIdx >= 0 && prevIdx < lineStartOffset) {
      const matched = resolveOptionKeyBeforeColon(file, ctx, colonAbs, spansByEnd);
      if (matched) return matched;
    }
  }

  const lineEndOffset = lineStartOffset + codeLine.length;
  const firstCode = nextNonWsIdx(ctx, lineStartOffset);
  if (firstCode >= lineEndOffset) return null;
  const firstCh = mask[firstCode];

  // Pattern B: non-inert value or `|| true` continuation below unchanged `key:`.
  if (firstCh !== '}' && firstCh !== ',') {
    const prevBeforeLine = prevNonWsIdx(ctx, lineStartOffset - 1);
    if (prevBeforeLine >= 0) {
      let colonAbs = -1;
      if (mask[prevBeforeLine] === ':') {
        colonAbs = prevBeforeLine;
      } else {
        const prevWord = prevWordAt(mask, prevBeforeLine, 16);
        if (INERT_OPTION_VALUES.has(prevWord)) {
          const beforeInert = prevNonWsIdx(ctx, prevBeforeLine - prevWord.length);
          if (beforeInert >= 0 && mask[beforeInert] === ':') colonAbs = beforeInert;
        }
      }
      if (colonAbs >= 0) {
        const matched = resolveOptionKeyBeforeColon(file, ctx, colonAbs, spansByEnd);
        if (matched) return matched;
      }
    }
  }

  // Pattern C: split-line call, indirect `.call`/`.apply`/`.bind`, or method continuation.
  const isCallCont = firstCh === '(' || firstCh === '.' || firstCh === '['
    || (firstCh === '?' && mask[firstCode + 1] === '.')
    || (firstCh === ')' && matchBracket[firstCode] >= 0 && isGroupingParenOpen(ctx, matchBracket[firstCode]));
  if (isCallCont) {
    let prevIdx = prevNonWsIdx(ctx, lineStartOffset - 1);
    if (firstCh === '(' || (firstCh === '?' && mask[firstCode + 1] === '.')) {
      prevIdx = stepBackOverIndirectMethod(ctx, prevIdx);
    }
    while (prevIdx >= 0 && mask[prevIdx] === ')') {
      const open = matchBracket[prevIdx];
      if (open < 0 || !isGroupingParenOpen(ctx, open)) break;
      prevIdx = prevNonWsIdx(ctx, prevIdx - 1);
    }
    if (prevIdx >= 0 && prevIdx < lineStartOffset) {
      const pCh = mask[prevIdx];
      if (pCh === '\'' || pCh === '"') {
        const entry = spansByEnd?.get(prevIdx);
        if (entry?.span.kind === 'string') return matchLiteralEntry(file, ctx, entry);
      } else if (pCh === ']') {
        const entry = lookupBracketSpanEntry(ctx, prevIdx, spansByEnd);
        if (entry) return matchLiteralEntry(file, ctx, entry);
      } else {
        const ident = prevDecodedIdentAt(mask, prevIdx, 16);
        if (ident) {
          if (OPTION_KEYS.has(ident.word)) {
            return evaluateOptionIdent(file, ctx, ident.word, ident.start, prevIdx + 1);
          }
          if (GLOBAL_NAMES.has(ident.word)) {
            return isGlobalSuppressionCall(ctx, ident.start, prevIdx + 1) ? `${ident.word}(` : null;
          }
        }
      }
    }
  }

  return null;
}
