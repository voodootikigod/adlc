// js-suppressions.mjs — lexical JS/TS test-suppression detector powered by
// @adlc/core's scanJsLexemes so comments, strings, templates, and regexes
// produce zero false positives while template interpolations, multi-line calls,
// computed/escaped keys, bracket calls, and shorthand options are caught.

import { scanJsLexemes } from '@adlc/core';
import {
  callParenIndex,
  decodeJsLiteral,
  findMatchingClose,
  isInsideNodeTestCall,
  isObjectLiteralContext,
  nextNonWsIndex,
  prevNonWsIndex,
  prevWordAt,
} from './js-string-decode.mjs';

const JS_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx'];

const K_SKIP = 'sk' + 'ip';
const K_ONLY = 'on' + 'ly';
const K_TODO = 'to' + 'do';
const OPTION_KEYS = new Set([K_SKIP, K_ONLY, K_TODO]);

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
const LABEL_STATEMENT_RE = /^\s*(?:for|while|do|switch)\b/;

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

function isStaticLiteralSpan(span) {
  if (span.kind === 'string') return true;
  return span.kind === 'template'
    && span.text.length >= 2
    && span.text[0] === '`'
    && span.text[span.text.length - 1] === '`';
}

function indexLiteralSpansByLine(spans) {
  const byLine = new Map();
  for (const span of spans) {
    if (!isStaticLiteralSpan(span)) continue;
    const endLine = span.endLine ?? span.startLine;
    for (let line = span.startLine; line <= endLine; line += 1) {
      let list = byLine.get(line);
      if (!list) {
        list = [];
        byLine.set(line, list);
      }
      list.push(span);
    }
  }
  return byLine;
}

function isOperativeShorthandOption(file, contextMask, keyOffset) {
  if (!isObjectLiteralContext(contextMask, keyOffset)) return false;
  return isInsideNodeTestCall(contextMask, keyOffset) || isTestFile(file);
}

function isOperativeOptionKey(file, contextMask, keyStart, colonIdx) {
  const prevIdx = prevNonWsIndex(contextMask, keyStart - 1);
  const prevChar = prevIdx >= 0 ? contextMask[prevIdx] : '';
  const afterColon = contextMask.slice(colonIdx + 1);
  if (INERT_OPTION_VALUE_RE.test(afterColon)) return false;

  if (prevChar === '{' || prevChar === ',') {
    return isTestFile(file) || isInsideNodeTestCall(contextMask, keyStart);
  }
  if (prevIdx < 0 && isTestFile(file) && !LABEL_STATEMENT_RE.test(afterColon)) {
    return true;
  }
  return false;
}

function isGlobalSuppressionCall(contextMask, absStart, absEnd) {
  const parenIdx = callParenIndex(contextMask, absEnd);
  if (parenIdx < 0) return false;

  const prevIdx = prevNonWsIndex(contextMask, absStart - 1);
  if (prevIdx >= 0) {
    const prevChar = contextMask[prevIdx];
    if (prevChar === '.' || prevChar === '#') return false;
    const kwEnd = prevChar === '*' ? prevNonWsIndex(contextMask, prevIdx - 1) : prevIdx;
    if (prevWordAt(contextMask, kwEnd) === 'function') return false;
  }

  const closeParenIdx = findMatchingClose(contextMask, parenIdx, '(', ')');
  if (closeParenIdx >= 0) {
    const afterParenIdx = nextNonWsIndex(contextMask, closeParenIdx + 1);
    if (afterParenIdx < contextMask.length && contextMask[afterParenIdx] === '{') return false;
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
    const lexed = scanJsLexemes(run.map((e) => e.content).join('\n'));
    const offsets = computeLineOffsets(lexed.codeMask);
    const spansByLine = indexLiteralSpansByLine(lexed.spans);
    for (let k = 0; k < run.length; k += 1) {
      const localLineNo = k + 1;
      byLine.set(run[k].lineNo, {
        codeLine: lexed.codeLines[k] ?? '',
        contextMask: lexed.codeMask,
        lineStartOffset: offsets[k] ?? 0,
        stringSpans: spansByLine.get(localLineNo) ?? [],
      });
    }
    i = j;
  }
  return byLine;
}

/**
 * Pre-lex every JS/TS file referenced in `addedLines` once (O(N) per file).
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
      const offsets = computeLineOffsets(lexed.codeMask);
      const spansByLine = indexLiteralSpansByLine(lexed.spans);
      const byLine = new Map();
      const fallbackEntries = [];
      for (const entry of entries) {
        if (entry.lineNo >= 1 && entry.lineNo <= lexed.codeLines.length) {
          byLine.set(entry.lineNo, {
            codeLine: lexed.codeLines[entry.lineNo - 1],
            contextMask: lexed.codeMask,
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

function matchLiteralSuppression(file, contextMask, span) {
  const decoded = decodeJsLiteral(span.text);
  if (!decoded || !OPTION_KEYS.has(decoded)) return null;

  if (span.kind === 'string') {
    const colonIdx = nextNonWsIndex(contextMask, span.end);
    if (colonIdx < contextMask.length && contextMask[colonIdx] === ':') {
      if (isOperativeOptionKey(file, contextMask, span.start, colonIdx)) {
        return `{ ${decoded}:`;
      }
    }
  }

  const openBracket = prevNonWsIndex(contextMask, span.start - 1);
  const closeBracket = nextNonWsIndex(contextMask, span.end);
  if (
    openBracket >= 0 && contextMask[openBracket] === '[' &&
    closeBracket < contextMask.length && contextMask[closeBracket] === ']'
  ) {
    const afterBracket = nextNonWsIndex(contextMask, closeBracket + 1);
    if (afterBracket < contextMask.length && contextMask[afterBracket] === ':') {
      if (isOperativeOptionKey(file, contextMask, openBracket, afterBracket)) {
        return `{ ${decoded}:`;
      }
    }
    if (callParenIndex(contextMask, closeBracket + 1) >= 0) {
      const beforeBracket = prevNonWsIndex(contextMask, openBracket - 1);
      if (beforeBracket >= 0 && /[\w$.)\]]/.test(contextMask[beforeBracket])) {
        return `.${decoded}(`;
      }
    }
  }
  return null;
}

/**
 * Inspect one lexed JS/TS line for operative test-suppression constructs.
 * Returns the canonical marker string, or null when clean.
 */
export function findJsCodeSuppression({ file, codeLine, contextMask, lineStartOffset, stringSpans }) {
  OPTION_IDENT_RE.lastIndex = 0;
  let identMatch;
  while ((identMatch = OPTION_IDENT_RE.exec(codeLine)) !== null) {
    const key = identMatch[1];
    const absStart = lineStartOffset + identMatch.index;
    const absEnd = absStart + key.length;
    const prevIdx = prevNonWsIndex(contextMask, absStart - 1);
    const nextIdx = nextNonWsIndex(contextMask, absEnd);

    if (
      prevIdx >= 0 && contextMask[prevIdx] === '.' && contextMask[prevIdx - 1] !== '.' &&
      callParenIndex(contextMask, absEnd) >= 0
    ) {
      return `.${key}(`;
    }
    if (nextIdx < contextMask.length && contextMask[nextIdx] === ':') {
      if (isOperativeOptionKey(file, contextMask, absStart, nextIdx)) {
        return `{ ${key}:`;
      }
    }
    if (
      prevIdx >= 0 && (contextMask[prevIdx] === '{' || contextMask[prevIdx] === ',') &&
      nextIdx < contextMask.length && (contextMask[nextIdx] === ',' || contextMask[nextIdx] === '}')
    ) {
      if (isOperativeShorthandOption(file, contextMask, absStart)) {
        return `{ ${key}:`;
      }
    }
  }

  GLOBAL_IDENT_RE.lastIndex = 0;
  let globalMatch;
  while ((globalMatch = GLOBAL_IDENT_RE.exec(codeLine)) !== null) {
    const name = globalMatch[1];
    const absStart = lineStartOffset + globalMatch.index;
    const absEnd = absStart + name.length;
    if (isGlobalSuppressionCall(contextMask, absStart, absEnd)) {
      return `${name}(`;
    }
  }

  for (const span of stringSpans ?? []) {
    const matched = matchLiteralSuppression(file, contextMask, span);
    if (matched) return matched;
  }

  // Catch split-line diffs where `:` moved from false to true on a line below an unquoted key.
  for (let i = 0; i < codeLine.length; i += 1) {
    if (codeLine[i] !== ':') continue;
    const colonAbs = lineStartOffset + i;
    const prevIdx = prevNonWsIndex(contextMask, colonAbs - 1);
    if (prevIdx >= 0 && prevIdx < lineStartOffset) {
      const prevWord = prevWordAt(contextMask, prevIdx);
      if (OPTION_KEYS.has(prevWord)) {
        const keyStart = prevIdx - prevWord.length + 1;
        if (isOperativeOptionKey(file, contextMask, keyStart, colonAbs)) {
          return `{ ${prevWord}:`;
        }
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
    if (!INERT_OPTION_VALUE_RE.test(afterColon)) {
      return `{ ${optMatch[1]}:`;
    }
  }
  return null;
}
