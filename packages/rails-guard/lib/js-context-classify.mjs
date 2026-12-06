// js-context-classify.mjs — memoized O(1)-amortized JS/TS syntactic context
// classifiers (object literal vs block/destructuring, class body, method
// container, TS return types, and node:test call ancestry).

import {
  enclosingBraceOpen,
  enclosingParenOpen,
  hasLineTerminatorBetween,
  isWordCharCode,
  nextNonWsIdx,
  nextWordAt,
  prevNonWsIdx,
  prevWordAt,
} from './js-context-index.mjs';

const NODE_TEST_CALL_NAMES = new Set(['test', 'it', 'describe', 'suite']);
const NON_OBJECT_BRACE_WORDS = new Set([
  'const', 'let', 'var', 'import', 'export', 'type', 'interface', 'enum',
  'if', 'else', 'try', 'catch', 'finally', 'do', 'while', 'for', 'switch',
  'class', 'namespace', 'static',
]);
const NON_OBJECT_AFTER_WORDS = new Set(['from', 'of', 'in']);
const CLASS_HEADER_STOP_WORDS = new Set([
  'return', 'if', 'else', 'while', 'for', 'switch', 'case', 'default',
  'try', 'catch', 'finally', 'do', 'function', 'import', 'export',
  'const', 'let', 'var', 'throw', 'break', 'continue', 'debugger',
  'interface', 'type', 'enum', 'namespace',
]);

export function isClassBodyOpen(ctx, openBraceIdx) {
  if (openBraceIdx < 0 || ctx.mask[openBraceIdx] !== '{') return false;
  const cached = ctx.classBodyCache[openBraceIdx];
  if (cached !== 0) return cached === 1;

  const { mask, matchBracket } = ctx;
  let p = prevNonWsIdx(ctx, openBraceIdx - 1);
  let result = -1;
  let angleDepth = 0;
  let steps = 0;

  while (p >= 0 && steps < 64) {
    steps += 1;
    const ch = mask[p];
    if (ch === ';' || ch === '{' || ch === '}' || ch === '=' || ch === '?' || ch === ':') break;
    if (ch === ')' || ch === ']') {
      const open = matchBracket[p];
      if (open < 0) break;
      p = prevNonWsIdx(ctx, open - 1);
      continue;
    }
    if (ch === '>') {
      if (p > 0 && mask[p - 1] === '=') break;
      angleDepth += 1;
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    if (ch === '<') {
      if (angleDepth === 0) break;
      angleDepth -= 1;
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    if (ch === '.' || ch === ',' || ch === '&' || ch === '|') {
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    if (isWordCharCode(mask.charCodeAt(p))) {
      let start = p;
      while (start > 0 && isWordCharCode(mask.charCodeAt(start - 1))) start -= 1;
      const word = p - start + 1 <= 16 ? mask.slice(start, p + 1) : '';
      if (angleDepth === 0) {
        if (word === 'class') {
          const beforeClass = prevNonWsIdx(ctx, start - 1);
          if (beforeClass < 0 || mask[beforeClass] !== '.') result = 1;
          break;
        }
        if (CLASS_HEADER_STOP_WORDS.has(word)) break;
      }
      p = prevNonWsIdx(ctx, start - 1);
      continue;
    }
    break;
  }

  ctx.classBodyCache[openBraceIdx] = result;
  return result === 1;
}

function scanTsReturnTypeEnd(ctx, colonIdx) {
  const { mask, len, matchBracket } = ctx;
  let p = nextNonWsIdx(ctx, colonIdx + 1);
  if (p >= len) return null;

  if (mask[p] === '{') {
    const close = matchBracket[p];
    if (close < 0) return null;
    const afterObj = nextNonWsIdx(ctx, close + 1);
    if (afterObj >= len) return null;
    if (mask[afterObj] === '=' && mask[afterObj + 1] === '>') return { kind: 'arrow', idx: afterObj };
    if (mask[afterObj] === '{') return { kind: 'brace', idx: afterObj };
    return null;
  }

  let sawTypeToken = false;
  let angleDepth = 0;
  let steps = 0;
  let justJumpedParen = false;

  while (p < len && steps < 64) {
    steps += 1;
    const ch = mask[p];
    if (ch === '=' && mask[p + 1] === '>') {
      if (angleDepth === 0 && sawTypeToken && !justJumpedParen) return { kind: 'arrow', idx: p };
      sawTypeToken = false;
      justJumpedParen = false;
      p = nextNonWsIdx(ctx, p + 2);
      continue;
    }
    if (ch === '{') {
      if (angleDepth === 0 && sawTypeToken) return { kind: 'brace', idx: p };
      const close = matchBracket[p];
      if (close < 0) return null;
      sawTypeToken = true;
      justJumpedParen = false;
      p = nextNonWsIdx(ctx, close + 1);
      continue;
    }
    if (ch === ';' || ch === ')' || ch === '}' || ch === '=') return null;
    if (ch === ',' && angleDepth === 0) return null;
    if (ch === '(' || ch === '[') {
      const close = matchBracket[p];
      if (close < 0) return null;
      justJumpedParen = ch === '(' && !sawTypeToken;
      sawTypeToken = true;
      p = nextNonWsIdx(ctx, close + 1);
      continue;
    }
    if (ch === '<') {
      angleDepth += 1;
      justJumpedParen = false;
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (ch === '>') {
      if (angleDepth === 0) return null;
      angleDepth -= 1;
      justJumpedParen = false;
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (ch === '.' || ch === '|' || ch === '&' || ch === '?' || ch === ':' || ch === ',') {
      justJumpedParen = false;
      p = nextNonWsIdx(ctx, p + 1);
      continue;
    }
    if (isWordCharCode(mask.charCodeAt(p))) {
      let end = p;
      while (end + 1 < len && isWordCharCode(mask.charCodeAt(end + 1))) end += 1;
      sawTypeToken = true;
      justJumpedParen = false;
      p = nextNonWsIdx(ctx, end + 1);
      continue;
    }
    return null;
  }
  return null;
}

export function isTsReturnTypeBeforeBrace(ctx, colonIdx) {
  const end = scanTsReturnTypeEnd(ctx, colonIdx);
  return end !== null && end.kind === 'brace';
}

function isParamParen(ctx, openParenIdx) {
  if (openParenIdx < 0 || ctx.mask[openParenIdx] !== '(') return false;
  const cached = ctx.paramParenCache[openParenIdx];
  if (cached !== 0) return cached === 1;

  const { mask, len, matchBracket } = ctx;
  let result = -1;
  const beforeParenIdx = prevNonWsIdx(ctx, openParenIdx - 1);
  const beforeParenWord = prevWordAt(mask, beforeParenIdx, 16);

  if (beforeParenWord === 'function' || beforeParenWord === 'catch') {
    result = 1;
  } else if (beforeParenWord) {
    const kwIdx = prevNonWsIdx(ctx, beforeParenIdx - beforeParenWord.length);
    const starOrKw = kwIdx >= 0 && mask[kwIdx] === '*' ? prevNonWsIdx(ctx, kwIdx - 1) : kwIdx;
    if (prevWordAt(mask, starOrKw, 16) === 'function') result = 1;
  }

  if (result !== 1) {
    const closeParenIdx = matchBracket[openParenIdx];
    if (closeParenIdx >= 0) {
      const afterParenIdx = nextNonWsIdx(ctx, closeParenIdx + 1);
      if (afterParenIdx < len) {
        const afterCh = mask[afterParenIdx];
        if (afterCh === '=' && mask[afterParenIdx + 1] === '>') {
          result = 1;
        } else if (afterCh === '{') {
          if (
            !hasLineTerminatorBetween(ctx, closeParenIdx, afterParenIdx)
            || isMethodContainerBrace(ctx, enclosingBraceOpen(ctx, openParenIdx))
          ) {
            result = 1;
          }
        } else if (afterCh === ':') {
          const beforeParenChar = beforeParenIdx >= 0 ? mask[beforeParenIdx] : '';
          if (beforeParenChar !== '?' && beforeParenChar !== '&' && beforeParenChar !== '|') {
            const retEnd = scanTsReturnTypeEnd(ctx, afterParenIdx);
            if (retEnd?.kind === 'arrow') {
              result = 1;
            } else if (
              retEnd?.kind === 'brace'
              && (
                !hasLineTerminatorBetween(ctx, closeParenIdx, retEnd.idx)
                || isMethodContainerBrace(ctx, enclosingBraceOpen(ctx, openParenIdx))
              )
            ) {
              result = 1;
            }
          }
        }
      }
    }
  }

  ctx.paramParenCache[openParenIdx] = result;
  return result === 1;
}

function isBraceNonObject(ctx, openBraceIdx) {
  const { mask, len, matchBracket } = ctx;
  if (openBraceIdx > 0 && mask[openBraceIdx - 1] === '$') return true;
  const beforeBraceIdx = prevNonWsIdx(ctx, openBraceIdx - 1);
  let beforeChar = '';
  if (beforeBraceIdx >= 0) {
    beforeChar = mask[beforeBraceIdx];
    if (beforeChar === ')') return true;
    if (beforeChar === '>' && beforeBraceIdx > 0 && mask[beforeBraceIdx - 1] === '=') return true;
    if (NON_OBJECT_BRACE_WORDS.has(prevWordAt(mask, beforeBraceIdx, 16))) return true;
  }
  if (isClassBodyOpen(ctx, openBraceIdx)) return true;

  const closeBraceIdx = matchBracket[openBraceIdx];
  let afterChar = '';
  if (closeBraceIdx >= 0) {
    const afterBraceIdx = nextNonWsIdx(ctx, closeBraceIdx + 1);
    if (afterBraceIdx < len) {
      afterChar = mask[afterBraceIdx];
      if (afterChar === '=' && mask[afterBraceIdx + 1] !== '=' && mask[afterBraceIdx + 1] !== '>') {
        return true;
      }
      if (NON_OBJECT_AFTER_WORDS.has(nextWordAt(mask, afterBraceIdx, 16))) return true;
    }
  }

  if (beforeChar === '(' || beforeChar === ',') {
    const openParenIdx = enclosingParenOpen(ctx, openBraceIdx);
    if (openParenIdx >= 0) {
      if (isParamParen(ctx, openParenIdx)) return true;
      if (afterChar === ':') {
        const closeParenIdx = matchBracket[openParenIdx];
        if (closeParenIdx >= 0) {
          const afterParenIdx = nextNonWsIdx(ctx, closeParenIdx + 1);
          if (afterParenIdx < len && mask[afterParenIdx] === ':' && scanTsReturnTypeEnd(ctx, afterParenIdx) !== null) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

/** Memoized O(1)-amortized check: true when `startBraceIdx` opens an object literal. */
export function isBraceObjectLiteral(ctx, startBraceIdx) {
  if (startBraceIdx < 0 || ctx.mask[startBraceIdx] !== '{') return false;
  const cache = ctx.objLiteralCache;
  const cached = cache[startBraceIdx];
  if (cached !== 0) return cached === 1;

  const chain = [];
  let braceIdx = startBraceIdx;
  let result = 1;
  while (braceIdx >= 0) {
    const c = cache[braceIdx];
    if (c !== 0) {
      result = c;
      break;
    }
    chain.push(braceIdx);
    if (isBraceNonObject(ctx, braceIdx)) {
      result = -1;
      break;
    }
    const beforeIdx = prevNonWsIdx(ctx, braceIdx - 1);
    if (beforeIdx < 0 || ctx.mask[beforeIdx] !== ':') {
      result = 1;
      break;
    }
    const parent = ctx.enclosingDelim[braceIdx];
    braceIdx = parent >= 0 && ctx.mask[parent] === '{' ? parent : -1;
  }
  for (let i = 0; i < chain.length; i += 1) {
    cache[chain[i]] = result;
  }
  return result === 1;
}

/** True when `keyOffset` sits inside an object literal (not destructuring/import/export/block). */
export function isObjectLiteralContext(ctx, keyOffset) {
  const braceIdx = enclosingBraceOpen(ctx, keyOffset);
  return braceIdx >= 0 && isBraceObjectLiteral(ctx, braceIdx);
}

/**
 * True ONLY when `braceIdx` opens a class body or an unambiguous object literal
 * where shorthand method syntax (`fit(x) { ... }`) is legal — never a bare or
 * labeled statement block, arrow body, function body, or control-flow block.
 */
export function isMethodContainerBrace(ctx, braceIdx) {
  if (braceIdx < 0 || ctx.mask[braceIdx] !== '{') return false;
  if (isClassBodyOpen(ctx, braceIdx)) return true;

  const beforeIdx = prevNonWsIdx(ctx, braceIdx - 1);
  if (beforeIdx < 0) return false;
  const beforeChar = ctx.mask[beforeIdx];
  if (beforeChar === ';' || beforeChar === '}') return false;
  if (beforeChar === '{' && !(beforeIdx > 0 && ctx.mask[beforeIdx - 1] === '$')) return false;
  if (beforeChar === ':') {
    const parent = enclosingBraceOpen(ctx, braceIdx);
    if (parent >= 0) return isBraceObjectLiteral(ctx, parent);
    const labelEnd = prevNonWsIdx(ctx, beforeIdx - 1);
    const labelWord = prevWordAt(ctx.mask, labelEnd, 32);
    if (labelWord === 'default') return false;
    if (labelWord) {
      const beforeLabel = prevNonWsIdx(ctx, labelEnd - labelWord.length);
      if (beforeLabel < 0) return false;
      const ch = ctx.mask[beforeLabel];
      if (ch === ';' || ch === '{' || ch === '}' || ch === ':') return false;
    }
  }
  return isBraceObjectLiteral(ctx, braceIdx);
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
    const endIdent = prevNonWsIdx(ctx, parenIdx - 1);
    if (endIdent >= 0 && NODE_TEST_CALL_NAMES.has(prevWordAt(ctx.mask, endIdent, 16))) {
      result = 1;
      break;
    }
    const prevWord = endIdent >= 0 ? prevWordAt(ctx.mask, endIdent, 16) : '';
    const prevCh = endIdent >= 0 ? ctx.mask[endIdent] : '';
    if (prevWord !== '' || prevCh === ')' || prevCh === ']') break;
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
