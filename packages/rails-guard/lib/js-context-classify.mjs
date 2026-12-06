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
  isSimpleAssignAt,
  isStatementBlockOpen,
} from './js-brace-classify.mjs';

const NODE_TEST_CALL_NAMES = new Set(['test', 'it', 'describe', 'suite']);
const CONTROL_FLOW_WORDS = new Set(['if', 'while', 'for', 'switch', 'with', 'catch', 'function']);
const METHOD_MODIFIERS = new Set([
  'async', 'static', 'get', 'set',
  'public', 'private', 'protected', 'override', 'abstract', 'readonly', 'declare',
]);
const EXPR_CONT_KEYWORDS = new Set([
  'return', 'throw', 'yield', 'await', 'typeof', 'void', 'delete', 'new', 'in', 'instanceof', 'case', 'of',
]);
const ARROW_PREDECESSOR_WORDS = new Set(['return', 'throw', 'yield', 'await', 'case']);

function isArrowPredecessor(ctx, idx) {
  if (idx < 0) return true;
  const { mask } = ctx;
  const ch = mask[idx];
  if (ch === '(' || ch === '[' || ch === ',' || ch === ':' || ch === '?'
    || ch === ';' || ch === '{' || ch === '}') {
    return true;
  }
  if (isSimpleAssignAt(mask, idx)) return true;
  if (ch === '>' && idx > 0 && mask[idx - 1] === '=') return true;
  if ((ch === '&' && idx > 0 && mask[idx - 1] === '&')
    || (ch === '|' && idx > 0 && mask[idx - 1] === '|')) {
    return true;
  }
  const word = prevWordAt(mask, idx, 16);
  if (word !== '' && ARROW_PREDECESSOR_WORDS.has(word)) {
    return !isMemberBefore(ctx, idx - word.length + 1);
  }
  if (word === 'default') {
    const beforeDef = prevNonWsIdx(ctx, idx - 7);
    return prevWordAt(mask, beforeDef, 16) === 'export' && !isMemberBefore(ctx, beforeDef - 5);
  }
  return false;
}

function resolveMethodNameStart(ctx, effIdx, hasWord, wordStart, beforeWord) {
  if (hasWord && !CONTROL_FLOW_WORDS.has(beforeWord)) return wordStart;
  if (effIdx < 0) return -1;
  const ch = ctx.mask[effIdx];
  if (ch === ']') return ctx.matchBracket[effIdx];
  if (ch === '\'' || ch === '"') {
    const openQ = prevNonWsIdx(ctx, effIdx - 1);
    return openQ >= 0 && openQ < effIdx && ctx.mask[openQ] === ch ? openQ : -1;
  }
  return -1;
}

/**
 * Positive-allowlist check: true ONLY when `nameStart` sits in valid method
 * declaration position inside `containerBrace` (or a single-line diff snippet).
 */
export function isMethodNamePosition(ctx, nameStart, containerBrace) {
  const { mask, matchBracket } = ctx;
  let modStart = nameStart;
  let sawStar = false;
  let steps = 0;
  let p = prevNonWsIdx(ctx, nameStart - 1);

  while (p >= 0 && steps < 12) {
    steps += 1;
    if (mask[p] === '*') {
      sawStar = true;
      modStart = p;
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    const word = prevWordAt(mask, p, 16);
    if (word !== '' && METHOD_MODIFIERS.has(word)) {
      const wStart = p - word.length + 1;
      if (isMemberBefore(ctx, wStart)) return false;
      modStart = wStart;
      p = prevNonWsIdx(ctx, wStart - 1);
      continue;
    }
    break;
  }

  if (containerBrace < 0) {
    return p < 0 || mask[p] === ';' || mask[p] === '}' || mask[p] === ',';
  }
  if (p === containerBrace) return true;
  if (p < containerBrace) return false;

  const declKind = getDeclBodyKind(ctx, containerBrace);
  if (declKind === 1 || declKind === 2 || (ctx.isTs && isTsTypeLiteralBrace(ctx, containerBrace))) {
    if (mask[p] === ';' && ctx.enclosingDelim[p] === containerBrace) return true;
    if (declKind !== 1 && mask[p] === ',' && ctx.enclosingDelim[p] === containerBrace) return true;
    if (mask[p] === '}') {
      if (!sawStar && hasLineTerminatorBetween(ctx, p, modStart)) return true;
      const open = matchBracket[p];
      if (open < 0 || ctx.enclosingDelim[open] !== containerBrace) return false;
      if (ctx.exprBraceCache[open] === 0) {
        warmAncestors(ctx, containerBrace);
        computeBraceDestructuring(ctx, open);
        computeExpressionPositionBrace(ctx, open);
      }
      return ctx.exprBraceCache[open] !== 1;
    }
    if (!sawStar && hasLineTerminatorBetween(ctx, p, modStart)) {
      const ch = mask[p];
      if (isIdentCharCode(mask, p)) {
        const w = prevWordAt(mask, p, 16);
        return w === '' || !EXPR_CONT_KEYWORDS.has(w);
      }
      return ch === '\'' || ch === '"' || ch === '`' || ch === ']' || ch === ')';
    }
    return false;
  }

  return mask[p] === ',' && ctx.enclosingDelim[p] === containerBrace;
}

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

  const hasWord = effIdx >= 0 && isIdentCharCode(mask, effIdx);
  const wordStart = hasWord ? scanWordStart(ctx, effIdx) : -1;
  const beforeWord = hasWord && (effIdx - wordStart + 1 <= 16) ? mask.slice(wordStart, effIdx + 1) : '';

  // Rule P1: function / function* / catch parameter lists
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

  if (result !== 1) {
    const closeParenIdx = matchBracket[openParenIdx];
    const afterParenIdx = closeParenIdx >= 0 ? nextNonWsIdx(ctx, closeParenIdx + 1) : len;
    if (afterParenIdx < len) {
      const afterCh = mask[afterParenIdx];
      if (afterCh === '=' && mask[afterParenIdx + 1] === '>') {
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
              if (getDeclBodyKind(ctx, container) === 1 || ctx.exprBraceCache[container] === 1) result = 1;
            } else if (!hasLineTerminatorBetween(ctx, closeParenIdx, afterParenIdx)) {
              result = 1;
            }
          }
        }
      } else if (afterCh === ':' && ctx.isTs && !ctx.isTernaryColon[afterParenIdx]) {
        const retEnd = scanTsReturnTypeEnd(ctx, afterParenIdx);
        if (retEnd !== null) {
          if (retEnd.kind === 'arrow') {
            if (!hasWord || beforeWord === 'async') {
              const beforeArrow = beforeWord === 'async' ? prevNonWsIdx(ctx, wordStart - 1) : effIdx;
              if (isArrowPredecessor(ctx, beforeArrow)) result = 1;
            }
          } else if (retEnd.kind === 'brace') {
            const nameStart = resolveMethodNameStart(ctx, effIdx, hasWord, wordStart, beforeWord);
            if (nameStart >= 0) {
              const container = enclosingBraceOpen(ctx, openParenIdx);
              if (isMethodNamePosition(ctx, nameStart, container)) {
                if (container >= 0) {
                  if (getDeclBodyKind(ctx, container) === 1 || ctx.exprBraceCache[container] === 1) result = 1;
                } else if (!hasLineTerminatorBetween(ctx, closeParenIdx, retEnd.idx)) {
                  result = 1;
                }
              }
            }
          } else {
            const container = enclosingBraceOpen(ctx, openParenIdx);
            if (container >= 0) {
              const declKind = getDeclBodyKind(ctx, container);
              const isTypeLit = declKind < 0 && isTsTypeLiteralBrace(ctx, container);
              const allowed = declKind === 2 || isTypeLit || (declKind === 1 && retEnd.kind !== 'comma');
              if (allowed) {
                const nameStart = resolveMethodNameStart(ctx, effIdx, hasWord, wordStart, beforeWord);
                if (nameStart >= 0) {
                  if (isMethodNamePosition(ctx, nameStart, container)) result = 1;
                } else if (declKind === 2 || isTypeLit) {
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

function isParenInsideNodeTestCall(ctx, startParenIdx) {
  const cache = ctx.nodeTestParenCache;
  const cached = cache[startParenIdx];
  if (cached !== 0) return cached === 1;

  const chain = [];
  let parenIdx = startParenIdx;
  let result = -1;
  while (parenIdx >= 0) {
    const c = cache[parenIdx];
    if (c !== 0) {
      result = c;
      break;
    }
    chain.push(parenIdx);
    let endIdent = prevNonWsIdx(ctx, parenIdx - 1);
    if (endIdent >= 1 && ctx.mask[endIdent] === '.' && ctx.mask[endIdent - 1] === '?') {
      endIdent = prevNonWsIdx(ctx, endIdent - 2);
    }
    const ident = endIdent >= 0 ? prevDecodedIdentAt(ctx.mask, endIdent, 16) : null;
    if (ident && NODE_TEST_CALL_NAMES.has(ident.word)) {
      result = 1;
      break;
    }
    const prevCh = endIdent >= 0 ? ctx.mask[endIdent] : '';
    if (ident !== null || prevCh === ')' || prevCh === ']') break;
    parenIdx = enclosingParenOpen(ctx, parenIdx);
  }
  for (let i = 0; i < chain.length; i += 1) {
    cache[chain[i]] = result;
  }
  return result === 1;
}

export function isInsideNodeTestCall(ctx, keyOffset) {
  const openBraceIdx = enclosingBraceOpen(ctx, keyOffset);
  if (openBraceIdx < 0) return false;
  const openParenIdx = enclosingParenOpen(ctx, openBraceIdx);
  if (openParenIdx < 0) return false;
  return isParenInsideNodeTestCall(ctx, openParenIdx);
}
