// js-context-classify.mjs — iterative O(N) ancestor warmer and fail-closed
// positive-allowlist classifiers for method-name position, parameter parens,
// object literals, method containers, and node:test call ancestry.

import {
  enclosingBraceOpen,
  enclosingParenOpen,
  hasLineTerminatorBetween,
  isIdentCharCode,
  nextNonWsIdx,
  prevNonWsIdx,
  prevWordAt,
  scanWordStart,
} from './js-context-index.mjs';
import { prevDecodedIdentAt } from './js-ident-decode.mjs';
import {
  getDeclBodyKind,
  isGroupingParenOpen,
  isMemberBefore,
  isTemplateInterpOpen,
} from './js-decl-headers.mjs';
import {
  isTsTypeLiteralBrace,
  scanTsReturnTypeEnd,
  skipTypeArgsBack,
} from './js-ts-types.mjs';
import {
  computeBraceDestructuring,
  computeBracketDestructuring,
  computeExpressionPositionBrace,
  isArrowPredecessor,
  isStatementBlockOpen,
} from './js-brace-classify.mjs';
import {
  isMethodNamePosition,
  resolveMethodNameStart,
} from './js-method-position.mjs';

export { isMethodNamePosition };

const NODE_TEST_CALL_NAMES = new Set(['test', 'it', 'describe', 'suite']);
const INDIRECT_TEST_METHODS = new Set(['call', 'apply', 'bind']);

function computeParamParen(ctx, openParenIdx) {
  const { mask, len, matchBracket } = ctx;
  let result = -1;
  const beforeParenIdx = prevNonWsIdx(ctx, openParenIdx - 1);
  let effIdx = beforeParenIdx;
  let hadTypeArgs = false;

  if (ctx.isTs && beforeParenIdx >= 0 && mask[beforeParenIdx] === '>') {
    const openAngle = skipTypeArgsBack(ctx, beforeParenIdx);
    if (openAngle >= 0) {
      effIdx = prevNonWsIdx(ctx, openAngle - 1);
      hadTypeArgs = true;
    }
  }

  let isOptionalMethod = false;
  if (ctx.isTs && effIdx >= 0 && mask[effIdx] === '?') {
    const optContainer = enclosingBraceOpen(ctx, openParenIdx);
    if (optContainer >= 0) {
      const optDecl = getDeclBodyKind(ctx, optContainer);
      if (optDecl === 1 || optDecl === 2 || (optDecl < 0 && isTsTypeLiteralBrace(ctx, optContainer))) {
        effIdx = prevNonWsIdx(ctx, effIdx - 1);
        isOptionalMethod = true;
      }
    }
  }

  const hasWord = effIdx >= 0 && isIdentCharCode(mask, effIdx);
  const wordStart = hasWord ? scanWordStart(ctx, effIdx) : -1;
  const beforeWord = hasWord && (effIdx - wordStart + 1 <= 16) ? mask.slice(wordStart, effIdx + 1) : '';

  // Rule P1: function / function* / catch parameter lists
  if (!isOptionalMethod) {
    if (beforeWord === 'catch' && !hadTypeArgs && !isMemberBefore(ctx, wordStart)) {
      result = 1;
    } else if (beforeWord === 'function' && !isMemberBefore(ctx, wordStart)) {
      result = 1;
    } else if (effIdx >= 0 && mask[effIdx] === '*') {
      const fnEnd = prevNonWsIdx(ctx, effIdx - 1);
      if (prevWordAt(mask, fnEnd, 16) === 'function' && !isMemberBefore(ctx, fnEnd - 7)) result = 1;
    } else if (hasWord) {
      const kwIdx = prevNonWsIdx(ctx, wordStart - 1);
      const fnEnd = kwIdx >= 0 && mask[kwIdx] === '*' ? prevNonWsIdx(ctx, kwIdx - 1) : kwIdx;
      if (prevWordAt(mask, fnEnd, 16) === 'function' && !isMemberBefore(ctx, fnEnd - 7)) result = 1;
    }
  }

  if (result !== 1) {
    const closeParenIdx = matchBracket[openParenIdx];
    const afterParenIdx = closeParenIdx >= 0 ? nextNonWsIdx(ctx, closeParenIdx + 1) : len;
    if (afterParenIdx < len) {
      const afterCh = mask[afterParenIdx];
      if (afterCh === '=' && mask[afterParenIdx + 1] === '>' && !isOptionalMethod) {
        if (!hasWord || beforeWord === 'async') {
          const beforeArrow = beforeWord === 'async' ? prevNonWsIdx(ctx, wordStart - 1) : effIdx;
          if (isArrowPredecessor(ctx, beforeArrow)) result = 1;
        }
      } else if (afterCh === '{') {
        const nameStart = resolveMethodNameStart(ctx, effIdx, hasWord, wordStart, beforeWord);
        if (nameStart >= 0) {
          const container = enclosingBraceOpen(ctx, openParenIdx);
          if (isMethodNamePosition(ctx, nameStart, container)) {
            if (container >= 0) {
              if (getDeclBodyKind(ctx, container) === 1
                || (!isOptionalMethod && ctx.exprBraceCache[container] === 1)) {
                result = 1;
              }
            } else if (!isOptionalMethod && !hasLineTerminatorBetween(ctx, closeParenIdx, afterParenIdx)) {
              result = 1;
            }
          }
        }
      } else if (afterCh === ':' && ctx.isTs) {
        const isTernary = ctx.isTernaryColon[afterParenIdx] === 1;
        const container = enclosingBraceOpen(ctx, openParenIdx);
        const declKind = container >= 0 ? getDeclBodyKind(ctx, container) : -1;
        const isTypeLit = container >= 0 && declKind < 0 && isTsTypeLiteralBrace(ctx, container);
        if (!isTernary || isOptionalMethod || declKind === 2 || isTypeLit || declKind === 1) {
          const retEnd = scanTsReturnTypeEnd(ctx, afterParenIdx);
          if (retEnd !== null) {
            if (retEnd.kind === 'arrow') {
              if (!isTernary && !isOptionalMethod && (!hasWord || beforeWord === 'async')) {
                const beforeArrow = beforeWord === 'async' ? prevNonWsIdx(ctx, wordStart - 1) : effIdx;
                if (isArrowPredecessor(ctx, beforeArrow)) result = 1;
              }
            } else if (retEnd.kind === 'brace') {
              const nameStart = resolveMethodNameStart(ctx, effIdx, hasWord, wordStart, beforeWord);
              if (nameStart >= 0 && isMethodNamePosition(ctx, nameStart, container)) {
                if (container >= 0) {
                  if (declKind === 1 || (!isTernary && !isOptionalMethod && ctx.exprBraceCache[container] === 1)) {
                    result = 1;
                  }
                } else if (!isTernary && !isOptionalMethod
                  && !hasLineTerminatorBetween(ctx, closeParenIdx, retEnd.idx)) {
                  result = 1;
                }
              }
            } else if (container >= 0) {
              const allowed = declKind === 2 || isTypeLit || (declKind === 1 && retEnd.kind !== 'comma');
              if (allowed) {
                const nameStart = resolveMethodNameStart(ctx, effIdx, hasWord, wordStart, beforeWord);
                if (nameStart >= 0) {
                  if (isMethodNamePosition(ctx, nameStart, container)) result = 1;
                } else if (!isOptionalMethod && (declKind === 2 || isTypeLit)) {
                  if (effIdx === container || mask[effIdx] === ';' || mask[effIdx] === ','
                    || beforeWord === 'new') {
                    result = 1;
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  ctx.paramParenCache[openParenIdx] = result;
}

function warmAncestors(ctx, startIdx) {
  const stack = [];
  let d = startIdx;
  while (d >= 0) {
    const ch = ctx.mask[d];
    if (ch === '(') {
      if (ctx.paramParenCache[d] !== 0) break;
      stack.push(d);
    } else if (ch === '{') {
      if (ctx.destructuringCache[d] !== 0 && ctx.exprBraceCache[d] !== 0) break;
      stack.push(d);
    } else if (ch === '[') {
      if (ctx.destructuringCache[d] !== 0) break;
      stack.push(d);
    }
    d = ctx.enclosingDelim[d];
  }
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const idx = stack[i];
    const ch = ctx.mask[idx];
    if (ch === '(') {
      computeParamParen(ctx, idx);
    } else if (ch === '[') {
      computeBracketDestructuring(ctx, idx);
    } else {
      computeBraceDestructuring(ctx, idx);
      computeExpressionPositionBrace(ctx, idx);
    }
  }
}

/** Fail-closed memoized check: true unless `braceIdx` positively matches a non-object construct. */
export function isBraceObjectLiteral(ctx, braceIdx) {
  if (braceIdx < 0 || ctx.mask[braceIdx] !== '{') return false;
  const cached = ctx.objLiteralCache[braceIdx];
  if (cached !== 0) return cached === 1;
  warmAncestors(ctx, braceIdx);
  const nonObj = isTemplateInterpOpen(ctx, braceIdx)
    || getDeclBodyKind(ctx, braceIdx) > 0
    || isStatementBlockOpen(ctx, braceIdx)
    || ctx.destructuringCache[braceIdx] === 1
    || (ctx.isTs && isTsTypeLiteralBrace(ctx, braceIdx));
  ctx.objLiteralCache[braceIdx] = nonObj ? -1 : 1;
  return !nonObj;
}

/** True when `keyOffset` sits inside an object literal (not destructuring/import/export/block). */
export function isObjectLiteralContext(ctx, keyOffset) {
  const braceIdx = enclosingBraceOpen(ctx, keyOffset);
  return braceIdx >= 0 && isBraceObjectLiteral(ctx, braceIdx);
}

/** True ONLY when `braceIdx` opens a class body or an expression-position object literal. */
export function isMethodContainerBrace(ctx, braceIdx) {
  if (braceIdx < 0 || ctx.mask[braceIdx] !== '{') return false;
  if (getDeclBodyKind(ctx, braceIdx) === 1) return true;
  warmAncestors(ctx, braceIdx);
  return ctx.exprBraceCache[braceIdx] === 1;
}

export function isParamParen(ctx, parenIdx) {
  if (parenIdx < 0 || ctx.mask[parenIdx] !== '(') return false;
  if (ctx.paramParenCache[parenIdx] === 0) warmAncestors(ctx, parenIdx);
  return ctx.paramParenCache[parenIdx] === 1;
}

export function isBracketDestructuring(ctx, bracketIdx) {
  if (bracketIdx < 0 || ctx.mask[bracketIdx] !== '[') return false;
  if (ctx.destructuringCache[bracketIdx] === 0) warmAncestors(ctx, bracketIdx);
  return ctx.destructuringCache[bracketIdx] === 1;
}

export function isBraceDestructuring(ctx, braceIdx) {
  if (braceIdx < 0 || ctx.mask[braceIdx] !== '{') return false;
  if (ctx.destructuringCache[braceIdx] === 0) warmAncestors(ctx, braceIdx);
  return ctx.destructuringCache[braceIdx] === 1;
}

function stepBackPureGroupingParens(ctx, startIdx) {
  const { mask, len, matchBracket } = ctx;
  let cur = startIdx;
  if (cur < 0 || mask[cur] !== ')') return cur;
  const cache = ctx.groupingParenPrevCache
    ?? (ctx.groupingParenPrevCache = new Int32Array(len).fill(-2));
  const visited = [];
  while (cur >= 0 && mask[cur] === ')') {
    const cached = cache[cur];
    if (cached !== -2) { cur = cached; break; }
    visited.push(cur);
    const open = matchBracket[cur];
    if (open < 0 || !isGroupingParenOpen(ctx, open)) break;
    cur = prevNonWsIdx(ctx, cur - 1);
  }
  for (let i = 0; i < visited.length; i += 1) cache[visited[i]] = cur;
  return cur;
}

function stepBackOverDotBefore(ctx, identStart) {
  const dot = prevNonWsIdx(ctx, identStart - 1);
  if (dot < 0 || ctx.mask[dot] !== '.'
    || (dot >= 2 && ctx.mask[dot - 1] === '.' && ctx.mask[dot - 2] === '.')) {
    return -1;
  }
  let before = prevNonWsIdx(ctx, dot - 1);
  if (before >= 0 && ctx.mask[before] === '?') before = prevNonWsIdx(ctx, before - 1);
  return before;
}

function isParenInsideNodeTestCall(ctx, startParenIdx) {
  const { mask, matchBracket } = ctx;
  const cache = ctx.nodeTestParenCache;
  const cached = cache[startParenIdx];
  if (cached !== 0) return cached === 1;

  const chain = [];
  let parenIdx = startParenIdx;
  let result = -1;
  while (parenIdx >= 0) {
    const c = cache[parenIdx];
    if (c !== 0) { result = c; break; }
    chain.push(parenIdx);

    let endIdent = prevNonWsIdx(ctx, parenIdx - 1);
    let matchedTest = false;
    for (let hop = 0; hop < 16 && endIdent >= 0; hop += 1) {
      if (endIdent >= 1 && mask[endIdent] === '.' && mask[endIdent - 1] === '?') {
        endIdent = prevNonWsIdx(ctx, endIdent - 2);
        continue;
      }
      if (ctx.isTs && mask[endIdent] === '!') {
        endIdent = prevNonWsIdx(ctx, endIdent - 1);
        continue;
      }
      if (ctx.isTs && mask[endIdent] === '>') {
        const oa = skipTypeArgsBack(ctx, endIdent);
        if (oa >= 0) { endIdent = prevNonWsIdx(ctx, oa - 1); continue; }
      }
      if (mask[endIdent] === ')') {
        const open = matchBracket[endIdent];
        if (open >= 0) {
          let bp = prevNonWsIdx(ctx, open - 1);
          if (bp >= 1 && mask[bp] === '.' && mask[bp - 1] === '?') bp = prevNonWsIdx(ctx, bp - 2);
          const bi = bp >= 0 ? prevDecodedIdentAt(mask, bp, 16) : null;
          if (bi && bi.word === 'bind') {
            const beforeBind = stepBackOverDotBefore(ctx, bi.start);
            if (beforeBind >= 0) { endIdent = beforeBind; continue; }
          }
          const peeled = stepBackPureGroupingParens(ctx, endIdent);
          if (peeled < endIdent) { endIdent = peeled; continue; }
        }
        break;
      }
      const ident = prevDecodedIdentAt(mask, endIdent, 16);
      if (ident && NODE_TEST_CALL_NAMES.has(ident.word)) { matchedTest = true; break; }
      if (ident && INDIRECT_TEST_METHODS.has(ident.word)) {
        const beforeInd = stepBackOverDotBefore(ctx, ident.start);
        if (beforeInd >= 0) { endIdent = beforeInd; continue; }
      }
      break;
    }

    if (matchedTest) { result = 1; break; }
    const ident = endIdent >= 0 ? prevDecodedIdentAt(mask, endIdent, 16) : null;
    const prevCh = endIdent >= 0 ? mask[endIdent] : '';
    if (ident !== null || prevCh === ')' || prevCh === ']') break;
    parenIdx = enclosingParenOpen(ctx, parenIdx);
  }
  for (let i = 0; i < chain.length; i += 1) cache[chain[i]] = result;
  return result === 1;
}

export function isInsideNodeTestCall(ctx, keyOffset) {
  const openBraceIdx = enclosingBraceOpen(ctx, keyOffset);
  if (openBraceIdx < 0) return false;
  let d = ctx.enclosingDelim[openBraceIdx];
  let steps = 0;
  while (d >= 0 && ctx.mask[d] === '[' && steps < 8) {
    d = ctx.enclosingDelim[d];
    steps += 1;
  }
  if (d < 0 || ctx.mask[d] !== '(') return false;
  return isParenInsideNodeTestCall(ctx, d);
}
