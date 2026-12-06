// js-suppressions.mjs — O(N) lexical JS/TS test-suppression detector powered by
// @adlc/core's scanJsLexemes and single-pass precomputed context indexing.

import { scanJsLexemes } from '@adlc/core';
import { decodeSuppressionLiteral, indexSuppressionLiterals } from './js-string-decode.mjs';
import {
  buildJsMaskIndex,
  callParenIndex,
  enclosingBraceOpen,
  hasLineTerminatorBetween,
  nextNonWsIdx,
  nextWordAt,
  prevNonWsIdx,
  prevWordAt,
} from './js-context-index.mjs';
import {
  isInsideNodeTestCall,
  isMethodContainerBrace,
  isObjectLiteralContext,
  isTsReturnTypeBeforeBrace,
} from './js-context-classify.mjs';

const JS_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx'];

const K_SKIP = 'sk' + 'ip';
const K_ONLY = 'on' + 'ly';
const K_TODO = 'to' + 'do';
const OPTION_KEYS = new Set([K_SKIP, K_ONLY, K_TODO]);
const INERT_OPTION_VALUES = new Set(['false', 'null', 'undefined']);
const LABEL_KEYWORDS = new Set(['for', 'while', 'do', 'switch']);

const G_XIT = 'x' + 'it';
const G_XTEST = 'x' + 'test';
const G_XDESCRIBE = 'x' + 'describe';
const G_FIT = 'f' + 'it';
const G_FTEST = 'f' + 'test';
const G_FDESCRIBE = 'f' + 'describe';

// Marker strings are built via concatenation so this source file's own diff
// never self-triggers suppression checks.
export const JS_CODE_SUPPRESSION_MARKERS = Object.freeze([
  '.' + K_SKIP + '(',
  '.' + K_ONLY + '(',
  '.' + K_TODO + '(',
  G_XIT + '(',
  G_XTEST + '(',
  G_XDESCRIBE + '(',
  G_FIT + '(',
  G_FTEST + '(',
  G_FDESCRIBE + '(',
  '{ ' + K_SKIP + ':',
  '{ ' + K_ONLY + ':',
  '{ ' + K_TODO + ':',
]);

const OPTION_IDENT_RE = new RegExp(`(?<![\\w$])(${K_SKIP}|${K_ONLY}|${K_TODO})(?![\\w$])`, 'g');
const GLOBAL_IDENT_RE = new RegExp(
  `(?<![\\w$])(${G_XIT}|${G_XTEST}|${G_XDESCRIBE}|${G_FIT}|${G_FTEST}|${G_FDESCRIBE})(?![\\w$])`,
  'g',
);
const MDX_GLOBAL_RE = new RegExp(
  `(?<![.$\\w])(${G_XIT}|${G_XTEST}|${G_XDESCRIBE}|${G_FIT}|${G_FTEST}|${G_FDESCRIBE})\\s*\\(`,
);
const MDX_OPT_RE = new RegExp(`[{,]\\s*(?:['"])?(${K_SKIP}|${K_ONLY}|${K_TODO})(?:['"])?\\s*:`);
const INERT_OPTION_VALUE_RE = /^\s*(?:false|null|undefined)(?=\s*[,}])/;

export function isJsFile(file) {
  if (typeof file !== 'string' || file === '') return false;
  const base = file.slice(file.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return false;
  return JS_EXTENSIONS.includes(base.slice(dot).toLowerCase());
}

export function isTestFile(file) {
  if (typeof file !== 'string') return false;
  return /(?:^|\/)(?:test|tests|__tests__|spec|specs)\//i.test(file)
    || /(?:^|\/)(?:test|spec)\.[^/]+$/i.test(file)
    || /\.(?:test|spec)\.[^./]+$/i.test(file);
}

function computeLineOffsets(mask) {
  const offsets = [0];
  for (let i = 0; i < mask.length; i += 1) {
    if (mask.charCodeAt(i) === 10) offsets.push(i + 1);
  }
  return offsets;
}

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

function isOperativeShorthandOption(file, ctx, keyOffset) {
  if (!isObjectLiteralContext(ctx, keyOffset)) return false;
  return isInsideNodeTestCall(ctx, keyOffset) || isTestFile(file);
}

function isOperativeGetterOption(file, ctx, keyOffset, keyEnd, prevIdx) {
  if (prevIdx < 0 || prevWordAt(ctx.mask, prevIdx, 16) !== 'get') return false;
  const beforeGet = prevNonWsIdx(ctx, prevIdx - 3);
  if (beforeGet < 0 || (ctx.mask[beforeGet] !== '{' && ctx.mask[beforeGet] !== ',')) return false;
  const nextIdx = nextNonWsIdx(ctx, keyEnd);
  if (nextIdx >= ctx.len || ctx.mask[nextIdx] !== '(') return false;
  return isOperativeShorthandOption(file, ctx, keyOffset);
}

function isOperativeOptionKey(file, ctx, keyStart, colonIdx) {
  const prevIdx = prevNonWsIdx(ctx, keyStart - 1);
  const prevChar = prevIdx >= 0 ? ctx.mask[prevIdx] : '';
  if (isInertOptionValue(ctx, colonIdx)) return false;

  if (prevChar === '{' || prevChar === ',') {
    return isTestFile(file) || isInsideNodeTestCall(ctx, keyStart);
  }
  if (prevIdx < 0 && isTestFile(file) && !isLabelKeywordAfterColon(ctx, colonIdx)) {
    return true;
  }
  return false;
}

function isGlobalSuppressionCall(ctx, absStart, absEnd) {
  const parenIdx = callParenIndex(ctx, absEnd);
  if (parenIdx < 0) return false;

  const prevIdx = prevNonWsIdx(ctx, absStart - 1);
  if (prevIdx >= 0) {
    const prevChar = ctx.mask[prevIdx];
    if (prevChar === '.' || prevChar === '#') return false;
    const kwEnd = prevChar === '*' ? prevNonWsIdx(ctx, prevIdx - 1) : prevIdx;
    if (prevWordAt(ctx.mask, kwEnd, 16) === 'function') return false;
  }

  const closeParenIdx = ctx.matchBracket[parenIdx];
  if (closeParenIdx >= 0) {
    const afterParenIdx = nextNonWsIdx(ctx, closeParenIdx + 1);
    if (afterParenIdx < ctx.len) {
      const afterCh = ctx.mask[afterParenIdx];
      if (afterCh === '{') {
        if (!hasLineTerminatorBetween(ctx, closeParenIdx, afterParenIdx)) return false;
        if (isMethodContainerBrace(ctx, enclosingBraceOpen(ctx, absStart))) return false;
      } else if (afterCh === ':') {
        if (
          isMethodContainerBrace(ctx, enclosingBraceOpen(ctx, absStart))
          && isTsReturnTypeBeforeBrace(ctx, afterParenIdx)
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

function buildRunContexts(entries) {
  const byLine = new Map();
  const sorted = [...entries].sort((a, b) => a.lineNo - b.lineNo);
  let i = 0;
  while (i < sorted.length) {
    const run = [sorted[i]];
    let j = i + 1;
    while (j < sorted.length && sorted[j].lineNo === sorted[j - 1].lineNo + 1) {
      run.push(sorted[j]);
      j += 1;
    }
    const joined = run.map((e) => e.content).join('\n');
    const lexed = scanJsLexemes(joined);
    const maskIndex = buildJsMaskIndex(lexed.codeMask, joined);
    const offsets = computeLineOffsets(lexed.codeMask);
    const spansByLine = indexSuppressionLiterals(lexed.spans, OPTION_KEYS);
    for (let k = 0; k < run.length; k += 1) {
      const localLineNo = k + 1;
      byLine.set(run[k].lineNo, {
        codeLine: lexed.codeLines[k] ?? '',
        contextMask: lexed.codeMask,
        maskIndex,
        lineStartOffset: offsets[k] ?? 0,
        stringSpans: spansByLine.get(localLineNo) ?? [],
      });
    }
    i = j;
  }
  return byLine;
}

/**
 * Pre-lex and index every JS/TS file referenced in `addedLines` once (O(N) per file).
 * Uses `readFile(file)` when available for full-file multi-line accuracy,
 * falling back to contiguous diff-run scanning otherwise.
 */
export function buildJsScanContext(addedLines, readFile = null) {
  const grouped = new Map();
  for (const item of addedLines) {
    if (!isJsFile(item.file)) continue;
    let list = grouped.get(item.file);
    if (!list) {
      list = [];
      grouped.set(item.file, list);
    }
    list.push(item);
  }

  const contextByFile = new Map();
  for (const [file, entries] of grouped.entries()) {
    let src = null;
    if (typeof readFile === 'function') {
      try {
        const loaded = readFile(file);
        if (typeof loaded === 'string') src = loaded;
      } catch {
        src = null;
      }
    }
    if (src !== null) {
      const lexed = scanJsLexemes(src);
      const maskIndex = buildJsMaskIndex(lexed.codeMask, src);
      const offsets = computeLineOffsets(lexed.codeMask);
      const spansByLine = indexSuppressionLiterals(lexed.spans, OPTION_KEYS);
      const byLine = new Map();
      const fallbackEntries = [];
      for (const entry of entries) {
        if (entry.lineNo >= 1 && entry.lineNo <= lexed.codeLines.length) {
          byLine.set(entry.lineNo, {
            codeLine: lexed.codeLines[entry.lineNo - 1],
            contextMask: lexed.codeMask,
            maskIndex,
            lineStartOffset: offsets[entry.lineNo - 1] ?? 0,
            stringSpans: spansByLine.get(entry.lineNo) ?? [],
          });
        } else {
          fallbackEntries.push(entry);
        }
      }
      if (fallbackEntries.length > 0) {
        for (const [lineNo, info] of buildRunContexts(fallbackEntries)) {
          byLine.set(lineNo, info);
        }
      }
      contextByFile.set(file, byLine);
    } else {
      contextByFile.set(file, buildRunContexts(entries));
    }
  }
  return contextByFile;
}

function evaluateLiteralSuppression(file, ctx, span, decoded) {
  const { mask, len } = ctx;
  if (span.kind === 'string') {
    const colonIdx = nextNonWsIdx(ctx, span.end);
    if (colonIdx < len && mask[colonIdx] === ':') {
      if (isOperativeOptionKey(file, ctx, span.start, colonIdx)) return `{ ${decoded}:`;
    }
    const prevIdx = prevNonWsIdx(ctx, span.start - 1);
    if (isOperativeGetterOption(file, ctx, span.start, span.end, prevIdx)) {
      return `{ ${decoded}:`;
    }
  }

  const openBracket = prevNonWsIdx(ctx, span.start - 1);
  const closeBracket = nextNonWsIdx(ctx, span.end);
  if (
    openBracket >= 0 && mask[openBracket] === '['
    && closeBracket < len && mask[closeBracket] === ']'
  ) {
    const afterBracket = nextNonWsIdx(ctx, closeBracket + 1);
    if (afterBracket < len && mask[afterBracket] === ':') {
      if (isOperativeOptionKey(file, ctx, openBracket, afterBracket)) return `{ ${decoded}:`;
    }
    const beforeBracket = prevNonWsIdx(ctx, openBracket - 1);
    if (beforeBracket >= 0 && prevWordAt(mask, beforeBracket, 16) === 'get') {
      if (isOperativeGetterOption(file, ctx, openBracket, closeBracket + 1, beforeBracket)) {
        return `{ ${decoded}:`;
      }
      return null;
    }
    if (callParenIndex(ctx, closeBracket + 1) >= 0) {
      if (beforeBracket >= 0 && /[\w$.)\]]/.test(mask[beforeBracket])) {
        return `.${decoded}(`;
      }
    }
  }
  return null;
}

function matchLiteralEntry(file, ctx, item) {
  if (item && 'decoded' in item && item.span) {
    if (item.cachedMatch === undefined) {
      item.cachedMatch = evaluateLiteralSuppression(file, ctx, item.span, item.decoded);
    }
    return item.cachedMatch;
  }
  const decoded = decodeSuppressionLiteral(item, OPTION_KEYS);
  return decoded ? evaluateLiteralSuppression(file, ctx, item, decoded) : null;
}

/**
 * Inspect one lexed JS/TS line for operative test-suppression constructs.
 * Returns the canonical marker string, or null when clean.
 */
export function findJsCodeSuppression({ file, codeLine, contextMask, maskIndex, lineStartOffset, stringSpans }) {
  const ctx = maskIndex ?? buildJsMaskIndex(contextMask);
  const { mask, len } = ctx;

  OPTION_IDENT_RE.lastIndex = 0;
  let identMatch;
  while ((identMatch = OPTION_IDENT_RE.exec(codeLine)) !== null) {
    const key = identMatch[1];
    const absStart = lineStartOffset + identMatch.index;
    const absEnd = absStart + key.length;
    const prevIdx = prevNonWsIdx(ctx, absStart - 1);
    const nextIdx = nextNonWsIdx(ctx, absEnd);

    if (
      prevIdx >= 0 && mask[prevIdx] === '.' && mask[prevIdx - 1] !== '.'
      && callParenIndex(ctx, absEnd) >= 0
    ) {
      return `.${key}(`;
    }
    if (nextIdx < len && mask[nextIdx] === ':') {
      if (isOperativeOptionKey(file, ctx, absStart, nextIdx)) return `{ ${key}:`;
    }
    if (
      prevIdx >= 0 && (mask[prevIdx] === '{' || mask[prevIdx] === ',')
      && nextIdx < len && (mask[nextIdx] === ',' || mask[nextIdx] === '}')
    ) {
      if (isOperativeShorthandOption(file, ctx, absStart)) return `{ ${key}:`;
    }
    if (nextIdx < len && mask[nextIdx] === '(') {
      if (isOperativeGetterOption(file, ctx, absStart, absEnd, prevIdx)) return `{ ${key}:`;
    }
  }

  GLOBAL_IDENT_RE.lastIndex = 0;
  let globalMatch;
  while ((globalMatch = GLOBAL_IDENT_RE.exec(codeLine)) !== null) {
    const name = globalMatch[1];
    const absStart = lineStartOffset + globalMatch.index;
    if (isGlobalSuppressionCall(ctx, absStart, absStart + name.length)) return `${name}(`;
  }

  for (const item of stringSpans ?? []) {
    const matched = matchLiteralEntry(file, ctx, item);
    if (matched) return matched;
  }

  // Catch split-line diffs where `:` moved from false to true on a line below an unquoted key.
  for (let i = 0; i < codeLine.length; i += 1) {
    if (codeLine[i] !== ':') continue;
    const colonAbs = lineStartOffset + i;
    const prevIdx = prevNonWsIdx(ctx, colonAbs - 1);
    if (prevIdx >= 0 && prevIdx < lineStartOffset) {
      const prevWord = prevWordAt(mask, prevIdx, 16);
      if (OPTION_KEYS.has(prevWord)) {
        const keyStart = prevIdx - prevWord.length + 1;
        if (isOperativeOptionKey(file, ctx, keyStart, colonAbs)) return `{ ${prevWord}:`;
      }
    }
  }

  return null;
}

/** Check MDX non-fenced/non-inline text for Jest/Mocha & node:test markers. */
export function findMdxExtraSuppression(scanText) {
  const globalMatch = MDX_GLOBAL_RE.exec(scanText);
  if (globalMatch) return `${globalMatch[1]}(`;
  const optMatch = MDX_OPT_RE.exec(scanText);
  if (optMatch) {
    const afterColon = scanText.slice(optMatch.index + optMatch[0].length);
    if (!INERT_OPTION_VALUE_RE.test(afterColon)) return `{ ${optMatch[1]}:`;
  }
  return null;
}
