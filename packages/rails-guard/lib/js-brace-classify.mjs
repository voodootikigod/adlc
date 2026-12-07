// js-brace-classify.mjs — fail-closed positive-allowlist classifiers for
// destructuring braces/brackets and expression-position object literal braces.
// All functions read only already-warmed ancestor caches and leaf helpers.

import {
  enclosingParenOpen,
  hasLineTerminatorBetween,
  isIdentCharCode,
  nextNonWsIdx,
  nextWordAt,
  prevNonWsIdx,
  prevWordAt,
  scanWordStart,
} from './js-context-index.mjs';
import {
  getDeclBodyKind,
  isMemberBefore,
  isPropertyColonOfBrace,
  isStatementOrCaseLabelColon,
  isTemplateInterpOpen,
} from './js-decl-headers.mjs';
import { isTsTypeLiteralBrace } from './js-ts-types.mjs';

const DECL_BIND_WORDS = new Set(['const', 'let', 'var']);
const IMPORT_EXPORT_WORDS = new Set(['import', 'export']);
const STATEMENT_BLOCK_WORDS = new Set(['else', 'try', 'catch', 'finally', 'do', 'static']);
const EXPR_BRACE_KEYWORDS = new Set(['return', 'throw', 'yield', 'await']);
const BRACKET_ASSIGN_WORDS = new Set(['return', 'throw', 'else', 'do', 'case']);
const CTRL_BLOCK_PAREN_WORDS = new Set(['if', 'while', 'for', 'with', 'switch', 'catch']);
const ARROW_PREDECESSOR_WORDS = new Set(['return', 'throw', 'yield', 'await', 'case']);

export function isSpreadAt(mask, idx) {
  return idx >= 2 && mask[idx] === '.' && mask[idx - 1] === '.' && mask[idx - 2] === '.';
}

export function isSimpleAssignAt(mask, idx) {
  if (idx < 0 || mask[idx] !== '=') return false;
  if (idx === 0) return true;
  const p = mask[idx - 1];
  return p !== '=' && p !== '!' && p !== '<' && p !== '>';
}

/** True iff `idx` starts `=`, `=>`, or any compound assignment (`+=`, `??=`, `||=`, `>>>=`, ...), rejecting `==`/`===`. */
export function isAssignOpAt(mask, idx, len) {
  if (idx < 0 || idx >= len) return false;
  const ch = mask[idx];
  const next = idx + 1 < len ? mask[idx + 1] : '';
  if (ch === '=') return next !== '=';
  if (next === '=' && (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%'
    || ch === '&' || ch === '|' || ch === '^')) return true;
  const next2 = idx + 2 < len ? mask[idx + 2] : '';
  if (next === ch && next2 === '=' && (ch === '&' || ch === '|' || ch === '?'
    || ch === '*' || ch === '<' || ch === '>')) return true;
  return ch === '>' && next === '>' && next2 === '>' && idx + 3 < len && mask[idx + 3] === '=';
}

export function isForHeaderParen(ctx, openParenIdx) {
  const before = prevNonWsIdx(ctx, openParenIdx - 1);
  if (before < 0) return false;
  const word = prevWordAt(ctx.mask, before, 16);
  if (word === 'for') return !isMemberBefore(ctx, before - 2);
  if (word === 'await') {
    const beforeAwait = prevNonWsIdx(ctx, before - 5);
    return prevWordAt(ctx.mask, beforeAwait, 16) === 'for' && !isMemberBefore(ctx, beforeAwait - 2);
  }
  return false;
}

export function isArrowPredecessor(ctx, idx) {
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

export function isStatementBlockOpen(ctx, openBraceIdx) {
  const beforeIdx = prevNonWsIdx(ctx, openBraceIdx - 1);
  if (beforeIdx < 0) return false;
  const ch = ctx.mask[beforeIdx];
  if (ch === ')') return true;
  if (ch === '>' && beforeIdx > 0 && ctx.mask[beforeIdx - 1] === '=') return true;
  const word = prevWordAt(ctx.mask, beforeIdx, 16);
  return word !== '' && STATEMENT_BLOCK_WORDS.has(word) && !isMemberBefore(ctx, beforeIdx - word.length + 1);
}

function canStartBracketDestructuringAssign(ctx, openBracketIdx, beforeIdx) {
  if (beforeIdx < 0) return true;
  const { mask, matchBracket } = ctx;
  const ch = mask[beforeIdx];
  if (ch === ';' || ch === '{' || ch === '(' || ch === '[' || ch === ',' || ch === '?' || ch === ':'
    || isSimpleAssignAt(mask, beforeIdx)
    || (ch === '>' && beforeIdx > 0 && mask[beforeIdx - 1] === '=')
    || isSpreadAt(mask, beforeIdx)) {
    return true;
  }
  if (ch === ')') {
    const openP = matchBracket[beforeIdx];
    if (openP < 0) return false;
    if (isForHeaderParen(ctx, openP)) return true;
    const bp = prevNonWsIdx(ctx, openP - 1);
    const pw = prevWordAt(mask, bp, 16);
    return (pw === 'if' || pw === 'while' || pw === 'with') && !isMemberBefore(ctx, bp - pw.length + 1);
  }
  if (ch === '}') {
    const openB = matchBracket[beforeIdx];
    if (openB < 0 || isTemplateInterpOpen(ctx, openB)) return false;
    const beforeOpen = prevNonWsIdx(ctx, openB - 1);
    if (beforeOpen < 0) return false;
    if (mask[beforeOpen] === ')') {
      const openP = matchBracket[beforeOpen];
      if (openP < 0) return false;
      if (isForHeaderParen(ctx, openP)) return true;
      const bp = prevNonWsIdx(ctx, openP - 1);
      const pw = prevWordAt(mask, bp, 16);
      return CTRL_BLOCK_PAREN_WORDS.has(pw) && !isMemberBefore(ctx, bp - pw.length + 1);
    }
    if (mask[beforeOpen] === '>' && beforeOpen > 0 && mask[beforeOpen - 1] === '=') {
      return hasLineTerminatorBetween(ctx, beforeIdx, openBracketIdx);
    }
    const bw = prevWordAt(mask, beforeOpen, 16);
    return bw !== '' && bw !== 'static' && STATEMENT_BLOCK_WORDS.has(bw)
      && !isMemberBefore(ctx, beforeOpen - bw.length + 1);
  }
  const word = prevWordAt(mask, beforeIdx, 16);
  if (word !== '' && BRACKET_ASSIGN_WORDS.has(word)) {
    return !isMemberBefore(ctx, beforeIdx - word.length + 1);
  }
  if (word === 'default') {
    const beforeDef = prevNonWsIdx(ctx, beforeIdx - 7);
    return prevWordAt(mask, beforeDef, 16) === 'export' && !isMemberBefore(ctx, beforeDef - 5);
  }
  return false;
}

/** Populate `ctx.destructuringCache[openBracketIdx]` using explicit positive rules. */
export function computeBracketDestructuring(ctx, openBracketIdx) {
  const { mask, len, matchBracket } = ctx;
  const beforeIdx = prevNonWsIdx(ctx, openBracketIdx - 1);
  const beforeChar = beforeIdx >= 0 ? mask[beforeIdx] : '';
  const closeIdx = matchBracket[openBracketIdx];
  const afterIdx = closeIdx >= 0 ? nextNonWsIdx(ctx, closeIdx + 1) : len;
  const afterChar = afterIdx < len ? mask[afterIdx] : '';
  let result = -1;

  if (beforeIdx >= 0) {
    const bw = prevWordAt(mask, beforeIdx, 16);
    if (DECL_BIND_WORDS.has(bw) && !isMemberBefore(ctx, beforeIdx - bw.length + 1)) result = 1;
  }
  if (result !== 1 && afterChar === '=' && mask[afterIdx + 1] !== '=' && mask[afterIdx + 1] !== '>'
    && canStartBracketDestructuringAssign(ctx, openBracketIdx, beforeIdx)) {
    result = 1;
  }
  if (result !== 1 && beforeChar === '(') {
    const openParen = enclosingParenOpen(ctx, openBracketIdx);
    if (openParen >= 0 && isForHeaderParen(ctx, openParen) && afterIdx < matchBracket[openParen]) {
      const aw = nextWordAt(mask, afterIdx, 16);
      if (aw === 'of' || aw === 'in') result = 1;
    }
  }
  if (result !== 1 && (beforeChar === '(' || beforeChar === ',' || isSpreadAt(mask, beforeIdx))) {
    const openParen = enclosingParenOpen(ctx, openBracketIdx);
    if (openParen >= 0 && ctx.paramParenCache[openParen] === 1) result = 1;
  }
  if (result !== 1) {
    const parent = ctx.enclosingDelim[openBracketIdx];
    if (beforeChar === ':' && parent >= 0 && mask[parent] === '{'
      && ctx.destructuringCache[parent] === 1 && isPropertyColonOfBrace(ctx, beforeIdx, parent)) {
      result = 1;
    } else if ((beforeChar === '[' || beforeChar === ',' || isSpreadAt(mask, beforeIdx))
      && parent >= 0 && mask[parent] === '[' && ctx.destructuringCache[parent] === 1) {
      result = 1;
    }
  }

  ctx.destructuringCache[openBracketIdx] = result;
}

/** Populate `ctx.destructuringCache[openBraceIdx]` using explicit positive rules D1–D6. */
export function computeBraceDestructuring(ctx, openBraceIdx) {
  const { mask, len, matchBracket } = ctx;
  if (isTemplateInterpOpen(ctx, openBraceIdx)
    || getDeclBodyKind(ctx, openBraceIdx) > 0
    || isStatementBlockOpen(ctx, openBraceIdx)) {
    ctx.destructuringCache[openBraceIdx] = -1;
    return;
  }

  const beforeIdx = prevNonWsIdx(ctx, openBraceIdx - 1);
  const beforeChar = beforeIdx >= 0 ? mask[beforeIdx] : '';
  const closeIdx = matchBracket[openBraceIdx];
  const afterIdx = closeIdx >= 0 ? nextNonWsIdx(ctx, closeIdx + 1) : len;
  const afterChar = afterIdx < len ? mask[afterIdx] : '';
  let result = -1;

  // Rule D1: explicit const/let/var/import/export [type] { ... }
  if (beforeIdx >= 0) {
    const bw = prevWordAt(mask, beforeIdx, 16);
    if ((DECL_BIND_WORDS.has(bw) || IMPORT_EXPORT_WORDS.has(bw))
      && !isMemberBefore(ctx, beforeIdx - bw.length + 1)) {
      result = 1;
    } else if (bw === 'type' && !isMemberBefore(ctx, beforeIdx - 3)) {
      const beforeType = prevNonWsIdx(ctx, beforeIdx - 4);
      const ie = prevWordAt(mask, beforeType, 16);
      if (IMPORT_EXPORT_WORDS.has(ie) && !isMemberBefore(ctx, beforeType - ie.length + 1)) {
        result = 1;
      }
    }
  }

  // Rule D2: top-level `import <ident>, { ... } from '...'`
  if (result !== 1 && beforeChar === ',' && ctx.enclosingDelim[openBraceIdx] < 0) {
    const defEnd = prevNonWsIdx(ctx, beforeIdx - 1);
    if (defEnd >= 0 && isIdentCharCode(mask, defEnd)) {
      const defStart = scanWordStart(ctx, defEnd);
      const impEnd = prevNonWsIdx(ctx, defStart - 1);
      if (prevWordAt(mask, impEnd, 16) === 'import' && !isMemberBefore(ctx, impEnd - 5)
        && afterIdx < len && nextWordAt(mask, afterIdx, 16) === 'from') {
        const afterFrom = nextNonWsIdx(ctx, afterIdx + 4);
        if (afterFrom < len && (mask[afterFrom] === '\'' || mask[afterFrom] === '"')) result = 1;
      }
    }
  }

  // Rule D3: undeclared `for [await] ({ ... } of/in ...)`
  if (result !== 1 && beforeChar === '(') {
    const openParen = enclosingParenOpen(ctx, openBraceIdx);
    if (openParen >= 0 && isForHeaderParen(ctx, openParen) && afterIdx < matchBracket[openParen]) {
      const aw = nextWordAt(mask, afterIdx, 16);
      if (aw === 'of' || aw === 'in') result = 1;
    }
  }

  // Rule D4: assignment destructuring `{ ... } = expr` (excluding ==, ===, =>)
  if (result !== 1 && afterChar === '=' && mask[afterIdx + 1] !== '=' && mask[afterIdx + 1] !== '>') {
    result = 1;
  }

  // Rule D5: verified parameter destructuring
  if (result !== 1 && (beforeChar === '(' || beforeChar === ',')) {
    const openParen = enclosingParenOpen(ctx, openBraceIdx);
    if (openParen >= 0 && ctx.paramParenCache[openParen] === 1) result = 1;
  }

  // Rule D6: nested destructuring inside a verified destructuring `{` or `[`
  if (result !== 1) {
    const parent = ctx.enclosingDelim[openBraceIdx];
    if (beforeChar === ':' && parent >= 0 && mask[parent] === '{'
      && ctx.destructuringCache[parent] === 1 && isPropertyColonOfBrace(ctx, beforeIdx, parent)) {
      result = 1;
    } else if ((beforeChar === '[' || beforeChar === ',') && parent >= 0 && mask[parent] === '['
      && ctx.destructuringCache[parent] === 1) {
      result = 1;
    }
  }

  ctx.destructuringCache[openBraceIdx] = result;
}

/** Populate `ctx.exprBraceCache[braceIdx]` iff `{` unambiguously starts an expression object literal. */
export function computeExpressionPositionBrace(ctx, braceIdx) {
  if (isTemplateInterpOpen(ctx, braceIdx)
    || getDeclBodyKind(ctx, braceIdx) > 0
    || ctx.destructuringCache[braceIdx] === 1
    || (ctx.isTs && isTsTypeLiteralBrace(ctx, braceIdx))) {
    ctx.exprBraceCache[braceIdx] = -1;
    return;
  }

  const { mask } = ctx;
  const beforeIdx = prevNonWsIdx(ctx, braceIdx - 1);
  if (beforeIdx < 0) {
    ctx.exprBraceCache[braceIdx] = -1;
    return;
  }
  const beforeChar = mask[beforeIdx];
  let result = -1;

  if (beforeChar === '(' || beforeChar === '[' || beforeChar === ',' || beforeChar === '?'
    || isSimpleAssignAt(mask, beforeIdx)
    || (beforeChar === '&' && beforeIdx > 0 && mask[beforeIdx - 1] === '&')
    || (beforeChar === '|' && beforeIdx > 0 && mask[beforeIdx - 1] === '|')
    || isSpreadAt(mask, beforeIdx)
    || (beforeChar === '{' && isTemplateInterpOpen(ctx, beforeIdx))) {
    result = 1;
  } else if (beforeChar === ':') {
    const parent = ctx.enclosingDelim[braceIdx];
    if (parent >= 0 && mask[parent] === '{' && ctx.exprBraceCache[parent] === 1
      && isPropertyColonOfBrace(ctx, beforeIdx, parent)) {
      result = 1;
    } else if (ctx.isTernaryColon[beforeIdx] === 1 && !isStatementOrCaseLabelColon(ctx, beforeIdx)) {
      result = 1;
    }
  } else {
    const word = prevWordAt(mask, beforeIdx, 16);
    if (EXPR_BRACE_KEYWORDS.has(word)) {
      if (!hasLineTerminatorBetween(ctx, beforeIdx, braceIdx)
        && !isMemberBefore(ctx, beforeIdx - word.length + 1)) {
        result = 1;
      }
    } else if (word === 'default') {
      const beforeDef = prevNonWsIdx(ctx, beforeIdx - 7);
      if (prevWordAt(mask, beforeDef, 16) === 'export' && !isMemberBefore(ctx, beforeDef - 5)) {
        result = 1;
      }
    }
  }

  ctx.exprBraceCache[braceIdx] = result;
}
