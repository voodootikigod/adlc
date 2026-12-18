// Line-level mutation operators backed by full-file JS/TS lexical scanning.
// Shared by hollow-test (kill-the-mutant gate) and review-calibration.

import { scanJsLexemes } from './js-lexer.mjs';
import {
  identifierSegments,
  isTuningIdentifier,
  maskTuningAssignments,
} from './mutate-tuning.mjs';
import { STRUCTURAL_FALLBACK_OPERATORS } from './structural-mutate.mjs';
import {
  EXTRA_FALLBACK_OPERATORS,
  computeMultilineExportLines,
} from './mutate-extra.mjs';

export { scanJsLexemes, identifierSegments, isTuningIdentifier };

const LOOSE_EQ_NULL_RE = /(?<![=!])==(?!=)\s*null\b/;
const LOOSE_NEQ_NULL_RE = /(?<!!)!=(?!=)\s*null\b/;

/**
 * Blank out comments, regex bodies, string interiors, and template static chunks
 * while preserving exact string length so match indices address the original line.
 */
export function maskStringLiterals(line) {
  return scanJsLexemes(line).codeMask;
}

function getCodeMask(line, ctx) {
  return ctx?.codeMask ?? scanJsLexemes(line).codeMask;
}

function spliceFirstMatch(line, masked, re, replacement) {
  const m = masked.match(re);
  if (!m) return null;
  return line.slice(0, m.index) + replacement + line.slice(m.index + m[0].length);
}

const ARRAY_LITERAL_ELEMENT = String.raw`(?:'[^']*'|"[^"]*"|\`[^\`]*\`|[\w$.]+)`;
const ARRAY_LITERAL_RE = new RegExp(
  `\\[\\s*(${ARRAY_LITERAL_ELEMENT}(?:\\s*,\\s*${ARRAY_LITERAL_ELEMENT})+)\\s*\\]`
);

function splitMaskedArrayItems(line, codeMask, innerStart, innerEnd) {
  const items = [];
  let segStart = innerStart;
  let depth = 0;
  for (let i = innerStart; i < innerEnd; i += 1) {
    const ch = codeMask[i];
    if (ch === '{' || ch === '(' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      const part = line.slice(segStart, i).trim();
      if (part) items.push(part);
      segStart = i + 1;
    }
  }
  const last = line.slice(segStart, innerEnd).trim();
  if (last) items.push(last);
  return items;
}

function isWsChar(ch) {
  return ch === ' ' || ch === '\t' || /\s/.test(ch);
}

function findTernaryHead(codeMask) {
  const len = codeMask.length;
  for (let q = 0; q < len; q += 1) {
    if (codeMask[q] !== '?') continue;
    if ((q > 0 && codeMask[q - 1] === '?') || codeMask[q + 1] === '?' || codeMask[q + 1] === '.') continue;
    let trueStart = q + 1;
    while (trueStart < len && isWsChar(codeMask[trueStart])) trueStart += 1;
    let colon = -1;
    let k = trueStart;
    for (; k < len; k += 1) {
      const ch = codeMask[k];
      if (ch === ':') { colon = k; break; }
      if (ch === '?' || ch === '{' || ch === '}') break;
    }
    if (colon === -1) {
      q = k < len && codeMask[k] === '?' ? k - 1 : k;
      continue;
    }
    let trueEnd = colon;
    while (trueEnd > trueStart && isWsChar(codeMask[trueEnd - 1])) trueEnd -= 1;
    if (trueEnd <= trueStart) {
      q = colon;
      continue;
    }
    let falseStart = colon + 1;
    while (falseStart < len && isWsChar(codeMask[falseStart])) falseStart += 1;
    return { prefixEnd: q, trueStart, trueEnd, falseStart };
  }
  return null;
}

function findTernaryEnd(rest) {
  let depth = 0;
  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest[i];
    if (ch === '(' || ch === '[') { depth += 1; continue; }
    if (ch === ')' || ch === ']') {
      if (depth === 0) return i;
      depth -= 1;
      continue;
    }
    if (depth === 0) {
      if (ch === ',' || ch === ';') return i;
      if (ch === '/' && rest[i + 1] === '/') return i;
    }
  }
  return rest.length;
}

function parseTernary(line, ctx) {
  const codeMask = getCodeMask(line, ctx);
  const head = findTernaryHead(codeMask);
  if (!head) return null;
  const { prefixEnd, trueStart, trueEnd, falseStart } = head;
  const restMasked = codeMask.slice(falseStart);
  const end = findTernaryEnd(restMasked);
  const whenFalseMasked = restMasked.slice(0, end);
  const trailingMasked = restMasked.slice(end);
  const trailingRaw = line.slice(falseStart + end);
  if (/[?:{}]/.test(whenFalseMasked)) return null;
  if (!/^;?\s*$/.test(trailingMasked) || !/^;?\s*$/.test(trailingRaw)) return null;
  const trimmedFalseEnd = whenFalseMasked.trimEnd().length;
  if (!/^\s*$/.test(line.slice(falseStart + trimmedFalseEnd, falseStart + end))) return null;
  const suffix = trailingRaw.includes(';') ? ';' : '';
  return {
    prefix: line.slice(0, prefixEnd),
    whenTrue: line.slice(trueStart, trueEnd),
    whenFalse: line.slice(falseStart, falseStart + trimmedFalseEnd),
    suffix,
  };
}

export const OPERATORS = [
  {
    name: 'invert-comparison',
    apply(line, ctx) {
      const masked = getCodeMask(line, ctx);
      const swaps = [
        [/===/, '!=='], [/!==/, '==='],
        [/<=/, '>'], [/>=/, '<'],
        [/(?<![<>=!])<(?![=<])/, '>='], [/(?<![<>=!-])>(?![=>])/, '<='],
      ];
      for (const [re, replacement] of swaps) {
        const next = spliceFirstMatch(line, masked, re, replacement);
        if (next !== null) return next;
      }
      return null;
    },
  },
  {
    name: 'bool-flip',
    apply(line, ctx) {
      const masked = getCodeMask(line, ctx);
      return spliceFirstMatch(line, masked, /\btrue\b/, 'false')
        ?? spliceFirstMatch(line, masked, /\bfalse\b/, 'true');
    },
  },
  {
    name: 'null-return',
    apply(line, ctx) {
      const masked = getCodeMask(line, ctx);
      const trimmedEnd = masked.trimEnd();
      const m = trimmedEnd.match(/^(\s*)(return\s+(?!null\b)(?!;)\S[^\r\n\u2028\u2029]*)$/);
      if (!m) return null;
      return `${line.slice(0, m[1].length)}return null;${line.slice(trimmedEnd.length)}`;
    },
  },
  {
    name: 'off-by-one',
    apply(line, ctx) {
      const m = maskTuningAssignments(line, ctx).match(/(?<![\w.])(\d+)(?![\w.])/);
      if (!m) return null;
      const digits = m[1];
      const n = parseInt(digits, 10);
      return line.slice(0, m.index) + String(n + 1) + line.slice(m.index + digits.length);
    },
  },
  {
    name: 'logic-swap',
    apply(line, ctx) {
      const masked = getCodeMask(line, ctx);
      return spliceFirstMatch(line, masked, /&&/, '||')
        ?? spliceFirstMatch(line, masked, /\|\|/, '&&')
        ?? spliceFirstMatch(line, masked, /\?\?/, '&&');
    },
  },
  {
    name: 'negate-guard-subclause',
    apply(line, ctx) {
      const masked = getCodeMask(line, ctx);
      const unnegArr = spliceFirstMatch(line, masked, /!Array\.isArray\(/, 'Array.isArray(');
      if (unnegArr !== null) return unnegArr;
      const negArr = spliceFirstMatch(line, masked, /\bArray\.isArray\(/, '!Array.isArray(');
      if (negArr !== null) return negArr;
      const negatedIf = masked.match(/\bif\s*\(\s*!([A-Za-z_$][\w$.]*)\s*\)/);
      if (negatedIf) {
        const bangIdx = masked.indexOf('!', negatedIf.index);
        return line.slice(0, bangIdx) + line.slice(bangIdx + 1);
      }
      const bareIf = masked.match(/(\bif\s*\(\s*)([A-Za-z_$][\w$]*)(\s*\))/);
      if (bareIf) {
        const identStart = bareIf.index + bareIf[1].length;
        return line.slice(0, identStart) + '!' + line.slice(identStart);
      }
      return spliceFirstMatch(line, masked, LOOSE_EQ_NULL_RE, '!= null')
        ?? spliceFirstMatch(line, masked, LOOSE_NEQ_NULL_RE, '== null');
    },
  },
  {
    name: 'array-literal-shrink',
    apply(line, ctx) {
      const masked = getCodeMask(line, ctx);
      const m = masked.match(ARRAY_LITERAL_RE);
      if (!m) return null;
      const items = splitMaskedArrayItems(line, masked, m.index + 1, m.index + m[0].length - 1);
      if (items.length < 2) return null;
      const shrunk = items.slice(0, -1).join(', ');
      return `${line.slice(0, m.index)}[${shrunk}]${line.slice(m.index + m[0].length)}`;
    },
  },
  {
    name: 'ternary-swap',
    apply(line, ctx) {
      const parsed = parseTernary(line, ctx);
      if (!parsed) return null;
      const { prefix, whenTrue, whenFalse, suffix } = parsed;
      const trueTrim = whenTrue.trim();
      const falseTrim = whenFalse.trim();
      if (!trueTrim || !falseTrim || trueTrim === falseTrim) return null;
      return `${prefix}? ${falseTrim} : ${trueTrim}${suffix}`;
    },
  },
];

const SKIP_CODE_LINE = /^\s*(?:$|#|import\b|console\.)/;
const VALUE_ASSIGNMENT_RE = /^(\s*(?:export\s+)?const\s+[A-Za-z_$][\w$]*\s*=\s*)(\S[\s\S]*?);(\s*)$/;

const FALLBACK_OPERATORS = [
  {
    name: 'value-substitute',
    apply(line, ctx) {
      const masked = getCodeMask(line, ctx);
      const m = masked.match(VALUE_ASSIGNMENT_RE);
      if (!m) return null;
      const rhs = m[2].trim();
      if (!rhs || rhs === 'undefined' || rhs === 'null') return null;
      return `${line.slice(0, m[1].length)}undefined;${line.slice(m[1].length + m[2].length + 1)}`;
    },
  },
  ...EXTRA_FALLBACK_OPERATORS,
];

/**
 * Generate mutants for a source file using a single full-file lexical scan.
 * targetLines: optional Set/array of 1-based line numbers to restrict to.
 * Returns [{ line, operator, original, mutated }].
 */
export function generateMutants(content, { targetLines, maxMutants = 50, includeStructural = false } = {}) {
  const lines = content.split('\n');
  const scan = scanJsLexemes(content);
  const allow = targetLines ? new Set([...targetLines]) : null;
  const fallbackOps = includeStructural
    ? [...FALLBACK_OPERATORS, ...STRUCTURAL_FALLBACK_OPERATORS]
    : FALLBACK_OPERATORS;
  const multilineExportLines = computeMultilineExportLines(scan.codeLines);
  const mutants = [];

  for (let i = 0; i < lines.length && mutants.length < maxMutants; i += 1) {
    const lineNo = i + 1;
    if (allow && !allow.has(lineNo)) continue;
    const original = lines[i];
    const codeMask = scan.codeLines[i] ?? '';
    const commentFreeMask = scan.commentFreeLines[i] ?? '';
    if (SKIP_CODE_LINE.test(codeMask)) continue;

    const ctx = { codeMask, commentFreeMask, inMultilineExport: multilineExportLines.has(i) };
    let producedForLine = false;
    for (const op of OPERATORS) {
      const mutated = op.apply(original, ctx);
      if (mutated === null || mutated === original) continue;
      mutants.push({ line: lineNo, operator: op.name, original, mutated });
      producedForLine = true;
      if (mutants.length >= maxMutants) break;
    }
    if (!producedForLine && mutants.length < maxMutants) {
      for (const op of fallbackOps) {
        const mutated = op.apply(original, ctx);
        if (mutated === null || mutated === original) continue;
        mutants.push({ line: lineNo, operator: op.name, original, mutated });
        if (mutants.length >= maxMutants) break;
      }
    }
  }
  return mutants;
}

/** Apply one mutant to file content; returns the mutated content. */
export function applyMutant(content, mutant) {
  const lines = content.split('\n');
  if (lines[mutant.line - 1] !== mutant.original) {
    throw new Error(
      `mutant line ${mutant.line} no longer matches original content — refusing to apply`
    );
  }
  lines[mutant.line - 1] = mutant.mutated;
  return lines.join('\n');
}

/** Classify one unified-diff hunk body line by its first character only. */
export function classifyDiffBodyLine(line) {
  switch (line[0]) {
    case '+': return 'add';
    case '-': return 'delete';
    case '\\': return 'marker';
    default: return 'context';
  }
}

const HUNK_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/** Parse a unified diff into { file: Set(added/modified 1-based line numbers) }. */
export function changedLinesFromDiff(diffText) {
  const result = {};
  let currentFile = null;
  let newLine = 0;
  let newLeft = 0;
  for (const line of diffText.split('\n')) {
    if (newLeft > 0) {
      const kind = classifyDiffBodyLine(line);
      if (kind === 'marker') continue;
      if (kind === 'add') {
        if (currentFile) result[currentFile].add(newLine);
        newLine += 1;
        newLeft -= 1;
      } else if (kind === 'context') {
        newLine += 1;
        newLeft -= 1;
      }
      continue;
    }
    const fileMatch = line.match(/^\+\+\+ (?:b\/(.+)|\/dev\/null)$/);
    if (fileMatch) {
      currentFile = fileMatch[1] ?? null;
      if (currentFile) result[currentFile] = result[currentFile] ?? new Set();
      continue;
    }
    const hunk = line.match(HUNK_RE);
    if (hunk) {
      newLine = parseInt(hunk[1], 10);
      newLeft = hunk[2] === undefined ? 1 : parseInt(hunk[2], 10);
    }
  }
  return result;
}
