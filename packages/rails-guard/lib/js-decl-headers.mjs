// js-decl-headers.mjs — pure leaf O(1)-amortized classifiers for JS/TS
// declaration body headers (class, interface, enum, namespace, declare module),
// template interpolation braces, direct property colons, and ASI labels.

import {
  hasLineTerminatorBetween,
  isIdentCharCode,
  isWordCharCode,
  prevNonWsIdx,
  prevWordAt,
  scanWordStart,
} from './js-context-index.mjs';

const DECL_HEADER_STOP_WORDS = new Set([
  'return', 'if', 'else', 'while', 'for', 'switch', 'case', 'default',
  'try', 'catch', 'finally', 'do', 'function', 'import', 'export',
  'const', 'let', 'var', 'throw', 'break', 'continue', 'debugger', 'type',
]);

const ASI_EXPR_CONT_CHARS = new Set([
  '?', '(', '[', ',', '=', '&', '|', '+', '-', '*', '/', '%', '!', '~', '^', '.', ':',
]);

const ASI_EXPR_CONT_WORDS = new Set([
  'return', 'await', 'yield', 'typeof', 'void', 'new', 'in', 'instanceof', 'delete', 'throw',
]);

const CTRL_PAREN_WORDS = new Set(['if', 'while', 'for', 'with']);
const GROUPING_PAREN_WORDS = new Set([
  'return', 'throw', 'yield', 'await', 'typeof', 'void', 'delete',
  'new', 'in', 'instanceof', 'of', 'case', 'else', 'do', 'export', 'default',
  'debugger', 'break', 'continue',
]);

export function isMemberBefore(ctx, startIdx) {
  const before = prevNonWsIdx(ctx, startIdx - 1);
  return before >= 0 && (ctx.mask[before] === '.' || ctx.mask[before] === '#');
}

function isCtrlOrForAwaitParen(ctx, openParenIdx) {
  const before = prevNonWsIdx(ctx, openParenIdx - 1);
  if (before < 0) return false;
  const w = prevWordAt(ctx.mask, before, 16);
  if (CTRL_PAREN_WORDS.has(w) && !isMemberBefore(ctx, before - w.length + 1)) return true;
  if (w === 'await' && !isMemberBefore(ctx, before - 4)) {
    const beforeAwait = prevNonWsIdx(ctx, before - 5);
    return prevWordAt(ctx.mask, beforeAwait, 16) === 'for' && !isMemberBefore(ctx, beforeAwait - 2);
  }
  return false;
}

/** True iff `openParenIdx` opens a grouping paren (not a call/for-await header). */
export function isGroupingParenOpen(ctx, openParenIdx) {
  const before = prevNonWsIdx(ctx, openParenIdx - 1);
  if (before < 0) return true;
  const ch = ctx.mask[before];
  if (ch === ']' || ch === '`') return false;
  if (ch === ')') {
    const prevOpen = ctx.matchBracket[before];
    return prevOpen >= 0 && isCtrlOrForAwaitParen(ctx, prevOpen);
  }
  if (isWordCharCode(ctx.mask.charCodeAt(before))) {
    const word = prevWordAt(ctx.mask, before, 16);
    if (word === '' || !GROUPING_PAREN_WORDS.has(word)) return false;
    if (isMemberBefore(ctx, before - word.length + 1)) return false;
    if (word === 'await') {
      const beforeAwait = prevNonWsIdx(ctx, before - 5);
      if (prevWordAt(ctx.mask, beforeAwait, 16) === 'for' && !isMemberBefore(ctx, beforeAwait - 2)) {
        return false;
      }
    }
    return true;
  }
  return true;
}

/**
 * Classify declaration header before `openBraceIdx`:
 *   1 = class body
 *   2 = TS interface body
 *   3 = TS enum / namespace / declare module body
 *  -1 = none
 */
export function getDeclBodyKind(ctx, openBraceIdx) {
  if (openBraceIdx < 0 || ctx.mask[openBraceIdx] !== '{') return -1;
  const cached = ctx.declBodyCache[openBraceIdx];
  if (cached !== 0) return cached;

  const { mask, matchBracket } = ctx;
  let p = prevNonWsIdx(ctx, openBraceIdx - 1);
  let result = -1;
  let angleDepth = 0;
  let needsHeritage = false;
  let sawHeritage = false;
  let sawAngle = false;
  let sawDot = false;
  let sawString = false;
  let sawIdent = false;
  let prevTokStart = -1;
  let steps = 0;

  while (p >= 0 && steps < 64) {
    steps += 1;
    const ch = mask[p];
    if (ch === ';' || ch === '{' || ch === '}' || ch === '=' || ch === '?' || ch === ':') break;
    if (ch === ')' || ch === ']') {
      const open = matchBracket[p];
      if (open < 0) break;
      if (angleDepth === 0) needsHeritage = true;
      prevTokStart = open;
      p = prevNonWsIdx(ctx, open - 1);
      continue;
    }
    if (ch === '>') {
      if (p > 0 && mask[p - 1] === '=') break;
      if (angleDepth === 0) sawAngle = true;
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
    if (ch === '.') {
      if (angleDepth === 0) {
        sawDot = true;
        prevTokStart = p;
      }
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    if (ch === ',') {
      if (angleDepth === 0) needsHeritage = true;
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    if (ch === '&' || ch === '|') {
      if (angleDepth === 0) break;
      p = prevNonWsIdx(ctx, p - 1);
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const openQ = prevNonWsIdx(ctx, p - 1);
      if (openQ < 0 || openQ >= p || mask[openQ] !== ch) break;
      if (angleDepth === 0) {
        sawIdent = true;
        sawString = true;
      }
      prevTokStart = openQ;
      p = prevNonWsIdx(ctx, openQ - 1);
      continue;
    }
    if (isIdentCharCode(mask, p)) {
      const start = scanWordStart(ctx, p);
      if (angleDepth === 0) {
        const sc = mask.charCodeAt(start);
        if (sc >= 48 && sc <= 57) break;
      }
      const word = p - start + 1 <= 16 ? mask.slice(start, p + 1) : '';
      if (angleDepth === 0) {
        if (word === 'extends' || word === 'implements') {
          needsHeritage = false;
          sawHeritage = true;
        } else if (word === 'class') {
          if (!needsHeritage && !isMemberBefore(ctx, start)) result = 1;
          break;
        } else if (word === 'interface') {
          if (ctx.isTs && sawIdent && !needsHeritage && prevTokStart >= 0
            && !hasLineTerminatorBetween(ctx, p, prevTokStart) && !isMemberBefore(ctx, start)) {
            result = 2;
          }
          break;
        } else if (word === 'enum') {
          if (ctx.isTs && sawIdent && !needsHeritage && !sawHeritage && !sawAngle && !sawDot
            && !sawString && prevTokStart >= 0 && mask[prevTokStart] !== '.'
            && !hasLineTerminatorBetween(ctx, p, prevTokStart) && !isMemberBefore(ctx, start)) {
            result = 3;
          }
          break;
        } else if (word === 'namespace') {
          if (ctx.isTs && sawIdent && !needsHeritage && !sawHeritage && !sawAngle
            && !sawString && prevTokStart >= 0 && mask[prevTokStart] !== '.'
            && !hasLineTerminatorBetween(ctx, p, prevTokStart) && !isMemberBefore(ctx, start)) {
            result = 3;
          }
          break;
        } else if (word === 'module') {
          const declEnd = prevNonWsIdx(ctx, start - 1);
          if (ctx.isTs && sawIdent && !needsHeritage && !sawHeritage && !sawAngle
            && prevTokStart >= 0 && mask[prevTokStart] !== '.'
            && !hasLineTerminatorBetween(ctx, p, prevTokStart)
            && prevWordAt(mask, declEnd, 16) === 'declare'
            && !isMemberBefore(ctx, declEnd - 6)) {
            result = 3;
          }
          break;
        } else if (DECL_HEADER_STOP_WORDS.has(word)) {
          break;
        } else {
          sawIdent = true;
        }
      }
      prevTokStart = start;
      p = prevNonWsIdx(ctx, start - 1);
      continue;
    }
    break;
  }

  ctx.declBodyCache[openBraceIdx] = result;
  return result;
}

export function isTemplateInterpOpen(ctx, openBraceIdx) {
  if (openBraceIdx < 0 || ctx.mask[openBraceIdx] !== '{') return false;
  if (ctx.templateInterpOpen !== null) return ctx.templateInterpOpen[openBraceIdx] === 1;
  return openBraceIdx > 0 && ctx.mask[openBraceIdx - 1] === '$' && getDeclBodyKind(ctx, openBraceIdx) <= 0;
}

/** True iff `colonIdx` separates a direct property key inside `parentBraceIdx`. */
export function isPropertyColonOfBrace(ctx, colonIdx, parentBraceIdx) {
  if (parentBraceIdx < 0 || colonIdx <= parentBraceIdx || ctx.mask[colonIdx] !== ':') return false;
  const { mask, matchBracket } = ctx;
  const keyEnd = prevNonWsIdx(ctx, colonIdx - 1);
  if (keyEnd <= parentBraceIdx) return false;
  const ch = mask[keyEnd];
  let keyStart = -1;
  if (ch === ']') {
    keyStart = matchBracket[keyEnd];
  } else if (ch === '\'' || ch === '"') {
    const openQ = prevNonWsIdx(ctx, keyEnd - 1);
    if (openQ > parentBraceIdx && openQ < keyEnd && mask[openQ] === ch) keyStart = openQ;
  } else if (isIdentCharCode(mask, keyEnd)) {
    keyStart = scanWordStart(ctx, keyEnd);
    const maybeDot = prevNonWsIdx(ctx, keyStart - 1);
    if (maybeDot > parentBraceIdx && mask[maybeDot] === '.' && keyStart === maybeDot + 1) {
      const beforeDot = maybeDot - 1;
      if (beforeDot > parentBraceIdx && mask.charCodeAt(beforeDot) >= 48 && mask.charCodeAt(beforeDot) <= 57) {
        keyStart = scanWordStart(ctx, beforeDot);
      }
    }
  }
  if (keyStart <= parentBraceIdx) return false;
  const beforeKey = prevNonWsIdx(ctx, keyStart - 1);
  if (beforeKey === parentBraceIdx) return true;
  return beforeKey > parentBraceIdx
    && mask[beforeKey] === ','
    && ctx.enclosingDelim[beforeKey] === parentBraceIdx;
}

function isSwitchBodyBrace(ctx, braceIdx) {
  if (braceIdx < 0 || ctx.mask[braceIdx] !== '{') return false;
  const closeP = prevNonWsIdx(ctx, braceIdx - 1);
  if (closeP < 0 || ctx.mask[closeP] !== ')') return false;
  const openP = ctx.matchBracket[closeP];
  if (openP < 0) return false;
  const swEnd = prevNonWsIdx(ctx, openP - 1);
  return swEnd >= 0 && prevWordAt(ctx.mask, swEnd, 16) === 'switch' && !isMemberBefore(ctx, swEnd - 5);
}

/** True when `colonIdx` is a `switch` `case`/`default:` or statement label `lbl:`. */
export function isStatementOrCaseLabelColon(ctx, colonIdx) {
  const { mask, matchBracket } = ctx;
  const keyEnd = prevNonWsIdx(ctx, colonIdx - 1);
  if (keyEnd < 0) return false;

  if (prevWordAt(mask, keyEnd, 16) === 'default' && !isMemberBefore(ctx, keyEnd - 6)) return true;

  const parent = ctx.enclosingDelim[colonIdx];
  if (isSwitchBodyBrace(ctx, parent)) {
    let p = keyEnd;
    let steps = 0;
    while (p > parent && steps < 64) {
      steps += 1;
      const ch = mask[p];
      if (ch === ';' || ch === '{' || ch === '}' || ch === ':') break;
      if (ch === '?') {
        const isNullish = (p > 0 && mask[p - 1] === '?') || (p + 1 < ctx.len && mask[p + 1] === '?');
        const isOpt = p + 1 < ctx.len && mask[p + 1] === '.'
          && !(p + 2 < ctx.len && mask.charCodeAt(p + 2) >= 48 && mask.charCodeAt(p + 2) <= 57);
        if (!isNullish && !isOpt) break;
        p = prevNonWsIdx(ctx, p - 1);
        continue;
      }
      if (ch === ')' || ch === ']' || ch === '}') {
        const open = matchBracket[p];
        if (open <= parent) break;
        p = prevNonWsIdx(ctx, open - 1);
        continue;
      }
      if (isIdentCharCode(mask, p)) {
        const ws = scanWordStart(ctx, p);
        if (p - ws + 1 === 4 && mask.slice(ws, p + 1) === 'case' && !isMemberBefore(ctx, ws)) {
          return true;
        }
        p = prevNonWsIdx(ctx, ws - 1);
        continue;
      }
      p = prevNonWsIdx(ctx, p - 1);
    }
  }

  if (!isIdentCharCode(mask, keyEnd)) return false;
  const labelStart = scanWordStart(ctx, keyEnd);
  const beforeLabel = prevNonWsIdx(ctx, labelStart - 1);
  if (beforeLabel < 0) return true;
  const bch = mask[beforeLabel];
  if (bch === ';' || bch === '{' || bch === '}') return true;
  if (bch === ')') {
    const openP = matchBracket[beforeLabel];
    if (openP >= 0 && isCtrlOrForAwaitParen(ctx, openP)) return true;
  }
  const word = prevWordAt(mask, beforeLabel, 16);
  if ((word === 'else' || word === 'do') && !isMemberBefore(ctx, beforeLabel - word.length + 1)) return true;
  if (!hasLineTerminatorBetween(ctx, beforeLabel, labelStart)) return false;
  if (ASI_EXPR_CONT_CHARS.has(bch)) return false;
  if (word !== '' && ASI_EXPR_CONT_WORDS.has(word)) return false;
  return true;
}
