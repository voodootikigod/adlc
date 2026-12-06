// js-suppressions.mjs — lexical JS/TS test-suppression detector powered by
// @adlc/core's scanJsLexemes so comments, strings, templates, and regexes
// produce zero false positives while template interpolations and multi-line
// node:test option objects are caught reliably.

import { scanJsLexemes } from '@adlc/core';

const JS_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx'];
const NODE_TEST_CALL_NAMES = new Set(['test', 'it', 'describe', 'suite']);
const OPTION_KEYS = new Set(['skip', 'only', 'todo']);

// Marker strings are built via concatenation so this source file's own diff
// never self-triggers suppression checks.
export const JS_CODE_SUPPRESSION_MARKERS = Object.freeze([
  '.' + 'skip(',
  '.' + 'only(',
  '.' + 'to' + 'do(',
  'x' + 'it(',
  'x' + 'test(',
  'x' + 'describe(',
  'f' + 'it(',
  'f' + 'test(',
  'f' + 'describe(',
  '{' + ' skip:',
  '{' + ' only:',
  '{' + ' todo:',
]);

const METHOD_SUPPRESSION_RE = /\.\s*(skip|only|todo)\s*\(/;
const CHAINED_METHOD_RE = /(?<![.$\w])(skip|only|todo)\s*\(/;
const GLOBAL_TEST_SUPPRESSION_RE = /(?<![.$\w])(xit|xtest|xdescribe|fit|ftest|fdescribe)\s*\(/;
const OPTION_KEY_RE = /(?<![.$\w])(skip|only|todo)\s*:/g;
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

function indexStringSpansByLine(spans) {
  const byLine = new Map();
  for (const span of spans) {
    if (span.kind !== 'string') continue;
    let list = byLine.get(span.startLine);
    if (!list) {
      list = [];
      byLine.set(span.startLine, list);
    }
    list.push(span);
  }
  return byLine;
}

function prevNonWsIndex(text, from) {
  let i = from;
  while (i >= 0 && /\s/.test(text[i])) i -= 1;
  return i;
}

function nextNonWsIndex(text, from) {
  let i = from;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  return i;
}

function isInsideNodeTestCall(contextMask, keyOffset) {
  let braceDepth = 0;
  let parenDepth = 0;
  let openBraceIdx = -1;
  for (let i = keyOffset - 1; i >= 0; i -= 1) {
    const ch = contextMask[i];
    if (ch === '}') braceDepth += 1;
    else if (ch === '{') {
      if (braceDepth === 0 && parenDepth === 0) {
        openBraceIdx = i;
        break;
      }
      braceDepth -= 1;
    } else if (ch === ')') parenDepth += 1;
    else if (ch === '(') {
      if (parenDepth === 0) return false;
      parenDepth -= 1;
    }
  }
  if (openBraceIdx < 0) return false;

  let bDepth = 0;
  let pDepth = 0;
  let sDepth = 0;
  let openParenIdx = -1;
  for (let i = openBraceIdx - 1; i >= 0; i -= 1) {
    const ch = contextMask[i];
    if (ch === '}') bDepth += 1;
    else if (ch === '{') {
      if (bDepth === 0) return false;
      bDepth -= 1;
    } else if (ch === ']') sDepth += 1;
    else if (ch === '[') {
      if (sDepth === 0) return false;
      sDepth -= 1;
    } else if (ch === ')') pDepth += 1;
    else if (ch === '(') {
      if (pDepth === 0 && bDepth === 0 && sDepth === 0) {
        openParenIdx = i;
        break;
      }
      pDepth -= 1;
    }
  }
  if (openParenIdx < 0) return false;

  const endIdent = prevNonWsIndex(contextMask, openParenIdx - 1);
  if (endIdent < 0) return false;
  let startIdent = endIdent;
  while (startIdent >= 0 && /[\w$]/.test(contextMask[startIdent])) startIdent -= 1;
  const ident = contextMask.slice(startIdent + 1, endIdent + 1);
  return NODE_TEST_CALL_NAMES.has(ident);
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
    const spansByLine = indexStringSpansByLine(lexed.spans);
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
      const spansByLine = indexStringSpansByLine(lexed.spans);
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

/**
 * Inspect one lexed JS/TS line for operative test-suppression constructs.
 * Returns the canonical marker string, or null when clean.
 */
export function findJsCodeSuppression({ file, codeLine, contextMask, lineStartOffset, stringSpans }) {
  const methodMatch = METHOD_SUPPRESSION_RE.exec(codeLine);
  if (methodMatch) return `.${methodMatch[1]}(`;

  const chainedMatch = CHAINED_METHOD_RE.exec(codeLine);
  if (chainedMatch) {
    const prevIdx = prevNonWsIndex(contextMask, lineStartOffset + chainedMatch.index - 1);
    if (prevIdx >= 0 && contextMask[prevIdx] === '.') {
      return `.${chainedMatch[1]}(`;
    }
  }

  const globalMatch = GLOBAL_TEST_SUPPRESSION_RE.exec(codeLine);
  if (globalMatch) return `${globalMatch[1]}(`;

  OPTION_KEY_RE.lastIndex = 0;
  let keyMatch;
  while ((keyMatch = OPTION_KEY_RE.exec(codeLine)) !== null) {
    const key = keyMatch[1];
    const absStart = lineStartOffset + keyMatch.index;
    const colonIdx = lineStartOffset + keyMatch.index + keyMatch[0].length - 1;
    if (isOperativeOptionKey(file, contextMask, absStart, colonIdx)) {
      return `{ ${key}:`;
    }
  }

  for (const span of stringSpans ?? []) {
    if (span.text.length < 3) continue;
    const quote = span.text[0];
    if (quote !== '\'' && quote !== '"') continue;
    const unquoted = span.text.slice(1, -1);
    if (!OPTION_KEYS.has(unquoted)) continue;
    const colonIdx = nextNonWsIndex(contextMask, span.end);
    if (colonIdx >= contextMask.length || contextMask[colonIdx] !== ':') continue;
    if (isOperativeOptionKey(file, contextMask, span.start, colonIdx)) {
      return `{ ${unquoted}:`;
    }
  }

  return null;
}

/** Check MDX non-fenced/non-inline text for Jest/Mocha & node:test markers. */
export function findMdxExtraSuppression(scanText) {
  const globalMatch = GLOBAL_TEST_SUPPRESSION_RE.exec(scanText);
  if (globalMatch) return `${globalMatch[1]}(`;
  const optMatch = /[{,]\s*(?:['"])?(skip|only|todo)(?:['"])?\s*:/.exec(scanText);
  if (optMatch) {
    const afterColon = scanText.slice(optMatch.index + optMatch[0].length);
    if (!INERT_OPTION_VALUE_RE.test(afterColon)) {
      return `{ ${optMatch[1]}:`;
    }
  }
  return null;
}
