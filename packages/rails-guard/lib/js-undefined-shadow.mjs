// js-undefined-shadow.mjs — Layer-5 lazy O(N) detector for local `undefined`
// shadowing/reassignment (declarations, multi-declarator lists, assignments,
// compound assignments, prefix/postfix ++/--, params, imports, destructuring).

import {
  hasLineTerminatorBetween,
  isIdentCharCode,
  nextNonWsIdx,
  nextWordAt,
  prevNonWsIdx,
  prevWordAt,
  scanWordStart,
} from './js-context-index.mjs';
import { scanDecodedIdents } from './js-ident-decode.mjs';
import { isGroupingParenOpen, isMemberBefore } from './js-decl-headers.mjs';
import {
  isAssignOpAt,
  isForHeaderParen,
  isSimpleAssignAt,
  isSpreadAt,
} from './js-brace-classify.mjs';
import {
  isBraceDestructuring,
  isBraceObjectLiteral,
  isBracketDestructuring,
  isParamParen,
} from './js-context-classify.mjs';

const UNDEFINED_SET = new Set(['undefined']);
const UNDEFINED_BIND_WORDS = new Set(['const', 'let', 'var', 'function', 'class', 'import']);
const VAR_DECL_STOP_WORDS = new Set([
  'return', 'throw', 'break', 'continue', 'case', 'default', 'else', 'do', 'yield',
]);
const VAR_DECL_PREFIX_WORDS = new Set([
  'typeof', 'void', 'delete', 'await', 'new', 'in', 'instanceof', 'of',
]);

function isInVarDeclList(ctx, commaIdx, enc) {
  const { mask, matchBracket } = ctx;
  if (enc >= 0) {
    const ech = mask[enc];
    if (ech === '[') return false;
    if (ech === '(' && !isForHeaderParen(ctx, enc)) return false;
    if (ech === '{' && isBraceObjectLiteral(ctx, enc)) return false;
  }
  const cache = ctx.varDeclCommaCache;
  if (cache.has(commaIdx)) return cache.get(commaIdx);
  const commas = [commaIdx];
  let result = false;
  let p = prevNonWsIdx(ctx, commaIdx - 1);
  let prevTok = commaIdx;
  while (p > enc) {
    const ch = mask[p];
    if (ch === ',') {
      if (cache.has(p)) { result = cache.get(p); break; }
      commas.push(p);
      prevTok = p;
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    if (ch === ';' || ch === '{' || ch === '(' || ch === '[') break;
    const prevCh = mask[prevTok];
    const nextIsValStart = isIdentCharCode(mask, prevTok)
      || prevCh === '(' || prevCh === '[' || prevCh === '\'' || prevCh === '"' || prevCh === '`';
    if (isIdentCharCode(mask, p)) {
      const ws = scanWordStart(ctx, p);
      const w = p - ws + 1 <= 16 ? mask.slice(ws, p + 1) : '';
      if ((w === 'const' || w === 'let' || w === 'var') && !isMemberBefore(ctx, ws)) {
        result = true;
        break;
      }
      if (w !== '' && VAR_DECL_STOP_WORDS.has(w) && !isMemberBefore(ctx, ws)) break;
      if (nextIsValStart && hasLineTerminatorBetween(ctx, p, prevTok) && !VAR_DECL_PREFIX_WORDS.has(w)) {
        break;
      }
      prevTok = ws;
      p = prevNonWsIdx(ctx, ws - 1);
      continue;
    }
    if (nextIsValStart && (ch === '}' || ((ch === ')' || ch === ']' || ch === '\'' || ch === '"' || ch === '`')
      && hasLineTerminatorBetween(ctx, p, prevTok)))) {
      break;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const open = matchBracket[p];
      if (open <= enc) break;
      prevTok = open;
      p = prevNonWsIdx(ctx, open - 1);
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const openQ = prevNonWsIdx(ctx, p - 1);
      const startQ = openQ > enc && mask[openQ] === ch ? openQ : p;
      prevTok = startQ;
      p = prevNonWsIdx(ctx, startQ - 1);
      continue;
    }
    prevTok = p;
    p = prevNonWsIdx(ctx, p - 1);
  }
  for (let i = 0; i < commas.length; i += 1) cache.set(commas[i], result);
  return result;
}

function isUndefinedBindingAt(ctx, uStart, uEnd) {
  const { mask, len } = ctx;
  const rawBefore = prevNonWsIdx(ctx, uStart - 1);
  if (rawBefore >= 0 && (mask[rawBefore] === '.' || mask[rawBefore] === '#')) return false;

  let exprStart = uStart;
  let exprEnd = uEnd;
  let before = rawBefore;
  let after = nextNonWsIdx(ctx, exprEnd);
  while (before >= 0 && after < len && mask[before] === '(' && mask[after] === ')'
    && ctx.matchBracket[before] === after && isGroupingParenOpen(ctx, before)) {
    exprStart = before;
    exprEnd = after + 1;
    before = prevNonWsIdx(ctx, exprStart - 1);
    after = nextNonWsIdx(ctx, exprEnd);
  }

  // Rule S1: assignment/compound-assign (`undefined =`, `undefined ??=`, `(undefined) =`), arrow `=>`, or `++`/`--`.
  if (isAssignOpAt(mask, after, len)) return true;
  if (after + 1 < len && ((mask[after] === '+' && mask[after + 1] === '+')
    || (mask[after] === '-' && mask[after + 1] === '-'))
    && !hasLineTerminatorBetween(ctx, exprEnd - 1, after)) return true;
  if (before >= 1 && ((mask[before] === '+' && mask[before - 1] === '+')
    || (mask[before] === '-' && mask[before - 1] === '-'))) {
    if (!hasLineTerminatorBetween(ctx, before, exprStart)) return true;
    const bInc = prevNonWsIdx(ctx, before - 2);
    if (bInc < 0 || hasLineTerminatorBetween(ctx, bInc, before - 1)
      || (!isIdentCharCode(mask, bInc) && mask[bInc] !== ')' && mask[bInc] !== ']')) return true;
  }
  // Exclude default-value expressions (`const { k = undefined } = {}`, `function f(a = undefined) {}`).
  if (before >= 0 && isSimpleAssignAt(mask, before)) return false;

  const enc = ctx.enclosingDelim[exprStart];
  // Rule S2: declaration keyword, multi-declarator `let a, undefined;`, or `import ... as undefined`.
  if (before >= 0) {
    if (mask[before] === ',' && exprStart === uStart && isInVarDeclList(ctx, before, enc)) return true;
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
