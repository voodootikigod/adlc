// js-call-syntax.mjs — O(N)-preserving call-target resolution (direct, optional,
// grouping parens, chained indirect `.call`/`.apply`/`.bind`, tagged templates,
// TS `!`/`<T>`/`as`/`satisfies`), global suppression calls, and computed methods.

import {
  enclosingBraceOpen,
  hasLineTerminatorBetween,
  nextNonWsIdx,
  nextWordAt,
  prevNonWsIdx,
  prevWordAt,
} from './js-context-index.mjs';
import { nextDecodedIdentAt } from './js-ident-decode.mjs';
import { decodeJsLiteral } from './js-string-decode.mjs';
import {
  getDeclBodyKind,
  isGroupingParenOpen,
  isMemberBefore,
} from './js-decl-headers.mjs';
import {
  isTsTypeLiteralBrace,
  scanTsReturnTypeEnd,
  skipTypeArgsForward,
} from './js-ts-types.mjs';
import {
  skipTsTypeExprForward,
  unwrapBracketExprEnd,
} from './js-ts-call-wrappers.mjs';
import { isSimpleAssignAt } from './js-brace-classify.mjs';
import {
  isMethodContainerBrace,
  isMethodNamePosition,
} from './js-context-classify.mjs';

export { isGroupingParenOpen };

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

export const INDIRECT_CALL_METHODS = new Set(['call', 'apply', 'bind']);
const GLOBAL_RECEIVERS = new Set(['globalThis', 'global']);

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

function isIndirectValuePrefix(ctx, idx, floor) {
  if (idx < floor) return true;
  const { mask } = ctx;
  const ch = mask[idx];
  if (ch === '[' || ch === '(' || ch === ',' || ch === '?' || ch === ':') return true;
  if (ch === '=' && isSimpleAssignAt(mask, idx)) return true;
  if (idx > 0 && ((ch === '&' && mask[idx - 1] === '&') || (ch === '|' && mask[idx - 1] === '|'))) return true;
  return prevWordAt(mask, idx, 16) === 'await' && !isMemberBefore(ctx, idx - 4);
}

function matchesIndirectMethodLiteral(ctx, litStart, litEnd) {
  if (litStart < 0 || litEnd <= litStart) return false;
  const raw = ctx.raw;
  const q = raw[litStart];
  if ((q !== '\'' && q !== '"' && q !== '`') || raw[litEnd] !== q) return false;
  let hasEscape = false;
  for (let k = litStart + 1; k < litEnd; k += 1) {
    const c = raw.charCodeAt(k);
    if (q === '`' && c === 36 && k + 1 < litEnd && raw.charCodeAt(k + 1) === 123) return false;
    if (c === 92) { hasEscape = true; break; }
  }
  if (!hasEscape) {
    const rawLen = litEnd - litStart + 1;
    return rawLen >= 6 && rawLen <= 7 && INDIRECT_CALL_METHODS.has(raw.slice(litStart + 1, litEnd));
  }
  const decoded = decodeJsLiteral(raw.slice(litStart, litEnd + 1));
  return decoded !== null && INDIRECT_CALL_METHODS.has(decoded);
}

/** Walk backward inside `[lo, curHi]` to the previous ternary `:` or `||`/`??` branch end. */
export function prevBracketBranchEnd(ctx, lo, curHi) {
  const { mask, matchBracket } = ctx;
  let p = curHi;
  for (let steps = 0; p >= lo && steps < 64; steps += 1) {
    const ch = mask[p];
    if (ch === ',' || ch === ';') return -1;
    if (ch === ')' || ch === ']' || ch === '}') {
      const op = matchBracket[p];
      if (op < lo) return -1;
      p = prevNonWsIdx(ctx, op - 1);
      continue;
    }
    if (ch === ':' && ctx.isTernaryColon[p] === 1) return prevNonWsIdx(ctx, p - 1);
    if ((ch === '|' || ch === '?') && p > lo && mask[p - 1] === ch) return prevNonWsIdx(ctx, p - 2);
    p = prevNonWsIdx(ctx, p - 1);
  }
  return -1;
}

/** True iff `[openBracket..closeBracket]` evaluates to `'call'`, `'apply'`, or `'bind'`. */
export function isBracketIndirectMethod(ctx, openBracket, closeBracket) {
  if (openBracket < 0 || closeBracket <= openBracket) return false;
  const { mask, matchBracket } = ctx;
  let lo = nextNonWsIdx(ctx, openBracket + 1);
  let hi = prevNonWsIdx(ctx, closeBracket - 1);
  while (lo < hi && mask[lo] === '(' && mask[hi] === ')' && matchBracket[lo] === hi) {
    lo = nextNonWsIdx(ctx, lo + 1);
    hi = prevNonWsIdx(ctx, hi - 1);
  }
  if (lo >= hi) return false;

  let curHi = hi;
  for (let branch = 0; branch < 8 && curHi >= lo; branch += 1) {
    const { hi: effHi, lo: effLo } = unwrapBracketExprEnd(ctx, curHi, lo);
    const q = mask[effHi];
    if (q === '\'' || q === '"' || q === '`') {
      const litStart = prevNonWsIdx(ctx, effHi - 1);
      if (litStart >= effLo && litStart < effHi && mask[litStart] === q
        && isIndirectValuePrefix(ctx, prevNonWsIdx(ctx, litStart - 1), effLo)
        && matchesIndirectMethodLiteral(ctx, litStart, effHi)) {
        return true;
      }
    }
    curHi = prevBracketBranchEnd(ctx, lo, curHi);
  }
  return false;
}

function makeTerminalTarget(parenIdx, isOptionalCall, isTaggedTemplate, hasTsTypeArgs) {
  return {
    parenIdx, unwrappedParens: 0, isIndirect: false,
    isOptionalCall, isTaggedTemplate, hasTsAssertion: false, hasTsTypeArgs,
  };
}

/**
 * Memoized O(N)-total call-target resolver supporting direct calls, optional
 * calls (`?.(`, `?.<T>(`), tagged templates, arbitrarily nested grouping parens,
 * chained `.call`/`.apply`/`.bind`/`['call']`, and TS `!`/`<T>`/`as`/`satisfies`.
 */
export function resolveCallTarget(ctx, fromIdx) {
  const cache = ctx.callTargetCache;
  if (cache.has(fromIdx)) return cache.get(fromIdx);

  const { mask, len, matchBracket } = ctx;
  const steps = [];
  let pos = fromIdx;
  let result = null;

  while (pos < len) {
    if (cache.has(pos)) { result = cache.get(pos); break; }
    const idx = nextNonWsIdx(ctx, pos);
    if (idx >= len) break;
    const ch = mask[idx];

    if (ch === '(') { result = makeTerminalTarget(idx, false, false, false); cache.set(pos, result); break; }
    if (ch === '`') { result = makeTerminalTarget(-1, false, true, false); cache.set(pos, result); break; }
    if (ch === '?' && mask[idx + 1] === '.') {
      const afterOpt = nextNonWsIdx(ctx, idx + 2);
      if (afterOpt >= len) break;
      if (mask[afterOpt] === '(') {
        result = makeTerminalTarget(afterOpt, true, false, false);
        cache.set(pos, result);
        break;
      }
      if (ctx.isTs && mask[afterOpt] === '<') {
        const closeAngle = skipTypeArgsForward(ctx, afterOpt);
        const afterArgs = closeAngle >= 0 ? nextNonWsIdx(ctx, closeAngle + 1) : len;
        if (afterArgs < len && mask[afterArgs] === '(') {
          result = makeTerminalTarget(afterArgs, true, false, true);
          cache.set(pos, result);
        }
        break;
      }
      if (mask[afterOpt] === '[') {
        const closeBr = matchBracket[afterOpt];
        if (isBracketIndirectMethod(ctx, afterOpt, closeBr)) {
          steps.push({ pos, dParen: 0, dInd: true, dAssert: false, dArgs: false });
          pos = closeBr + 1;
          continue;
        }
      } else {
        const ident = nextDecodedIdentAt(mask, afterOpt, 16);
        if (ident && INDIRECT_CALL_METHODS.has(ident.word)) {
          steps.push({ pos, dParen: 0, dInd: true, dAssert: false, dArgs: false });
          pos = ident.end;
          continue;
        }
      }
      break;
    }
    if (ch === ')') {
      const open = matchBracket[idx];
      if (open < 0 || !isGroupingParenOpen(ctx, open)) break;
      steps.push({ pos, dParen: 1, dInd: false, dAssert: false, dArgs: false });
      pos = idx + 1;
      continue;
    }
    if (ch === '.' && mask[idx + 1] !== '.') {
      const ident = nextDecodedIdentAt(mask, nextNonWsIdx(ctx, idx + 1), 16);
      if (ident && INDIRECT_CALL_METHODS.has(ident.word)) {
        steps.push({ pos, dParen: 0, dInd: true, dAssert: false, dArgs: false });
        pos = ident.end;
        continue;
      }
      break;
    }
    if (ch === '[') {
      const closeBr = matchBracket[idx];
      if (isBracketIndirectMethod(ctx, idx, closeBr)) {
        steps.push({ pos, dParen: 0, dInd: true, dAssert: false, dArgs: false });
        pos = closeBr + 1;
        continue;
      }
      break;
    }
    if (ctx.isTs) {
      if (ch === '!' && mask[idx + 1] !== '='
        && !hasLineTerminatorBetween(ctx, prevNonWsIdx(ctx, pos - 1), idx)) {
        steps.push({ pos, dParen: 0, dInd: false, dAssert: true, dArgs: false });
        pos = idx + 1;
        continue;
      }
      if (ch === '<') {
        const closeAngle = skipTypeArgsForward(ctx, idx);
        if (closeAngle >= 0) {
          steps.push({ pos, dParen: 0, dInd: false, dAssert: false, dArgs: true });
          pos = closeAngle + 1;
          continue;
        }
      }
      const kw = nextWordAt(mask, idx, 16);
      if ((kw === 'as' || kw === 'satisfies')
        && !hasLineTerminatorBetween(ctx, prevNonWsIdx(ctx, pos - 1), idx)) {
        const typeEnd = skipTsTypeExprForward(ctx, nextNonWsIdx(ctx, idx + kw.length));
        if (typeEnd > idx) {
          steps.push({ pos, dParen: 0, dInd: false, dAssert: true, dArgs: false });
          pos = typeEnd;
          continue;
        }
      }
    }
    break;
  }

  let cur = result;
  if (cur === null && pos < len) cache.set(pos, null);
  if (steps.length === 0) { cache.set(fromIdx, cur); return cur; }
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const s = steps[i];
    if (cur !== null) {
      cur = {
        parenIdx: cur.parenIdx,
        unwrappedParens: cur.unwrappedParens + s.dParen,
        isIndirect: cur.isIndirect || s.dInd,
        isOptionalCall: cur.isOptionalCall,
        isTaggedTemplate: cur.isTaggedTemplate,
        hasTsAssertion: cur.hasTsAssertion || s.dAssert,
        hasTsTypeArgs: cur.hasTsTypeArgs || s.dArgs,
      };
    }
    cache.set(s.pos, cur);
  }
  return cur;
}

function isMethodDeclAfterParen(ctx, nameStart, parenIdx) {
  const closeParen = ctx.matchBracket[parenIdx];
  if (closeParen < 0) return false;
  const afterParen = nextNonWsIdx(ctx, closeParen + 1);
  if (afterParen >= ctx.len) return false;
  const braceIdx = enclosingBraceOpen(ctx, nameStart);
  if (!isMethodNamePosition(ctx, nameStart, braceIdx)) return false;

  const afterCh = ctx.mask[afterParen];
  if (afterCh === '{') {
    return braceIdx >= 0 ? isMethodContainerBrace(ctx, braceIdx)
      : !hasLineTerminatorBetween(ctx, closeParen, afterParen);
  }
  if (afterCh === ':' && ctx.isTs) {
    const declKind = braceIdx >= 0 ? getDeclBodyKind(ctx, braceIdx) : -1;
    const isTypeLit = braceIdx >= 0 && declKind < 0 && isTsTypeLiteralBrace(ctx, braceIdx);
    const allowColon = !ctx.isTernaryColon[afterParen]
      || declKind === 2 || isTypeLit || declKind === 1;
    if (!allowColon) return false;
    const retEnd = scanTsReturnTypeEnd(ctx, afterParen);
    if (!retEnd) return false;
    if (retEnd.kind === 'brace') {
      return braceIdx >= 0 ? isMethodContainerBrace(ctx, braceIdx)
        : !hasLineTerminatorBetween(ctx, closeParen, retEnd.idx);
    }
    if (braceIdx >= 0 && retEnd.kind !== 'arrow') {
      return declKind === 2 || isTypeLit || (declKind === 1 && retEnd.kind !== 'comma');
    }
  }
  return false;
}

/** True for operative global `xit`/`fit`/`xtest`/`ftest`/`xdescribe`/`fdescribe` invocations. */
export function isGlobalSuppressionCall(ctx, absStart, absEnd) {
  const prevIdx = prevNonWsIdx(ctx, absStart - 1);
  let isGlobalReceiver = false;
  if (prevIdx >= 0) {
    const prevChar = ctx.mask[prevIdx];
    if (prevChar === '#') return false;
    if (isDotMemberAccess(ctx.mask, prevIdx)) {
      let beforeDot = prevNonWsIdx(ctx, prevIdx - 1);
      if (beforeDot >= 0 && ctx.mask[beforeDot] === '?') beforeDot = prevNonWsIdx(ctx, beforeDot - 1);
      const recv = beforeDot >= 0 ? prevWordAt(ctx.mask, beforeDot, 16) : '';
      if (GLOBAL_RECEIVERS.has(recv) && !isMemberBefore(ctx, beforeDot - recv.length + 1)) {
        isGlobalReceiver = true;
      } else {
        return false;
      }
    } else {
      const kwEnd = prevChar === '*' ? prevNonWsIdx(ctx, prevIdx - 1) : prevIdx;
      if (prevWordAt(ctx.mask, kwEnd, 16) === 'function' && !isMemberBefore(ctx, kwEnd - 7)) {
        return false;
      }
    }
  }

  const target = resolveCallTarget(ctx, absEnd);
  if (!target) return false;
  if (isGlobalReceiver || target.unwrappedParens > 0 || target.isIndirect
    || target.isOptionalCall || target.isTaggedTemplate || target.hasTsAssertion) {
    return true;
  }
  return !isMethodDeclAfterParen(ctx, absStart, target.parenIdx);
}

/** True when `[...](...)` is a class/object/interface computed method definition rather than a call. */
export function isComputedMethodDefinition(ctx, openBracket, parenIdx) {
  return isMethodDeclAfterParen(ctx, openBracket, parenIdx);
}
