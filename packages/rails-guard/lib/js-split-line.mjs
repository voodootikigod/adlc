// js-split-line.mjs — Layer-7 O(N) memoized split-line suppression detector
// covering Patterns A (colon), B (multi-line value flip), C (chained call /
// grouping / indirect / TS continuation), and D (modifier-only line).

import {
  isIdentCharCode,
  nextNonWsIdx,
  prevNonWsIdx,
  prevWordAt,
  scanWordStart,
} from './js-context-index.mjs';
import { nextDecodedIdentAt, prevDecodedIdentAt } from './js-ident-decode.mjs';
import {
  isGroupingParenOpen,
  isMemberBefore,
  isPropertyColonOfBrace,
} from './js-decl-headers.mjs';
import { skipTypeArgsBack } from './js-ts-types.mjs';
import { stepBackOverTsAssertion, unwrapBracketExprEnd } from './js-ts-call-wrappers.mjs';
import { isBraceObjectLiteral } from './js-context-classify.mjs';
import {
  GLOBAL_NAMES,
  INDIRECT_CALL_METHODS,
  OPTION_KEYS,
  isBracketIndirectMethod,
  isDotMemberAccess,
  isGlobalSuppressionCall,
  prevBracketBranchEnd,
} from './js-call-syntax.mjs';
import {
  INERT_OPTION_VALUES,
  evaluateOptionIdent,
  findEnclosingBracketForExpr,
  isOperativeMethodOrGetterOption,
  isOperativeOptionKey,
  matchLiteralEntry,
} from './js-suppression-syntax.mjs';

function stepBackOverIndirectMethod(ctx, idx) {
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

/** Memoized O(N)-total backward chain stepper across grouping `)`, indirect hops, and TS wrappers. */
function stepBackCallChain(ctx, startIdx) {
  if (startIdx < 0) return -1;
  const { mask, len, matchBracket } = ctx;
  const cache = ctx.callChainPrevCache
    ?? (ctx.callChainPrevCache = new Int32Array(len).fill(-2));
  const visited = [];
  let cur = startIdx;

  while (cur >= 0) {
    const cached = cache[cur];
    if (cached !== -2) { cur = cached; break; }
    visited.push(cur);

    if (mask[cur] === ')') {
      const open = matchBracket[cur];
      if (open >= 0 && isGroupingParenOpen(ctx, open)) {
        cur = prevNonWsIdx(ctx, cur - 1);
        continue;
      }
    }
    const afterInd = stepBackOverIndirectMethod(ctx, cur);
    if (afterInd < cur) {
      cur = afterInd;
      continue;
    }
    if (isDotMemberAccess(mask, cur)) {
      let next = prevNonWsIdx(ctx, cur - 1);
      if (next >= 0 && mask[next] === '?') next = prevNonWsIdx(ctx, next - 1);
      if (next < cur) {
        cur = next;
        continue;
      }
    }
    if (ctx.isTs) {
      if (mask[cur] === '!') {
        cur = prevNonWsIdx(ctx, cur - 1);
        continue;
      }
      if (mask[cur] === '>') {
        const oa = skipTypeArgsBack(ctx, cur);
        if (oa >= 0) {
          cur = prevNonWsIdx(ctx, oa - 1);
          continue;
        }
      }
      const afterTs = stepBackOverTsAssertion(ctx, cur);
      if (afterTs < cur) {
        cur = afterTs;
        continue;
      }
    }
    break;
  }

  for (let i = 0; i < visited.length; i += 1) cache[visited[i]] = cur;
  return cur;
}

/** Memoized O(N)-total bracket-key literal lookup supporting computed expressions. */
function lookupBracketSpanEntry(ctx, closeBracketIdx, spansByEnd) {
  if (!spansByEnd) return null;
  const cache = ctx.bracketSpanCache;
  if (cache.has(closeBracketIdx)) return cache.get(closeBracketIdx);

  const { mask, matchBracket } = ctx;
  const openBracket = matchBracket[closeBracketIdx];
  if (openBracket < 0) { cache.set(closeBracketIdx, null); return null; }

  let lo = nextNonWsIdx(ctx, openBracket + 1);
  let hi = prevNonWsIdx(ctx, closeBracketIdx - 1);
  while (lo < hi && mask[lo] === '(' && mask[hi] === ')' && matchBracket[lo] === hi) {
    lo = nextNonWsIdx(ctx, lo + 1);
    hi = prevNonWsIdx(ctx, hi - 1);
  }

  let found = null;
  let curHi = hi;
  for (let branch = 0; branch < 8 && curHi >= lo; branch += 1) {
    const { hi: effHi } = unwrapBracketExprEnd(ctx, curHi, lo);
    const entry = spansByEnd.get(effHi);
    if (entry && findEnclosingBracketForExpr(ctx, entry.span.start, entry.span.end) === openBracket) {
      found = entry;
      break;
    }
    curHi = prevBracketBranchEnd(ctx, lo, curHi);
  }

  cache.set(closeBracketIdx, found);
  return found;
}

function resolveOptionKeyBeforeColonCached(file, ctx, colonAbs, spansByEnd) {
  const cache = ctx.propColonMatchCache;
  if (cache.has(colonAbs)) return cache.get(colonAbs);

  let matched = null;
  const keyEnd = prevNonWsIdx(ctx, colonAbs - 1);
  if (keyEnd >= 0) {
    const endCh = ctx.mask[keyEnd];
    if (endCh === '\'' || endCh === '"') {
      const entry = spansByEnd?.get(keyEnd);
      if (entry?.span.kind === 'string') matched = matchLiteralEntry(file, ctx, entry);
    } else if (endCh === ']') {
      const entry = lookupBracketSpanEntry(ctx, keyEnd, spansByEnd);
      if (entry) matched = matchLiteralEntry(file, ctx, entry);
    } else {
      const ident = prevDecodedIdentAt(ctx.mask, keyEnd, 16);
      if (ident && OPTION_KEYS.has(ident.word)) {
        matched = isOperativeOptionKey(file, ctx, ident.start, colonAbs) ? `{ ${ident.word}:` : null;
      }
    }
  }
  cache.set(colonAbs, matched);
  return matched;
}

/** Walk `enclosingDelim` out ONLY through `(` / `[` to find `{` and its direct child index. */
function findEnclosingObjBraceFromExpr(ctx, startIdx) {
  const { mask, len, enclosingDelim } = ctx;
  const first = enclosingDelim[startIdx];
  if (first < 0) return null;
  if (mask[first] === '{') return { braceIdx: first, startInBrace: startIdx };
  if (mask[first] !== '(' && mask[first] !== '[') return null;

  const cache = ctx.enclosingBraceViaExprCache
    ?? (ctx.enclosingBraceViaExprCache = new Int32Array(len).fill(-2));
  const chain = [];
  let d = first;
  let res = -1;
  while (d >= 0) {
    const cached = cache[d];
    if (cached !== -2) { res = cached; break; }
    const parent = enclosingDelim[d];
    if (parent < 0) { res = -1; break; }
    chain.push(d);
    if (mask[parent] === '{') { res = d; break; }
    if (mask[parent] !== '(' && mask[parent] !== '[') { res = -1; break; }
    d = parent;
  }
  for (let i = 0; i < chain.length; i += 1) cache[chain[i]] = res;
  if (res < 0) return null;
  return { braceIdx: enclosingDelim[res], startInBrace: res };
}

/** Memoized O(N)-total backward walk inside `braceIdx` to locate the enclosing property `:`. */
function findPropertyColonAtBrace(ctx, braceIdx, startInBrace) {
  const { mask, len, matchBracket } = ctx;
  const cache = ctx.propColonCache ?? (ctx.propColonCache = new Int32Array(len).fill(-2));
  const visited = [];
  let p = prevNonWsIdx(ctx, startInBrace - 1);
  let res = -1;

  while (p > braceIdx) {
    const cached = cache[p];
    if (cached !== -2) { res = cached; break; }
    visited.push(p);
    const ch = mask[p];
    if (ch === ',' || ch === ';') { res = -1; break; }
    if (ch === ':') {
      if (ctx.isTernaryColon[p] === 0 && isPropertyColonOfBrace(ctx, p, braceIdx)) {
        res = p;
        break;
      }
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const open = matchBracket[p];
      if (open <= braceIdx) { res = -1; break; }
      p = prevNonWsIdx(ctx, open - 1);
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const openQ = prevNonWsIdx(ctx, p - 1);
      p = openQ > braceIdx && mask[openQ] === ch ? prevNonWsIdx(ctx, openQ - 1) : prevNonWsIdx(ctx, p - 1);
      continue;
    }
    if (isIdentCharCode(mask, p)) {
      p = prevNonWsIdx(ctx, scanWordStart(ctx, p) - 1);
      continue;
    }
    p = prevNonWsIdx(ctx, p - 1);
  }
  for (let i = 0; i < visited.length; i += 1) cache[visited[i]] = res;
  return res;
}

function resolveSplitCallTargetCached(file, ctx, prevIdx, spansByEnd) {
  const cache = ctx.splitCallMatchCache;
  if (cache.has(prevIdx)) return cache.get(prevIdx);

  const { mask } = ctx;
  let matched = null;
  const pCh = mask[prevIdx];
  if (pCh === '\'' || pCh === '"') {
    const entry = spansByEnd?.get(prevIdx);
    if (entry?.span.kind === 'string') matched = matchLiteralEntry(file, ctx, entry);
  } else if (pCh === ']') {
    const entry = lookupBracketSpanEntry(ctx, prevIdx, spansByEnd);
    if (entry) matched = matchLiteralEntry(file, ctx, entry);
  } else {
    const ident = prevDecodedIdentAt(mask, prevIdx, 16);
    if (ident) {
      if (OPTION_KEYS.has(ident.word)) {
        matched = evaluateOptionIdent(file, ctx, ident.word, ident.start, prevIdx + 1);
      } else if (GLOBAL_NAMES.has(ident.word)) {
        matched = isGlobalSuppressionCall(ctx, ident.start, prevIdx + 1) ? `${ident.word}(` : null;
      }
    }
  }
  cache.set(prevIdx, matched);
  return matched;
}

/** Detect split-line diffs: colon (A), value flip (B), call/method cont (C), modifier line (D). */
export function resolveSplitLineSuppression(file, ctx, codeLine, lineStartOffset, spansByEnd) {
  const { mask, len, matchBracket } = ctx;

  // Pattern A: `:` on added line with option key on an earlier unchanged line.
  for (let i = 0; i < codeLine.length; i += 1) {
    if (codeLine.charCodeAt(i) !== 58) continue;
    const colonAbs = lineStartOffset + i;
    const prevIdx = prevNonWsIdx(ctx, colonAbs - 1);
    if (prevIdx >= 0 && prevIdx < lineStartOffset) {
      const matched = resolveOptionKeyBeforeColonCached(file, ctx, colonAbs, spansByEnd);
      if (matched) return matched;
    }
  }

  const lineEndOffset = lineStartOffset + codeLine.length;
  const firstCode = nextNonWsIdx(ctx, lineStartOffset);
  if (firstCode >= lineEndOffset) return null;
  const firstCh = mask[firstCode];

  // Pattern B: multi-line non-inert value flip inside an object literal property (or diff-run fallback).
  const encFirst = ctx.enclosingDelim[firstCode];
  if (firstCh !== '}' && (firstCh !== ',' || (encFirst >= 0 && mask[encFirst] !== '{'))) {
    const loc = findEnclosingObjBraceFromExpr(ctx, firstCode);
    let colonAbs = -1;
    if (loc && isBraceObjectLiteral(ctx, loc.braceIdx)) {
      colonAbs = findPropertyColonAtBrace(ctx, loc.braceIdx, loc.startInBrace);
    } else if (!loc) {
      const prevBeforeLine = prevNonWsIdx(ctx, lineStartOffset - 1);
      if (prevBeforeLine >= 0) {
        if (mask[prevBeforeLine] === ':') {
          colonAbs = prevBeforeLine;
        } else {
          const prevWord = prevWordAt(mask, prevBeforeLine, 16);
          if (INERT_OPTION_VALUES.has(prevWord)) {
            const beforeInert = prevNonWsIdx(ctx, prevBeforeLine - prevWord.length);
            if (beforeInert >= 0 && mask[beforeInert] === ':') colonAbs = beforeInert;
          }
        }
      }
    }
    if (colonAbs >= 0 && colonAbs < lineStartOffset) {
      const matched = resolveOptionKeyBeforeColonCached(file, ctx, colonAbs, spansByEnd);
      if (matched) return matched;
    }
  }

  // Pattern C: split-line call, tagged template, indirect chain, grouping `)`, or TS `<T>` cont.
  const firstIdent = (isIdentCharCode(mask, firstCode) || firstCh === '\\')
    ? nextDecodedIdentAt(mask, firstCode, 16) : null;
  const isCallCont = firstCh === '(' || firstCh === '.' || firstCh === '[' || firstCh === '`'
    || (firstCh === '?' && mask[firstCode + 1] === '.')
    || (firstCh === ')' && matchBracket[firstCode] >= 0 && isGroupingParenOpen(ctx, matchBracket[firstCode]))
    || (ctx.isTs && firstCh === '<')
    || (firstIdent !== null && INDIRECT_CALL_METHODS.has(firstIdent.word));
  if (isCallCont) {
    const prevIdx = stepBackCallChain(ctx, prevNonWsIdx(ctx, lineStartOffset - 1));
    if (prevIdx >= 0 && prevIdx < lineStartOffset) {
      const matched = resolveSplitCallTargetCached(file, ctx, prevIdx, spansByEnd);
      if (matched) return matched;
    }
  }

  // Pattern D: modifier-only added line (`*`, `get`, `async`) above unchanged option method key.
  const lastCode = prevNonWsIdx(ctx, lineEndOffset - 1);
  if (lastCode >= lineStartOffset) {
    const lastCh = mask[lastCode];
    const lastWord = lastCh === '*' ? '' : prevWordAt(mask, lastCode, 16);
    const isMod = lastCh === '*'
      || ((lastWord === 'get' || lastWord === 'async') && !isMemberBefore(ctx, lastCode - lastWord.length + 1));
    if (isMod) {
      let keyStart = nextNonWsIdx(ctx, lineEndOffset);
      if (lastCh !== '*' && keyStart < len && mask[keyStart] === '*') {
        keyStart = nextNonWsIdx(ctx, keyStart + 1);
      }
      if (keyStart < len) {
        const kCh = mask[keyStart];
        if (kCh === '\'' || kCh === '"') {
          const closeQ = nextNonWsIdx(ctx, keyStart + 1);
          const entry = closeQ < len && mask[closeQ] === kCh ? spansByEnd?.get(closeQ) : null;
          if (entry?.span.kind === 'string' && entry.span.start === keyStart
            && isOperativeMethodOrGetterOption(file, ctx, keyStart, closeQ + 1)) {
            return `{ ${entry.decoded}:`;
          }
        } else if (kCh === '[') {
          const closeBr = matchBracket[keyStart];
          const entry = closeBr > keyStart ? lookupBracketSpanEntry(ctx, closeBr, spansByEnd) : null;
          if (entry && isOperativeMethodOrGetterOption(file, ctx, keyStart, closeBr + 1)) {
            return `{ ${entry.decoded}:`;
          }
        } else {
          const ident = nextDecodedIdentAt(mask, keyStart, 16);
          if (ident && OPTION_KEYS.has(ident.word)
            && isOperativeMethodOrGetterOption(file, ctx, keyStart, ident.end)) {
            return `{ ${ident.word}:`;
          }
        }
      }
    }
  }

  return null;
}
