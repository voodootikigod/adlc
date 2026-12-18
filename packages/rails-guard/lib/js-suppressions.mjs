// js-suppressions.mjs — O(N) lexical JS/TS test-suppression detector powered by
// @adlc/core's scanJsLexemes and single-pass precomputed context indexing.

import { scanJsLexemes } from '@adlc/core';
import { reconcileLexedJs } from './js-lex-reconcile.mjs';
import { indexSuppressionLiterals } from './js-string-decode.mjs';
import { buildJsMaskIndex } from './js-context-index.mjs';
import { scanDecodedIdents } from './js-ident-decode.mjs';
import {
  ALL_TARGET_IDENTS,
  G_FDESCRIBE,
  G_FIT,
  G_FTEST,
  G_XDESCRIBE,
  G_XIT,
  G_XTEST,
  K_ONLY,
  K_SKIP,
  K_TODO,
  OPTION_KEYS,
  evaluateOptionIdent,
  isGlobalSuppressionCall,
  isTestFile,
  matchLiteralEntry,
} from './js-suppression-syntax.mjs';
import { resolveSplitLineSuppression } from './js-split-line.mjs';

export { isTestFile };

const JS_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx'];
const TS_EXTENSIONS = ['.ts', '.mts', '.cts', '.tsx'];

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

export function isTsFile(file) {
  if (typeof file !== 'string' || file === '') return false;
  const base = file.slice(file.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return false;
  return TS_EXTENSIONS.includes(base.slice(dot).toLowerCase());
}

function computeLineOffsets(mask) {
  const offsets = [0];
  for (let i = 0; i < mask.length; i += 1) {
    if (mask.charCodeAt(i) === 10) offsets.push(i + 1);
  }
  return offsets;
}

function buildRunContexts(file, entries) {
  const byLine = new Map();
  const isTs = isTsFile(file);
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
    const lexed = reconcileLexedJs(joined, scanJsLexemes(joined), isTs);
    const maskIndex = buildJsMaskIndex(lexed.codeMask, joined, { spans: lexed.spans, isTs });
    const offsets = computeLineOffsets(lexed.codeMask);
    const { byLine: spansByLine, byEnd: spansByEnd } = indexSuppressionLiterals(lexed.spans, OPTION_KEYS);
    for (let k = 0; k < run.length; k += 1) {
      const localLineNo = k + 1;
      byLine.set(run[k].lineNo, {
        codeLine: lexed.codeLines[k] ?? '',
        contextMask: lexed.codeMask,
        maskIndex,
        lineStartOffset: offsets[k] ?? 0,
        stringSpans: spansByLine.get(localLineNo) ?? [],
        spansByEnd,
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
      const isTs = isTsFile(file);
      const lexed = reconcileLexedJs(src, scanJsLexemes(src), isTs);
      const maskIndex = buildJsMaskIndex(lexed.codeMask, src, { spans: lexed.spans, isTs });
      const offsets = computeLineOffsets(lexed.codeMask);
      const { byLine: spansByLine, byEnd: spansByEnd } = indexSuppressionLiterals(lexed.spans, OPTION_KEYS);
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
            spansByEnd,
          });
        } else {
          fallbackEntries.push(entry);
        }
      }
      if (fallbackEntries.length > 0) {
        for (const [lineNo, info] of buildRunContexts(file, fallbackEntries)) {
          byLine.set(lineNo, info);
        }
      }
      contextByFile.set(file, byLine);
    } else {
      contextByFile.set(file, buildRunContexts(file, entries));
    }
  }
  return contextByFile;
}

/**
 * Inspect one lexed JS/TS line for operative test-suppression constructs.
 * Returns the canonical marker string, or null when clean.
 */
export function findJsCodeSuppression({
  file,
  codeLine,
  contextMask,
  maskIndex,
  lineStartOffset,
  stringSpans,
  spansByEnd = null,
}) {
  const ctx = maskIndex ?? buildJsMaskIndex(contextMask, null, { isTs: isTsFile(file) });

  if (!codeLine.includes('\\u')) {
    OPTION_IDENT_RE.lastIndex = 0;
    let identMatch;
    while ((identMatch = OPTION_IDENT_RE.exec(codeLine)) !== null) {
      const key = identMatch[1];
      const absStart = lineStartOffset + identMatch.index;
      const matched = evaluateOptionIdent(file, ctx, key, absStart, absStart + key.length);
      if (matched) return matched;
    }

    GLOBAL_IDENT_RE.lastIndex = 0;
    let globalMatch;
    while ((globalMatch = GLOBAL_IDENT_RE.exec(codeLine)) !== null) {
      const name = globalMatch[1];
      const absStart = lineStartOffset + globalMatch.index;
      if (isGlobalSuppressionCall(ctx, absStart, absStart + name.length)) return `${name}(`;
    }
  } else {
    for (const { name, start, end } of scanDecodedIdents(codeLine, ALL_TARGET_IDENTS)) {
      const absStart = lineStartOffset + start;
      const absEnd = lineStartOffset + end;
      if (OPTION_KEYS.has(name)) {
        const matched = evaluateOptionIdent(file, ctx, name, absStart, absEnd);
        if (matched) return matched;
      } else if (isGlobalSuppressionCall(ctx, absStart, absEnd)) {
        return `${name}(`;
      }
    }
  }

  for (const item of stringSpans ?? []) {
    const matched = matchLiteralEntry(file, ctx, item);
    if (matched) return matched;
  }

  return resolveSplitLineSuppression(file, ctx, codeLine, lineStartOffset, spansByEnd);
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
