// js-method-position.mjs — Layer-3 positive-allowlist classifiers for class
// member blocks (`static {}`, prior methods) and method-name declaration sites.

import {
  hasLineTerminatorBetween,
  isIdentCharCode,
  prevNonWsIdx,
  prevWordAt,
  scanWordStart,
} from './js-context-index.mjs';
import {
  getDeclBodyKind,
  isMemberBefore,
  isTemplateInterpOpen,
} from './js-decl-headers.mjs';
import { isTsTypeLiteralBrace, skipTypeArgsBack } from './js-ts-types.mjs';

const CONTROL_FLOW_WORDS = new Set(['if', 'while', 'for', 'switch', 'with', 'catch', 'function']);
const METHOD_MODIFIERS = new Set([
  'async', 'static', 'get', 'set',
  'public', 'private', 'protected', 'override', 'abstract', 'readonly', 'declare',
]);
const EXPR_CONT_KEYWORDS = new Set([
  'return', 'throw', 'yield', 'await', 'typeof', 'void', 'delete', 'new', 'in', 'instanceof', 'case', 'of',
]);

export function resolveMethodNameStart(ctx, effIdx, hasWord, wordStart, beforeWord) {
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

/** Positive-allowlist check: true ONLY when `openBraceIdx` is a class method body or `static {}`. */
export function isClassMemberBlockOpen(ctx, openBraceIdx, containerBrace) {
  const { mask, matchBracket } = ctx;
  if (openBraceIdx <= containerBrace || getDeclBodyKind(ctx, openBraceIdx) > 0
    || isTemplateInterpOpen(ctx, openBraceIdx)) {
    return false;
  }
  const b = prevNonWsIdx(ctx, openBraceIdx - 1);
  if (b < containerBrace) return false;

  if (prevWordAt(mask, b, 16) === 'static' && !isMemberBefore(ctx, b - 5)) {
    const bs = prevNonWsIdx(ctx, b - 6);
    return bs === containerBrace || mask[bs] === ';' || mask[bs] === '}'
      || hasLineTerminatorBetween(ctx, bs, b - 5);
  }

  let closeParen = -1;
  if (mask[b] === ')') {
    closeParen = b;
  } else if (ctx.isTs) {
    let q = b;
    let angle = 0;
    let steps = 0;
    while (q > containerBrace && steps < 32) {
      steps += 1;
      const ch = mask[q];
      if (ch === ';' || ch === '{' || ch === '}' || ch === '=' || ch === '?') break;
      if (ch === ':' && angle === 0 && ctx.enclosingDelim[q] === containerBrace) {
        const bp = prevNonWsIdx(ctx, q - 1);
        if (bp > containerBrace && mask[bp] === ')') closeParen = bp;
        break;
      }
      if (ch === '>' && !(q > 0 && mask[q - 1] === '=')) { angle += 1; q = prevNonWsIdx(ctx, q - 1); continue; }
      if (ch === '<' && angle > 0) { angle -= 1; q = prevNonWsIdx(ctx, q - 1); continue; }
      if (ch === ')' || ch === ']' || ch === '}') {
        const op = matchBracket[q];
        if (op <= containerBrace) break;
        q = prevNonWsIdx(ctx, op - 1);
        continue;
      }
      q = prevNonWsIdx(ctx, q - 1);
    }
  }
  if (closeParen < 0) return false;
  const openParen = matchBracket[closeParen];
  if (openParen <= containerBrace) return false;

  let eff = prevNonWsIdx(ctx, openParen - 1);
  if (ctx.isTs && eff > containerBrace && mask[eff] === '>') {
    const oa = skipTypeArgsBack(ctx, eff);
    if (oa > containerBrace) eff = prevNonWsIdx(ctx, oa - 1);
  }
  if (eff <= containerBrace) return false;
  if (mask[eff] === '*') {
    const fnEnd = prevNonWsIdx(ctx, eff - 1);
    if (prevWordAt(mask, fnEnd, 16) === 'function') return false;
  }

  let mStart = -1;
  if (isIdentCharCode(mask, eff)) {
    const ws = scanWordStart(ctx, eff);
    const w = eff - ws + 1 <= 16 ? mask.slice(ws, eff + 1) : '';
    if (w === 'function' || isMemberBefore(ctx, ws)) return false;
    const beforeName = prevNonWsIdx(ctx, ws - 1);
    const fnCheck = beforeName >= 0 && mask[beforeName] === '*'
      ? prevNonWsIdx(ctx, beforeName - 1) : beforeName;
    if (prevWordAt(mask, fnCheck, 16) === 'function' && !isMemberBefore(ctx, fnCheck - 7)) return false;
    mStart = ws;
  } else if (mask[eff] === ']') {
    mStart = matchBracket[eff];
  } else if (mask[eff] === '\'' || mask[eff] === '"') {
    const openQ = prevNonWsIdx(ctx, eff - 1);
    if (openQ > containerBrace && openQ < eff && mask[openQ] === mask[eff]) mStart = openQ;
  }
  if (mStart <= containerBrace) return false;

  let modStart = mStart;
  let bm = prevNonWsIdx(ctx, mStart - 1);
  for (let s = 0; s < 8 && bm > containerBrace; s += 1) {
    if (mask[bm] === '*') { modStart = bm; bm = prevNonWsIdx(ctx, bm - 1); continue; }
    const mw = prevWordAt(mask, bm, 16);
    if (mw !== '' && METHOD_MODIFIERS.has(mw) && !isMemberBefore(ctx, bm - mw.length + 1)) {
      modStart = bm - mw.length + 1;
      bm = prevNonWsIdx(ctx, modStart - 1);
      continue;
    }
    break;
  }
  return bm === containerBrace || mask[bm] === ';' || mask[bm] === '}'
    || hasLineTerminatorBetween(ctx, bm, modStart);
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
      if (declKind !== 1) return false;
      const open = matchBracket[p];
      return open >= 0 && ctx.enclosingDelim[open] === containerBrace
        && isClassMemberBlockOpen(ctx, open, containerBrace);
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
